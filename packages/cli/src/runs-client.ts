// Runs as `jig work` and `jig runs` see them. Reading needs no daemon: the records and summaries are files
// (`@clawdbuilder/jig-daemon/runs-files`). Starting, stopping and resuming go to the daemon of this state folder, whose
// client (`node:net`) is loaded with `import()` only then, and only a daemon of these settings and of this protocol is used.
import path from "node:path";
import { daemonFileStatus } from "@clawdbuilder/jig-daemon/files";
import { readRunRecords } from "@clawdbuilder/jig-daemon/runs-files";
import type { RunRecord } from "@clawdbuilder/jig-protocol";
import type { CliContext } from "./context.ts";
import { messageOf, UsageError } from "./errors.ts";
import { heading, literal, say, warn } from "./output.ts";
import { CLI_VERSION } from "./version.ts";

const loadClient = () => import("@clawdbuilder/jig-daemon/client");
export type RunsDaemon = Awaited<ReturnType<Awaited<ReturnType<typeof loadClient>>["connectDaemon"]>>;

/** A run the daemon refused, or a daemon that cannot run agents: exit 1 with the message. */
export class RunsError extends Error {
    readonly reason: string | undefined;

    constructor(message: string, reason?: string) {
        super(message);
        this.name = "RunsError";
        this.reason = reason;
    }
}

/** Why no daemon could be used for runs, as a short code beside the words: the workbench says each in its own. */
export type ReachReason = "no-daemon" | "starting" | "unreachable" | "old-daemon" | "other-settings";

/**
 * The daemon of this state folder, once it is known to run agents and to read the same `jig.json`. A daemon of another
 * version is used, with a warning that goes to `warnAbout` (default: standard error): running agents keep their version.
 */
export async function connectForRuns(
    ctx: CliContext,
    warnAbout: (message: string) => void = (message) => warn(ctx.io, message),
): Promise<RunsDaemon> {
    const found = daemonFileStatus(ctx.stateDir);
    if (found.status === "none" || found.status === "stale") {
        throw new RunsError(
            "no Jig daemon runs for this state folder. Start it with `jig-v2 daemon start`",
            "no-daemon",
        );
    }
    if (found.status === "starting") {
        throw new RunsError("the Jig daemon is starting. Try again in a moment", "starting");
    }
    const client = await loadClient();
    let daemon: RunsDaemon;
    try {
        daemon = await client.connectDaemon(ctx.stateDir, { timeoutMs: 2000 });
    } catch (error) {
        throw new RunsError(messageOf(error), "unreachable");
    }
    const problem = client.runsProblem(daemon.hello);
    if (problem !== undefined) throw new RunsError(problem, "old-daemon");
    if (daemon.hello.configDir !== ctx.configDir) {
        throw new RunsError(
            `the Jig daemon here serves the settings in ${daemon.hello.configDir}, not ${ctx.configDir}. Stop it (\`jig-v2 daemon stop\`) and start it with these settings`,
            "other-settings",
        );
    }
    if (daemon.hello.cliVersion !== CLI_VERSION) {
        warnAbout(
            `warning: the Jig daemon runs jig ${daemon.hello.cliVersion}, this is jig ${CLI_VERSION}: \`jig-v2 daemon restart\` starts runs with this version (running agents keep running)`,
        );
    }
    return daemon;
}

/** A call to the daemon, with a refusal turned into a `RunsError` that keeps its reason. */
export async function asking<T>(call: () => Promise<T>): Promise<T> {
    try {
        return await call();
    } catch (error) {
        const reason = (error as { reason?: unknown }).reason;
        throw new RunsError(messageOf(error), typeof reason === "string" ? reason : undefined);
    }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The run once it is no longer `starting`, or as it is after `ms`. */
export async function untilStarted(daemon: RunsDaemon, record: RunRecord, ms = 30_000): Promise<RunRecord> {
    const end = Date.now() + ms;
    let current = record;
    while (current.status === "starting" && Date.now() < end) {
        await sleep(200);
        current = await asking(() => daemon.runs.get(record.runId));
    }
    return current;
}

/** The run a full id or the start of one names (at least 8 characters), from the records. */
export function findRun(ctx: CliContext, given: string | undefined): RunRecord {
    if (given === undefined) throw new UsageError("name the run: its id, or the first 8 characters of it");
    const wanted = given.toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(wanted)) throw new UsageError(`"${given}" is not a run id`);
    const matches = readRunRecords(ctx.stateDir).filter((record) => record.runId.startsWith(wanted));
    if (matches.length === 0) throw new RunsError(`no run ${given} in ${path.join(ctx.stateDir, "runs")}`);
    if (matches.length > 1) throw new RunsError(`${given} names ${matches.length} runs; give more of the id`);
    return matches[0] as RunRecord;
}

/** Past this a resumed conversation is no longer in the prompt cache, and is sent again in full. */
export const CACHE_MS = 60 * 60 * 1000;

/** How many whole hours ago a run ended, when that is long enough for its conversation to be out of the cache. */
export function coldHours(record: RunRecord, now: Date): number | undefined {
    if (record.endedAt === undefined) return undefined;
    const idle = now.getTime() - Date.parse(record.endedAt);
    return idle > CACHE_MS ? Math.floor(idle / CACHE_MS) : undefined;
}

/** How a run went, in a few words: its status and why it ended. */
export const statusOf = (record: RunRecord): string =>
    record.exitReason === undefined ? record.status : `${record.status} (${record.exitReason})`;

/** Whether a run that has just been started or resumed went as wished: it runs governed, or it has already finished. */
export const startedWell = (record: RunRecord): boolean => record.status === "running" || record.status === "completed";

/** What a person reads once a run was started or resumed. */
export function sayStarted(ctx: CliContext, record: RunRecord): void {
    if (record.status === "running")
        say(ctx.io, `Run ${record.runId}: ${record.ticket.key} in ${record.repo}, running governed`);
    else if (record.status === "starting") {
        say(ctx.io, `Run ${record.runId}: ${record.ticket.key} has not shown that it runs governed after 30 s`);
    } else say(ctx.io, `Run ${record.runId}: ${record.ticket.key}, ${statusOf(record)}`);
    heading(ctx.io, "Next steps");
    literal(ctx.io, `  jig-v2 runs show ${record.runId}`, "hint");
    if (record.status === "running" || record.status === "starting")
        literal(ctx.io, `  jig-v2 runs stop ${record.runId}`, "hint");
}
