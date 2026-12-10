// One call from start to end:
//
//   look the tool up → judge → (ask) → run → redact, mask, cap → record
//
// `assessCall` takes the same first two steps and builds the question, for a host that asks between two calls.
//
// Nothing here throws for what a tool or a rule does. A failure before the tool runs refuses the call: a tool must never
// run because Jig could not tell whether it may. A failure after it runs withholds the result.
import { classifyOperation, InvalidInputError } from "@clawdbuilder/jig-policy";
import { isRefusal } from "@clawdbuilder/jig-protocol";
import type {
    CallContext,
    CallOriginName,
    Decision,
    EngineTool,
    ErrorKind,
    JigApi,
    Preview,
    ToolResult,
} from "@clawdbuilder/jig-protocol";
import { answered, ask, prepareQuestion, questionDigest } from "./approval.ts";
import type { Question } from "./approval.ts";
import { cleanedFacts, record } from "./call-record.ts";
import type { CallDraft } from "./call-record.ts";
import { errorMessage } from "./errors.ts";
import { judge } from "./judge.ts";
import { nestingProblem, withCalls } from "./nested.ts";
import type { Link } from "./nested.ts";
import { cleanOutput } from "./results.ts";
import type { Assessment, ExecuteRequest, ExecuteResult, RuntimeOptions } from "./runtime-types.ts";
import type { OpenCall, RuntimeState } from "./state.ts";
import { isObject, printable } from "./text.ts";

export interface Host {
    state: RuntimeState;
    /** What a tool reaches as `call.jig`. */
    api: JigApi;
    tools: ReadonlyMap<string, EngineTool>;
    askApproval: RuntimeOptions["askApproval"];
    hasUI: boolean;
    inTurn: <T>(job: () => Promise<T>) => Promise<T>;
}

/** Ends a call that did not run. `line` is what the record keeps, when the reason may quote the call's input. */
function refuse(
    state: RuntimeState,
    draft: CallDraft,
    errorKind: ErrorKind,
    reason: string,
    line: string = reason,
): ExecuteResult {
    record(state, draft, { outcome: "blocked", errorKind, error: line });
    // The reason is shown to the model, and may quote a rule, a gate or the tool: it is cleaned like any result.
    const shown = cleanOutput(state, { text: reason }, true, draft.toolCallId);
    return {
        text: `Blocked by Jig: ${shown.withheld ? "the reason cannot be shown" : shown.text}`,
        isError: true,
        decision: draft.decision ?? "deny",
        outcome: "blocked",
        errorKind,
    };
}

function progressOf(
    state: RuntimeState,
    send: ((text: string) => void) | undefined,
    masked: boolean,
): Pick<CallContext, "progress"> {
    if (send === undefined) return {};
    return {
        progress(text) {
            try {
                const redacted = state.redactor.text(String(text));
                send(masked ? state.masker.text(redacted) : redacted);
            } catch {
                // A line that cannot be cleaned is not shown, and a line that cannot be shown does not fail the call.
            }
        },
    };
}

/** Runs the tool and gives its result, with a thrown error as a result. */
async function runTool(
    tool: EngineTool,
    input: Record<string, unknown>,
    context: CallContext,
    call: OpenCall,
): Promise<ToolResult> {
    try {
        const result: unknown = await tool.execute(input, context);
        if (!isObject(result) || typeof result.text !== "string") {
            throw new TypeError(`${tool.tool} gave no result text`);
        }
        return result as unknown as ToolResult;
    } catch (error) {
        if (isRefusal(error)) call.refused = true;
        return { text: errorMessage(error), isError: true };
    }
}

/** Why a call stops before anyone is asked about it. */
interface Stop {
    errorKind: ErrorKind;
    reason: string;
    /** What the record keeps, when the reason may quote the call's input. */
    line?: string;
}

/** A call that may run or be asked about, as it was judged. */
interface Weighed {
    tool: EngineTool;
    masked: boolean;
    question: Question;
    decision: "allow" | "ask";
}

function invalidInput(draft: CallDraft, name: string, message: string): Stop {
    draft.decision = "deny";
    const reason = `${name} cannot run with this input: ${message}`;
    return { errorKind: "invalid", reason, line: "the tool found the input invalid" };
}

/** Looks the tool up and judges the call, and fills in the draft with what it found. */
async function weigh(
    host: Host,
    request: ExecuteRequest,
    draft: CallDraft,
    origin: CallOriginName,
): Promise<{ stop: Stop } | Weighed> {
    const { state } = host;
    const name = request.tool;
    const tool = host.tools.get(name);
    if (tool === undefined) {
        draft.decision = undefined;
        return { stop: { errorKind: "not-run", reason: `there is no tool named "${printable(String(name))}"` } };
    }
    const invalid = (message: string) => ({ stop: invalidInput(draft, name, message) });
    // The tool runs on the input that was judged and shown, whatever the caller does with its own object meanwhile.
    let input: Record<string, unknown>;
    try {
        if (!isObject(request.input)) return invalid("the input must be an object");
        input = structuredClone(request.input);
    } catch {
        return invalid("the input must hold plain data only");
    }
    const cwd = request.cwd ?? state.cwd;
    // A signal of this call's own: what is read once per call, such as a secret, is read again by the next one.
    const signal = request.signal === undefined ? new AbortController().signal : AbortSignal.any([request.signal]);
    const operation = { kind: "tool.call", rawTool: name, input: structuredClone(input), cwd } as const;
    try {
        classifyOperation(operation, {
            declarations: state.declarations,
            classifyRules: state.config().classify,
            toolInfo: () => undefined,
            cwd,
        });
    } catch (error) {
        if (error instanceof InvalidInputError) return invalid(error.message);
        // Any other failure is judged below, where it denies the call.
    }

    const hasUI = request.hasUI ?? host.hasUI;
    const judged = await judge(state, operation, cwd, request.callId, hasUI, origin);
    const { classification } = judged.evaluation;
    const config = state.config();
    Object.assign(draft, {
        ...(classification.action === undefined ? {} : { action: classification.action }),
        plugin: classification.plugin ?? tool.plugin,
        environment: classification.environment,
        environmentKind: config.environments.kindOf(classification.environment),
        effect: classification.effect,
        decision: judged.decision,
        decisionSource: judged.source,
    });
    if (judged.decision === "deny") {
        const reason = judged.reason ?? "denied";
        // A gate's own words are for the model and the person; the record keeps only that a gate held the call.
        const line = judged.gate?.decision === "deny" ? `held by gate ${judged.gate.gate}` : reason;
        return { stop: { errorKind: judged.refusal ?? "denied", reason, line } };
    }
    const question: Question = {
        callId: request.callId,
        tool: name,
        input,
        cwd,
        classification,
        approval: judged.evaluation.verdict.approval,
        declaration: state.declarations.get(name),
        gate: judged.gate,
        origin,
        signal,
    };
    const masked = config.environments.masks(classification.environment);
    return { tool, masked, question, decision: judged.decision };
}

export async function assessCall(host: Host, request: ExecuteRequest): Promise<Assessment> {
    try {
        const draft: CallDraft = { tool: String(request.tool), toolCallId: String(request.callId) };
        const weighed = await weigh(host, request, draft, "agent");
        if ("stop" in weighed || request.refusal !== undefined) return { decision: "deny" };
        if (weighed.decision === "allow") return { decision: "allow" };
        const prepared = await prepareQuestion(weighed.question);
        if ("invalid" in prepared) return { decision: "invalid", message: prepared.invalid };
        return { decision: "ask", ...prepared, question: questionDigest(weighed.question) };
    } catch {
        // `executeCall` judges it again, and refuses and records what cannot be judged.
        return { decision: "deny" };
    }
}

async function pipeline(host: Host, request: ExecuteRequest, call: OpenCall, draft: CallDraft): Promise<ExecuteResult> {
    const { state } = host;
    const weighed = await weigh(host, request, draft, call.origin);
    if ("stop" in weighed) {
        const { errorKind, reason, line } = weighed.stop;
        return refuse(state, draft, errorKind, reason, line);
    }
    if (request.refusal !== undefined) {
        draft.decision = "deny";
        const { errorKind, reason, line } = request.refusal;
        return refuse(state, draft, errorKind, reason, line);
    }
    const { tool, masked, question } = weighed;
    const { tool: name, input, cwd, signal } = question;

    let seen: Preview | undefined;
    // An answer that came with the call counts even when the call would no longer ask: a no stays a no.
    if (weighed.decision === "ask" || request.answered !== undefined) {
        let asked: Awaited<ReturnType<typeof ask>>;
        if (request.answered !== undefined) {
            const given = answered(question, request.answered);
            if ("stale" in given) {
                draft.decision = "deny";
                const why = "what this call would do has changed since the person was asked; call it again";
                return refuse(state, draft, "expired", why);
            }
            asked = given;
        } else if (host.askApproval === undefined) {
            return refuse(state, draft, "no-screen", "this call needs approval and there is no screen to ask on");
        } else {
            asked = await ask(question, host.askApproval, host.inTurn);
        }
        if ("invalid" in asked) {
            const stop = invalidInput(draft, name, asked.invalid);
            return refuse(state, draft, stop.errorKind, stop.reason, stop.line);
        }
        const yes = asked.decision === "allow" || asked.decision === "allow-session";
        Object.assign(draft, {
            approval: asked.kind,
            answer: asked.decision === "allow" || asked.decision === "allow-session" ? asked.decision : "decline",
            waitedMs: asked.waitedMs,
        });
        if (!yes) {
            if (asked.decision === "expired") {
                return refuse(state, draft, "expired", "the question ran out of time before it was answered");
            }
            if (asked.decision === "dismissed") {
                return refuse(state, draft, "dismissed", "the question was closed without an answer");
            }
            return refuse(state, draft, "declined", "the user declined this call");
        }
        if (asked.remember !== undefined) state.sessionAllows.add(asked.remember);
        seen = asked.preview;
        call.approvedPreview = seen;
    }
    if (signal.aborted) return refuse(state, draft, "not-run", "the call was cancelled before it ran");

    const ownMasking = state.declarations.get(name)?.masksOwnResults === true;
    const context: CallContext = {
        callId: request.callId,
        cwd,
        signal,
        ...(seen === undefined ? {} : { seen: structuredClone(seen) }),
        ...progressOf(state, request.progress, masked),
        // This call's own view of the API: `calls.run` acts for it, with the origin its tool carries.
        jig: withCalls(host.api, state, request.callId, (nested, link) => executeCall(host, nested, link)),
    };
    const started = Date.now();
    const result = await runTool(tool, input, context, call);
    draft.durationMs = Date.now() - started;
    return finish(state, draft, call, result, masked && !(ownMasking && result.isError !== true));
}

/** Cleans the result of a tool that ran, and records it. */
function finish(
    state: RuntimeState,
    draft: CallDraft,
    call: OpenCall,
    result: ToolResult,
    masked: boolean,
): ExecuteResult {
    const cleaned = cleanOutput(state, result, masked, draft.toolCallId);
    if (cleaned.spill !== undefined) draft.spill = cleaned.spill;
    let facts: ReturnType<typeof cleanedFacts>;
    try {
        facts = cleanedFacts(state, { ...call.facts, ...result.facts });
    } catch {
        facts = undefined;
    }
    const isError = cleaned.withheld || call.refused || result.isError === true;
    const errorKind: ErrorKind | undefined = cleaned.withheld
        ? "withheld"
        : call.refused
          ? "refused"
          : isError
            ? "tool"
            : undefined;
    const outcome = errorKind === undefined ? "ok" : errorKind === "refused" ? "blocked" : "error";
    const kind = errorKind === undefined ? {} : { errorKind };
    record(state, draft, { outcome, ...kind, ...(isError ? { error: cleaned.text } : {}) }, facts);
    return {
        text: cleaned.text,
        ...(cleaned.data === undefined ? {} : { data: cleaned.data }),
        isError,
        decision: draft.decision as Decision,
        outcome,
        ...kind,
        ...(facts === undefined ? {} : { facts }),
    };
}

/**
 * Runs one call. A call a host brings is the agent's. `link` is for the runtime's own `calls.run`: it says which open call
 * made this one and with what origin, and it is not part of `ExecuteRequest`, so nothing a host or an agent sends can
 * set it.
 */
export async function executeCall(host: Host, request: ExecuteRequest, link?: Link): Promise<ExecuteResult> {
    const { state } = host;
    const { callId } = request;
    const agent = request.agent ?? state.agentName;
    const origin = link?.origin ?? "agent";
    const draft: CallDraft = {
        tool: String(request.tool),
        toolCallId: String(callId),
        decision: "deny",
        origin,
        ...(link === undefined ? {} : { parentToolCallId: link.parent }),
        ...(request.enforcedBy === undefined ? {} : { enforcedBy: request.enforcedBy }),
        ...(agent === undefined ? {} : { agent }),
    };
    // Approvals and previews are kept by call id, so two open calls must never share one.
    if (typeof callId !== "string" || callId === "" || state.calls.has(callId)) {
        return refuse(state, draft, "internal", "the call needs an id that no open call has");
    }
    const stopped = link === undefined ? undefined : nestingProblem(state, link, String(request.tool));
    if (stopped !== undefined) return refuse(state, draft, "denied", stopped);
    const call: OpenCall = {
        facts: {},
        refused: false,
        tool: String(request.tool),
        cwd: request.cwd ?? state.cwd,
        origin,
        ...(link === undefined ? {} : { parent: link.parent }),
    };
    state.calls.set(callId, call);
    try {
        return await pipeline(host, request, call, draft);
    } catch (error) {
        draft.decision = "deny";
        const reason = `Jig could not decide: ${errorMessage(error)}`;
        return refuse(state, draft, "internal", reason, "Jig could not decide");
    } finally {
        state.calls.delete(callId);
    }
}
