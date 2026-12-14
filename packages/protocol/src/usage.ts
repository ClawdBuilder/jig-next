// The shape of a usage report: what agents spent in one month, counted from the turn records. It is plain JSON, shared by
// `jig usage --format json` and the workbench's `GET /api/usage`, so the two always agree.

/** The ways a report can be cut. */
export type UsageBy = "model" | "agent" | "session" | "day" | "ticket";

/**
 * Counts and cost of a set of turns. The four token counts do not overlap: `input` is only what was neither read from
 * nor written to the cache, so the prompt's size is `input + cacheWrite + cacheRead`.
 */
export interface UsageTotals {
    /** How many model messages are in it. */
    turns: number;
    /** Input tokens that were not cached. */
    input: number;
    /** Tokens written to the cache, of any lifetime. */
    cacheWrite: number;
    /** The part of `cacheWrite` that used the 1-hour lifetime. */
    cacheWrite1h: number;
    cacheRead: number;
    /** Output tokens, thinking included. */
    output: number;
    /** `input + cacheWrite + cacheRead + output`. */
    tokens: number;
    /** `cacheRead / (input + cacheRead + cacheWrite)`, as a percentage; null when no prompt tokens were counted. */
    cacheHitPct: number | null;
    /** Dollars. Turns without a price add their tokens but no cost. */
    cost: number;
    /** Turns that had no known price, so their cost is missing from `cost`. */
    unpriced: number;
}

/** One line of a cut: the model, agent, day (`YYYY-MM-DD`) or ticket it is for. */
export interface UsageRow extends UsageTotals {
    key: string;
}

export interface UsageSession extends UsageRow {
    /** The agent of its first turn that names one. */
    agent?: string;
    ticket?: string;
    /** ISO times of its first and last turn. */
    first: string;
    last: string;
    models: string[];
}

export interface UsageReport {
    schema: 1;
    /** `YYYY-MM`, UTC. */
    month: string;
    total: UsageTotals;
    /** Dearest first. */
    byModel: UsageRow[];
    byAgent: UsageRow[];
    byTicket: UsageRow[];
    /** Oldest day first. */
    byDay: UsageRow[];
    /** Dearest first, at most as many as were asked for. */
    bySession: UsageSession[];
    /** How many sessions the month has, whether or not `bySession` lists them all. */
    sessions: number;
    /** The models that had no price, so that a person can add one under `usage.prices` in `jig.json`. */
    unpricedModels: string[];
    /** Lines of the month's files that are not records, and files that were too large or unreadable. */
    skippedLines: number;
    skippedFiles: number;
}
