// One daemon per state folder: the O_EXCL lock, its takeover from a process that is gone, and never from one that lives.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { daemonPaths, pidAlive, readDaemonLock } from "../src/files.ts";
import { acquireLock, DaemonFolderError, ensureDaemonDir } from "../src/lock.ts";
import { deadPid, sleeper, stateFolder } from "./support.ts";

const LOCK_MODULE = pathToFileURL(path.join(import.meta.dirname, "../src/lock.ts")).href;

function writeLockOf(stateDir: string, pid: number): void {
    ensureDaemonDir(stateDir);
    const file = daemonPaths(stateDir).lock;
    writeFileSync(file, JSON.stringify({ version: 1, pid, nonce: "x".repeat(24), startedAt: "" }), { mode: 0o600 });
}

/** Starts `count` processes that all take the lock at the same moment, hold it a while, and say whether they got it. */
async function race(stateDir: string, count: number): Promise<boolean[]> {
    const script = [
        `import { acquireLock } from ${JSON.stringify(LOCK_MODULE)};`,
        "const at = Number(process.argv[1]);",
        "while (Date.now() < at) {}",
        "const result = acquireLock(process.argv[2]);",
        "process.stdout.write(JSON.stringify(result.acquired));",
        // The winner holds the lock until every racer has tried: a winner that ended would leave a lock to take over.
        "setTimeout(() => {}, 1500);",
    ].join("\n");
    const at = Date.now() + 800;
    const runs = Array.from({ length: count }, () => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, String(at), stateDir], {
            stdio: ["ignore", "pipe", "inherit"],
        });
        let out = "";
        child.stdout.on("data", (chunk) => {
            out += chunk;
        });
        return new Promise<boolean>((resolve, reject) =>
            child.once("exit", (code) =>
                code === 0 ? resolve(JSON.parse(out) as boolean) : reject(new Error(`exit ${code}`)),
            ),
        );
    });
    return Promise.all(runs);
}

describe("the daemon lock", () => {
    test("the first taker holds it, with its pid and a nonce, in a private file", () => {
        const dir = stateFolder();
        const result = acquireLock(dir);
        assert.equal(result.acquired, true);
        assert.ok(result.acquired);
        const held = readDaemonLock(dir);
        assert.equal(held?.pid, process.pid);
        assert.equal(held?.nonce, result.lock.nonce);
        assert.equal(lstatSync(daemonPaths(dir).lock).mode & 0o777, 0o600);
        assert.equal(lstatSync(daemonPaths(dir).dir).mode & 0o777, 0o700);
        const second = acquireLock(dir);
        assert.equal(second.acquired, false);
        assert.equal(second.holder?.pid, process.pid);
        result.lock.release();
        assert.equal(existsSync(daemonPaths(dir).lock), false);
    });

    test("a live process's lock is never taken, and the process is left alone", () => {
        const dir = stateFolder();
        const other = sleeper();
        writeLockOf(dir, other.pid);
        const result = acquireLock(dir);
        assert.equal(result.acquired, false);
        assert.equal(result.holder?.pid, other.pid);
        assert.equal(pidAlive(other.pid), true);
        assert.equal(readDaemonLock(dir)?.pid, other.pid);
    });

    test("a gone process's lock is taken over, and nothing of it is left aside", () => {
        const dir = stateFolder();
        writeLockOf(dir, deadPid());
        const result = acquireLock(dir);
        assert.equal(result.acquired, true);
        assert.equal(readDaemonLock(dir)?.pid, process.pid);
        assert.deepEqual(
            readdirSync(daemonPaths(dir).dir).filter((name) => name.startsWith("lock.")),
            [],
        );
    });

    test("a lock no one can read yet is a starter writing it; an old one is taken over", () => {
        const dir = stateFolder();
        ensureDaemonDir(dir);
        const file = daemonPaths(dir).lock;
        writeFileSync(file, "", { mode: 0o600 });
        const busy = acquireLock(dir);
        assert.equal(busy.acquired, false);
        assert.equal(busy.holder, undefined);
        const old = new Date(Date.now() - 60_000);
        utimesSync(file, old, old);
        assert.equal(acquireLock(dir).acquired, true);
    });

    test("a release does not remove a lock that is no longer this holder's", () => {
        const dir = stateFolder();
        const result = acquireLock(dir);
        assert.ok(result.acquired);
        writeLockOf(dir, deadPid());
        assert.equal(result.lock.stillMine(), false);
        result.lock.release();
        assert.equal(existsSync(daemonPaths(dir).lock), true);
    });

    test("of eight starters at once, exactly one gets it", async () => {
        const dir = stateFolder();
        ensureDaemonDir(dir);
        const results = await race(dir, 8);
        assert.equal(results.filter(Boolean).length, 1, JSON.stringify(results));
    });

    test("of eight starters at once over a stale lock, exactly one gets it", async () => {
        const dir = stateFolder();
        writeLockOf(dir, deadPid());
        const results = await race(dir, 8);
        assert.equal(results.filter(Boolean).length, 1, JSON.stringify(results));
        assert.deepEqual(
            readdirSync(daemonPaths(dir).dir).filter((name) => name.startsWith("lock.")),
            [],
        );
    });
});

describe("the daemon's folder", () => {
    test("it is made 0700, and one others may enter is narrowed", () => {
        const dir = stateFolder();
        const made = ensureDaemonDir(dir);
        assert.equal(lstatSync(made).mode & 0o777, 0o700);
        chmodSync(made, 0o755);
        ensureDaemonDir(dir);
        assert.equal(lstatSync(made).mode & 0o777, 0o700);
    });

    test("a link in its place is refused", () => {
        const dir = stateFolder();
        const elsewhere = path.join(path.dirname(dir), "elsewhere");
        mkdirSync(elsewhere, { mode: 0o700 });
        mkdirSync(dir, { mode: 0o700 });
        symlinkSync(elsewhere, daemonPaths(dir).dir);
        assert.throws(() => acquireLock(dir), DaemonFolderError);
        assert.deepEqual(readdirSync(elsewhere), []);
    });
});
