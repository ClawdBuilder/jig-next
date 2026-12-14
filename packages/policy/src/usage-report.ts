// What agents spent: the turn records of one month, added up by model, agent, day, ticket and session. Pure: the caller
// reads the records. Shared by `jig usage` and the workbench's usage page, so that both give the same numbers.
import type {
    RecordLine,
    TurnRecord,
    UsageReport,
    UsageRow,
    UsageSession,
    UsageTotals,
} from "@clawdbuilder/jig-protocol";
import { priceTokens } from "./usage-prices.ts";
import type { PriceTable } from "./usage-prices.ts";

/** `YYYY-MM`: a month of the calendar, in UTC. */
export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The month a time is in, `YYYY-MM`, UTC. */
export function monthOf(time: Date): string {
    return time.toISOString().slice(0, 7);
}

/** The UTC days of a month, `YYYY-MM-DD`, first to last. */
export function daysOfMonth(month: string): string[] {
    if (!MONTH.test(month)) throw new RangeError("a month is written YYYY-MM");
    const [year, number] = month.split("-").map(Number) as [number, number];
    const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
    return Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}

const empty = (): UsageTotals => ({
    turns: 0,
    input: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    cacheRead: 0,
    output: 0,
    tokens: 0,
    cacheHitPct: null,
    cost: 0,
    unpriced: 0,
});

const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

function add(totals: UsageTotals, turn: Priced): void {
    totals.turns++;
    totals.input += turn.input;
    totals.cacheWrite += turn.cacheWrite;
    totals.cacheWrite1h += turn.cacheWrite1h;
    totals.cacheRead += turn.cacheRead;
    totals.output += turn.output;
    totals.cost += turn.cost;
    if (!turn.priced) totals.unpriced++;
}

/** Sums that depend on the others, worked out once the adding is done. Cost is rounded to nano-dollars. */
function settle<T extends UsageTotals>(totals: T): T {
    totals.tokens = totals.input + totals.cacheWrite + totals.cacheRead + totals.output;
    const prompt = totals.input + totals.cacheRead + totals.cacheWrite;
    totals.cacheHitPct = prompt === 0 ? null : (totals.cacheRead / prompt) * 100;
    totals.cost = Math.round(totals.cost * 1e9) / 1e9;
    return totals;
}

/** A turn with its numbers made safe and its cost settled. */
interface Priced {
    model: string;
    agent: string | undefined;
    session: string;
    ticket: string | undefined;
    time: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h: number;
    cost: number;
    priced: boolean;
}

function priceOf(turn: TurnRecord, table: PriceTable): Priced {
    const tokens = {
        input: count(turn.input),
        output: count(turn.output),
        cacheRead: count(turn.cacheRead),
        cacheWrite: count(turn.cacheWrite),
        cacheWrite1h: Math.min(count(turn.cacheWrite1h), count(turn.cacheWrite)),
    };
    let cost = count(turn.cost);
    let priced = turn.priced !== false;
    // A line that had no price when it was written may have one now: the person added it to jig.json.
    if (!priced) {
        const found = priceTokens(table, turn.model, tokens);
        if (found.priced) {
            cost = found.cost;
            priced = true;
        }
    }
    return {
        model: table.canonical(turn.model),
        agent: typeof turn.agent === "string" && turn.agent !== "" ? turn.agent : undefined,
        session: turn.session,
        ticket: turn.ticket,
        time: turn.time,
        ...tokens,
        cost,
        priced,
    };
}

/**
 * Turns to count. A message an agent wrote twice counts once, the later line. The total of a daemon's run is left out when
 * the run's session has a line for each of its messages: it is the same money, said twice.
 */
export function turnsToCount(records: readonly RecordLine[]): TurnRecord[] {
    const turns = records.filter((record): record is TurnRecord => record.kind === "turn");
    const byMessage = new Map<string, TurnRecord>();
    const rest: TurnRecord[] = [];
    for (const turn of turns) {
        if (typeof turn.messageId !== "string") rest.push(turn);
        else byMessage.set(`${turn.agent ?? ""}\u0000${turn.session}\u0000${turn.messageId}`, turn);
    }
    const each = [...rest, ...byMessage.values()];
    const detailed = each.filter((turn) => turn.runTotal !== true);
    const sessions = new Set(detailed.map((turn) => turn.session));
    const runs = new Set(detailed.flatMap((turn) => (turn.runId === undefined ? [] : [turn.runId])));
    return each.filter(
        (turn) =>
            turn.runTotal !== true ||
            !(sessions.has(turn.session) || (turn.runId !== undefined && runs.has(turn.runId))),
    );
}

export interface UsageOptions {
    /** `YYYY-MM`. Turns of other months are left out. */
    month: string;
    table: PriceTable;
    /** How many sessions `bySession` lists: the dearest. Default 1000. */
    maxSessions?: number;
    skippedLines?: number;
    skippedFiles?: number;
}

const byCost = (a: UsageRow, b: UsageRow): number =>
    b.cost - a.cost || b.tokens - a.tokens || a.key.localeCompare(b.key);

/** Adds up a month. Pass the records of that month's files: other kinds of record are skipped. */
export function aggregateUsage(records: readonly RecordLine[], options: UsageOptions): UsageReport {
    const { month, table, maxSessions = 1000 } = options;
    if (!MONTH.test(month)) throw new RangeError("a month is written YYYY-MM");
    const total = empty();
    const groups = {
        model: new Map<string, UsageRow>(),
        agent: new Map<string, UsageRow>(),
        day: new Map<string, UsageRow>(),
        ticket: new Map<string, UsageRow>(),
    };
    const sessions = new Map<string, UsageSession & { modelSet: Set<string> }>();
    const unpricedModels = new Set<string>();
    const row = (map: Map<string, UsageRow>, key: string): UsageRow => {
        let found = map.get(key);
        if (found === undefined) {
            found = { key, ...empty() };
            map.set(key, found);
        }
        return found;
    };

    for (const record of turnsToCount(records)) {
        if (typeof record.time !== "string" || !record.time.startsWith(month)) continue;
        const turn = priceOf(record, table);
        add(total, turn);
        add(row(groups.model, turn.model || "unknown"), turn);
        add(row(groups.agent, turn.agent ?? "unknown"), turn);
        add(row(groups.day, turn.time.slice(0, 10)), turn);
        if (turn.ticket !== undefined) add(row(groups.ticket, turn.ticket), turn);
        if (!turn.priced) unpricedModels.add(turn.model);

        let session = sessions.get(turn.session);
        if (session === undefined) {
            session = {
                key: turn.session,
                ...empty(),
                first: turn.time,
                last: turn.time,
                models: [],
                modelSet: new Set(),
            };
            sessions.set(turn.session, session);
        }
        add(session, turn);
        if (turn.time < session.first) session.first = turn.time;
        if (turn.time > session.last) session.last = turn.time;
        if (session.agent === undefined && turn.agent !== undefined) session.agent = turn.agent;
        if (session.ticket === undefined && turn.ticket !== undefined) session.ticket = turn.ticket;
        session.modelSet.add(turn.model);
    }

    const settled = (map: Map<string, UsageRow>): UsageRow[] => [...map.values()].map(settle);
    const bySession = [...sessions.values()]
        .map(({ modelSet, ...session }) => settle({ ...session, models: [...modelSet].sort() }))
        .sort(byCost);
    return {
        schema: 1,
        month,
        total: settle(total),
        byModel: settled(groups.model).sort(byCost),
        byAgent: settled(groups.agent).sort(byCost),
        byTicket: settled(groups.ticket).sort(byCost),
        byDay: settled(groups.day).sort((a, b) => a.key.localeCompare(b.key)),
        bySession: bySession.slice(0, maxSessions),
        sessions: sessions.size,
        unpricedModels: [...unpricedModels].sort(),
        skippedLines: options.skippedLines ?? 0,
        skippedFiles: options.skippedFiles ?? 0,
    };
}
