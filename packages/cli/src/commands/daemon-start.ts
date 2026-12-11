// `jig daemon start`: runs `jig serve --daemon-child` in a session of its own (no terminal, so no SIGHUP when the
// terminal closes) and waits for it to say it is ready. The daemon outlives whatever started it, maybe an agent's shell,
// and holds the person's secrets, so it is started as if from nowhere: Node itself (`process.execPath`) with no Node flags,
// the installed `jig` and not a file in npx's cache (npm deletes those under a running process), an environment of a
// short allow-list with no `NODE_OPTIONS`, `LD_*`, `DYLD_*` or `BROWSER`, a `PATH` with nothing in the folder it was
// run from, and its own folder as its working folder. Its output goes to `daemon.log`.
import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { daemonPaths, socketPathProblem } from "@clawdbuilder/jig-daemon/files";
import type { CliContext, DaemonChildMessage } from "../context.ts";

const READY_WAIT_MS = 10_000;
const LOG_TAIL_BYTES = 4096;

export class DaemonStartRefused extends Error {}

/** The installed `jig` to run as the daemon, links resolved. Never a file in npx's cache. */
export function daemonEntry(given: string | undefined): string {
    if (given === undefined || given === "") throw new DaemonStartRefused("cannot tell which jig is running");
    let entry: string;
    try {
        entry = realpathSync(given);
    } catch {
        throw new DaemonStartRefused(`cannot find ${given}`);
    }
    if (entry.split(path.sep).includes("_npx")) {
        throw new DaemonStartRefused(
            "this jig runs from npx's cache, which npm may delete under a running daemon. Install it first: npm install -g @clawdbuilder/jig-cli",
        );
    }
    return entry;
}

/** The end of the daemon's log, to show why a start failed. The log is redacted as it is written. */
export function logTail(stateDir: string): string {
    let fd: number;
    try {
        fd = openSync(daemonPaths(stateDir).log, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch {
        return "";
    }
    try {
        const size = fstatSync(fd).size;
        const length = Math.min(size, LOG_TAIL_BYTES);
        const buffer = Buffer.alloc(length);
        readSync(fd, buffer, 0, length, size - length);
        const text = buffer.toString("utf8");
        return (size > length ? text.slice(text.indexOf("\n") + 1) : text).trimEnd();
    } catch {
        return "";
    } finally {
        closeSync(fd);
    }
}

export type ReadyResult = { ready: true; origin: string; port: number; pid: number } | { error: string };

function waitForReady(child: ChildProcess, ms: number): Promise<ReadyResult> {
    return new Promise((resolve) => {
        const done = (result: ReadyResult): void => {
            clearTimeout(timer);
            child.off("message", onMessage);
            child.off("exit", onExit);
            child.off("error", onError);
            resolve(result);
        };
        const onMessage = (message: unknown): void => {
            const said = message as Partial<DaemonChildMessage> & Record<string, unknown>;
            if (said.ready === true && typeof said.origin === "string" && typeof said.port === "number") {
                done({ ready: true, origin: said.origin, port: said.port, pid: Number(said.pid) });
            } else if (typeof said.error === "string") done({ error: said.error });
        };
        const onExit = (code: number | null, signal: string | null): void =>
            done({ error: `the daemon exited (${code ?? signal}) before it was ready` });
        const onError = (error: Error): void => done({ error: `the daemon could not be started: ${error.message}` });
        const timer = setTimeout(() => done({ error: `the daemon was not ready within ${ms / 1000} s` }), ms);
        child.on("message", onMessage);
        child.once("exit", onExit);
        child.once("error", onError);
    });
}

/** Starts the daemon and waits for it. A daemon that is not ready in time is stopped (it is this command's own child). */
export async function spawnDaemon(ctx: CliContext, port: number | undefined): Promise<ReadyResult> {
    const daemon = await import("@clawdbuilder/jig-daemon");
    const tooLong = socketPathProblem(daemonPaths(ctx.stateDir).socket);
    if (tooLong !== undefined) return { error: tooLong };
    const entry = daemonEntry(ctx.cliEntry ?? process.argv[1]);
    const dir = daemon.ensureDaemonDir(ctx.stateDir);
    const log = daemon.openLogFd(ctx.stateDir);
    const args = ["serve", "--daemon-child", "--config-dir", ctx.configDir];
    if (port !== undefined) args.push("--port", String(port));
    let child: ChildProcess;
    try {
        child = fork(entry, args, {
            execPath: process.execPath,
            execArgv: [],
            detached: true,
            cwd: dir,
            env: daemon.scrubDaemonEnv(ctx.env, ctx.cwd),
            stdio: ["ignore", log, log, "ipc"],
            serialization: "json",
        });
    } finally {
        closeSync(log);
    }
    const result = await waitForReady(child, READY_WAIT_MS);
    if ("error" in result && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    if (child.connected) child.disconnect();
    child.unref();
    return result;
}
