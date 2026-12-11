// The daemon's files as the light commands read them: without a socket, only what is whole, private and this user's.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import {
    DAEMON_PROTOCOL,
    daemonFileStatus,
    daemonPaths,
    readDaemonLock,
    readDaemonState,
    socketPathProblem,
} from "../src/files.ts";
import { deadPid, stateFolder } from "./support.ts";

function state(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        version: 1,
        pid: process.pid,
        nonce: "n".repeat(24),
        origin: "http://localhost:4321",
        port: 4321,
        stateDir: "/s",
        configDir: "/c",
        cliVersion: "1.2.3",
        protocol: DAEMON_PROTOCOL,
        startedAt: "2026-12-11T10:00:00.000Z",
        ...over,
    };
}

function put(file: string, value: unknown, mode = 0o600): void {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), { mode });
    chmodSync(file, mode);
}

describe("the control socket's path", () => {
    test("it must be shorter than sun_path: 108 bytes on Linux, 104 on macOS", () => {
        const of = (bytes: number) => `/${"a".repeat(bytes - 1)}`;
        assert.equal(socketPathProblem(of(107), "linux"), undefined);
        assert.match(socketPathProblem(of(108), "linux") ?? "", /108 bytes\).*shorter than 108.*JIG_STATE_DIR/);
        assert.equal(socketPathProblem(of(103), "darwin"), undefined);
        assert.match(socketPathProblem(of(104), "darwin") ?? "", /shorter than 104 bytes.*JIG_STATE_DIR/);
    });

    test("bytes count, not characters", () => {
        assert.notEqual(socketPathProblem(`/${"é".repeat(54)}`, "linux"), undefined);
    });

    test("it never offers another folder, such as /tmp", () => {
        assert.doesNotMatch(socketPathProblem(`/${"a".repeat(200)}`, "linux") ?? "", /\/tmp/);
    });
});

describe("state.json and the lock", () => {
    test("a whole, private state.json is read; anything else is not", () => {
        const dir = stateFolder();
        const file = daemonPaths(dir).state;
        put(file, state());
        assert.equal(readDaemonState(dir)?.pid, process.pid);
        const broken: Record<string, unknown>[] = [
            state({ version: 2 }),
            state({ pid: -1 }),
            state({ nonce: "short" }),
            state({ origin: "http://evil.example.com:4321" }),
            state({ port: 4322 }),
            state({ protocol: "1" }),
            state({ configDir: "two\nlines" }),
        ];
        for (const value of broken) {
            put(file, value);
            assert.equal(readDaemonState(dir), undefined, JSON.stringify(value));
        }
        put(file, state(), 0o644);
        assert.equal(readDaemonState(dir), undefined, "a file others may read is not the daemon's");
        put(file, "{", 0o600);
        assert.equal(readDaemonState(dir), undefined);
    });

    test("a link in place of state.json is not followed", () => {
        const dir = stateFolder();
        const elsewhere = path.join(path.dirname(dir), "elsewhere.json");
        put(elsewhere, state());
        mkdirSync(daemonPaths(dir).dir, { recursive: true, mode: 0o700 });
        symlinkSync(elsewhere, daemonPaths(dir).state);
        assert.equal(readDaemonState(dir), undefined);
    });

    test("the files tell running, starting, stale and none apart", () => {
        const dir = stateFolder();
        assert.deepEqual(daemonFileStatus(dir), { status: "none" });
        const lock = { version: 1, pid: process.pid, nonce: "l".repeat(24), startedAt: "2026-12-11T10:00:00.000Z" };
        put(daemonPaths(dir).lock, lock);
        assert.equal(readDaemonLock(dir)?.pid, process.pid);
        assert.equal(daemonFileStatus(dir).status, "starting");
        put(daemonPaths(dir).state, state());
        assert.equal(daemonFileStatus(dir).status, "running");
        const gone = deadPid();
        put(daemonPaths(dir).state, state({ pid: gone }));
        put(daemonPaths(dir).lock, { ...lock, pid: gone });
        assert.deepEqual(daemonFileStatus(dir), { status: "stale", pid: gone });
    });
});
