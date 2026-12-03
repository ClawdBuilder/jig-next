// One call through the gateway. A call that would ask takes two requests, as MCP's `input_required` does:
//
//   first:  judge → build the preview → give the form and a signed state, running nothing
//   second: check the state → read the answer (or look in the browser) → judge again → run or refuse
//
// With a workbench open and a passkey trusted, the first request asks there instead and holds the call until the answer
// comes back (workbench.ts), so the question never reaches the client's form.
//
// Every way out of the second request, and every call that does not ask, goes through `executeCall`, so there is one
// record for each, written by the runtime.
import { isObject, oneLine, printable } from "@clawdbuilder/jig-runtime";
import type {
    ApprovalDecision,
    ApprovalRequest,
    Assessment,
    ExecuteRequest,
    ExecuteResult,
    Runtime,
} from "@clawdbuilder/jig-runtime";
import type { Preview } from "@clawdbuilder/jig-protocol";
import type { InputRequiredResult } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { inputDigest, inputRequiredFor, readDecision, releaseApproval } from "./approval-state.ts";
import type { ApprovalStates, PendingApproval } from "./approval-state.ts";
import { STATUS_OUTCOMES } from "./jig-tool.ts";
import type { GatewayOutcome } from "./jig-tool.ts";
import { createLane } from "./lane.ts";
import { HEARTBEAT_MS, look, showPreview } from "./look.ts";
import type { LookDeps } from "./look.ts";
import type { ToolListEntry } from "./tool-list.ts";
import type { Workbench } from "./workbench.ts";

/** Where a call comes from. */
export interface CallOrigin {
    /** Whether the client declared that it can show the person a form. */
    canElicit: boolean;
    signal?: AbortSignal;
    /** The state the client echoed back, on the second request of a call that asked. Attacker-controlled. */
    requestState?: string;
    /** The client's answers to what the first request asked. Attacker-controlled. */
    inputResponses?: Record<string, unknown>;
    progress?(text: string): void;
    /** The client's name, for the record. */
    agent?: string;
}

export type GatewayCallResult =
    | { kind: "result"; result: ExecuteResult }
    | { kind: "input-required"; spec: InputRequiredResult };

export interface CallsDeps extends LookDeps {
    runtime: Runtime;
    entries: ReadonlyMap<string, ToolListEntry>;
    approvals: ApprovalStates;
    cwd: string;
    agentName: string | undefined;
    now: () => Date;
    /** Aborted when the gateway stops. */
    stopping: AbortSignal;
    /** Whether "Look in browser" serves a page with buttons that answer. False: the page only shows, and the form
     *  asks again. */
    lookApproval: boolean;
    /** The workbench a question can be asked in. Without it every question is asked with the form. */
    workbench?: Workbench | undefined;
}

export interface Calls {
    call(name: string, args: unknown, origin: CallOrigin): Promise<GatewayCallResult>;
    /** Records questions that will get no answer. */
    unanswered(pending: readonly PendingApproval[], errorKind: "expired" | "dismissed", reason: string): Promise<void>;
    /** The latest calls, oldest first. */
    outcomes: readonly GatewayOutcome[];
}

type Refusal = NonNullable<ExecuteRequest["refusal"]>;

/** A request without its id: each run of it gets a new one. */
type Draft = Omit<ExecuteRequest, "callId">;

type Asking = Extract<Assessment, { decision: "ask" }>;

const WAITING_IN_WORKBENCH = "Waiting for your answer in the Jig workbench.";

/** The call as it will be judged: its arguments, its folder, and why the gateway itself refuses it, when it does. */
interface Framed {
    input: Record<string, unknown>;
    cwd: string;
    refusal?: Refusal;
}

function isFolder(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

function frame(deps: CallsDeps, name: string, args: unknown): Framed {
    const entry = deps.entries.get(name);
    // The runtime refuses what is not an object, so it gets what came.
    let input = (args ?? {}) as Record<string, unknown>;
    let cwd = deps.cwd;
    if (entry === undefined) {
        // A tool the runtime holds but the list leaves out cannot be called; an unknown name is the runtime's to refuse.
        const reason = `the tool "${printable(name)}" is not offered by this gateway`;
        return { input, cwd, ...(deps.runtime.tools.has(name) ? { refusal: { errorKind: "not-run", reason } } : {}) };
    }
    if (!isObject(input)) return { input, cwd };
    if (entry.usesFolder && Object.hasOwn(input, "dir")) {
        const { dir, ...rest } = input;
        input = rest;
        if (typeof dir !== "string" || /[\x00-\x1f]/.test(dir) || !isAbsolute(dir) || !isFolder(dir)) {
            const reason = "dir must be the absolute path of a folder that exists";
            return { input, cwd, refusal: { errorKind: "invalid", reason } };
        }
        cwd = resolve(dir);
    }
    if (typeof input.action === "string" && entry.notOffered.includes(input.action)) {
        const reason = `the action "${printable(input.action)}" of ${name} is not offered by this gateway`;
        return { input, cwd, refusal: { errorKind: "denied", reason } };
    }
    return { input, cwd };
}

/** The question as the person sees it: never a secret, and masked where the environment's results are. */
function forPerson(runtime: Runtime, request: ApprovalRequest): ApprovalRequest {
    const masked = runtime.config.environments.masks(request.classification.environment);
    const clean = (text: string): string => {
        const redacted = runtime.redactor.text(text);
        return masked ? runtime.masker.text(redacted) : redacted;
    };
    const { summary, body, html } = request.preview;
    const preview: Preview = {
        ...runtime.redactor.value(request.preview),
        summary: clean(summary),
        ...(body === undefined ? {} : { body: clean(body) }),
        ...(html === undefined ? {} : { html: clean(html) }),
    };
    return { ...request, header: clean(request.header), preview };
}

export function createCalls(deps: CallsDeps): Calls {
    const { runtime, approvals } = deps;
    const outcomes: GatewayOutcome[] = [];
    const lane = createLane();

    function noteOutcome(draft: Draft, result: ExecuteResult): void {
        // Reading the status is not news in the status.
        if (draft.tool === "jig") return;
        const shown = (text: string): string => printable(runtime.redactor.text(text));
        let action: string | undefined;
        let environment: string | undefined;
        try {
            const seen = runtime.tools.get(draft.tool)?.classify(draft.input, draft.cwd);
            action = seen?.action;
            environment = seen?.environment;
        } catch {
            // A call the tool cannot classify is shown without them.
        }
        const why = result.outcome === "blocked" ? runtime.masker.text(result.text) : undefined;
        outcomes.push({
            time: deps.now().toISOString(),
            tool: shown(String(draft.tool)),
            ...(action === undefined ? {} : { action: shown(String(action)) }),
            ...(environment === undefined ? {} : { environment: shown(String(environment)) }),
            decision: result.decision,
            outcome: result.outcome,
            ...(result.errorKind === undefined ? {} : { errorKind: result.errorKind }),
            ...(why === undefined ? {} : { note: oneLine(why) }),
        });
        if (outcomes.length > STATUS_OUTCOMES) outcomes.shift();
    }

    async function execute(draft: Draft): Promise<ExecuteResult> {
        const alone = runtime.tools.get(draft.tool)?.sequential === true;
        const run = () => runtime.executeCall({ ...draft, callId: randomUUID() });
        // What the gateway refuses runs nothing, so it waits for no running call: stopping must not hang behind one.
        const result = await (draft.refusal === undefined ? lane(alone, run) : run());
        try {
            noteOutcome(draft, result);
        } catch {
            // The status loses a line; the call has its record.
        }
        return result;
    }

    const done = async (draft: Draft): Promise<GatewayCallResult> => ({ kind: "result", result: await execute(draft) });

    async function unanswered(
        pending: readonly PendingApproval[],
        errorKind: "expired" | "dismissed",
        reason: string,
    ): Promise<void> {
        for (const question of pending) {
            releaseApproval(question);
            const { tool, input, cwd } = question;
            await execute({ tool, input, cwd, hasUI: true, enforcedBy: "mcp", refusal: { errorKind, reason } });
        }
    }

    function requestOf(name: string, framed: Framed, origin: CallOrigin): Draft {
        const agent = deps.agentName ?? origin.agent;
        return {
            tool: name,
            input: framed.input,
            cwd: framed.cwd,
            enforcedBy: "mcp",
            ...(origin.signal === undefined ? {} : { signal: origin.signal }),
            ...(origin.progress === undefined ? {} : { progress: (text: string) => origin.progress?.(text) }),
            ...(agent === undefined ? {} : { agent }),
        };
    }

    /**
     * Asks in the workbench and holds the call until the answer is in. Undefined when the question could not be put there,
     * or the workbench went away and the client can show a form: the caller asks with the form then.
     */
    async function askInWorkbench(
        draft: Draft,
        framed: Framed,
        assessed: Asking,
        question: ApprovalRequest,
        origin: CallOrigin,
    ): Promise<GatewayCallResult | undefined> {
        const { workbench } = deps;
        const published = workbench?.publish({
            request: question,
            cwd: framed.cwd,
            ...(draft.agent === undefined ? {} : { agent: draft.agent }),
        });
        if (workbench === undefined || published === undefined) return undefined;
        const signal = AbortSignal.any([deps.stopping, ...(origin.signal === undefined ? [] : [origin.signal])]);
        const progress = (): void => origin.progress?.(WAITING_IN_WORKBENCH);
        let heartbeat: NodeJS.Timeout | undefined;
        let waited: Awaited<ReturnType<Workbench["wait"]>>;
        try {
            if (origin.progress !== undefined) {
                progress();
                heartbeat = setInterval(progress, HEARTBEAT_MS);
            }
            waited = await workbench.wait(published.id, signal);
        } finally {
            clearInterval(heartbeat);
            // Whatever the way out, the question leaves the workbench before the call runs or is refused.
            workbench.settle(published.id);
        }
        const refuse = (refusal: Refusal) => done({ ...draft, hasUI: true, refusal });
        switch (waited.kind) {
            case "answer": {
                let decision: ApprovalDecision = waited.choice;
                if (signal.aborted) decision = "dismissed";
                const waitedMs = Math.max(0, deps.now().getTime() - published.askedAt);
                const { question: digest, preview } = assessed;
                return done({
                    ...draft,
                    hasUI: true,
                    answered: { question: digest, preview, decision, kind: "workbench", waitedMs },
                });
            }
            case "expired":
                return refuse({ errorKind: "expired", reason: "nobody answered the question in time" });
            case "gone":
                // A client with a form is asked there instead; one without has nowhere left to ask.
                if (origin.canElicit) return undefined;
                return refuse({
                    errorKind: "no-screen",
                    reason: "the workbench closed before the question was answered",
                });
            case "aborted": {
                const ended = deps.stopping.aborted ? "the gateway stopped" : "the call ended";
                return refuse({ errorKind: "dismissed", reason: `${ended} before the question was answered` });
            }
        }
    }

    /** The first request: runs what is allowed, refuses what is denied, and asks about the rest. */
    async function first(draft: Draft, framed: Framed, origin: CallOrigin): Promise<GatewayCallResult> {
        await unanswered(approvals.expired(), "expired", "nobody answered the question in time");
        if (framed.refusal !== undefined) return done({ ...draft, hasUI: origin.canElicit, refusal: framed.refusal });
        // Read once: the question goes to the workbench only if it was open before the call was judged.
        const bench = deps.workbench?.available();
        const assessed = await runtime.assess({
            ...draft,
            callId: randomUUID(),
            hasUI: origin.canElicit || bench !== undefined,
        });
        if (assessed.decision === "invalid") {
            const reason = `${draft.tool} cannot run with this input: ${assessed.message}`;
            const refusal: Refusal = { errorKind: "invalid", reason, line: "the tool found the input invalid" };
            return done({ ...draft, hasUI: true, refusal });
        }
        // With no screen: should the call ask now after all, it is refused rather than run.
        if (assessed.decision !== "ask") return done({ ...draft, hasUI: false });
        let question: ApprovalRequest;
        try {
            question = forPerson(runtime, assessed.request);
        } catch {
            const reason = "the question could not be cleaned to be shown, so the call does not run";
            return done({ ...draft, hasUI: true, refusal: { errorKind: "withheld", reason } });
        }
        if (bench !== undefined) {
            const held = await askInWorkbench(draft, framed, assessed, question, origin);
            if (held !== undefined) return held;
        }
        // The judgement counted on the workbench: a client with no form has no other place to ask.
        if (!origin.canElicit) return done({ ...draft, hasUI: false });
        const { requestState, pending, dropped } = approvals.mint({
            tool: draft.tool,
            input: framed.input,
            cwd: framed.cwd,
            request: question,
            preview: assessed.preview,
            question: assessed.question,
        });
        if (dropped !== undefined) {
            await unanswered([dropped], "dismissed", "too many questions were waiting for an answer");
        }
        return { kind: "input-required", spec: inputRequiredFor(pending, requestState) };
    }

    /** "Look in browser" without buttons: the preview opens to read, and the same question comes back as a form without
     *  that choice. The page stays open until the new question is settled. */
    async function showAndAskAgain(
        draft: Draft,
        pending: PendingApproval,
        origin: CallOrigin,
    ): Promise<GatewayCallResult> {
        const signal = AbortSignal.any([deps.stopping, ...(origin.signal === undefined ? [] : [origin.signal])]);
        const shown = await showPreview(deps, pending, signal);
        if (signal.aborted) {
            shown.release?.();
            const reason = "the call ended before the question was answered";
            return done({ ...draft, hasUI: true, refusal: { errorKind: "dismissed", reason } });
        }
        const { tool, input, cwd, request, preview, question } = pending;
        const asked = approvals.mint({
            tool,
            input,
            cwd,
            request,
            preview,
            question,
            look: false,
            note: shown.note,
            ...(shown.release === undefined ? {} : { release: shown.release }),
        });
        if (asked.dropped !== undefined) {
            await unanswered([asked.dropped], "dismissed", "too many questions were waiting for an answer");
        }
        return { kind: "input-required", spec: inputRequiredFor(asked.pending, asked.requestState) };
    }

    /** The second request: the state must be ours and for this call, and only a clear yes runs it. */
    async function second(
        draft: Draft,
        framed: Framed,
        origin: CallOrigin,
        requestState: string,
    ): Promise<GatewayCallResult> {
        const refuse = (refusal: Refusal) => done({ ...draft, hasUI: true, refusal });
        const digest = inputDigest(draft.tool, framed.input, framed.cwd);
        const taken = approvals.take(requestState, { tool: draft.tool, inputDigest: digest });
        if (!taken.ok) return refuse({ errorKind: taken.errorKind, reason: taken.reason });
        if (framed.refusal !== undefined) return refuse(framed.refusal);
        if (!origin.canElicit) {
            return refuse({ errorKind: "no-screen", reason: "this client can no longer show the person a form" });
        }
        const { pending } = taken;
        try {
            return await answer(draft, pending, origin, refuse);
        } finally {
            releaseApproval(pending);
        }
    }

    async function answer(
        draft: Draft,
        pending: PendingApproval,
        origin: CallOrigin,
        refuse: (refusal: Refusal) => Promise<GatewayCallResult>,
    ): Promise<GatewayCallResult> {
        const choice = readDecision(origin.inputResponses, pending.allowSession, pending.look);
        if (choice === "invalid") {
            const reason = "the form came back without one of the answers it offered";
            return refuse({ errorKind: "dismissed", reason });
        }
        let decision: ApprovalDecision;
        let kind: "form" | "review" = "form";
        if (choice === "look" && !deps.lookApproval) return showAndAskAgain(draft, pending, origin);
        if (choice === "look") {
            const signal = AbortSignal.any([deps.stopping, ...(origin.signal === undefined ? [] : [origin.signal])]);
            const looked = await look(deps, pending, signal, origin.progress?.bind(origin));
            if ("refusal" in looked) return refuse(looked.refusal);
            decision = looked.decision;
            kind = "review";
        } else decision = choice === "cancelled" ? "dismissed" : choice;
        if (origin.signal?.aborted === true || deps.stopping.aborted) decision = "dismissed";
        const waitedMs = Math.max(0, deps.now().getTime() - pending.askedAt);
        const { question, preview } = pending;
        return done({ ...draft, hasUI: true, answered: { question, preview, decision, kind, waitedMs } });
    }

    return {
        outcomes,
        unanswered,
        async call(name, args, origin) {
            const framed = frame(deps, name, args);
            const draft = requestOf(name, framed, origin);
            if (deps.stopping.aborted) {
                const refusal: Refusal = { errorKind: "not-run", reason: "the gateway is stopping" };
                return done({ ...draft, refusal });
            }
            if (origin.requestState === undefined) return first(draft, framed, origin);
            return second(draft, framed, origin, origin.requestState);
        },
    };
}
