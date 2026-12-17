// Short locks for the workflow state folder. Node has no `flock`, so a lock is a private file made with
// O_CREAT|O_EXCL: of any number of writers, the system lets exactly one create it. A lock left by a dead process, or one
// older than a generous limit, is taken over one taker at a time. No caller holds a lock across a network read, a test
// run or a person's answer.
import { randomBytes } from "node:crypto";
import {
    closeSync,
    constants,
    fsyncSync,
    linkSync,
    lstatSync,
    openSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeSync,
} from "node:fs";

/** A state write waits briefly so a busy caller gets a fast "call it again"; the holds publisher is already after a state
 *  write and waits much longer rather than failing that action. */
const SYNC_WAIT_MS = 3000;
const ASYNC_WAIT_MS = 60_000;
const POLL_MS = 10;
/** A lock older than this belongs to a run that is gone or hopelessly stuck, even if its pid is alive. */
const STALE_LOCK_MS = 5 * 60_000;
/** A takeover takes microseconds: one left behind by a taker that died is removed after this. */
const STALE_TAKEOVER_MS = 30_000;

interface Holder {
    pid: number;
    at: string;
    nonce: string;
}

export interface HeldFileLock {
    /** Removes the lock, only while it is still this holder's. */
    release(): void;
}

function newHolder(): Holder {
    return { pid: process.pid, at: new Date().toISOString(), nonce: randomBytes(12).toString("base64url") };
}

function pauseSync(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
}

function readHolder(file: string): Holder | undefined {
    let text: string;
    try {
        text = readFileSync(file, "utf8");
    } catch {
        return undefined;
    }
    try {
        const value = JSON.parse(text) as unknown;
        if (typeof value !== "object" || value === null) return undefined;
        const { pid, at, nonce } = value as Record<string, unknown>;
        if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
        return {
            pid,
            at: typeof at === "string" ? at : "",
            nonce: typeof nonce === "string" ? nonce : "",
        };
    } catch {
        return undefined;
    }
}

function writeLock(file: string, holder: Holder): boolean {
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
        writeSync(fd, `${JSON.stringify(holder)}\n`);
        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
    return true;
}

function heldLock(file: string, nonce: string): HeldFileLock {
    let released = false;
    return {
        release() {
            if (released) return;
            released = true;
            if (readHolder(file)?.nonce !== nonce) return;
            try {
                unlinkSync(file);
            } catch {
                // Gone already.
            }
        },
    };
}

function isStale(file: string, holder: Holder | undefined, now: number, alive: (pid: number) => boolean): boolean {
    let modified: number;
    try {
        modified = lstatSync(file).mtimeMs;
    } catch {
        return false;
    }
    if (now - modified > STALE_LOCK_MS) return true;
    if (holder === undefined) return false;
    const recorded = Date.parse(holder.at);
    if (Number.isFinite(recorded) && now - recorded > STALE_LOCK_MS) return true;
    return !alive(holder.pid);
}

/** Removes a stale lock one taker at a time, so a fresh lock made by another writer is never removed. */
function breakStale(file: string, now: number, alive: (pid: number) => boolean): void {
    const takeover = `${file}.takeover`;
    const mine = newHolder();
    if (!writeLock(takeover, mine)) {
        const holder = readHolder(takeover);
        try {
            const age = now - lstatSync(takeover).mtimeMs;
            if (age > STALE_TAKEOVER_MS && (holder === undefined || !alive(holder.pid))) unlinkSync(takeover);
        } catch {
            // The other taker just removed it.
        }
        return;
    }
    try {
        const judged = readHolder(file);
        if (!isStale(file, judged, now, alive)) return;
        const aside = `${file}.stale.${randomBytes(6).toString("hex")}`;
        try {
            renameSync(file, aside);
        } catch {
            return;
        }
        const moved = readHolder(aside);
        if ((moved?.nonce ?? "") !== (judged?.nonce ?? "")) {
            try {
                linkSync(aside, file);
            } catch {
                // A newer writer made another; O_EXCL decides next.
            }
        }
        try {
            unlinkSync(aside);
        } catch {
            // Gone already.
        }
    } finally {
        try {
            unlinkSync(takeover);
        } catch {
            // Removed as stale by another taker.
        }
    }
}

function attempt(file: string, now: number, alive: (pid: number) => boolean): HeldFileLock | undefined {
    const holder = newHolder();
    if (writeLock(file, holder)) return heldLock(file, holder.nonce);
    const current = readHolder(file);
    if (isStale(file, current, now, alive)) breakStale(file, now, alive);
    return undefined;
}

function busy(label: string): Error {
    return new Error(`${label} is busy: another workflow write holds its lock; call it again`);
}

/** Takes a lock, waiting only synchronously for a short while. Never call this while awaiting anything. */
export function acquireFileLock(file: string, label: string): HeldFileLock {
    const deadline = Date.now() + SYNC_WAIT_MS;
    for (;;) {
        const now = Date.now();
        const lock = attempt(file, now, pidAlive);
        if (lock !== undefined) return lock;
        if (now >= deadline) throw busy(label);
        pauseSync(POLL_MS);
    }
}

/** Takes a lock without blocking the event loop while waiting, for the holds file's async publisher. */
export async function acquireFileLockAsync(file: string, label: string): Promise<HeldFileLock> {
    const deadline = Date.now() + ASYNC_WAIT_MS;
    for (;;) {
        const now = Date.now();
        const lock = attempt(file, now, pidAlive);
        if (lock !== undefined) return lock;
        if (now >= deadline) throw busy(label);
        await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
    }
}
