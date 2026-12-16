// Spawning and watching one outer-sandboxed child: stdio/window capture, bwrap status parsing for child-pid, marker
// callback once the child is known, and host signal forwarding to the sandboxed agent's host PID.
import { spawn } from "node:child_process";
import type { ChildProcess, StdioOptions } from "node:child_process";
import { parseBwrapJsonStatus } from "./linux.ts";

export interface OuterChildSpec {
    readonly file: string;
    readonly args: readonly string[];
}

export interface OuterChildOptions {
    readonly spec: OuterChildSpec;
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly capture: boolean;
    readonly useJsonStatus: boolean;
    readonly interactive: boolean;
    /** Called once with bwrap's child-pid (or the Seatbelt child pid) when known. */
    onChildPid?: (pid: number) => void;
}

export interface OuterChildRun {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly statusRaw: string;
    readonly stdout: string;
    readonly stderr: string;
    readonly childPid?: number;
    readonly error?: Error;
}

function stdioFor(capture: boolean, useJsonStatus: boolean): StdioOptions {
    const base: Array<"ignore" | "inherit" | "pipe"> = capture
        ? ["ignore", "pipe", "pipe"]
        : ["inherit", "inherit", "inherit"];
    return (useJsonStatus ? [...base, "pipe"] : base) as StdioOptions;
}

/** Spawns the sandbox process and resolves when it closes (or fails to spawn), cleaning up signal listeners. */
export async function runOuterChild(options: OuterChildOptions): Promise<OuterChildRun> {
    const spawned: ChildProcess = spawn(options.spec.file, [...options.spec.args], {
        cwd: options.cwd,
        env: options.env,
        stdio: stdioFor(options.capture, options.useJsonStatus),
        windowsHide: true,
    });
    let statusRaw = "";
    let stdout = "";
    let stderr = "";
    let knownChildPid: number | undefined;
    const pendingSignals: NodeJS.Signals[] = [];
    const listeners: Array<[NodeJS.Signals, () => void]> = [];
    const markChildPid = (pid: number): void => {
        if (knownChildPid !== undefined) return;
        knownChildPid = pid;
        options.onChildPid?.(pid);
        for (const signal of pendingSignals.splice(0)) {
            try {
                process.kill(pid, signal);
            } catch {
                // The agent already went away.
            }
        }
    };
    if (!options.useJsonStatus) {
        spawned.once("spawn", () => {
            if (spawned.pid !== undefined) markChildPid(spawned.pid);
        });
    }
    if (options.capture) {
        spawned.stdout?.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
        });
        spawned.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
        });
    }
    const statusStream = options.useJsonStatus ? spawned.stdio[3] : undefined;
    if (statusStream !== undefined && statusStream !== null) {
        statusStream.on("data", (chunk: Buffer) => {
            statusRaw += chunk.toString("utf8");
            const parsed = parseBwrapJsonStatus(statusRaw);
            if (parsed.childPid !== undefined) markChildPid(parsed.childPid);
        });
    }
    const forward = (signal: NodeJS.Signals): void => {
        if (knownChildPid !== undefined) {
            try {
                process.kill(knownChildPid, signal);
            } catch {
                // Already gone.
            }
            return;
        }
        pendingSignals.push(signal);
    };
    for (const signal of ["SIGTERM", "SIGHUP", "SIGWINCH"] as const) {
        const listener = (): void => forward(signal);
        process.on(signal, listener);
        listeners.push([signal, listener]);
    }
    if (options.interactive) {
        const ignore = (): void => {};
        process.on("SIGINT", ignore);
        listeners.push(["SIGINT", ignore]);
    }
    try {
        const ran = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(
            (resolve) => {
                spawned.once("error", (error) => resolve({ code: null, signal: null, error }));
                spawned.once("close", (code, signal) => resolve({ code, signal }));
            },
        );
        return {
            code: ran.code,
            signal: ran.signal,
            statusRaw,
            stdout,
            stderr,
            ...(knownChildPid === undefined ? {} : { childPid: knownChildPid }),
            ...(ran.error === undefined ? {} : { error: ran.error }),
        };
    } finally {
        for (const [signal, listener] of listeners) process.off(signal, listener);
        if (spawned.exitCode === null && spawned.signalCode === null) {
            try {
                spawned.kill("SIGTERM");
            } catch {
                // Already gone.
            }
        }
    }
}
