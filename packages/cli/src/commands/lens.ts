// `jig lens`: what the records of the last days hold, as a table for a person, or as JSON, JSON lines or OpenTelemetry
// logs for another program.
import { formatDuration } from "@clawdbuilder/jig-policy";
import type { RecordLine } from "@clawdbuilder/jig-protocol";
import { booleanFlag, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { UsageError } from "../errors.ts";
import { clip, columns, count, say, warn, writeJson } from "../output.ts";
import { toOtlpLogs } from "./otel.ts";
import { agentOf, isBlocked, MAX_DAYS, readRecords, summarizeRecords } from "./records-read.ts";
import type { RecordSummary } from "./records-read.ts";

const FORMATS = ["table", "json", "jsonl", "otel"] as const;
const KINDS = ["call", "decision", "turn", "settings"] as const;
const DEFAULT_ROWS = 25;
const MAX_LIMIT = 1_000_000;

interface Query {
    days: number;
    /** Left out: the table shows 25 rows, and the other formats everything. */
    limit: number | undefined;
    format: (typeof FORMATS)[number];
    filter: (record: RecordLine) => boolean;
}

function wholeNumber(args: ParsedArgs, name: string, most: number): number | undefined {
    const text = stringFlag(args, name);
    if (text === undefined) return undefined;
    const value = /^\d+$/.test(text) ? Number(text) : 0;
    if (value < 1 || value > most) throw new UsageError(`--${name} must be a whole number from 1 to ${most}`);
    return value;
}

function choice<T extends string>(args: ParsedArgs, name: string, choices: readonly T[]): T | undefined {
    const text = stringFlag(args, name);
    if (text === undefined) return undefined;
    const found = choices.find((one) => one === text);
    if (found === undefined) throw new UsageError(`--${name} must be one of ${choices.join(", ")}`);
    return found;
}

function formatOf(args: ParsedArgs): Query["format"] {
    const named = choice(args, "format", FORMATS);
    if (!booleanFlag(args, "json")) return named ?? "table";
    if (named !== undefined && named !== "json") throw new UsageError(`--json does not go with --format ${named}`);
    return "json";
}

function queryOf(args: ParsedArgs): Query {
    const agent = stringFlag(args, "agent");
    const kind = choice(args, "kind", KINDS);
    const session = stringFlag(args, "session");
    const run = stringFlag(args, "run")?.toLowerCase();
    if (run !== undefined && !/^[0-9a-f-]{1,36}$/.test(run)) throw new UsageError("--run must be a run id");
    const onlyBlocked = booleanFlag(args, "only-blocked");
    return {
        days: wholeNumber(args, "days", MAX_DAYS) ?? 1,
        limit: wholeNumber(args, "limit", MAX_LIMIT),
        format: formatOf(args),
        filter: (record) =>
            (agent === undefined || agentOf(record) === agent) &&
            (kind === undefined || record.kind === kind) &&
            (session === undefined || record.session === session) &&
            (run === undefined || record.runId === run) &&
            (!onlyBlocked || isBlocked(record)),
    };
}

const text = (value: unknown): string => (typeof value === "string" && value !== "" ? value : "-");

/** Time, agent, kind, tool and action, decision or outcome, what enforced it, and how long or why. */
function row(record: RecordLine): string[] {
    const time = new Date(record.time)
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d+Z$/, "Z");
    const start = [time, clip(agentOf(record) ?? "-", 24), record.kind];
    if (record.kind === "turn") {
        const cost = typeof record.cost === "number" ? `$${record.cost.toFixed(4)}` : "-";
        const tokens = `${record.input ?? "-"} in, ${record.output ?? "-"} out`;
        return [...start, clip(text(record.model), 48), tokens, "-", cost];
    }
    if (record.kind === "settings") {
        // Names and digests only: which sections of which connection, how the change was proven, and the file's
        // digests before and after, cut short.
        const digests = `${record.before?.slice(0, 8) ?? "none"} -> ${record.after.slice(0, 8)}`;
        const what = `${record.sections.join(", ")} (${record.action})`;
        return [...start, clip(what, 48), "saved", record.proof, clip(`${record.connection}  ${digests}`, 100)];
    }
    const what = record.action === undefined ? text(record.tool) : `${text(record.tool)} ${record.action}`;
    const result = record.kind === "call" ? text(record.outcome) : text(record.decision);
    const why = record.kind === "call" ? record.error : record.reason;
    const took = record.kind === "call" && typeof record.durationMs === "number" ? record.durationMs : undefined;
    const detail = [took === undefined ? undefined : formatDuration(took), why].filter(Boolean).join("  ");
    return [...start, clip(what, 48), result, text(record.enforcedBy), clip(detail || "-", 100)];
}

function table(ctx: CliContext, query: Query, records: readonly RecordLine[], summary: RecordSummary): void {
    say(ctx.io, `Jig records, last ${count(query.days, "day")} (UTC)`);
    const { calls, decisions, blocked, errors, turns, settings, agents } = summary;
    const changes = settings === 0 ? "" : `  settings ${settings}`;
    say(
        ctx.io,
        `calls ${calls}  decisions ${decisions}  blocked/denied ${blocked}  errors ${errors}  turns ${turns}${changes}`,
    );
    if (records.length === 0) {
        say(ctx.io, "No records.");
        return;
    }
    const byAgent = Object.entries(agents).sort(([, a], [, b]) => b - a);
    say(ctx.io, `by agent: ${byAgent.map(([name, n]) => `${name} ${n}`).join(", ")}`);
    say(ctx.io);
    const rows = records.slice(-(query.limit ?? DEFAULT_ROWS));
    const header = ["TIME", "AGENT", "KIND", "TOOL/ACTION", "RESULT", "BY", "DETAIL"];
    for (const line of columns([header, ...rows.map(row)])) say(ctx.io, line);
    if (rows.length < records.length) {
        say(ctx.io, `(the newest ${rows.length} of ${records.length}; see more with --limit)`);
    }
}

export async function lensCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const query = queryOf(args);
    const read = readRecords(ctx.stateDir, { days: query.days, now: ctx.now(), filter: query.filter });
    for (const file of read.skippedFiles) warn(ctx.io, `warning: ${file} is too large or unreadable; not read`);
    if (read.skippedLines > 0) {
        warn(
            ctx.io,
            `warning: skipped ${count(read.skippedLines, "line")} that ${read.skippedLines === 1 ? "is" : "are"} not a record`,
        );
    }
    const summary = summarizeRecords(read.records);
    if (query.format === "table") {
        table(ctx, query, read.records, summary);
        return 0;
    }
    const records = query.limit === undefined ? read.records : read.records.slice(-query.limit);
    if (query.format === "jsonl") {
        for (const record of records) ctx.io.stdout(`${JSON.stringify(record)}\n`);
    } else if (query.format === "otel") {
        writeJson(ctx.io, toOtlpLogs(records));
    } else {
        writeJson(ctx.io, { schema: 1, days: query.days, total: summary.total, summary, records });
    }
    return 0;
}
