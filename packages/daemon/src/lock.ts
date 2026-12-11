// One daemon per state folder. Node has no `flock`, so the lock is a file made with O_CREAT|O_EXCL: of any number of
// starters, the system lets exactly one create it. A lock left by a process that is gone is taken over in two steps:
// the taker first makes `lock.takeover` with O_EXCL, so that takers go one at a time, and only then reads the lock
// again, renames it aside, checks that what it renamed is the dead lock it judged (putting back anything else) and
// removes it. Every starter then goes back to O_EXCL, which decides again. Renaming alone is not enough: a slow taker
// could rename a lock a faster one had just made, and a third starter could create one before it was put back.
//
// A lock of a live process is never broken and that process is never signalled: pids are reused, so it may not be a
// daemon at all. A `lock.takeover` left by a taker that died is removed once its process is gone and it is old.
import { randomBytes } from "node:crypto";
import {
    chmodSync,
    closeSync,
    constants,
    fsyncSync,
    linkSync,
    lstatSync,
    mkdirSync,
    openSync,
    renameSync,
    unlinkSync,
    writeSync,
} from "node:fs";
import { daemonPaths, pidAlive, readDaemonLock, readLockFile } from "./files.ts";
import type { DaemonLock } from "./files.ts";

/** How long a lock that cannot be read yet counts as being written by a starter, not as left behind. */
const UNREADABLE_GRACE_MS = 10_000;
const TRIES = 50;
/** How long a starter waits for a takeover in progress before it looks again. */
const TAKEOVER_WAIT_MS = 20;
/** How old a `lock.takeover` of a gone process must be to be removed: a takeover takes microseconds. */
const STALE_TAKEOVER_MS = 30_000;

/** Waits without giving up the thread: the lock is taken before anything else of the daemon runs. */
function pause(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export class DaemonFolderError extends Error {}

/** Makes `<stateDir>/daemon` (0700) or checks the one there: a folder, not a link, this user's, no one else's to enter. */
export function ensureDaemonDir(stateDir: string): string {
    const { dir } = daemonPaths(stateDir);
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    try {
        mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const problem = daemonDirProblem(dir);
    if (problem !== undefined) throw new DaemonFolderError(problem);
    return dir;
}

/** Why the daemon's folder cannot be trusted, or undefined. A folder of this user's that others may enter is narrowed
 *  first, when `fix` is set. */
export function daemonDirProblem(dir: string, fix = true): string | undefined {
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(dir);
    } catch {
        return `${dir} is not there`;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return `${dir} is not a folder (a link is refused)`;
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return `${dir} belongs to another user`;
    if ((stat.mode & 0o077) !== 0) {
        if (!fix) return `${dir} can be entered by other users`;
        chmodSync(dir, 0o700);
    }
    return undefined;
}

export type LockResult =
    | { acquired: true; lock: HeldLock }
    | { acquired: false; holder: DaemonLock }
    /** A lock no one can read was just made: another starter is writing it. */
    | { acquired: false; holder?: undefined };

export interface HeldLock {
    readonly nonce: string;
    readonly file: string;
    /** Whether the lock file still names this holder. */
    stillMine(): boolean;
    /** Removes the lock, only while it is still this holder's. */
    release(): void;
}

export interface LockOptions {
    pid?: number;
    nonce?: string;
    now?: () => Date;
    alive?: (pid: number) => boolean;
}

export const newNonce = (): string => randomBytes(18).toString("base64url");

function writeLock(file: string, text: string): boolean {
    let fd: number;
    try {
        fd = openSync(
            file,
            constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
            0o600,
        );
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
    }
    try {
        writeSync(fd, text);
        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
    return true;
}

function ageMs(file: string, now: number): number | undefined {
    try {
        return now - lstatSync(file).mtimeMs;
    } catch {
        return undefined;
    }
}

/** Makes `lock.takeover`, or says why not: another taker is at work (or left it moments ago). */
function takeoverMutex(file: string, pid: number, alive: (pid: number) => boolean, now: number): boolean {
    const mutex = `${file}.takeover`;
    if (writeLock(mutex, `${JSON.stringify({ pid })}\n`)) return true;
    const holder = readLockFile(mutex, true);
    const age = ageMs(mutex, now);
    if (age === undefined) return false;
    if ((holder === undefined || !alive(holder.pid)) && age > STALE_TAKEOVER_MS) {
        try {
            unlinkSync(mutex);
        } catch {
            // Another taker removed it first.
        }
    }
    return false;
}

/**
 * Removes a dead holder's lock, one taker at a time. False when another taker is at work: the caller waits and looks
 * again.
 */
function takeOver(file: string, pid: number, alive: (pid: number) => boolean, now: number): boolean {
    if (!takeoverMutex(file, pid, alive, now)) return false;
    try {
        // Judged again under the mutex: only a taker removes a lock, and no other taker is at work now.
        const judged = readLockFile(file);
        const age = ageMs(file, now);
        if (age === undefined) return true;
        if (judged !== undefined && alive(judged.pid)) return true;
        if (judged === undefined && age < UNREADABLE_GRACE_MS) return true;
        const aside = `${file}.stale.${randomBytes(6).toString("hex")}`;
        try {
            renameSync(file, aside);
        } catch {
            return true;
        }
        const moved = readLockFile(aside);
        if (moved?.nonce !== judged?.nonce) {
            // Not the lock that was judged (a starter made one in the meantime): it goes back.
            try {
                linkSync(aside, file);
            } catch {
                // A starter made another; the O_EXCL that follows sorts it out.
            }
        }
        try {
            unlinkSync(aside);
        } catch {
            // Gone already.
        }
        return true;
    } finally {
        try {
            unlinkSync(`${file}.takeover`);
        } catch {
            // Removed as stale by another taker: only after it was old and this process was gone.
        }
    }
}

/** Takes the daemon lock of a state folder. The folder is made and checked first. */
export function acquireLock(stateDir: string, options: LockOptions = {}): LockResult {
    ensureDaemonDir(stateDir);
    const file = daemonPaths(stateDir).lock;
    const pid = options.pid ?? process.pid;
    const nonce = options.nonce ?? newNonce();
    const alive = options.alive ?? pidAlive;
    const now = options.now ?? (() => new Date());
    const text = `${JSON.stringify({ version: 1, pid, nonce, startedAt: now().toISOString() })}\n`;
    for (let attempt = 0; attempt < TRIES; attempt++) {
        if (writeLock(file, text)) return { acquired: true, lock: heldLock(stateDir, file, nonce) };
        const holder = readDaemonLock(stateDir);
        if (holder !== undefined && alive(holder.pid)) return { acquired: false, holder };
        if (holder === undefined) {
            const age = ageMs(file, now().getTime());
            if (age === undefined) continue;
            if (age < UNREADABLE_GRACE_MS) return { acquired: false };
        }
        if (!takeOver(file, pid, alive, now().getTime())) pause(TAKEOVER_WAIT_MS);
    }
    const holder = readDaemonLock(stateDir);
    return holder === undefined ? { acquired: false } : { acquired: false, holder };
}

function heldLock(stateDir: string, file: string, nonce: string): HeldLock {
    const stillMine = (): boolean => readDaemonLock(stateDir)?.nonce === nonce;
    return {
        nonce,
        file,
        stillMine,
        release() {
            if (!stillMine()) return;
            try {
                unlinkSync(file);
            } catch {
                // Gone already.
            }
        },
    };
}
