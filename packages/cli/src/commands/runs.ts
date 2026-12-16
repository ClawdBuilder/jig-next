// `jig runs`: the agents the Jig daemon started. `list` and `show` read the records and summaries from the state
// folder and need no daemon; `stop` and `resume` ask the daemon. A summary lives in a secret folder, so an agent's
// sandboxed shell running `jig runs show` sees the record but not what another agent said.
import { readRunRecords, readRunSummary } from "@clawdbuilder/jig-daemon/runs-files";
import type { RunRecord } from "@clawdbuilder/jig-protocol";
import { booleanFlag, stringFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { UsageError } from "../errors.ts";
import { clip, columns, say, warn, writeJson } from "../output.ts";
import { asking, connectForRuns, findRun, sayStarted, startedWell, statusOf, untilStarted } from "../runs-client.ts";

const TABLE_ROWS = 50;
/** Past this a resumed conversation is no longer in the prompt cache, and is sent again in full. */
const CACHE_MS = 60 * 60 * 1000;

const time = (value: string | undefined): string =>
    value === undefined ? "-" : value.replace("T", " ").replace(/\.\d+Z$/, "Z");
const cost = (record: RunRecord): string => (record.usage === undefined ? "-" : `$${record.usage.costUsd.toFixed(4)}`);

function list(ctx: CliContext, json: boolean): number {
    const records = readRunRecords(ctx.stateDir);
    if (json) {
        writeJson(ctx.io, { schema: 1, runs: records });
        return 0;
    }
    if (records.length === 0) {
        say(ctx.io, "No runs. Start one with `jig work <TICKET> --repo <path>`.");
        return 0;
    }
    const rows = records
        .slice(0, TABLE_ROWS)
        .map((record) => [
            record.runId.slice(0, 8),
            clip(record.ticket.key, 24),
            record.agent,
            clip(statusOf(record), 40),
            time(record.startedAt ?? record.createdAt),
            cost(record),
            clip(record.repo, 60),
        ]);
    for (const line of columns([["RUN", "TICKET", "AGENT", "STATUS", "STARTED", "COST", "REPO"], ...rows])) {
        say(ctx.io, line);
    }
    if (records.length > TABLE_ROWS) say(ctx.io, `(the newest ${TABLE_ROWS} of ${records.length}; all with --json)`);
    return 0;
}

function show(ctx: CliContext, given: string | undefined, json: boolean): number {
    const record = findRun(ctx, given);
    const summary = readRunSummary(ctx.stateDir, record.runId);
    if (json) {
        writeJson(ctx.io, { schema: 1, run: record, ...(summary === undefined ? {} : { summary }) });
        return 0;
    }
    const lines: [string, string | undefined][] = [
        ["Run", record.runId],
        ["Ticket", record.ticket.key],
        ["Agent", record.agent],
        ["Status", statusOf(record)],
        ["Checkout", record.branch === undefined ? record.repo : `${record.repo} (${record.branch})`],
        ...Object.entries(record.profile).map(([key, value]): [string, string] => [`Profile ${key}`, value]),
        ["Started", time(record.startedAt ?? record.createdAt)],
        ["Ended", record.endedAt === undefined ? undefined : time(record.endedAt)],
        ["Session", record.agentSessionId],
        ["Resumed from", record.resumedFrom],
        [
            "Wake",
            record.wake === undefined
                ? undefined
                : `watch ${record.wake.watchId.slice(0, 8)} (depth ${record.wake.depth})`,
        ],
        ["Process", record.process === undefined ? undefined : `pid ${record.process.pid}`],
        ["Exit", record.exitCode === undefined ? record.exitSignal : String(record.exitCode)],
        [
            "Usage",
            record.usage === undefined
                ? undefined
                : `${record.usage.inputTokens} in, ${record.usage.outputTokens} out, ${record.usage.cacheReadTokens} cache read, ${record.usage.turns} turns, ${cost(record)}`,
        ],
        ["Denied calls", record.denials === undefined ? undefined : String(record.denials)],
        ["Summary", summary?.summary],
        ...(summary?.errors ?? []).map((error): [string, string] => ["Error", error]),
    ];
    for (const [label, value] of lines) if (value !== undefined) say(ctx.io, `${`${label}:`.padEnd(14)}${value}`);
    return 0;
}

async function stop(ctx: CliContext, given: string | undefined, json: boolean): Promise<number> {
    const found = findRun(ctx, given);
    const daemon = await connectForRuns(ctx);
    const record = await asking(() => daemon.runs.stop(found.runId));
    if (json) writeJson(ctx.io, { schema: 1, run: record });
    else
        say(
            ctx.io,
            `Run ${record.runId}: ${statusOf(record)}${record.status === "starting" || record.status === "running" ? ", stopping" : ""}`,
        );
    return 0;
}

async function resume(ctx: CliContext, args: ParsedArgs, given: string | undefined, json: boolean): Promise<number> {
    const found = findRun(ctx, given);
    const idle = found.endedAt === undefined ? 0 : ctx.now().getTime() - Date.parse(found.endedAt);
    if (idle > CACHE_MS) {
        warn(
            ctx.io,
            `note: run ${found.runId.slice(0, 8)} ended ${Math.floor(idle / CACHE_MS)} h ago, so its conversation is no longer cached: resuming sends all of it again, which costs more`,
        );
    }
    const prompt = stringFlag(args, "prompt");
    const daemon = await connectForRuns(ctx);
    const started = await asking(() =>
        daemon.runs.resume({
            runId: found.runId,
            ...(prompt === undefined ? {} : { prompt }),
            ...(booleanFlag(args, "allow-dirty") ? { allowDirty: true } : {}),
            via: "cli",
        }),
    );
    const record = await untilStarted(daemon, started);
    if (json) writeJson(ctx.io, { schema: 1, run: record });
    else sayStarted(ctx, record);
    return startedWell(record) ? 0 : 1;
}

export async function runsCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const [action = "list", id] = args.positionals;
    const json = booleanFlag(args, "json");
    if (action !== "resume" && (stringFlag(args, "prompt") !== undefined || booleanFlag(args, "allow-dirty"))) {
        throw new UsageError("--prompt and --allow-dirty go with `jig runs resume` only");
    }
    if (action === "list") {
        if (id !== undefined) throw new UsageError(`unexpected argument "${id}"`);
        return list(ctx, json);
    }
    if (action === "show") return show(ctx, id, json);
    if (action === "stop") return stop(ctx, id, json);
    if (action === "resume") return resume(ctx, args, id, json);
    throw new UsageError(`unknown action "${action}": list, show, stop or resume`);
}
