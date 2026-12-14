// What a model's tokens cost. A default table of list prices, an override from the person's `jig.json`, and the sum for
// one message. Pure: no file is read here. A price is dollars per million tokens.
//
// `jig.json` may add or change prices and nothing else:
//   "usage": { "prices": { "acme-model-1": { "input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75 } } }
import { isObject, unknownFieldMessage } from "./values.ts";

/** Dollars per million tokens. */
export interface ModelPrice {
    input: number;
    output: number;
    cacheRead: number;
    /** Writing to the cache with the 5-minute lifetime. */
    cacheWrite5m: number;
    /** Writing to the cache with the 1-hour lifetime. */
    cacheWrite1h: number;
}

export interface PriceEntry extends ModelPrice {
    /** A dearer price for a prompt of more than `above` tokens (input, cache read and cache write together). */
    longContext?: ModelPrice & { above: number };
}

const entry = (
    input: number,
    output: number,
    cacheRead: number,
    cacheWrite5m: number,
    cacheWrite1h: number,
): PriceEntry => ({
    input,
    output,
    cacheRead,
    cacheWrite5m,
    cacheWrite1h,
});

/** Anthropic's list prices by model id, as `normalizeModel` writes the id. */
export const DEFAULT_PRICES: Readonly<Record<string, PriceEntry>> = {
    "claude-fable-5-2": entry(8, 40, 0.2, 10, 16),
    "claude-fable-5-1": entry(10, 50, 0.25, 12.5, 20),
    "claude-mythos-5-1": entry(10, 50, 0.25, 12.5, 20),
    "claude-fable-5": entry(10, 50, 1, 12.5, 20),
    "claude-mythos-5": entry(10, 50, 1, 12.5, 20),
    "claude-opus-5-5": entry(4, 20, 0.2, 5, 8),
    "claude-opus-5": entry(5, 25, 0.5, 6.25, 10),
    "claude-sonnet-5-5": entry(2, 10, 0.1, 2.5, 4),
    "claude-sonnet-5": entry(2, 10, 0.2, 2.5, 4),
    "claude-haiku-5-5": {
        ...entry(0.1, 0.5, 0.01, 0.125, 0.2),
        // Above 100,000 prompt tokens every price is five times as high.
        longContext: { above: 100_000, ...entry(0.5, 2.5, 0.05, 0.625, 1) },
    },
};

const REGION = /^(?:us-gov|us|eu|apac|global|au|jp|ca)\./;

/**
 * A model id as the table writes it: lower case, with a provider's prefix (`anthropic/`, `us.anthropic.`, `global.`), a
 * Bedrock version (`-v1:0`), a context marker (`[1m]`), a `-global` suffix and a date (`-20261001`, `@20261001`) taken
 * off, and a dotted version (`5.5`) written with a dash.
 */
export function normalizeModel(raw: string): string {
    let id = raw.trim().toLowerCase();
    // An id may be a Bedrock inference profile's ARN or a provider's path: only the last part names the model.
    id = id.slice(id.lastIndexOf("/") + 1);
    // Each strip may uncover another (a version, then a date), so they repeat until the id stops changing.
    let before: string;
    do {
        before = id;
        id = id.replace(REGION, "").replace(/^anthropic\./, "");
        id = id
            .replace(/\[[^\]]*\]$/, "")
            .replace(/-v\d+(?::\d+)?$/, "")
            .replace(/-global$/, "");
        id = id.replace(/[-@]\d{8}$/, "").replace(/-latest$/, "");
    } while (id !== before);
    return id.replace(/(\d)\.(\d)/g, "$1-$2");
}

/** What a person may write for one model: any of the five prices, as dollars per million tokens. */
export interface PriceOverride {
    input?: number;
    output?: number;
    cacheRead?: number;
    /** The 5-minute write. */
    cacheWrite?: number;
    cacheWrite1h?: number;
}

const OVERRIDE_FIELDS: readonly (keyof PriceOverride)[] = [
    "input",
    "output",
    "cacheRead",
    "cacheWrite",
    "cacheWrite1h",
];
const MAX_OVERRIDES = 200;
const MAX_MODEL_CHARS = 128;

export interface UsageProblem {
    /** Where, as a path into `jig.json`: `usage.prices.<model>.input`. */
    key: string;
    message: string;
}

const printable = (text: string): string => text.replace(/[\x00-\x1f\x7f]/g, "?").slice(0, 64);

/**
 * The prices one `usage` section holds. An entry that is wrong is left out and every right one is kept, and each fault is
 * a problem that names its key. The section's other keys are a problem too: it says nothing but prices.
 */
export function readPriceOverrides(
    section: unknown,
    source = "usage",
): { overrides: Record<string, PriceOverride>; problems: UsageProblem[] } {
    const overrides = new Map<string, PriceOverride>();
    const problems: UsageProblem[] = [];
    const fail = (key: string, message: string): void => void problems.push({ key, message });
    if (section === undefined) return { overrides: {}, problems };
    if (!isObject(section)) {
        fail(source, 'must be an object with a "prices" key');
        return { overrides: {}, problems };
    }
    for (const key of Object.keys(section)) {
        if (key !== "prices") fail(`${source}.${printable(key)}`, unknownFieldMessage(key, ["prices"]));
    }
    const prices = section.prices;
    if (prices === undefined) return { overrides: {}, problems };
    if (!isObject(prices)) {
        fail(`${source}.prices`, "must be an object of prices by model id");
        return { overrides: {}, problems };
    }
    for (const [model, value] of Object.entries(prices)) {
        const here = `${source}.prices.${printable(model)}`;
        if (overrides.size >= MAX_OVERRIDES) {
            fail(here, `only ${MAX_OVERRIDES} models may have a price here`);
            continue;
        }
        if (model.trim() === "" || model.length > MAX_MODEL_CHARS || /[\x00-\x1f\x7f]/.test(model)) {
            fail(here, `a model id is one line of at most ${MAX_MODEL_CHARS} characters`);
            continue;
        }
        if (!isObject(value)) {
            fail(here, "must be an object of prices in dollars per million tokens");
            continue;
        }
        const found: PriceOverride = {};
        let good = true;
        for (const [field, amount] of Object.entries(value)) {
            if (!(OVERRIDE_FIELDS as readonly string[]).includes(field)) {
                fail(`${here}.${printable(field)}`, unknownFieldMessage(field, OVERRIDE_FIELDS));
                good = false;
            } else if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
                fail(`${here}.${field}`, "must be a number of dollars per million tokens, 0 or more");
                good = false;
            } else {
                found[field as keyof PriceOverride] = amount;
            }
        }
        if (good && Object.keys(found).length === 0) {
            fail(here, `must name at least one of ${OVERRIDE_FIELDS.join(", ")}`);
            good = false;
        }
        if (good) overrides.set(model, found);
    }
    return { overrides: Object.fromEntries(overrides), problems };
}

/** What a configuration's sections say about prices: the company's defaults first, yours over them, model by model. */
export function usagePricesOf(config: {
    sections: Readonly<Record<string, unknown>>;
    sectionDefaults: Readonly<Record<string, unknown>>;
}): { overrides: Record<string, PriceOverride>; problems: UsageProblem[] } {
    const own = (sections: Readonly<Record<string, unknown>>): unknown =>
        Object.hasOwn(sections, "usage") ? sections.usage : undefined;
    const company = readPriceOverrides(own(config.sectionDefaults));
    const mine = readPriceOverrides(own(config.sections));
    return {
        overrides: { ...company.overrides, ...mine.overrides },
        problems: [...company.problems, ...mine.problems],
    };
}

/** Tokens of one message. `cacheWrite` counts every written token; `cacheWrite1h` is the part with the 1-hour lifetime. */
export interface TokenCounts {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h?: number;
}

/** A price made from what a person wrote: what they left out is what Anthropic's list prices make of the input price. */
function fromOverride(override: PriceOverride, base: PriceEntry | undefined): PriceEntry | undefined {
    const input = override.input ?? base?.input;
    const output = override.output ?? base?.output;
    if (input === undefined || output === undefined) return undefined;
    const cacheWrite5m = override.cacheWrite ?? base?.cacheWrite5m ?? input * 1.25;
    return {
        input,
        output,
        cacheRead: override.cacheRead ?? base?.cacheRead ?? input * 0.1,
        cacheWrite5m,
        cacheWrite1h: override.cacheWrite1h ?? base?.cacheWrite1h ?? Math.max(cacheWrite5m, input * 2),
    };
}

export interface PriceTable {
    /** The price of a model, or undefined when none is known. */
    lookup(model: string): PriceEntry | undefined;
    /** The name a report counts the model under: one name for each model whatever its provider calls it, when its price
     *  is known; otherwise the name as it was written. */
    canonical(model: string): string;
}

/**
 * The default prices with a person's on top. An override is found by the model's exact name first, then by its name
 * normalized (`normalizeModel`), and it wins over the default. An override that gives only some prices keeps the others
 * of the default for that model; for a model with no default it needs `input` and `output`, and the cache prices it
 * leaves out are the list ratios: a read costs a tenth of the input, a 5-minute write 1.25 times and a 1-hour write
 * twice. An override has no long-context price.
 */
export function priceTable(overrides: Readonly<Record<string, PriceOverride>> = {}): PriceTable {
    const exact = new Map<string, PriceOverride>();
    const normalized = new Map<string, PriceOverride>();
    for (const [model, override] of Object.entries(overrides)) {
        exact.set(model, override);
        normalized.set(normalizeModel(model), override);
    }
    const defaults = new Map(Object.entries(DEFAULT_PRICES));
    const lookup = (model: string): PriceEntry | undefined => {
        const id = normalizeModel(model);
        const base = defaults.get(id);
        const override = exact.get(model) ?? normalized.get(id);
        return override === undefined ? base : fromOverride(override, base);
    };
    return {
        lookup,
        canonical: (model) => (lookup(model) === undefined ? model : normalizeModel(model)),
    };
}

const PER = 1_000_000;

/** The cost in dollars of one message's tokens at a price. A prompt over the long-context size is priced at its tier. */
export function costOf(tokens: TokenCounts, price: PriceEntry): number {
    const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite;
    const rate = price.longContext !== undefined && prompt > price.longContext.above ? price.longContext : price;
    const write1h = Math.min(Math.max(tokens.cacheWrite1h ?? 0, 0), tokens.cacheWrite);
    const dollars =
        (tokens.input * rate.input +
            tokens.output * rate.output +
            tokens.cacheRead * rate.cacheRead +
            (tokens.cacheWrite - write1h) * rate.cacheWrite5m +
            write1h * rate.cacheWrite1h) /
        PER;
    // Whole nano-dollars, so that adding many messages does not gather floating point dust.
    return Math.round(dollars * 1e9) / 1e9;
}

/** What a turn cost, who said so, and whether it is a real zero. */
export interface TurnCost {
    cost: number;
    costFrom: "agent" | "prices";
    /** False when the agent gave no cost and the table has no price for the model: the 0 means "not known". */
    priced?: false;
}

/**
 * The cost to write on a turn from an agent that counts its own: the agent's, when it is more than 0; else Jig's price for the
 * model; else, when the agent said 0 outright (a free or local model), 0 as the agent's; else 0 marked as not priced.
 */
export function costFor(
    table: PriceTable,
    model: string,
    tokens: TokenCounts,
    agentCost: number | undefined,
): TurnCost {
    if (agentCost !== undefined && agentCost > 0) return { cost: agentCost, costFrom: "agent" };
    const found = priceTokens(table, model, tokens);
    if (found.priced) return { cost: found.cost, costFrom: "prices" };
    return agentCost === undefined ? { cost: 0, costFrom: "prices", priced: false } : { cost: 0, costFrom: "agent" };
}

/** The cost of a message by a model, or `priced: false` and 0 when the table has no price for the model. */
export function priceTokens(table: PriceTable, model: string, tokens: TokenCounts): { cost: number; priced: boolean } {
    const price = table.lookup(model);
    return price === undefined ? { cost: 0, priced: false } : { cost: costOf(tokens, price), priced: true };
}
