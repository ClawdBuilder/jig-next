// A person's test of one saved connection, asked for in the workbench. The test is judged exactly like a read tool call
// in the connection's environment, with the origin "person" and no screen, so a rule that would ask refuses it. Then it
// runs with a time limit, what it says is cleaned like any result, and one record line says it happened. It never
// rejects: whatever goes wrong is an answer the person can read.
import { randomUUID } from "node:crypto";
import type {
    CallClass,
    ConnectorModule,
    ConnectorProbe,
    ConnectorProbeResult,
    ConnectorProbeTarget,
    ToolDeclaration,
} from "@clawdbuilder/jig-protocol";
import { record } from "./call-record.ts";
import type { CallDraft } from "./call-record.ts";
import { errorMessage } from "./errors.ts";
import type { Host } from "./execute.ts";
import { judge } from "./judge.ts";
import type { ConnectorProbeOutcome } from "./runtime-types.ts";
import { isObject, untilAborted } from "./text.ts";

/** How long a test may take before it is given up. */
export const PROBE_TIMEOUT_MS = 20_000;
/** The longest summary or detail that is kept. */
const MAX_CHARS = 500;
/** The action a test is judged and recorded as. */
const ACTION = "probe";

const seconds = (ms: number): string => {
    const n = Math.max(1, Math.round(ms / 1000));
    return `${n} second${n === 1 ? "" : "s"}`;
};

/** Only the two names a test may be asked about, and only as short plain strings. */
function targetOf(raw: unknown): ConnectorProbeTarget {
    if (!isObject(raw)) return {};
    const text = (value: unknown) =>
        typeof value === "string" && value !== "" && value.length <= 200 ? value : undefined;
    const environment = text(raw.environment);
    const cluster = text(raw.cluster);
    return {
        ...(environment === undefined ? {} : { environment }),
        ...(cluster === undefined ? {} : { cluster }),
    };
}

/** What the person is told when there is nothing to judge or run. */
const plain = (summary: string, started: number): ConnectorProbeOutcome => ({
    ok: false,
    summary,
    ms: Date.now() - started,
});

export interface ProbeHost extends Host {
    /** The connectors that registered whole, which may bring a probe. */
    registered: readonly ConnectorModule[];
    timeoutMs: number;
}

/** A synthetic declaration: the test is a read of `environment`, whatever the connector's own tool would class a call as. */
function declarationOf(probe: ConnectorProbe, plugin: string, environment: string): ToolDeclaration {
    const classify = (): CallClass => ({ action: ACTION, environment, effect: "read" });
    return { tool: probe.tool, plugin, classify };
}

export async function probeConnection(
    host: ProbeHost,
    connector: unknown,
    rawTarget: unknown,
): Promise<ConnectorProbeOutcome> {
    const started = Date.now();
    try {
        const target = targetOf(rawTarget);
        const module = host.registered.find((one) => one.name === connector && one.probe !== undefined);
        const probe = module?.probe;
        if (module === undefined || probe === undefined) return plain("This connection cannot be tested.", started);
        return await probeOne(host, module, probe, target, started);
    } catch {
        // Nothing above throws for what a connector or a rule does; this is for a fault of Jig's own.
        return plain("The test could not run.", started);
    }
}

async function probeOne(
    host: ProbeHost,
    module: ConnectorModule,
    probe: ConnectorProbe,
    target: ConnectorProbeTarget,
    started: number,
): Promise<ConnectorProbeOutcome> {
    const { state } = host;
    // What a connector says about a name it cannot find may quote the name, so even this is cleaned.
    const said = (text: string, environment?: string): string => clean(host, text, environment);

    let environment: string;
    try {
        const named: unknown = probe.environment(target, host.api);
        if (typeof named !== "string" || named === "") throw new TypeError("the connection names no environment");
        environment = named;
    } catch (error) {
        return { ok: false, summary: said(errorMessage(error)), ms: Date.now() - started };
    }

    const callId = `probe-${randomUUID()}`;
    const draft: CallDraft = {
        tool: probe.tool,
        toolCallId: callId,
        action: ACTION,
        plugin: module.name,
        environment,
        environmentKind: state.config().environments.kindOf(environment),
        effect: "read",
        decision: "deny",
        origin: "person",
        ...(state.agentName === undefined ? {} : { agent: state.agentName }),
    };
    const operation = { kind: "tool.call", rawTool: probe.tool, input: {}, cwd: state.cwd } as const;
    const declarations = new Map(state.declarations).set(probe.tool, declarationOf(probe, module.name, environment));

    // There is no screen: a call that would ask is refused, as it is for any caller that cannot ask.
    const judged = await judge(state, operation, state.cwd, callId, false, "person", declarations);
    draft.decision = judged.decision;
    draft.decisionSource = judged.source;
    if (judged.decision !== "allow") {
        const reason = judged.reason ?? "denied";
        const line = judged.gate?.decision === "deny" ? `held by gate ${judged.gate.gate}` : reason;
        record(state, draft, { outcome: "blocked", errorKind: judged.refusal ?? "denied", error: line });
        const summary = said(`Jig's rules do not allow this test: ${reason}`, environment);
        return { ok: false, summary, environment, ms: Date.now() - started };
    }

    const ran = Date.now();
    // A timer of our own, not AbortSignal.timeout: that one does not keep the process alive, so a probe that ignores its
    // signal and holds nothing open would let the program end with no answer instead of "No answer within …".
    const controller = new AbortController();
    const timer = setTimeout(
        () => controller.abort(new DOMException("The test took too long.", "TimeoutError")),
        host.timeoutMs,
    );
    const { signal } = controller;
    let result: ConnectorProbeResult;
    let timedOut = false;
    try {
        const answer: unknown = await untilAborted(probe.run(target, host.api, signal), signal);
        if (!isObject(answer) || typeof answer.ok !== "boolean" || typeof answer.summary !== "string") {
            throw new TypeError("the test gave no answer that can be shown");
        }
        result = {
            ok: answer.ok,
            summary: answer.summary,
            ...(typeof answer.detail === "string" && answer.detail !== "" ? { detail: answer.detail } : {}),
        };
    } catch (error) {
        timedOut = signal.aborted;
        result = {
            ok: false,
            summary: timedOut
                ? `No answer within ${seconds(host.timeoutMs)}. Check that the connection is reachable, then retry.`
                : errorMessage(error),
        };
    } finally {
        clearTimeout(timer);
    }
    draft.durationMs = Date.now() - ran;

    const summary = said(result.summary, environment);
    const detail = result.detail === undefined ? undefined : said(result.detail, environment);
    if (result.ok) {
        record(state, draft, { outcome: "ok" });
    } else {
        record(state, draft, { outcome: "error", errorKind: "tool", error: summary });
    }
    return {
        ok: result.ok,
        summary,
        ...(detail === undefined || detail === "" ? {} : { detail }),
        environment,
        ms: Date.now() - started,
    };
}

/** Redacted, masked where the environment masks, and cut. A text that cannot be cleaned is not shown. */
function clean(host: ProbeHost, text: string, environment?: string): string {
    const { state } = host;
    try {
        let cleaned = state.redactor.text(String(text));
        if (environment === undefined || state.config().environments.masks(environment)) {
            cleaned = state.masker.text(cleaned);
        }
        return cleaned.length > MAX_CHARS ? `${cleaned.slice(0, MAX_CHARS - 1)}…` : cleaned;
    } catch {
        return "The result could not be cleaned, so it is not shown.";
    }
}
