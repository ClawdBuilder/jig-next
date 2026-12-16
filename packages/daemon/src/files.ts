// The daemon's files in the state folder, read without a socket: `jig status` and `jig doctor` learn from them whether a
// daemon runs, and `jig ui` whether to ask one. Only `node:fs`, `node:path` and `process.kill(pid, 0)`: no network
// module is loaded here, so a light command stays light.
//
// <stateDir>/daemon/ (0700, a secret folder: no agent file tool reads it, and the OS sandbox hides it)
//   lock          { pid, nonce, startedAt, version }   made with O_EXCL by the one daemon that may run
//   control.sock  the control socket, 0600
//   token         32 random bytes, base64url, 0600, new at every start
//   state.json    { version, pid, nonce, origin, port, ... } once the daemon is ready
//   daemon.log, daemon.log.1
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import { WORKBENCH_APPROVALS } from "@clawdbuilder/jig-protocol";

export {
    DEFAULT_NOTIFICATION_SETTINGS,
    DEFAULT_RUN_SETTINGS,
    DEFAULT_SPILL_DAYS,
    DEFAULT_WATCH_SETTINGS,
    isPort,
    notificationSettingsOf,
    parseDaemonSection,
    runSettingsOf,
    watchSettingsOf,
} from "./config.ts";
export type {
    DaemonSettings,
    NotificationSettings,
    RunSettings,
    WatchSettings,
    WatchWakeOutcome,
    WatchWakeSettings,
} from "./config.ts";

/** The version of the control protocol. A client refuses a daemon that speaks another. 2: the `runs.*` methods.
 *  3: the `watches.*` methods. */
export const DAEMON_PROTOCOL = 3;
export const DAEMON_DIR = "daemon";
/** The longest a Unix socket's path may be, the terminating NUL left out: `sun_path` is 104 bytes on macOS and the BSDs,
 *  108 on Linux. */
const SUN_PATH: Readonly<Partial<Record<NodeJS.Platform, number>>> = { darwin: 104, freebsd: 104, openbsd: 104 };

export interface DaemonPaths {
    dir: string;
    lock: string;
    socket: string;
    token: string;
    state: string;
    log: string;
    oldLog: string;
}

export function daemonPaths(stateDir: string): DaemonPaths {
    const dir = path.join(stateDir, DAEMON_DIR);
    return {
        dir,
        lock: path.join(dir, "lock"),
        socket: path.join(dir, "control.sock"),
        token: path.join(dir, "token"),
        state: path.join(dir, "state.json"),
        log: path.join(dir, "daemon.log"),
        oldLog: path.join(dir, "daemon.log.1"),
    };
}

/** Why the control socket cannot live at this path, or undefined. Never a fallback to `/tmp`, which others share. */
export function socketPathProblem(socket: string, platform: NodeJS.Platform = process.platform): string | undefined {
    const limit = SUN_PATH[platform] ?? 108;
    const bytes = Buffer.byteLength(socket);
    if (bytes < limit) return undefined;
    return `the daemon's control socket would be ${socket} (${bytes} bytes), and a Unix socket's path must be shorter than ${limit} bytes here. Set JIG_STATE_DIR to a shorter folder`;
}

/** What `state.json` says once the daemon is ready. */
export interface DaemonState {
    version: 1;
    pid: number;
    /** Random, new at every start: `hello` must give the same, so a stale or foreign listener is told apart. */
    nonce: string;
    origin: string;
    port: number;
    stateDir: string;
    configDir: string;
    cliVersion: string;
    protocol: number;
    startedAt: string;
}

/** What the lock says: the process that holds it, whether or not it is ready yet. */
export interface DaemonLock {
    pid: number;
    nonce: string;
    startedAt: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isPid = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isLine = (value: unknown, max = 4096): value is string =>
    typeof value === "string" && value.length > 0 && value.length <= max && !/[\0\r\n]/.test(value);
export const NONCE = /^[A-Za-z0-9_-]{22,64}$/;
const ORIGIN = /^http:\/\/localhost:([1-9]\d{0,4})$/;

/** A plain file of this user's that no one else can read or write, of at most `max` bytes, as text; else undefined. A
 *  link, a FIFO or a file with a second name is refused. */
export function readPrivateText(file: string, max: number): string | undefined {
    let fd: number;
    try {
        fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    } catch {
        return undefined;
    }
    try {
        const stat = fstatSync(fd);
        const mine = typeof process.getuid !== "function" || stat.uid === process.getuid();
        if (!stat.isFile() || stat.nlink !== 1 || !mine || (stat.mode & 0o077) !== 0 || stat.size > max)
            return undefined;
        const buffer = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < buffer.length) {
            const read = readSync(fd, buffer, length, buffer.length - length, null);
            if (read === 0) break;
            length += read;
        }
        return length > stat.size ? undefined : buffer.subarray(0, length).toString("utf8");
    } catch {
        return undefined;
    } finally {
        closeSync(fd);
    }
}

function readJson(file: string, max: number): unknown {
    const text = readPrivateText(file, max);
    if (text === undefined) return undefined;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** `state.json`, checked field by field, or undefined. */
export function readDaemonState(stateDir: string): DaemonState | undefined {
    const value = readJson(daemonPaths(stateDir).state, 16 * 1024);
    if (!isRecord(value) || value.version !== 1 || !isPid(value.pid)) return undefined;
    const { nonce, origin, port, protocol } = value;
    if (typeof nonce !== "string" || !NONCE.test(nonce) || typeof origin !== "string") return undefined;
    const match = ORIGIN.exec(origin);
    if (match === null || Number(match[1]) !== port || (port as number) > 65_535) return undefined;
    if (!isLine(value.stateDir) || !isLine(value.configDir) || !isLine(value.cliVersion, 64)) return undefined;
    if (typeof protocol !== "number" || !Number.isSafeInteger(protocol) || !isLine(value.startedAt, 40))
        return undefined;
    return {
        version: 1,
        pid: value.pid,
        nonce,
        origin,
        port: port as number,
        stateDir: value.stateDir,
        configDir: value.configDir,
        cliVersion: value.cliVersion,
        protocol,
        startedAt: value.startedAt,
    };
}

/** The lock's holder, or undefined when there is no lock or it cannot be read as one. */
export function readDaemonLock(stateDir: string): DaemonLock | undefined {
    return readLockFile(daemonPaths(stateDir).lock);
}

/** A lock file at any name (a lock being taken over is renamed first). `pidOnly`: a file that names only its process,
 *  as `lock.takeover` does. */
export function readLockFile(file: string, pidOnly = false): DaemonLock | undefined {
    const value = readJson(file, 4096);
    if (!isRecord(value) || !isPid(value.pid)) return undefined;
    if (pidOnly) return { pid: value.pid, nonce: "", startedAt: "" };
    if (typeof value.nonce !== "string" || !NONCE.test(value.nonce)) return undefined;
    return { pid: value.pid, nonce: value.nonce, startedAt: isLine(value.startedAt, 40) ? value.startedAt : "" };
}

/** Whether a process runs. EPERM: it does, as another user's. */
export function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
}

/**
 * What the files say, without asking the daemon:
 *   - `running`: `state.json` names a live process (it may still not answer: ask it to be sure);
 *   - `starting`: a live process holds the lock and has not written `state.json` yet;
 *   - `stale`: files of a daemon whose process is gone (a crash, or a kill);
 *   - `none`: no daemon.
 */
export type DaemonFileStatus =
    | { status: "running"; state: DaemonState }
    | { status: "starting"; lock: DaemonLock }
    | { status: "stale"; pid?: number }
    | { status: "none" };

/** The process of an open standalone workbench, which a daemon must not take the approval questions from. */
export function openWorkbench(
    stateDir: string,
    alive: (pid: number) => boolean = pidAlive,
): { pid: number; origin: string } | undefined {
    const file = path.join(stateDir, WORKBENCH_APPROVALS.dir, WORKBENCH_APPROVALS.presenceFile);
    const text = readPrivateText(file, 4096);
    if (text === undefined) return undefined;
    try {
        const { pid, origin } = JSON.parse(text) as { pid?: unknown; origin?: unknown };
        if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
        if (pid === process.pid || !alive(pid)) return undefined;
        return { pid, origin: typeof origin === "string" ? origin : "" };
    } catch {
        return undefined;
    }
}

export function daemonFileStatus(stateDir: string, alive: (pid: number) => boolean = pidAlive): DaemonFileStatus {
    const state = readDaemonState(stateDir);
    if (state !== undefined && alive(state.pid)) return { status: "running", state };
    const lock = readDaemonLock(stateDir);
    if (lock !== undefined && alive(lock.pid)) return { status: "starting", lock };
    const gone = state?.pid ?? lock?.pid;
    if (gone !== undefined) return { status: "stale", pid: gone };
    return { status: "none" };
}
