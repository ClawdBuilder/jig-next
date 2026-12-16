// One watch, checked and polled once, for the program that outlives the session (the daemon's `jig-gateway --watch`). Each
// time, whatever was saved is read again as if a stranger wrote it: the kind checks the spec, names the environment, and Jig's
// rules judge the poll as a read there, as the agent's and with no screen, so a rule that would ask refuses it. Then it runs
// with a time limit, and what it says is cleaned. Nothing here rejects: whatever goes wrong is an answer.
//
// A poll is recorded when the watch ends, and a check or a poll when the rules refuse it. One line for every poll would bury
// the rest of the records.
import { canonicalTicketKey, isRunId, WATCH_LIMITS } from "@clawdbuilder/jig-protocol";
import type {
    CallClass,
    PollOutcome,
    WatchCheckReply,
    WatchCheckRequest,
    WatchFailure,
    WatchFailureCode,
    WatchLabels,
    WatchPollReply,
    WatchPollRequest,
    WatchResult,
} from "@clawdbuilder/jig-protocol";
import { randomUUID } from "node:crypto";
import { cleanedFacts, record } from "./call-record.ts";
import type { CallDraft } from "./call-record.ts";
import { errorMessage } from "./errors.ts";
import type { Host } from "./execute.ts";
import { judge } from "./judge.ts";
import { isObject, printable, stringOf, untilAborted } from "./text.ts";
import { cleanerFor } from "./watch-clean.ts";
import type { Cleaner } from "./watch-clean.ts";
import { plainJson } from "./watches.ts";
import type { AnyWatchKind } from "./watches.ts";

/** How long one poll may take: long enough to read the log of a failed job. */
export const WATCH_POLL_TIMEOUT_MS = 60_000;
export const MIN_NEXT_POLL_MS = 5_000;
export const MAX_NEXT_POLL_MS = 60 * 60_000;

/** What a poll is judged and recorded as. A kind cannot say otherwise. */
const ACTION = "watch";
const EFFECT = "read";
const SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const OUTCOMES: ReadonlySet<unknown> = new Set<WatchResult["outcome"]>([
    "passed",
    "failed",
    "timed-out",
    "stopped",
    "error",
]);

const PAUSES: ReadonlySet<WatchFailureCode> = new Set(["unknown-kind", "invalid", "denied", "locked"]);

export interface WatchHost extends Host {
    timeoutMs: number;
}

const failure = (code: WatchFailureCode, message: string, environment?: string): WatchFailure => ({
    ok: false,
    code,
    message,
    pause: PAUSES.has(code),
    ...(environment === undefined ? {} : { environment }),
});

/** Whose the watch is, from what was saved: a label that has not its shape is left out. */
function ownerOf(labels: unknown): WatchLabels {
    if (!isObject(labels)) return {};
    const ticket = canonicalTicketKey(labels.ticket);
    const { sessionId, runId } = labels;
    return {
        ...(typeof sessionId === "string" && SESSION.test(sessionId) ? { sessionId } : {}),
        ...(ticket === undefined ? {} : { ticket }),
        ...(isRunId(runId) ? { runId } : {}),
    };
}

/** A watch the rules allow to be polled now. */
interface Ready {
    kind: AnyWatchKind;
    /** What the kind made of the spec, and the same as it can be saved. */
    spec: unknown;
    saved: unknown;
    environment: string;
    title: string;
    cleaner: Cleaner;
    draft: CallDraft;
}

/** Checks the spec and judges the read. */
async function prepare(host: WatchHost, request: WatchCheckRequest): Promise<Ready | WatchFailure> {
    const { state, api } = host;
    const unplaced = cleanerFor(state, undefined);
    const name = stringOf(request.kind);
    const kind = state.watchKinds.get(name);
    if (kind === undefined) {
        return failure(
            "unknown-kind",
            unplaced.line(`no connector that loaded brings the watch kind "${printable(name)}"`),
        );
    }

    let spec: unknown;
    let saved: unknown;
    let environment: string;
    let title: string;
    try {
        const raw = plainJson(request.spec, WATCH_LIMITS.specBytes);
        if ("problem" in raw) throw new TypeError(`what to watch cannot be kept: ${raw.problem}`);
        spec = kind.parseSpec(raw.value, api);
        const kept = plainJson(spec, WATCH_LIMITS.specBytes);
        if ("problem" in kept) throw new TypeError(`what to watch cannot be kept: ${kept.problem}`);
        saved = kept.value;
        const named: unknown = kind.environment(spec, api);
        if (typeof named !== "string" || named === "") throw new TypeError("the watch names no environment");
        environment = named;
        title = String(kind.describe(spec));
    } catch (error) {
        return failure("invalid", unplaced.error(errorMessage(error)));
    }

    const cleaner = cleanerFor(state, environment);
    const toolCallId = `watch-${randomUUID()}`;
    const draft: CallDraft = {
        tool: kind.tool,
        toolCallId,
        action: ACTION,
        plugin: kind.plugin,
        environment,
        environmentKind: state.config().environments.kindOf(environment),
        effect: EFFECT,
        decision: "deny",
        origin: "agent",
        owner: ownerOf(request.labels),
        ...(state.agentName === undefined ? {} : { agent: state.agentName }),
    };
    const operation = { kind: "tool.call", rawTool: kind.tool, input: {}, cwd: state.cwd } as const;
    // A synthetic declaration: a poll is a read of that environment, whatever the tool would class a call as.
    const classify = (): CallClass => ({ action: ACTION, environment, effect: EFFECT });
    const declaration = { tool: kind.tool, plugin: kind.plugin, classify };
    const declarations = new Map(state.declarations).set(kind.tool, declaration);
    const judged = await judge(state, operation, state.cwd, toolCallId, false, "agent", declarations);
    draft.decision = judged.decision;
    draft.decisionSource = judged.source;
    if (judged.decision !== "allow") {
        const reason = judged.reason ?? "denied";
        const line = judged.gate?.decision === "deny" ? `held by gate ${judged.gate.gate}` : reason;
        record(state, draft, { outcome: "blocked", errorKind: judged.refusal ?? "denied", error: line });
        return failure("denied", cleaner.error(`Jig's rules do not allow this watch: ${reason}`), environment);
    }
    return { kind, spec, saved, environment, title: cleaner.title(title), cleaner, draft };
}

const isFailure = (ready: Ready | WatchFailure): ready is WatchFailure => "ok" in ready;

export async function checkWatch(host: WatchHost, request: WatchCheckRequest): Promise<WatchCheckReply> {
    try {
        const ready = await prepare(host, request);
        if (isFailure(ready)) return ready;
        const { kind, saved, environment, title } = ready;
        return {
            ok: true,
            kind: kind.kind,
            plugin: kind.plugin,
            tool: kind.tool,
            environment,
            title,
            spec: saved,
            intervalMs: Math.min(Math.max(kind.intervalMs, MIN_NEXT_POLL_MS), MAX_NEXT_POLL_MS),
        };
    } catch {
        // Nothing above throws for what a kind or a rule does; this is for a fault of Jig's own, and it allows nothing.
        return failure("denied", "Jig could not decide whether this watch may run");
    }
}

/** The state of the last poll as the kind takes it. One that cannot be used counts as none. */
function stateOf(kind: AnyWatchKind, raw: unknown): unknown {
    if (raw === undefined) return undefined;
    const kept = plainJson(raw, WATCH_LIMITS.stateBytes);
    if ("problem" in kept) return undefined;
    if (kind.parseState === undefined) return kept.value;
    try {
        return kind.parseState(kept.value);
    } catch {
        return undefined;
    }
}

/** Whether the poll failed because a secret store is locked. The store's error may be the cause of what was thrown. */
function isLocked(error: unknown): boolean {
    let at = error;
    for (let depth = 0; depth < 5 && at instanceof Error; depth++) {
        if (at.name === "SecretError" && (at as { code?: unknown }).code === "locked") return true;
        at = at.cause;
    }
    return false;
}

/** What a poll gave, checked: a kind that answers with something else has failed. */
function outcomeOf(raw: unknown): { outcome: PollOutcome<unknown>; state: unknown } {
    if (!isObject(raw)) throw new TypeError("the poll gave no answer that can be used");
    const kept = plainJson(raw.state, WATCH_LIMITS.stateBytes);
    if ("problem" in kept) {
        const large = kept.problem.startsWith("it is larger");
        throw new TypeError(
            large ? "its saved state is too large" : "its state is not plain JSON, so it cannot be saved",
        );
    }
    const fits = (part: unknown) => part === undefined || (isObject(part) && typeof part.summary === "string");
    if (!fits(raw.update) || !fits(raw.done)) throw new TypeError("the poll gave a result with no summary");
    if (isObject(raw.done) && !OUTCOMES.has(raw.done.outcome))
        throw new TypeError("the poll gave no outcome Jig knows");
    return { outcome: raw as unknown as PollOutcome<unknown>, state: kept.value };
}

async function pollOne(
    host: WatchHost,
    ready: Ready,
    raw: unknown,
    caller: AbortSignal | undefined,
): Promise<WatchPollReply> {
    const { state } = host;
    const { kind, spec, environment, title, cleaner, draft } = ready;
    const ran = Date.now();
    // A timer of our own, not AbortSignal.timeout: that one does not keep the process alive (see probe.ts). The signal is this
    // poll's own too, so a secret is read again for each poll.
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new DOMException("The poll took too long.", "TimeoutError"));
    }, host.timeoutMs);
    const signal = caller === undefined ? controller.signal : AbortSignal.any([controller.signal, caller]);
    let polled: ReturnType<typeof outcomeOf>;
    try {
        signal.throwIfAborted();
        const work = Promise.resolve().then(() => kind.poll(spec, stateOf(kind, raw), signal));
        polled = outcomeOf(await untilAborted(work, signal));
    } catch (error) {
        if (timedOut) {
            const seconds = Math.max(1, Math.round(host.timeoutMs / 1000));
            return failure("timeout", `no answer within ${seconds} second${seconds === 1 ? "" : "s"}`, environment);
        }
        if (caller?.aborted === true) return failure("cancelled", "the poll was cancelled", environment);
        return failure(isLocked(error) ? "locked" : "failed", cleaner.error(errorMessage(error)), environment);
    } finally {
        clearTimeout(timer);
    }

    const { done: ended, update, nextPollMs } = polled.outcome;
    const done = ended === undefined ? undefined : cleaner.result({ ...ended }, ended.outcome);
    if (done !== undefined) {
        draft.durationMs = Date.now() - ran;
        record(state, draft, { outcome: "ok" }, cleanedFacts(state, { ...done.facts, result: done.outcome }));
    }
    return {
        ok: true,
        environment,
        title,
        state: polled.state,
        ...(update === undefined ? {} : { update: cleaner.update({ ...update }) }),
        ...(done === undefined ? {} : { done }),
        ...(typeof nextPollMs === "number" && Number.isFinite(nextPollMs)
            ? { nextPollMs: Math.min(Math.max(Math.round(nextPollMs), MIN_NEXT_POLL_MS), MAX_NEXT_POLL_MS) }
            : {}),
    };
}

export async function pollWatch(
    host: WatchHost,
    request: WatchPollRequest,
    signal: AbortSignal | undefined,
): Promise<WatchPollReply> {
    try {
        const ready = await prepare(host, request);
        return isFailure(ready) ? ready : await pollOne(host, ready, request.state, signal);
    } catch {
        return failure("denied", "Jig could not decide whether this watch may run");
    }
}
