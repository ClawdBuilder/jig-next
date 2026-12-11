// The `logs` tool: search one environment's logs, or list the ones there are. It only reads.
//
// The tool says where each call acts: the Jig environment of the environment searched, and a read. Jig decides what
// that means. A production search is allowed and its result is masked by Jig, so this connector does not mask anything
// itself (`masksOwnResults` stays unset). Listing the sources reads only the settings, so it is a local read.
import type { CallClass, CallContext, EngineTool, JigApi, ToolResult } from "@clawdbuilder/jig-protocol";
import { backendOf } from "./backends/index.ts";
import { requireSettings, targetFor } from "./config.ts";
import { transportFacts } from "./failure.ts";
import { actionOf, checkParams, resolveQuery, resolveView } from "./params.ts";
import { sender } from "./request.ts";
import { LOGS_DESCRIPTION, logsInput } from "./schema.ts";
import { runSearch } from "./search.ts";
import type { LogsSettings } from "./settings.ts";
import { listSources } from "./sources.ts";
import { summarize } from "./summary.ts";

type Input = Readonly<Record<string, unknown>>;

async function search(input: Input, settings: LogsSettings, call: CallContext): Promise<ToolResult> {
    const target = targetFor(settings, input.environment);
    // A relative window ends now.
    const query = resolveQuery(input, input.environment as string, target, Date.now(), settings.maxWindowMs);
    const view = resolveView(input);
    const { jig, signal } = call;
    const send = sender(settings.backend, backendOf(target).wire(target, settings.backend), {
        jig,
        signal,
        timeoutMs: settings.timeoutMs,
    });
    const progress = (text: string) => call.progress?.(text);
    let outcome: Awaited<ReturnType<typeof runSearch>>;
    try {
        outcome = await runSearch(query, { send, signal, progress });
    } catch (error) {
        // A thrown error gives no result to carry facts, so they go to the call's record here.
        const facts = transportFacts(error);
        if (Object.keys(facts).length > 0) jig.addFacts(call.callId, facts);
        throw error;
    }
    const summary = summarize(query, outcome, view);
    return {
        text: summary.text,
        data: summary.details,
        // A search that covered nothing did not do what the call asked, so it is an error for the agent, as a thrown
        // one is; its text still says what was missing and what to do.
        ...(outcome.status === "failed" ? { isError: true } : {}),
        facts: {
            ...outcome.transport,
            status: outcome.status,
            hits: outcome.total.value,
            atLeast: outcome.total.relation === "gte",
            fetched: outcome.hits.length,
            requests: outcome.requests,
        },
    };
}

/** `registered` gives the Jig API the connector was registered with: `classify` gets no API of its own. */
export function createLogsTool(registered: () => JigApi): EngineTool {
    return {
        tool: "logs",
        plugin: "logs",
        label: "Logs",
        description: LOGS_DESCRIPTION,
        promptSnippet: "Search logs by phrase or query in a time window",
        input: logsInput(),
        classify(input: Input): CallClass {
            const action = actionOf(input);
            if (action === "sources") return { action, environment: "local", effect: "read" };
            // An environment nobody configured is invalid input: the TypeError names the ones that exist.
            const target = targetFor(requireSettings(registered()), input.environment);
            // So is a query that could reach beyond the selector, and Jig blocks it here without asking.
            if (typeof input.query === "string") backendOf(target).checkQuery?.(input.query);
            return { action, environment: target.jigEnvironment, effect: "read" };
        },
        async execute(input, call) {
            const action = actionOf(input);
            checkParams(input, action);
            const settings = requireSettings(call.jig);
            return action === "sources" ? listSources(settings, call.jig) : search(input, settings, call);
        },
    };
}
