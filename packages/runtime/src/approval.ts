// The question about a call that asks: the preview the person sees, the wait for the answer, and what the answer means.
// Whatever is not a clear yes is a no.
import { sessionKey } from "@clawdbuilder/jig-policy";
import type { Classification } from "@clawdbuilder/jig-policy";
import type { CallOriginName, Preview, ToolDeclaration } from "@clawdbuilder/jig-protocol";
import { createHash } from "node:crypto";
import type { ApprovalDecision } from "./preview-server.ts";
import { buildPreview, defaultSummary, describeCall, isInvalidInput } from "./preview.ts";
import type { GateOutcome } from "./gates.ts";
import type { ApprovalAnswer, ApprovalRequest, RuntimeOptions } from "./runtime-types.ts";
import { untilAborted } from "./text.ts";

export interface Question {
    callId: string;
    tool: string;
    input: Record<string, unknown>;
    cwd: string;
    classification: Classification;
    approval: ApprovalRequest["kind"] | undefined;
    declaration: ToolDeclaration | undefined;
    /** Set when a gate is why the call asks, or asks too. */
    gate: GateOutcome | undefined;
    /** Who made the call. A yes to one origin's call is never a yes to another's. */
    origin: CallOriginName;
    signal: AbortSignal;
}

export type Asked =
    | { invalid: string }
    | {
          preview: Preview;
          kind: ApprovalRequest["kind"];
          decision: ApprovalDecision;
          waitedMs: number;
          /** The key to remember, when the answer was "for this session" and that can be remembered. */
          remember?: string;
      };

const DECISIONS: readonly ApprovalDecision[] = ["allow", "allow-session", "decline", "dismissed", "expired"];

/** The answer, from the word or from `{ decision }`. Anything else counts as no answer. */
function decisionOf(answer: unknown): ApprovalDecision {
    const word = typeof answer === "object" && answer !== null ? (answer as { decision?: unknown }).decision : answer;
    return DECISIONS.find((decision) => decision === word) ?? "dismissed";
}

/** Whether "Allow for this session" can be remembered: a gate, and a call that asks every time, would ask again. */
function sessionAllowed({ gate, classification }: Question): boolean {
    return gate === undefined && classification.always !== "ask";
}

/** The key to remember for an answer "for this session". */
function rememberKey({ tool, input, classification, origin }: Question): string {
    return sessionKey({
        tool,
        origin,
        ...(classification.action === undefined ? {} : { action: classification.action }),
        environment: classification.environment,
        ...(typeof input.command === "string" ? { command: input.command } : {}),
    });
}

/** JSON with the keys of every object in order, so that one value has one text. */
function ordered(value: unknown): string {
    return JSON.stringify(value, (_, inner: unknown) =>
        typeof inner === "object" && inner !== null && !Array.isArray(inner)
            ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
            : inner,
    );
}

/** A digest of what a question is about. The preview is not in it: what the person saw is carried with the answer. */
export function questionDigest({ tool, input, cwd, classification, gate, origin }: Question): string {
    const { action, environment, effect, always } = classification;
    // The agent's question is as it was before origins; another origin's is a different question.
    const asked = [tool, input, cwd, action ?? null, environment, effect, always ?? null];
    if (origin !== "agent") asked.push({ origin });
    const held = gate === undefined ? null : [gate.gate, gate.reason];
    return createHash("sha256")
        .update(ordered([...asked, held]))
        .digest("hex");
}

/**
 * What an answer given elsewhere means for the call as it stands now. A yes counts only while the call raises the question
 * that was asked; `stale` says it does not. Anything else is a no, whatever the call raises now.
 */
export function answered(question: Question, answer: ApprovalAnswer): Asked | { stale: true } {
    let decision = decisionOf(answer.decision);
    const yes = decision === "allow" || decision === "allow-session";
    if (yes && answer.question !== questionDigest(question)) return { stale: true };
    if (decision === "allow-session" && !sessionAllowed(question)) decision = "allow";
    return {
        preview: structuredClone(answer.preview),
        kind: answer.kind,
        decision,
        waitedMs: answer.waitedMs,
        ...(decision === "allow-session" ? { remember: rememberKey(question) } : {}),
    };
}

/** The question about a call: the tool's preview and what a person is asked. */
export async function prepareQuestion(
    question: Question,
): Promise<{ invalid: string } | { preview: Preview; request: ApprovalRequest }> {
    const { classification, input, signal, tool, gate } = question;
    const described = {
        tool,
        ...(classification.action === undefined ? {} : { action: classification.action }),
        environment: classification.environment,
        effect: classification.effect,
    };
    const fallback = defaultSummary({ ...described, unknown: classification.source === "unknown" }, input);
    let built: Awaited<ReturnType<typeof buildPreview>>;
    try {
        const copy = structuredClone(input);
        built = await buildPreview(question.declaration, copy, fallback, undefined, question.cwd, signal);
    } catch (error) {
        if (!signal.aborted) throw error;
        built = { summary: fallback };
    }
    if (isInvalidInput(built)) return built;
    const preview = structuredClone(built);
    const kind = question.approval ?? (preview.body === undefined ? "dialog" : "review");
    const allowSession = sessionAllowed(question);
    const shown = structuredClone(preview);
    if (gate !== undefined) shown.summary = `${shown.summary}\nAsked by ${gate.gate}: ${gate.reason}`;
    if (question.origin !== "agent") shown.summary = `${shown.summary}\nRun by a ${question.origin}, not by the agent.`;
    const request: ApprovalRequest = {
        callId: question.callId,
        tool,
        header: describeCall(described),
        classification: { ...classification },
        preview: shown,
        input: structuredClone(input),
        kind,
        allowSession,
        origin: question.origin,
    };
    return { preview, request };
}

export async function ask(
    question: Question,
    askApproval: NonNullable<RuntimeOptions["askApproval"]>,
    inTurn: <T>(job: () => Promise<T>) => Promise<T>,
): Promise<Asked> {
    const prepared = await prepareQuestion(question);
    if ("invalid" in prepared) return prepared;
    const { preview, request } = prepared;
    const { signal } = question;
    const { kind, allowSession } = request;

    const started = Date.now();
    let decision: ApprovalDecision = "dismissed";
    if (!signal.aborted) {
        try {
            // The job ends when the call is cancelled, even if the asker never settles: the next question waits on it.
            const job = async () =>
                signal.aborted ? "dismissed" : untilAborted((async () => askApproval(request, signal))(), signal);
            decision = decisionOf(await untilAborted(inTurn(job), signal));
        } catch (error) {
            if (!signal.aborted) throw error;
        }
    }
    if (signal.aborted) decision = "dismissed";
    // "For this session" where that cannot be offered is a yes to this call only.
    if (decision === "allow-session" && !allowSession) decision = "allow";
    const remember = decision === "allow-session" ? rememberKey(question) : undefined;
    return {
        preview,
        kind,
        decision,
        waitedMs: Date.now() - started,
        ...(remember === undefined ? {} : { remember }),
    };
}
