// `jig usage`: what the agents cost in a month, per model, agent, session, day and ticket, with the tokens that were cached
// kept apart from the ones that were not; and `jig usage import claude-code`, which counts what Claude Code's transcripts
// held before the hook began to record. The sums are the policy engine's (`aggregateUsage`): the same report the workbench shows.
import { statSync } from "node:fs";
import path from "node:path";
import {
    claudeConfigDir,
    folderOption,
    projectTranscripts,
    syncSession,
    USAGE_AGENT,
} from "@clawdbuilder/jig-claude-code";
import type { SessionTranscripts, UsageSyncOptions } from "@clawdbuilder/jig-claude-code";
import { aggregateUsage, loadPolicyConfig, MONTH, monthOf, priceTable, usagePricesOf } from "@clawdbuilder/jig-policy";
import type { PriceTable, UsageProblem } from "@clawdbuilder/jig-policy";
import type {
    RecordLine,
    TurnRecord,
    UsageBy,
    UsageReport,
    UsageRow,
    UsageSession,
    UsageTotals,
} from "@clawdbuilder/jig-protocol";
import { booleanFlag, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { UsageError } from "../errors.ts";
import { clip, count, printableText, say, warn, writeJson } from "../output.ts";
import { agentOf, readMonth } from "./records-read.ts";

const FORMATS = ["table", "json"] as const;
const VIEWS: readonly UsageBy[] = ["model", "agent", "session", "day", "ticket"];
/** The sessions the default view lists. */
const TOP_SESSIONS = 10;
/** A transcript changed this recently belongs to a session that is still going: its hook counts it, with the run's header. */
const LIVE_MS = 120_000;

/** The prices to use: Jig's, and what the person's jig.json adds. Says nothing; `problems` are the entries it left out. */
export function priceTableOf(ctx: CliContext): { table: PriceTable; problems: UsageProblem[] } {
    const { overrides, problems } = usagePricesOf(loadPolicyConfig({ file: ctx.configFile.file }));
    return { table: priceTable(overrides), problems };
}

/** The same, with each problem said on standard error. */
function pricesOf(ctx: CliContext): PriceTable {
    const { table, problems } = priceTableOf(ctx);
    for (const problem of problems) warn(ctx.io, `jig.json: ${problem.key}: ${problem.message}`);
    return table;
}

/** The report of a month, from that month's day files. `agent` and `session` leave out the turns of others. */
export function usageReport(
    ctx: CliContext,
    month: string,
    where: { agent?: string; session?: string },
    table: PriceTable,
): UsageReport {
    const { agent, session } = where;
    const read = readMonth(ctx.stateDir, month, {
        filter: (record) =>
            record.kind === "turn" &&
            (agent === undefined || (agentOf(record) ?? "unknown") === agent) &&
            (session === undefined || record.session === session),
    });
    return aggregateUsage(read.records, {
        month,
        table,
        skippedLines: read.skippedLines,
        skippedFiles: read.skippedFiles.length,
    });
}

// ---- the table ----------------------------------------------------------------------------------------------------------

const number = (n: number): string => Math.round(n).toLocaleString("en-US");
const percent = (n: number | null): string => (n === null ? "-" : `${n.toFixed(1)}%`);
const money = (n: number): string => (n === 0 || n >= 0.01 ? `$${n.toFixed(2)}` : `$${n.toFixed(4)}`);
const time = (iso: string): string => iso.slice(0, 16).replace("T", " ");

const TOTAL_HEAD = ["input", "cache write", "cache read", "output", "total", "cache hit", "cost"];
const totalCells = (row: UsageTotals): string[] => [
    number(row.input),
    number(row.cacheWrite),
    number(row.cacheRead),
    number(row.output),
    number(row.tokens),
    percent(row.cacheHitPct),
    money(row.cost) + (row.unpriced > 0 ? "*" : ""),
];

/** Rows of cells as lines: the first `left` columns padded on the right, the numbers that follow on the left. */
function grid(head: readonly string[], rows: readonly (readonly string[])[], left: number): string[] {
    const all = [head, ...rows].map((row) => row.map(printableText));
    const widths = head.map((_, index) => Math.max(...all.map((row) => (row[index] ?? "").length)));
    return all.map((row) =>
        row
            .map((cell, index) => (index < left ? cell.padEnd(widths[index] ?? 0) : cell.padStart(widths[index] ?? 0)))
            .join("  ")
            .trimEnd(),
    );
}

function section(io: CliContext["io"], title: string, head: string, rows: readonly UsageRow[]): void {
    say(io);
    say(io, title);
    const cells = rows.map((row) => [clip(row.key, 48), ...totalCells(row)]);
    for (const line of grid([head, ...TOTAL_HEAD], cells, 1)) say(io, `  ${line}`);
}

function sessionsSection(io: CliContext["io"], title: string, sessions: readonly UsageSession[]): void {
    say(io);
    say(io, title);
    const cells = sessions.map((session) => [
        clip(session.key, 40),
        session.agent ?? "-",
        session.ticket ?? "-",
        time(session.first),
        time(session.last),
        ...totalCells(session),
    ]);
    for (const line of grid(["session", "agent", "ticket", "first", "last", ...TOTAL_HEAD], cells, 5))
        say(io, `  ${line}`);
}

function printReport(ctx: CliContext, report: UsageReport, by: UsageBy | undefined): void {
    const { io } = ctx;
    const { total } = report;
    say(
        io,
        `Usage for ${report.month} (UTC). The prompt is input + cache write + cache read; "cache hit" is cache read over the prompt.`,
    );
    say(io);
    say(io, `Total: ${count(total.turns, "turn")} in ${count(report.sessions, "session")}`);
    for (const line of grid(TOTAL_HEAD, [totalCells(total)], 0)) say(io, `  ${line}`);
    if (by === undefined || by === "model") section(io, "By model", "model", report.byModel);
    if (by === undefined || by === "agent") section(io, "By agent", "agent", report.byAgent);
    if (by === "day") section(io, "By day", "day", report.byDay);
    if (by === "ticket" && report.byTicket.length > 0) section(io, "By ticket", "ticket", report.byTicket);
    if (by === undefined) {
        const top = report.bySession.slice(0, TOP_SESSIONS);
        const title = report.sessions > top.length ? `Top ${top.length} of ${report.sessions} sessions` : "Sessions";
        sessionsSection(io, `${title}, dearest first`, top);
    } else if (by === "session") {
        sessionsSection(io, "By session, dearest first", report.bySession);
        if (report.sessions > report.bySession.length) {
            say(
                io,
                `  (${count(report.sessions - report.bySession.length, "more session")} not listed; --format json has the totals)`,
            );
        }
    }
    if (by === "ticket" && report.byTicket.length === 0) {
        say(io);
        say(io, "No turn names a ticket: only what the daemon started for a ticket carries one.");
    }
    if (total.unpriced > 0) {
        say(io);
        say(
            io,
            `* ${count(total.unpriced, "turn")} without a price, so the cost leaves them out: ${report.unpricedModels.join(", ")}.`,
        );
        say(
            io,
            '  Add prices under "usage": { "prices": { "<model>": { "input", "output", ... } } } in jig.json (dollars per million tokens).',
        );
    }
}

// ---- reading the flags --------------------------------------------------------------------------------------------------

function choice<T extends string>(args: ParsedArgs, name: string, choices: readonly T[]): T | undefined {
    const text = stringFlag(args, name);
    if (text === undefined) return undefined;
    const found = choices.find((one) => one === text);
    if (found === undefined) throw new UsageError(`--${name} must be one of ${choices.join(", ")}`);
    return found;
}

function monthOfArgs(ctx: CliContext, args: ParsedArgs): string {
    const named = stringFlag(args, "month");
    if (named === undefined) return monthOf(ctx.now());
    if (!MONTH.test(named)) throw new UsageError("--month must be written YYYY-MM, such as 2026-12");
    return named;
}

// ---- jig usage ----------------------------------------------------------------------------------------------------------

function show(ctx: CliContext, args: ParsedArgs): number {
    const format = choice(args, "format", FORMATS);
    const json = booleanFlag(args, "json");
    if (json && format === "table") throw new UsageError("--json does not go with --format table");
    const by = choice(args, "by", VIEWS);
    const agent = stringFlag(args, "agent");
    const session = stringFlag(args, "session");
    const month = monthOfArgs(ctx, args);
    const report = usageReport(
        ctx,
        month,
        { ...(agent === undefined ? {} : { agent }), ...(session === undefined ? {} : { session }) },
        pricesOf(ctx),
    );
    if (json || format === "json") {
        writeJson(ctx.io, report);
    } else if (report.total.turns === 0) {
        say(ctx.io, `No usage is recorded for ${month}.`);
        say(
            ctx.io,
            "Agents record it as they work once `jig setup` has run for them; `jig usage import claude-code` counts the past.",
        );
    } else {
        printReport(ctx, report, by);
    }
    if (report.skippedLines > 0 || report.skippedFiles > 0) {
        warn(
            ctx.io,
            `jig: ${count(report.skippedLines, "line")} that are not records and ${count(report.skippedFiles, "file")} that could not be read were skipped.`,
        );
    }
    return 0;
}

// ---- jig usage import ---------------------------------------------------------------------------------------------------

function sinceOf(args: ParsedArgs): Date | undefined {
    const text = stringFlag(args, "since");
    if (text === undefined) return undefined;
    const since = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00.000Z`) : undefined;
    if (since === undefined || Number.isNaN(since.getTime()) || since.toISOString().slice(0, 10) !== text) {
        throw new UsageError("--since must be a day written YYYY-MM-DD, such as 2026-12-01");
    }
    return since;
}

/** Claude Code's profile folder: the flag, else where Claude Code keeps it for this shell (`CLAUDE_CONFIG_DIR`, else `~/.claude`). */
function profileOf(ctx: CliContext, args: ParsedArgs): string {
    const given = folderOption(stringFlag(args, "claude-config-dir"), ctx.home);
    return given === undefined ? claudeConfigDir(ctx.env, ctx.home) : path.resolve(ctx.cwd, given);
}

const isDirectory = (folder: string): boolean => {
    try {
        return statSync(folder).isDirectory();
    } catch {
        return false;
    }
};

const newestChange = (files: readonly string[]): number =>
    Math.max(
        0,
        ...files.map((file) => {
            try {
                return statSync(file).mtimeMs;
            } catch {
                return 0;
            }
        }),
    );

interface Scan {
    projects: string;
    since: Date | undefined;
    /** Sessions that are read. */
    sessions: SessionTranscripts[];
    /** Sessions still going: their hook counts them. */
    live: number;
    /** Sessions whose usage state cannot be read: they are passed over. */
    unreadable: number;
    /** What an import would add, oldest first. */
    found: TurnRecord[];
    /** What it would add to each month it touches. */
    reports: UsageReport[];
}

/** A count that writes nothing: what an import would add. */
function scan(ctx: CliContext, projects: string, since: Date | undefined, table: PriceTable): Scan {
    const all = projectTranscripts(projects);
    const idle = (session: SessionTranscripts): boolean =>
        ctx.now().getTime() - newestChange(session.sources.map((source) => source.file)) >= LIVE_MS;
    const sessions = all.filter(idle);
    const found: TurnRecord[] = [];
    let unreadable = 0;
    for (const { session, sources } of sessions) {
        const turns = syncSession(session, sources, importOptions(ctx, table, since, false));
        if (turns === undefined) unreadable++;
        else found.push(...turns);
    }
    const months = [...new Set(found.map((turn) => monthOf(new Date(turn.time))))].sort();
    const reports = months.map((month) => aggregateUsage(found as RecordLine[], { month, table }));
    return { projects, since, sessions, live: all.length - sessions.length, unreadable, found, reports };
}

/** An import counts only the transcripts: the run id and ticket of this shell are not those of the messages. */
const importOptions = (
    ctx: CliContext,
    table: PriceTable,
    since: Date | undefined,
    write: boolean,
): UsageSyncOptions => ({
    stateDir: ctx.stateDir,
    table,
    env: {},
    now: ctx.now,
    write,
    ...(since === undefined ? {} : { since }),
});

function describeScan(ctx: CliContext, found: Scan, say_: (line: string) => void): void {
    const from = found.since === undefined ? "" : ` from ${found.since.toISOString().slice(0, 10)}`;
    say_(`Claude Code transcripts in ${found.projects}${from}:`);
    say_(`  ${count(found.sessions.length, "session")} read; ${count(found.found.length, "message")} not counted yet.`);
    if (found.live > 0) say_(`  ${count(found.live, "session")} still going were left to the hook.`);
    if (found.unreadable > 0) {
        say_(
            `  ${count(found.unreadable, "session")} skipped: their state cannot be read (see ${path.join(ctx.stateDir, "usage")}).`,
        );
    }
}

function describeMonth(io: CliContext["io"], report: UsageReport): void {
    const unpriced = report.total.unpriced > 0 ? " (some without a price)" : "";
    say(io);
    say(io, `${report.month}: ${count(report.total.turns, "message")}, ${money(report.total.cost)}${unpriced}`);
    const rows = report.byModel.map((row) => [clip(row.key, 48), ...totalCells(row)]);
    for (const line of grid(["model", ...TOTAL_HEAD], rows, 1)) say(io, `  ${line}`);
}

async function importClaudeCode(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const json = booleanFlag(args, "json");
    const since = sinceOf(args);
    const projects = path.join(profileOf(ctx, args), "projects");
    if (!isDirectory(projects)) {
        warn(
            ctx.io,
            `jig: there are no Claude Code transcripts: ${projects} is not a folder. Name the profile with --claude-config-dir.`,
        );
        return 1;
    }
    const table = pricesOf(ctx);
    const found = scan(ctx, projects, since, table);
    const asking = !booleanFlag(args, "yes") && found.found.length > 0;
    // In JSON mode the list goes to standard error, and only for the one who is asked.
    if (!json) {
        describeScan(ctx, found, (line) => say(ctx.io, line));
        for (const report of found.reports) describeMonth(ctx.io, report);
    } else if (asking && ctx.io.isTty) {
        describeScan(ctx, found, (line) => warn(ctx.io, line));
    }
    const finish = (applied: boolean, written: number): void => {
        if (!json) return;
        const { found: messages, reports: months } = found;
        writeJson(ctx.io, {
            schema: 1,
            agent: USAGE_AGENT,
            projects,
            applied,
            messages: messages.length,
            written,
            months,
        });
    };
    if (found.found.length === 0) {
        if (!json) say(ctx.io, "Nothing to add.");
        finish(false, 0);
        return 0;
    }
    if (asking) {
        if (!ctx.io.isTty) {
            warn(ctx.io, "jig: there is no terminal to ask at, so nothing was changed.");
            warn(ctx.io, "Pass --yes to add these without asking.");
            return 2;
        }
        if (!(await ctx.io.confirm(`Add ${count(found.found.length, "message")} to the records?`))) {
            if (!json) say(ctx.io, "Nothing was changed.");
            finish(false, 0);
            return 1;
        }
    }
    let written = 0;
    for (const { session, sources } of found.sessions) {
        written += syncSession(session, sources, importOptions(ctx, table, since, true))?.length ?? 0;
    }
    if (!json) {
        say(ctx.io);
        say(
            ctx.io,
            `Added ${count(written, "message")} to ${path.join(ctx.stateDir, "records")}. See them with \`jig usage --month <YYYY-MM>\`.`,
        );
    }
    finish(true, written);
    return 0;
}

export async function usageCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const [first, second] = args.positionals;
    if (first === undefined) {
        for (const flag of ["since", "claude-config-dir", "yes"]) {
            if (args.flags.has(flag)) throw new UsageError(`--${flag} is for \`jig usage import claude-code\``);
        }
        return show(ctx, args);
    }
    if (first !== "import") {
        throw new UsageError(`unknown argument "${first}": did you mean \`jig usage import claude-code\`?`);
    }
    if (second === undefined) throw new UsageError("name the agent: jig usage import claude-code");
    if (second !== USAGE_AGENT) {
        throw new UsageError(
            `there is no import for "${second}": only claude-code has transcripts to read; OpenCode and Pi record as they run`,
        );
    }
    for (const flag of ["month", "by", "agent", "session", "format"]) {
        if (args.flags.has(flag)) throw new UsageError(`--${flag} does not go with import`);
    }
    return importClaudeCode(ctx, args);
}
