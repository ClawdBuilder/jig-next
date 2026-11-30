// From the checked `logs` section to the settings a search runs with, and the two lookups a call makes. The settings
// are read from the runtime on every call and never kept.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { NotConfiguredError } from "@clawdbuilder/jig-runtime";
import { backends } from "./backends/index.ts";
import { notSetUpMessage } from "./messages.ts";
import type { Auth, Backend, BackendType, LogsSettings, Target } from "./settings.ts";
import { MAX_RANGE_MS, windowSpan } from "./time.ts";
import { checkTimeoutSeconds, validateLogsSection } from "./validate.ts";
import { isObject, refuse, shown } from "./values.ts";

function authFrom(raw: Record<string, unknown>): Auth {
    if (raw.apiKey !== undefined) return { kind: "apiKey", apiKey: raw.apiKey as string };
    if (raw.token !== undefined) return { kind: "bearer", token: raw.token as string };
    if (raw.signIn !== undefined) return { kind: "signIn", service: raw.signIn as string };
    return { kind: "basic", username: raw.username as string, password: raw.password as string };
}

function backendFrom(raw: Record<string, unknown>): Backend {
    // The request's path is added to the address, so it is kept as the parser reads it, without a trailing slash.
    const parsed = new URL(raw.url as string);
    const url = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
    const tenant = raw.tenant === undefined ? {} : { tenant: raw.tenant as string };
    const proxy = raw.consoleProxy === undefined ? {} : { consoleProxy: raw.consoleProxy as string };
    if (raw.transport !== undefined)
        return { kind: "transport", url, transport: raw.transport as string, ...tenant, ...proxy };
    return { kind: "direct", url, auth: authFrom(raw.auth as Record<string, unknown>), ...tenant, ...proxy };
}

/** The settings with every default filled in, or undefined when the section is absent or not valid. Pure. */
export function parseLogsConfig(raw: unknown): LogsSettings | undefined {
    if (!isObject(raw) || validateLogsSection(raw).length > 0) return undefined;
    const type = ((raw.backend as Record<string, unknown>).type ?? "elasticsearch") as BackendType;
    const backend = backends[type];
    const environments = new Map<string, Target>();
    for (const [name, environment] of Object.entries(raw.environments as Record<string, Record<string, unknown>>)) {
        environments.set(name, backend.environment(name, environment));
    }
    return {
        type: backend.type,
        backend: backendFrom(raw.backend as Record<string, unknown>),
        environments,
        maxWindowMs: raw.maxWindow === undefined ? MAX_RANGE_MS : (windowSpan(raw.maxWindow as string) as number),
        timeoutMs: checkTimeoutSeconds(raw.timeoutSeconds, []) * 1000,
    };
}

/** The settings as the runtime has them now, or a refusal that says the tool is not configured. */
export function requireSettings(jig: JigApi): LogsSettings {
    const settings = parseLogsConfig(jig.config.section("logs"));
    if (settings === undefined) throw new NotConfiguredError(notSetUpMessage(jig.config.problems("logs")[0]));
    return settings;
}

/**
 * The environment a call names. An environment nobody configured is invalid input, and the message lists the ones
 * that exist so that the call can be corrected at once.
 */
export function targetFor(settings: LogsSettings, name: unknown): Target {
    const known = [...settings.environments.keys()].join(", ");
    if (typeof name !== "string" || name === "") return refuse(`logs needs environment: one of ${known}`);
    const target = settings.environments.get(name);
    if (target === undefined) return refuse(`logs: unknown environment ${shown(name)}; use one of ${known}`);
    return target;
}
