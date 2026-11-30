// The checks of a `logs` call that a schema cannot express. Every refusal is a TypeError (see `refuse`) whose one line
// says how to put the call right.
//
// The checks read the call as plain data and do not trust the schema to have run: a call can reach the tool without
// passing through a host's own validation.
import { backendOf } from "./backends/index.ts";
import { MAX_CHARS, MIN_CHARS } from "./line.ts";
import { DEFAULT_SIZE, DEFAULT_WINDOW, MAX_PHRASE_CHARS, MAX_QUERY_CHARS } from "./limits.ts";
import { MAX_SIZE, MAX_TERM_CHARS, MAX_TERMS } from "./limits.ts";
import type { LogQuery, Order } from "./query.ts";
import type { Target } from "./settings.ts";
import type { View } from "./summary.ts";
import { MAX_RANGE_MS, resolveRange } from "./time.ts";
import { CONTROL, printable, refuse, shown } from "./values.ts";

/** What the tool does: list the sources that are configured, or search one of them. */
export const LOGS_ACTIONS = ["search", "sources"] as const;
export type LogsAction = (typeof LOGS_ACTIONS)[number];

/** Only a sanity bound: the hits fetched never exceed MAX_SIZE, and an offset past them is answered in the text. */
const MAX_OFFSET = 1_000_000;

const OPTIONAL = ["window", "from", "to", "size", "order", "match", "exclude", "around", "chars", "offset"] as const;
const KNOWN: ReadonlySet<string> = new Set(["phrase", "query", "environment", ...OPTIONAL]);

/** Ends every error about the shape of a search, so the model can correct it at once. */
const USAGE = `Usage: logs {phrase or query, environment, ${OPTIONAL.map((name) => `${name}?`).join(", ")}}`;
const SOURCES_USAGE = 'Usage: logs {action: "sources"}';

type Input = Readonly<Record<string, unknown>>;

/** The action of a call: `search` when it names none. */
export function actionOf(input: Input): LogsAction {
    const action = input.action ?? "search";
    const known = LOGS_ACTIONS.find((name) => name === action);
    return known ?? refuse(`logs: unknown action ${shown(action)}; use ${LOGS_ACTIONS.join(" or ")}`);
}

/**
 * Checks the shape of a call: no parameter its action lacks, and for a search exactly one of `phrase` and `query`.
 */
export function checkParams(input: Input, action: LogsAction): void {
    for (const [name, value] of Object.entries(input)) {
        if (value === undefined || name === "action") continue;
        if (action === "sources") refuse(`logs sources does not use ${printable(name)}. ${SOURCES_USAGE}`);
        if (!KNOWN.has(name)) refuse(`logs does not use ${printable(name)}. ${USAGE}`);
    }
    if (action === "sources") return;
    const given = [input.phrase, input.query].filter((value) => value !== undefined).length;
    if (given === 0) refuse(`logs needs phrase or query. ${USAGE}`);
    if (given === 2) refuse(`logs takes phrase or query, not both. ${USAGE}`);
}

/** A text that is printable and not only spaces. */
function printableText(value: unknown, name: string, max: number): string {
    if (typeof value !== "string" || value.trim().length === 0 || value.length > max || CONTROL.test(value)) {
        return refuse(`logs: ${name} must be 1-${max} printable characters, not only spaces`);
    }
    return value;
}

function optionalText(input: Input, name: string): string | undefined {
    const value = input[name];
    if (value === undefined) return undefined;
    if (typeof value !== "string") return refuse(`logs: ${name} must be text (got ${shown(value)})`);
    return value;
}

function integer(input: Input, name: string, min: number, max: number): number | undefined {
    const value = input[name];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        return refuse(`logs: ${name} must be an integer from ${min} to ${max} (got ${shown(value)})`);
    }
    return value;
}

/** Up to five plain texts of up to 200 printable characters: what `match` and `exclude` take. */
function checkTerms(input: Input, name: "match" | "exclude"): string[] | undefined {
    const value = input[name];
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_TERMS) {
        return refuse(`logs: ${name} must list 1 to ${MAX_TERMS} texts`);
    }
    return value.map((term) => printableText(term, `each ${name}`, MAX_TERM_CHARS));
}

/**
 * What the call searches for: the text, the window, how many hits and from which end. `environment` is the name the
 * call used, `target` what the configuration says about it, and `longest` the longest window it may search.
 */
export function resolveQuery(
    input: Input,
    environment: string,
    target: Target,
    now: number,
    longest = MAX_RANGE_MS,
): LogQuery {
    const kind = input.phrase !== undefined ? "phrase" : "query";
    const text = printableText(input[kind], kind, kind === "phrase" ? MAX_PHRASE_CHARS : MAX_QUERY_CHARS);
    // The backend refuses a query that its language lets reach beyond what the configuration allowed.
    if (kind === "query") backendOf(target).checkQuery?.(text);
    const range = resolveRange(
        { window: optionalText(input, "window"), from: optionalText(input, "from"), to: optionalText(input, "to") },
        DEFAULT_WINDOW,
        now,
        longest,
    );
    const order = input.order ?? "asc";
    if (order !== "asc" && order !== "desc") refuse(`logs: order must be asc or desc (got ${shown(order)})`);
    const size = integer(input, "size", 1, MAX_SIZE) ?? DEFAULT_SIZE;
    // The same texts the view applies to the hits fetched: a backend that can look for them itself may send them too.
    const match = checkTerms(input, "match");
    const exclude = checkTerms(input, "exclude");
    return {
        environment,
        target,
        kind,
        text,
        size,
        order: order as Order,
        range,
        ...(match === undefined ? {} : { match }),
        ...(exclude === undefined ? {} : { exclude }),
    };
}

/** What only chooses and shapes the hits already fetched: `match`, `exclude`, `around`, `chars` and `offset`. */
export function resolveView(input: Input): View {
    const match = checkTerms(input, "match");
    const exclude = checkTerms(input, "exclude");
    const around = input.around === undefined ? undefined : printableText(input.around, "around", MAX_TERM_CHARS);
    const chars = integer(input, "chars", MIN_CHARS, MAX_CHARS);
    return {
        ...(match === undefined ? {} : { match }),
        ...(exclude === undefined ? {} : { exclude }),
        ...(around === undefined ? {} : { around }),
        ...(chars === undefined ? {} : { chars }),
        offset: integer(input, "offset", 0, MAX_OFFSET) ?? 0,
    };
}
