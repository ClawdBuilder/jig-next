// The `sources` action: what can be searched, from the settings alone. Nothing is sent anywhere. It is not masked,
// so it says only where each environment's logs are and how Jig treats them: no address, sign-in or filter value.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import type { LogsSettings, Target } from "./settings.ts";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "./time.ts";
import { plural } from "./values.ts";

export interface LogSource {
    /** The name a search gives as `environment`. */
    environment: string;
    /** The Jig environment it is classified in, and that environment's kind. */
    jigEnvironment: string;
    kind: string;
    /** The index pattern, or Loki's stream selector. */
    where: string;
}

export interface SourceList {
    text: string;
    data: { backend: string; sources: LogSource[] };
}

function span(ms: number): string {
    if (ms % DAY_MS === 0) return `${ms / DAY_MS}d`;
    return ms % HOUR_MS === 0 ? `${ms / HOUR_MS}h` : `${ms / MINUTE_MS}m`;
}

function backendName({ type, backend }: LogsSettings): string {
    if (type === "loki") return "Loki (query is a LogQL pipeline that starts with |)";
    const proxy = backend.consoleProxy === undefined ? "" : " through a Dashboards console proxy";
    return `Elasticsearch or OpenSearch${proxy} (query is Lucene)`;
}

const whereOf = (target: Target): string => (target.type === "loki" ? target.selector : target.index);

export function listSources(settings: LogsSettings, jig: JigApi): SourceList {
    const sources = [...settings.environments].map(
        ([environment, target]): LogSource => ({
            environment,
            jigEnvironment: target.jigEnvironment,
            kind: jig.environments.kindOf(target.jigEnvironment),
            where: whereOf(target),
        }),
    );
    const backend = backendName(settings);
    const label = settings.type === "loki" ? "streams" : "index";
    const lines = sources.map((source) => {
        const masked = source.kind === "production" ? ", results are masked" : "";
        const judged = `Jig environment ${source.jigEnvironment} (${source.kind}${masked})`;
        return `- ${source.environment}: ${judged}, ${label} ${source.where}`;
    });
    const head = `${plural(sources.length, "log source")}: ${backend}. One search covers at most ${span(settings.maxWindowMs)}.`;
    return { text: [head, ...lines].join("\n"), data: { backend, sources } };
}
