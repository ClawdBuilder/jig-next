// `jig daemon start | stop | status | restart | install | uninstall`: the Jig daemon of this state folder, run in the
// background or by the login service manager. `status` reads the daemon's files and asks the daemon only when they say
// it runs; `stop` asks it over its socket and waits for its process to end. `stop --force` sends SIGTERM, never SIGKILL,
// and only to a process whose command line is a `jig ... serve`: a pid in a stale file may belong to anything by now.
// Once a managed service is installed for this config and state, `start` and `restart` delegate to systemd/launchd.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { daemonFileStatus, pidAlive } from "@clawdbuilder/jig-daemon/files";
import { booleanFlag } from "../args.ts";
import type { ParsedArgs } from "../args.ts";
import type { CliContext } from "../context.ts";
import { daemonAutostart, daemonSummary, describeAutostart, describeDaemon } from "../daemon-report.ts";
import { messageOf, UsageError } from "../errors.ts";
import { field, heading, say, warn, writeJson } from "../output.ts";
import { CLI_VERSION } from "../version.ts";
import { DaemonStartRefused, logTail, spawnDaemon } from "./daemon-start.ts";
import { daemonServiceCommand, serviceLifecycle } from "./daemon-service.ts";
import { portFlag } from "./serve.ts";

const ACTIONS = ["start", "stop", "status", "restart", "install", "uninstall"] as const;
type Action = (typeof ACTIONS)[number];
const STOP_WAIT_MS = 10_000;

const loadClient = () => import("@clawdbuilder/jig-daemon/client");

function refuse(ctx: CliContext, args: ParsedArgs, message: string, extra: Record<string, unknown> = {}): number {
    if (booleanFlag(args, "json")) writeJson(ctx.io, { schema: 1, ok: false, error: message, ...extra });
    else warn(ctx.io, `error: ${message}`);
    return 1;
}

/** The command line of a process, as its arguments; undefined when it cannot be read. */
export function commandLineOf(pid: number, platform: NodeJS.Platform = process.platform): string[] | undefined {
    try {
        if (platform === "linux") {
            return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
        }
        const text = execFileSync("/bin/ps", ["-o", "command=", "-p", String(pid)], {
            encoding: "utf8",
            timeout: 5000,
        });
        return text.trim().split(/\s+/).filter(Boolean);
    } catch {
        return undefined;
    }
}

/** Whether a command line is a Jig daemon's: some argument names jig, and one is `serve`. */
export function looksLikeDaemon(argv: readonly string[] | undefined): boolean {
    if (argv === undefined) return false;
    return argv.some((arg) => /jig/i.test(arg)) && argv.includes("serve");
}

async function status(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const summary = daemonSummary(ctx.stateDir);
    const autostart = daemonAutostart({
        stateDir: ctx.stateDir,
        configDir: ctx.configDir,
        home: ctx.home,
        env: ctx.env,
        ...(ctx.service?.platform === undefined ? {} : { platform: ctx.service.platform }),
    });
    let answering: boolean | undefined;
    let problem: string | undefined;
    if (summary.status === "running") {
        const client = await loadClient();
        try {
            await client.connectDaemon(ctx.stateDir, { timeoutMs: 1000 });
            answering = true;
        } catch (error) {
            answering = false;
            problem = messageOf(error);
        }
    }
    const versionMatches = summary.cliVersion === undefined ? undefined : summary.cliVersion === CLI_VERSION;
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, {
            schema: 1,
            stateDir: ctx.stateDir,
            ...summary,
            ...(answering === undefined ? {} : { answering }),
            ...(problem === undefined ? {} : { problem }),
            ...(versionMatches === undefined ? {} : { versionMatches }),
            autostart,
        });
    } else {
        heading(ctx.io, "Jig daemon", true);
        field(ctx.io, "daemon", describeDaemon(summary), 11);
        if (autostart !== null) field(ctx.io, "autostart", describeAutostart(autostart), 11);
        if (problem !== undefined) say(ctx.io, `        but it does not answer: ${problem}`);
        if (versionMatches === false) say(ctx.io, `        this is jig ${CLI_VERSION}: run \`jig-v2 daemon restart\``);
    }
    return answering === false ? 1 : 0;
}

async function start(ctx: CliContext, args: ParsedArgs, skipService = false): Promise<number> {
    const port = portFlag(args);
    if (process.platform === "win32")
        return refuse(ctx, args, "the Jig daemon does not run on Windows yet; use `jig-v2 ui`");
    const found = daemonFileStatus(ctx.stateDir);
    if (found.status === "running") {
        const { pid, origin, port: listening } = found.state;
        if (booleanFlag(args, "json")) writeJson(ctx.io, { schema: 1, started: false, pid, origin, port: listening });
        else say(ctx.io, `A Jig daemon already runs (pid ${pid}): the workbench is at ${origin}`);
        return 0;
    }
    if (found.status === "starting") return refuse(ctx, args, `a Jig daemon (pid ${found.lock.pid}) is starting`);
    if (!skipService) {
        const lifecycle = await serviceLifecycle(ctx, args, "start");
        if (lifecycle.outcome === "done") return lifecycle.code;
        if (lifecycle.outcome === "refused") return refuse(ctx, args, lifecycle.message);
        if (lifecycle.outcome === "fallback") warn(ctx.io, `note: ${lifecycle.note}`);
    }
    let result: Awaited<ReturnType<typeof spawnDaemon>>;
    try {
        result = await spawnDaemon(ctx, port);
    } catch (error) {
        if (error instanceof DaemonStartRefused) return refuse(ctx, args, error.message);
        throw error;
    }
    if ("error" in result) {
        const tail = logTail(ctx.stateDir);
        if (!booleanFlag(args, "json") && tail !== "") {
            warn(ctx.io, "The end of the daemon's log:");
            for (const line of tail.split("\n")) warn(ctx.io, `  ${line}`);
        }
        return refuse(ctx, args, result.error);
    }
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, { schema: 1, started: true, pid: result.pid, origin: result.origin, port: result.port });
    } else {
        say(ctx.io, `Jig daemon started (pid ${result.pid}): the workbench is at ${result.origin}`);
        say(ctx.io, "Run `jig-v2 ui` to open it, and `jig-v2 daemon stop` to stop it.");
    }
    return 0;
}

async function restart(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const lifecycle = await serviceLifecycle(ctx, args, "restart");
    if (lifecycle.outcome === "done") return lifecycle.code;
    if (lifecycle.outcome === "refused") return refuse(ctx, args, lifecycle.message);
    if (lifecycle.outcome === "fallback") warn(ctx.io, `note: ${lifecycle.note}`);
    // The stop is said only when it fails, so that `--json` prints one object: the start's.
    const quiet = { ...args, flags: new Map([...args.flags].filter(([name]) => name !== "json")) };
    const code = await stop({ ...ctx, io: { ...ctx.io, stdout: () => {} } }, quiet);
    return code === 0 ? start(ctx, args, lifecycle.outcome === "fallback") : code;
}

/** Sends SIGTERM to a daemon that does not answer, once its command line says it is one. */
async function forceStop(ctx: CliContext, args: ParsedArgs, pid: number): Promise<number> {
    if (!looksLikeDaemon(commandLineOf(pid))) {
        return refuse(
            ctx,
            args,
            `process ${pid} is not a Jig daemon (its command line is not \`jig ... serve\`); it was left alone`,
        );
    }
    try {
        process.kill(pid, "SIGTERM");
    } catch (error) {
        return refuse(ctx, args, `could not signal process ${pid}: ${messageOf(error)}`);
    }
    const { waitForExit } = await loadClient();
    if (!(await waitForExit(pid, STOP_WAIT_MS))) {
        return refuse(ctx, args, `process ${pid} was sent SIGTERM and still runs after ${STOP_WAIT_MS / 1000} s`);
    }
    return stopped(ctx, args, pid, true);
}

function stopped(ctx: CliContext, args: ParsedArgs, pid: number | undefined, wasRunning: boolean): number {
    if (booleanFlag(args, "json")) {
        writeJson(ctx.io, { schema: 1, stopped: wasRunning, ...(pid === undefined ? {} : { pid }) });
    } else say(ctx.io, wasRunning ? `Jig daemon stopped (pid ${pid}).` : "No Jig daemon runs.");
    return 0;
}

async function stop(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const force = booleanFlag(args, "force");
    const found = daemonFileStatus(ctx.stateDir);
    if (found.status === "none" || found.status === "stale") return stopped(ctx, args, undefined, false);
    if (found.status === "starting") {
        if (force) return forceStop(ctx, args, found.lock.pid);
        return refuse(
            ctx,
            args,
            `a Jig daemon (pid ${found.lock.pid}) is starting; try again, or \`jig-v2 daemon stop --force\``,
        );
    }
    const { pid } = found.state;
    const client = await loadClient();
    try {
        const daemon = await client.connectDaemon(ctx.stateDir, { timeoutMs: 2000 });
        await daemon.stop();
    } catch (error) {
        if (force) return forceStop(ctx, args, pid);
        return refuse(ctx, args, `${messageOf(error)}. If it is stuck, run \`jig-v2 daemon stop --force\``);
    }
    if (await client.waitForExit(pid, STOP_WAIT_MS, pidAlive)) return stopped(ctx, args, pid, true);
    if (force) return forceStop(ctx, args, pid);
    return refuse(
        ctx,
        args,
        `the daemon (pid ${pid}) did not stop within ${STOP_WAIT_MS / 1000} s; run \`jig-v2 daemon stop --force\``,
    );
}

export async function daemonCommand(ctx: CliContext, args: ParsedArgs): Promise<number> {
    const [action] = args.positionals;
    if (action === undefined || !ACTIONS.includes(action as Action)) {
        throw new UsageError(`jig-v2 daemon needs one of: ${ACTIONS.join(", ")}`);
    }
    const installing = action === "install" || action === "uninstall";
    if (args.flags.has("dry-run") && !installing) {
        throw new UsageError("--dry-run goes with `jig-v2 daemon install` and `uninstall`");
    }
    if (args.flags.has("yes") && !installing) {
        throw new UsageError("--yes goes with `jig-v2 daemon install` and `uninstall`");
    }
    if (args.flags.has("no-start") && action !== "install") {
        throw new UsageError("--no-start goes with `jig-v2 daemon install`");
    }
    if (args.flags.has("port") && action !== "start" && action !== "restart" && action !== "install") {
        throw new UsageError("--port goes with `jig-v2 daemon start`, `restart` and `install`");
    }
    if (args.flags.has("force") && action !== "stop") throw new UsageError("--force goes with `jig-v2 daemon stop`");
    switch (action as Action) {
        case "install":
        case "uninstall":
            return daemonServiceCommand(ctx, args, action as "install" | "uninstall");
        case "status":
            return status(ctx, args);
        case "start":
            return start(ctx, args);
        case "stop":
            return stop(ctx, args);
        default:
            return restart(ctx, args);
    }
}
