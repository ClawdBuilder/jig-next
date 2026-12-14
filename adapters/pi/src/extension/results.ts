// What comes back from tools that are not Jig's own, before the model reads it, and what each model turn cost.
//
// Pi forwards a tool's raw output when a `tool_result` handler throws, so the whole handler is one `try`: a result that
// cannot be checked is withheld whole, images and structured content included.
import { costFor, createRedactor, priceTable, turnRecord, usagePricesOf, writeRecord } from "@clawdbuilder/jig-policy";
import type { HookDeps } from "./judge.ts";
import type { PiContent, PiToolResultEvent, PiToolResultEventResult, PiTurnEndEvent } from "./pi-types.ts";
import { ownsTool, toolIndex } from "./session.ts";

export const WITHHELD = "[Jig withheld this output: it could not be checked for secrets]";
export const IMAGE_LEFT_OUT = "[Jig left out an image: results in this environment are masked]";

const WITHHOLD: PiToolResultEventResult = {
    content: [{ type: "text", text: WITHHELD }],
    details: undefined,
    structuredContent: undefined,
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Throws for what JSON cannot hold, which the handler then withholds. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Cleaner {
    text(input: string): string;
    value<T>(input: T): T;
    masked: boolean;
}

function cleanContentBlocks(
    blocks: readonly PiContent[],
    cleaner: Cleaner,
): { content: PiContent[]; changed: boolean } {
    let changed = false;
    const content: PiContent[] = [];
    for (const block of blocks) {
        if (block?.type === "text" && typeof block.text === "string") {
            const cleaned = cleaner.text(block.text);
            if (cleaned !== block.text) changed = true;
            content.push({ ...block, text: cleaned });
        } else if (block?.type === "image" && !cleaner.masked) {
            // The bytes of an image are left alone: changing them would only break them.
            content.push(block);
        } else if (block?.type === "image") {
            changed = true;
            content.push({ type: "text", text: IMAGE_LEFT_OUT });
        } else {
            const cleaned = cleaner.value(block);
            if (!same(cleaned, block)) changed = true;
            content.push(cleaned);
        }
    }
    return { content, changed };
}

export function createToolResultHandler(deps: HookDeps) {
    return async (event: PiToolResultEvent): Promise<PiToolResultEventResult | undefined> => {
        try {
            const session = deps.current();
            if (session !== undefined) {
                // Jig's own tools come back cleaned by the runtime. `codemode` is not skipped: its script's output
                // holds what the tools it called returned.
                const info = toolIndex(deps.pi).get(event.toolName);
                if (ownsTool(session, deps.settings, info, event.toolName)) return undefined;
            }
            // Without a session the known shapes of secrets still come out.
            const redactor = session?.runtime.redactor ?? createRedactor();
            const masker = session?.takeMasked(event.toolCallId) === true ? session.runtime.masker : undefined;
            const cleaner: Cleaner = {
                masked: masker !== undefined,
                text: (input) => {
                    const redacted = redactor.text(input);
                    return masker === undefined ? redacted : masker.text(redacted);
                },
                value: <T>(input: T): T => {
                    const redacted = redactor.value(input);
                    return masker === undefined ? redacted : masker.value(redacted);
                },
            };

            const { content, changed: contentChanged } = cleanContentBlocks(event.content ?? [], cleaner);
            const out: PiToolResultEventResult = {};
            if (event.details !== undefined) {
                const details = cleaner.value(event.details);
                if (!same(details, event.details)) out.details = details;
            }
            if (event.structuredContent !== undefined) {
                const structured = cleaner.value(event.structuredContent);
                // New content without structured content drops it, so it goes along whenever the content does.
                if (contentChanged || !same(structured, event.structuredContent)) out.structuredContent = structured;
            }
            if (contentChanged) out.content = content;
            return Object.keys(out).length === 0 ? undefined : out;
        } catch {
            return WITHHOLD;
        }
    };
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** A turn line for each assistant message: its model, tokens and cost. Nothing about it can fail a turn. */
export function createTurnEndHandler(deps: HookDeps) {
    return (event: PiTurnEndEvent): undefined => {
        try {
            const session = deps.current();
            if (session === undefined) return undefined;
            session.checkConfig();
            const { message } = event;
            if (!isRecord(message) || message.role !== "assistant" || !isRecord(message.usage)) return undefined;
            const { usage } = message;
            const { env, now } = deps.settings;
            const at = now();
            const model = typeof message.model === "string" && message.model !== "" ? message.model : "unknown";
            const tokens = {
                input: count(usage.input),
                output: count(usage.output),
                cacheRead: count(usage.cacheRead),
                cacheWrite: count(usage.cacheWrite),
            };
            // Pi works out the cost of a turn itself. Where it gives none (a model it has no prices for), Jig's table does.
            const agentCost =
                isRecord(usage.cost) && typeof usage.cost.total === "number" ? count(usage.cost.total) : undefined;
            const { cost, costFrom, priced } = costFor(
                priceTable(usagePricesOf(session.runtime.config).overrides),
                model,
                tokens,
                agentCost,
            );
            const line = turnRecord(
                {
                    session: session.runtime.sessionId,
                    agent: "pi",
                    model,
                    ...tokens,
                    cost,
                    costFrom,
                    ...(priced === false ? { priced } : {}),
                },
                at,
                env,
            );
            writeRecord(line, at, env, session.runtime.stateDir);
        } catch {
            // A turn that cannot be recorded goes on.
        }
        return undefined;
    };
}
