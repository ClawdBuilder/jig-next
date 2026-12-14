// What each model message of OpenCode cost, as turn records. OpenCode's v2 event stream says it: a step starts with the model
// and ends with the tokens and the cost OpenCode worked out from its own prices. Nothing here may disturb a session: a stream
// that fails, an event of a shape nobody expected and a record that cannot be written are each passed over.
import { costFor, priceTable, stateDir, turnRecord, usagePricesOf, writeRecord } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig, PriceTable } from "@clawdbuilder/jig-policy";
import type { OpenCodeEvent, OpenCodePluginContext } from "./opencode-types.ts";

export const USAGE_AGENT = "opencode";
/** How many steps are remembered between their start and their end, and how many ended ones, to count each once. */
const MAX_REMEMBERED = 512;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

/** Remembers at most `MAX_REMEMBERED` keys, forgetting the oldest. */
function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
    if (map.size >= MAX_REMEMBERED && !map.has(key)) map.delete(map.keys().next().value as K);
    map.set(key, value);
}

export interface UsageSettings {
    env: NodeJS.ProcessEnv;
    now: () => Date;
    /** The prices `jig.json` adds. Read when a turn needs one, so a change of the file counts at once. */
    config: () => LoadedPolicyConfig;
}

/** The fields of an event: where the v2 stream puts them, else where the first versions did. */
function fieldsOf(event: OpenCodeEvent): Record<string, unknown> {
    if (isRecord(event.data)) return event.data;
    return isRecord(event.properties) ? event.properties : {};
}

/**
 * Starts counting. It reads the event stream in the background until the returned function is called, and writes one turn
 * line for each model step that ended, and for each title, compaction or generation OpenCode paid for outside a step.
 */
export function recordUsage(ctx: OpenCodePluginContext, settings: UsageSettings): () => void {
    const events = ctx.event;
    if (typeof events?.subscribe !== "function") return () => undefined;
    const stop = new AbortController();
    const models = new Map<string, string>();
    const counted = new Map<string, true>();

    /** The prices to use when OpenCode gave none: the defaults and what `jig.json` adds. Not read at all when it did. */
    function tableFor(agentCost: number | undefined): PriceTable {
        if (agentCost !== undefined && agentCost > 0) return priceTable();
        try {
            return priceTable(usagePricesOf(settings.config()).overrides);
        } catch {
            return priceTable();
        }
    }

    function write(
        session: string,
        model: string,
        fields: Record<string, unknown>,
        messageId: string | undefined,
    ): void {
        const tokens = isRecord(fields.tokens) ? fields.tokens : {};
        const cache = isRecord(tokens.cache) ? tokens.cache : {};
        const counts = {
            input: count(tokens.input),
            // Reasoning tokens are billed as output.
            output: count(tokens.output) + count(tokens.reasoning),
            cacheRead: count(cache.read),
            cacheWrite: count(cache.write),
        };
        const agentCost =
            typeof fields.cost === "number" && Number.isFinite(fields.cost) ? Math.max(fields.cost, 0) : undefined;
        if (
            counts.input + counts.output + counts.cacheRead + counts.cacheWrite === 0 &&
            !(agentCost !== undefined && agentCost > 0)
        ) {
            return;
        }
        const { cost, costFrom, priced } = costFor(tableFor(agentCost), model, counts, agentCost);
        const at = settings.now();
        const line = turnRecord(
            {
                session,
                agent: USAGE_AGENT,
                model,
                ...counts,
                cost,
                costFrom,
                ...(priced === false ? { priced } : {}),
                ...(messageId === undefined ? {} : { messageId }),
            },
            at,
            settings.env,
        );
        writeRecord(line, at, settings.env, stateDir(settings.env));
    }

    function handle(event: OpenCodeEvent): void {
        const fields = fieldsOf(event);
        const session = text(fields.sessionID);
        if (session === undefined) return;
        const step = text(fields.assistantMessageID);
        if (event.type === "session.step.started") {
            const model = isRecord(fields.model) ? text(fields.model.id) : undefined;
            if (step !== undefined && model !== undefined) remember(models, step, model);
        } else if (event.type === "session.step.ended" || event.type === "session.step.failed") {
            // A step that failed may still have been billed for what it used.
            if (step === undefined || counted.has(step)) return;
            remember(counted, step, true);
            write(session, models.get(step) ?? "unknown", fields, step);
            models.delete(step);
        } else if (event.type === "session.usage.recorded") {
            write(session, "unknown", fields, undefined);
        }
    }

    void (async () => {
        try {
            for await (const event of events.subscribe({ signal: stop.signal })) {
                try {
                    handle(event);
                } catch {
                    // One event that cannot be counted does not end the stream.
                }
            }
        } catch {
            // The stream ended or failed: OpenCode is going away, or does not offer it.
        }
    })();
    return () => stop.abort();
}
