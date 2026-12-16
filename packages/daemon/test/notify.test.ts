// Desktop notifications: pure command builders for Linux and macOS, headless/WSL/Windows silence, safe environment
// and PATH, injection safety, coalescing and caps, and the event filters (stopped never notifies).
import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, test } from "node:test";
import type { RunRecord, WatchRecord } from "@clawdbuilder/jig-protocol";
import {
    DesktopNotifier,
    desktopCommand,
    runNotification,
    safeLine,
    safeSearchPath,
    watchNotification,
} from "../src/notify.ts";
import type { DaemonNotification } from "../src/notify.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function fakeSpawn(): {
    calls: Array<{ command: string; args: string[]; options: SpawnOptions }>;
    spawn: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
} {
    const calls: Array<{ command: string; args: string[]; options: SpawnOptions }> = [];
    return {
        calls,
        spawn: (command, args, options) => {
            calls.push({ command, args: [...args], options });
            const child = new EventEmitter() as ChildProcess & { unref: () => void; kill: () => boolean };
            child.unref = () => {};
            child.kill = () => true;
            return child;
        },
    };
}

const DISPLAY_ENV: NodeJS.ProcessEnv = {
    HOME: "/home/dev",
    USER: "dev",
    PATH: "/usr/bin:/bin",
    LANG: "C.UTF-8",
    DISPLAY: ":1",
    SSH_AUTH_SOCK: "/run/user/1000/ssh.sock",
    GNUPGHOME: "/home/dev/.gnupg",
    PASSWORD_STORE_DIR: "/home/dev/.password-store",
    JIG_STATE_DIR: "/home/dev/.local/state/jig",
    NODE_OPTIONS: "--require evil.js",
    LD_PRELOAD: "/tmp/evil.so",
    AWS_SECRET_ACCESS_KEY: "secret",
};

function watchRecord(over: Partial<WatchRecord> = {}): WatchRecord {
    const at = "2026-12-11T12:00:00.000Z";
    return {
        version: 1,
        id: "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e",
        kind: "ops-ci",
        plugin: "ops",
        tool: "ci",
        environment: "test",
        title: "pull request #12 of orders-api",
        status: "done",
        startedAt: at,
        updatedAt: at,
        timeoutAt: at,
        polls: 1,
        errors: 0,
        intervalMs: 1000,
        spec: {},
        endedAt: at,
        result: { outcome: "passed", summary: "all passed" },
        ...over,
    };
}

function runRecord(over: Partial<RunRecord> = {}): RunRecord {
    const at = "2026-12-11T12:00:00.000Z";
    return {
        version: 1,
        runId: "1c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e",
        agent: "fake",
        ticket: { key: "ABC-1" },
        ticketLock: ":ABC-1",
        repo: "/work/orders-api",
        profile: {},
        status: "completed",
        createdAt: at,
        updatedAt: at,
        startedBy: { via: "cli" },
        ...over,
    };
}

describe("the notification events", () => {
    test("watch ended, paused and stalled; never a stopped watch", () => {
        assert.deepEqual(watchNotification("ended", watchRecord()), {
            kind: "watch",
            action: "ended",
            title: "pull request #12 of orders-api",
            outcome: "passed",
        });
        assert.equal(
            watchNotification("ended", watchRecord({ result: { outcome: "stopped", summary: "stopped" } })),
            undefined,
        );
        assert.deepEqual(
            watchNotification(
                "paused",
                watchRecord({ status: "paused", paused: { at: "x", code: "locked", reason: "locked" } }),
            ),
            { kind: "watch", action: "paused", title: "pull request #12 of orders-api", code: "locked" },
        );
        assert.deepEqual(watchNotification("stalled", watchRecord()), {
            kind: "watch",
            action: "stalled",
            title: "pull request #12 of orders-api",
        });
    });

    test("run completed or failed; never stopped", () => {
        assert.deepEqual(runNotification(runRecord()), {
            kind: "run",
            ticket: "ABC-1",
            agent: "fake",
            status: "completed",
        });
        assert.deepEqual(runNotification(runRecord({ status: "failed", exitReason: "stream-cap" })), {
            kind: "run",
            ticket: "ABC-1",
            agent: "fake",
            status: "failed",
            exitReason: "stream-cap",
        });
        assert.equal(runNotification(runRecord({ status: "stopped" })), undefined);
        assert.equal(runNotification(runRecord({ status: "running" })), undefined);
    });
});

describe("the platform command", () => {
    test("Linux uses notify-send with -- and a minimal environment", () => {
        const command = desktopCommand(
            { title: "Jig watch passed", body: "orders-api" },
            { platform: "linux", env: DISPLAY_ENV, wsl: false },
        );
        assert.equal(command?.command, "notify-send");
        assert.deepEqual(command?.args, ["--", "Jig watch passed", "orders-api"]);
        assert.equal(command?.env.PATH, "/usr/bin:/bin");
        assert.equal(command?.env.DISPLAY, ":1");
        assert.equal(command?.env.HOME, "/home/dev");
        for (const forbidden of [
            "SSH_AUTH_SOCK",
            "GNUPGHOME",
            "PASSWORD_STORE_DIR",
            "JIG_STATE_DIR",
            "NODE_OPTIONS",
            "LD_PRELOAD",
            "AWS_SECRET_ACCESS_KEY",
        ]) {
            assert.equal(command?.env[forbidden], undefined, forbidden);
        }
    });

    test("headless Linux, WSL and Windows are silent", () => {
        const base = { ...DISPLAY_ENV };
        for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"]) delete base[key];
        assert.equal(desktopCommand({ title: "t", body: "b" }, { platform: "linux", env: base }), undefined);
        assert.equal(
            desktopCommand(
                { title: "t", body: "b" },
                { platform: "linux", env: { ...DISPLAY_ENV, WSL_DISTRO_NAME: "Ubuntu" } },
            ),
            undefined,
        );
        assert.equal(
            desktopCommand({ title: "t", body: "b" }, { platform: "linux", env: DISPLAY_ENV, wsl: true }),
            undefined,
        );
        assert.equal(desktopCommand({ title: "t", body: "b" }, { platform: "win32", env: DISPLAY_ENV }), undefined);
    });

    test("a safe PATH drops agent-writable folders and relative entries", () => {
        const pathValue = ["relative", "/work/repo/bin", "/usr/bin", "/bin"].join(":");
        const safe = safeSearchPath(pathValue, ["/work/repo"]);
        assert.equal(safe, "/usr/bin:/bin");
        const command = desktopCommand(
            { title: "t", body: "b" },
            { platform: "linux", env: { ...DISPLAY_ENV, PATH: pathValue }, wsl: false, agentFolders: ["/work/repo"] },
        );
        assert.equal(command?.env.PATH, "/usr/bin:/bin");
        assert.equal(
            desktopCommand(
                { title: "t", body: "b" },
                { platform: "linux", env: { ...DISPLAY_ENV, PATH: "" }, wsl: false },
            ),
            undefined,
        );
    });

    test("macOS passes arguments to osascript as argv, never interpolated", () => {
        const payload = `"; do shell script "touch /tmp/x"\n$(id) 'quote'`;
        const command = desktopCommand(
            { title: "Jig watch failed", body: payload },
            { platform: "darwin", env: DISPLAY_ENV },
        );
        assert.equal(command?.command, "/usr/bin/osascript");
        assert.deepEqual(command?.args.slice(0, 8), [
            "-e",
            "on run argv",
            "-e",
            "display notification (item 2 of argv) with title (item 1 of argv)",
            "-e",
            "end run",
            "--",
            "Jig watch failed",
        ]);
        assert.equal(command?.args[8], payload);
        assert.equal(command?.env.SSH_AUTH_SOCK, undefined);
        assert.equal(command?.env.JIG_STATE_DIR, undefined);
    });

    test("safeLine strips terminal sequences, control and bidi characters, one line, capped", () => {
        const dirty = `\u001b[31mred\u001b]0;title\u0007\nline\u202eline\u202e${"x".repeat(300)}`;
        const clean = safeLine(dirty, 40);
        assert.equal(clean.length, 40);
        assert.ok(clean.endsWith("…"));
        assert.ok(!clean.includes("\u001b"));
        assert.ok(!clean.includes("\n"));
        assert.ok(!clean.includes("\u202e"));
        assert.equal(safeLine("  a \t b  ", 20), "a b");
    });
});

describe("the notifier", () => {
    test("coalesces a burst of paused watches into one popup, with shell false and no secrets", async () => {
        const fake = fakeSpawn();
        const notifier = new DesktopNotifier({
            platform: "linux",
            env: DISPLAY_ENV,
            wsl: false,
            spawn: fake.spawn,
            coalesceMs: 15,
            minGapMs: 0,
            maxPerMinute: 20,
        });
        const burst: DaemonNotification[] = Array.from({ length: 16 }, (_, n) => ({
            kind: "watch",
            action: "paused",
            title: `watch ${n}`,
            code: "locked",
        }));
        for (const event of burst) notifier.notify(event);
        await sleep(60);
        assert.equal(fake.calls.length, 1);
        const [call] = fake.calls;
        assert.equal(call?.command, "notify-send");
        assert.equal(call?.args[0], "--");
        assert.equal(call?.args[1], "Jig: 16 updates");
        assert.match(call?.args[2] ?? "", /16 watches paused \(locked\)/);
        assert.equal(call?.options.shell, false);
        assert.equal(call?.options.stdio, "ignore");
        assert.equal(call?.options.cwd, "/");
        assert.equal((call?.options.env as Record<string, string> | undefined)?.SSH_AUTH_SOCK, undefined);
        notifier.close();
    });

    test("a single event names the watch, outcome and code without its summary", async () => {
        const fake = fakeSpawn();
        const notifier = new DesktopNotifier({
            platform: "linux",
            env: DISPLAY_ENV,
            wsl: false,
            spawn: fake.spawn,
            coalesceMs: 5,
            minGapMs: 0,
        });
        notifier.notify(watchNotification("ended", watchRecord()) as DaemonNotification);
        await sleep(30);
        assert.equal(fake.calls.length, 1);
        assert.equal(fake.calls[0]?.args[1], "Jig watch passed");
        assert.equal(fake.calls[0]?.args[2], "pull request #12 of orders-api");
        assert.ok(!(fake.calls[0]?.args.join(" ") ?? "").includes("all passed"));
        notifier.close();
    });

    test("caps the rate and logs only the count", async () => {
        const logs: string[] = [];
        const fake = fakeSpawn();
        const notifier = new DesktopNotifier({
            platform: "linux",
            env: DISPLAY_ENV,
            wsl: false,
            spawn: fake.spawn,
            coalesceMs: 5,
            minGapMs: 0,
            maxPerMinute: 2,
            windowMs: 10_000,
            log: (message) => logs.push(message),
        });
        for (let n = 0; n < 3; n++) {
            notifier.notify({ kind: "watch", action: "stalled", title: `watch ${n}` });
            await sleep(25);
        }
        assert.equal(fake.calls.length, 2);
        assert.ok(logs.some((line) => /dropped 1 over the rate cap/.test(line)));
        notifier.close();
    });

    test("close drops pending timers, and a spawn error never throws", async () => {
        const fake = fakeSpawn();
        const notifier = new DesktopNotifier({
            platform: "linux",
            env: DISPLAY_ENV,
            wsl: false,
            spawn: fake.spawn,
            coalesceMs: 20,
            minGapMs: 0,
        });
        notifier.notify({ kind: "watch", action: "stalled", title: "one" });
        notifier.close();
        await sleep(50);
        assert.equal(fake.calls.length, 0);

        const broken = new DesktopNotifier({
            platform: "linux",
            env: DISPLAY_ENV,
            wsl: false,
            spawn: () => {
                throw new Error("spawn failed");
            },
            coalesceMs: 5,
            minGapMs: 0,
        });
        broken.notify({ kind: "watch", action: "stalled", title: "one" });
        await sleep(25);
        broken.close();
    });
});
