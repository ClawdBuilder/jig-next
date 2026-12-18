// The workbench's "Test connection" for the log store: one search of the last minute in one environment, through the same
// backend code, sender and sign-in as a call of the tool. It asks the store how many lines the window holds and fetches
// none (Elasticsearch asks for a count with no hits; Loki for at most one line). It only reads.
import type { ConnectorProbe, ConnectorProbeResult } from "@clawdbuilder/jig-protocol";
import { errorMessage } from "@clawdbuilder/jig-runtime";
import { backendOf } from "./backends/index.ts";
import { requireSettings } from "./config.ts";
import type { LogsSettings, Target } from "./settings.ts";
import { failureFromError, failureFromStatus, nextStep, RequestError } from "./failure.ts";
import type { Failure } from "./failure.ts";
import type { LogQuery } from "./query.ts";
import { sender } from "./request.ts";
import { MINUTE_MS } from "./time.ts";
import { plural, shown } from "./values.ts";

/** The environment a test names, or the first one configured. A name nobody configured is said with the ones there are. */
function environmentOf(settings: LogsSettings, name: string | undefined): { name: string; target: Target } {
    const known = [...settings.environments.keys()];
    const chosen = name ?? known[0];
    const target = chosen === undefined ? undefined : settings.environments.get(chosen);
    if (chosen === undefined || target === undefined) {
        throw new Error(`There is no log environment called ${shown(name ?? "")}; configured: ${known.join(", ")}.`);
    }
    return { name: chosen, target };
}

/** What a failure of one request says, with the connector's own advice for it as the detail. */
function failed(failure: Failure, backend: ReturnType<typeof backendOf>): ConnectorProbeResult {
    return {
        ok: false,
        summary: `The log store did not give a usable answer (${failure.reason.replaceAll("_", " ")}).`,
        detail: nextStep(failure.reason, backend, "probe"),
    };
}

export function createLogsProbe(): ConnectorProbe {
    return {
        tool: "logs",
        environment(target, jig) {
            const { target: found } = environmentOf(requireSettings(jig), target.environment);
            return found.jigEnvironment;
        },
        async run(target, jig, signal) {
            const settings = requireSettings(jig);
            const { name, target: found } = environmentOf(settings, target.environment);
            const backend = backendOf(found);
            const now = Date.now();
            const range = { from: now - MINUTE_MS, to: now };
            const query: LogQuery = {
                environment: name,
                target: found,
                kind: "phrase",
                text: "",
                size: 0,
                order: "desc",
                range,
            };
            const send = sender(settings.backend, backend.wire(found, settings.backend), {
                jig,
                signal,
                timeoutMs: settings.timeoutMs,
            });
            // The request that asks whether a window holds any data, whatever the phrase: it carries none of the model's text.
            const request = backend.probe(query, range);
            let body: string;
            try {
                const reply = await send(request);
                const failure = failureFromStatus(reply.status, reply.body, backend);
                if (failure !== undefined) return failed(failure, backend);
                body = reply.body;
            } catch (error) {
                // A silent store or a reply too big is about this request; the rest (a sign-in, an address) say so themselves.
                if (error instanceof RequestError) return failed(failureFromError(error), backend);
                return { ok: false, summary: errorMessage(error) };
            }
            const page = backend.parse(body, request);
            if (page === undefined) return failed({ reason: "invalid_response", split: false, fatal: false }, backend);
            const lines = plural(page.total, "line");
            const count = page.relation === "gte" ? `at least ${lines}` : lines;
            return {
                ok: true,
                summary: `Reached the log store. ${count} in the last minute in ${found.jigEnvironment}.`,
            };
        },
    };
}
