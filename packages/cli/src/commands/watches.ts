// `jig watches`: what the Jig daemon waits for, such as a pipeline, a pull request or a rollout. An agent starts a watch;
// this shows them and lets the person stop one, or resume one that is paused. `list` and `show` read the state folder and
// need no daemon; `stop` and `resume` ask it, with a client (`node:net`) that is loaded only then.
//
// The folder is a secret one, so in an agent's sandboxed shell `jig watches` finds nothing. An agent has the `jig` tool for
// that, which shows it its own watches only.
import { canonicalTicketKey } from "@clawdbuilder/jig-protocol";
import { readWatchEvents, readWatchRecord, readWatchRecords, watchInfo } from "@clawdbuilder/jig-daemon/watches-files";
import type { WatchEvent, WatchInfo, WatchRecord } from "@clawdbuilder/jig-protocol";
import { booleanFlag, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { UsageError } from "../errors.ts";
import { clip, literal, field, heading, table, say, warn, writeJson } from "../output.ts";
import { notPolled, pausedFor, wakeText, watchCounts } from "../watch-report.ts";

const TABLE_ROWS = 50;
/** The newest of what happened to a watch that `show` prints; all of it with --json. */
const SHOWN_EVENTS = 10;

const time = (value: string | undefined): string =>
    value === undefined ? "-" : value.replace("T", " ").replace(/\.\d+Z$/, "Z");

/** How a watch goes, in a few words. */
function statusOf(watch: WatchInfo): string {
    if (watch.result !== undefined) return watch.result.outcome;
    return watch.paused === undefined ? watch.status : `${watch.status} (${watch.paused.code})`;
}

/** Open watches look as if they went on, so a reader is told when they do not. */
function noteIdle(ctx: CliContext, records: readonly WatchRecord[]): void {
    const idle = watchCounts(records).open > 0 ? notPolled(ctx.stateDir) : undefined;
    if (idle !== undefined) warn(ctx.io, `note: ${idle}`);
}

function list(ctx: CliContext, args: ParsedArgs): number {
    const given = stringFlag(args, "ticket");
    const ticket = given === undefined ? undefined : canonicalTicketKey(given);
    if (given !== undefined && ticket === undefined) throw new UsageError(`"${given}" is not a ticket key`);
    const records = readWatchRecords(ctx.stateDir).filter(
        (one) =>
            (ticket === undefined || one.ticket === ticket) && (!booleanFlag(args, "open") || one.status !== "done"),
    );
    noteIdle(ctx, records);
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, { schema: 1, watches: records.map(watchInfo) });
        return 0;
    }
    heading(ctx.io, "Watches", true);
    if (records.length === 0) {
        say(ctx.io, "No watches. An agent starts one with Jig's ci or runtime tool.");
        return 0;
    }
    const rows = records
        .slice(0, TABLE_ROWS)
        .map((one) => [
            one.id.slice(0, 8),
            statusOf(one),
            clip(one.ticket ?? "-", 24),
            clip(one.environment, 16),
            time(one.startedAt),
            String(one.polls),
            clip(one.title, 70),
        ]);
    table(ctx.io, ["WATCH", "STATUS", "TICKET", "ENV", "STARTED", "POLLS", "WHAT"], rows);
    if (records.length > TABLE_ROWS) say(ctx.io, `(the first ${TABLE_ROWS} of ${records.length}; all with --json)`);
    return 0;
}

/** The watch a full id or the start of one names (at least 8 characters). */
export function findWatch(ctx: CliContext, given: string | undefined): WatchRecord {
    if (given === undefined) throw new UsageError("name the watch: its id, or the first 8 characters of it");
    const wanted = given.toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(wanted)) throw new UsageError(`"${given}" is not a watch id`);
    const matches = readWatchRecords(ctx.stateDir).filter((one) => one.id.startsWith(wanted));
    if (matches.length === 0) throw new Error(`no watch ${given}`);
    if (matches.length > 1) {
        throw new Error(`${given} names ${matches.length} watches: ${matches.map((one) => one.id).join(", ")}`);
    }
    return matches[0] as WatchRecord;
}

function eventLine(event: WatchEvent): string {
    switch (event.type) {
        case "update":
            return `news: ${event.update.summary}`;
        case "error":
            return `a poll failed (${event.errors} in a row): ${event.message.split("\n")[0]}`;
        case "paused":
            return `paused (${event.code})`;
        case "done":
            return `ended: ${event.result.outcome}`;
        case "wake":
            return `wake: ${wakeText(event.wake) ?? event.wake.status}`;
        case "stalled":
            return "still waiting";
        default:
            return event.type;
    }
}

function show(ctx: CliContext, args: ParsedArgs, given: string | undefined): number {
    const record = findWatch(ctx, given);
    const events = readWatchEvents(ctx.stateDir, record.id);
    noteIdle(ctx, [record]);
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, { schema: 1, watch: watchInfo(record), events });
        return 0;
    }
    heading(ctx.io, "Watch details", true);
    const lines: [string, string | undefined][] = [
        ["Watch", record.id],
        ["What", record.title],
        ["Status", statusOf(record)],
        ["Paused", record.paused === undefined ? undefined : pausedFor(record)],
        ["Result", record.result?.summary],
        ["Kind", `${record.kind} (${record.plugin}), read as ${record.tool} in ${record.environment}`],
        ["Ticket", record.ticket],
        ["Run", record.runId],
        ["Agent", record.agent],
        ["Started", time(record.startedAt)],
        ["Ended", record.status === "done" ? time(record.endedAt) : undefined],
        ["Wake", wakeText(record.wake)],
        ["Gives up", record.status === "done" ? undefined : time(record.timeoutAt)],
        ["Polls", record.lastPollAt === undefined ? "0" : `${record.polls}, the last at ${time(record.lastPollAt)}`],
        ["Last news", record.lastUpdate?.summary],
        ["Last error", record.lastError?.split("\n")[0]],
        ...(record.result?.links ?? []).map((link): [string, string] => ["Link", link]),
    ];
    for (const [label, value] of lines) {
        if (value !== undefined) field(ctx.io, `${label}:`, value, 12);
    }
    const details = record.result?.details;
    if (details !== undefined) {
        heading(ctx.io, "Details");
        for (const line of details.split("\n")) say(ctx.io, `  ${line}`);
    }
    if (events.length > 0) {
        heading(ctx.io, "Recent events");
        for (const event of events.slice(-SHOWN_EVENTS))
            say(ctx.io, `${time(event.at)}  ${clip(eventLine(event), 300)}`);
    }
    if (record.status === "paused") {
        heading(ctx.io, "Resume");
        literal(ctx.io, `  jig-v2 watches resume ${record.id}`);
    }
    return 0;
}

/** Asks the daemon to stop or resume one, and tells how it is afterwards. */
async function change(
    ctx: CliContext,
    args: ParsedArgs,
    action: "stop" | "resume",
    given: string | undefined,
): Promise<number> {
    const found = findWatch(ctx, given);
    if (found.status === "done") throw new Error(`watch ${found.id} has already ended (${statusOf(found)})`);
    if (action === "resume" && found.status !== "paused") throw new Error(`watch ${found.id} is not paused`);
    const { daemonWatchBackend } = await import("@clawdbuilder/jig-daemon/watch-client");
    const changed = await daemonWatchBackend(ctx)[action](found.id);
    const now = readWatchRecord(ctx.stateDir, found.id) ?? found;
    // It ended, or someone else was faster, in the moment between the two.
    if (!changed) throw new Error(`watch ${found.id} is ${statusOf(now)} now: nothing was changed`);
    if (booleanFlag(args, "json")) writeJson(ctx.io, { schema: 1, watch: watchInfo(now) });
    else say(ctx.io, `Watch ${now.id}: ${statusOf(now)} (${now.title})`);
    return 0;
}

export async function watchesCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const [action = "list", id] = args.positionals;
    if (action !== "list" && (booleanFlag(args, "open") || args.flags.has("ticket"))) {
        throw new UsageError("--open and --ticket go with `jig-v2 watches list` only");
    }
    if (action === "list") {
        if (id !== undefined) throw new UsageError(`unexpected argument "${id}"`);
        return list(ctx, args);
    }
    if (action === "show") return show(ctx, args, id);
    if (action === "stop" || action === "resume") return change(ctx, args, action, id);
    throw new UsageError(`unknown action "${action}": list, show, stop or resume`);
}
