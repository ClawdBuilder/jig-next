// The daemon from start to stop, with a stand-in workbench: its files and their modes, the control socket and its token,
// the client's checks of whoever answers, and every reason a start is refused, each leaving nothing behind.
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import type { Server } from "node:net";
import path from "node:path";
import { describe, test } from "node:test";
import { connectDaemon } from "../src/client.ts";
import type { DaemonClientError } from "../src/client.ts";
import { DEFAULT_SPILL_DAYS } from "../src/config.ts";
import { DAEMON_PROTOCOL, daemonPaths, readDaemonState } from "../src/files.ts";
import { ensureDaemonDir } from "../src/lock.ts";
import { startDaemon } from "../src/serve.ts";
import type { DaemonStartError, StartDaemonOptions } from "../src/serve.ts";
import { fakeUi, sleeper, stateFolder } from "./support.ts";

const settings = { maintenance: { spillDays: DEFAULT_SPILL_DAYS } };

function options(stateDir: string, ui = fakeUi(), over: Partial<StartDaemonOptions> = {}): StartDaemonOptions {
    return {
        stateDir,
        configDir: "/home/dev/.config/jig",
        cliVersion: "9.9.9",
        settings,
        loadUi: async () => ui.module,
        source: () => ({}) as never,
        ...over,
    };
}

/** What is left in the daemon's folder, the log aside. */
const leftOver = (stateDir: string): string[] => {
    const { dir } = daemonPaths(stateDir);
    return existsSync(dir) ? readdirSync(dir).filter((name) => !name.startsWith("daemon.log")) : [];
};

/** One raw request line, and the reply line. */
function rawRequest(socket: string, line: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const connection = connect(socket, () => connection.write(line));
        let reply = "";
        connection.on("data", (chunk) => {
            reply += chunk;
        });
        connection.on("end", () => resolve(reply));
        connection.on("error", reject);
    });
}

describe("a daemon from start to stop", () => {
    test("its files are private, it answers its client, and a stop removes all of them, the lock last", async () => {
        const dir = stateFolder();
        const ui = fakeUi();
        const daemon = await startDaemon(options(dir, ui, { port: 4800 }));
        const paths = daemonPaths(dir);
        assert.equal(daemon.state.origin, "http://localhost:4800");
        assert.equal(ui.started[0]?.port, 4800);
        assert.equal(ui.started[0]?.open, false);
        assert.deepEqual(ui.started[0]?.approvals, { stateDir: dir });
        assert.equal(lstatSync(paths.dir).mode & 0o777, 0o700);
        assert.ok(lstatSync(paths.socket).isSocket());
        for (const file of [paths.socket, paths.token, paths.state, paths.lock]) {
            assert.equal(lstatSync(file).mode & 0o777, 0o600, file);
        }
        assert.deepEqual(readDaemonState(dir), daemon.state);

        const client = await connectDaemon(dir);
        assert.equal(client.hello.nonce, daemon.state.nonce);
        assert.equal(client.hello.protocol, DAEMON_PROTOCOL);
        assert.equal(client.hello.cliVersion, "9.9.9");
        assert.equal(client.hello.configDir, "/home/dev/.config/jig");
        const status = await client.status();
        assert.equal(status.listeners, 2);
        assert.equal(status.maintenance?.spills, 0);
        assert.deepEqual(await client.mintBootUrl({ open: false }), {
            origin: "http://localhost:4800",
            url: "http://localhost:4800/#t=boot1",
            opened: false,
        });
        assert.deepEqual(ui.opened, []);

        assert.deepEqual(await client.stop(), { stopping: true });
        assert.equal(await daemon.stopped, "control");
        assert.equal(ui.closes(), 1);
        assert.deepEqual(leftOver(dir), []);
    });

    test("a new address is opened in the browser by the daemon's opener when asked", async () => {
        const dir = stateFolder();
        const ui = fakeUi();
        const opened: string[] = [];
        const daemon = await startDaemon(
            options(dir, ui, {
                openUrl: async (_ui, url) => {
                    opened.push(url);
                    return true;
                },
            }),
        );
        const client = await connectDaemon(dir);
        const minted = await client.mintBootUrl({ open: true });
        assert.equal(minted.opened, true);
        assert.deepEqual(opened, [minted.url]);
        await daemon.stop();
        assert.deepEqual(leftOver(dir), []);
    });

    test("a request without the token is refused before its method is looked at", async () => {
        const dir = stateFolder();
        const daemon = await startDaemon(options(dir));
        const socket = daemonPaths(dir).socket;
        const reply = JSON.parse(
            await rawRequest(socket, `${JSON.stringify({ id: 7, token: "guess", method: "stop" })}\n`),
        );
        assert.deepEqual(reply, { id: 7, ok: false, error: { code: "unauthorized", message: "wrong token" } });
        const junk = JSON.parse(await rawRequest(socket, "not json\n"));
        assert.equal(junk.error.code, "bad-request");
        assert.equal(existsSync(daemonPaths(dir).state), true, "the daemon still runs");
        await daemon.stop("signal");
        assert.deepEqual(leftOver(dir), []);
    });

    test("a second start is refused while the first runs, naming it", async () => {
        const dir = stateFolder();
        const first = await startDaemon(options(dir));
        await assert.rejects(startDaemon(options(dir)), (error: DaemonStartError) => {
            assert.equal(error.code, "running");
            assert.match(error.message, /already runs .*pid \d+, http:\/\/localhost:4321/);
            return true;
        });
        assert.equal(existsSync(daemonPaths(dir).state), true);
        await first.stop();
    });
});

describe("what the client checks", () => {
    /** state.json and a token as a daemon writes them, for a listener of the test's own. */
    function forge(dir: string, nonce: string): void {
        ensureDaemonDir(dir);
        const paths = daemonPaths(dir);
        const state = {
            version: 1,
            pid: process.pid,
            nonce,
            origin: "http://localhost:4321",
            port: 4321,
            stateDir: dir,
            configDir: "/c",
            cliVersion: "9.9.9",
            protocol: DAEMON_PROTOCOL,
            startedAt: "2026-12-11T10:00:00.000Z",
        };
        writeFileSync(paths.state, JSON.stringify(state), { mode: 0o600 });
        writeFileSync(paths.token, "k".repeat(43), { mode: 0o600 });
    }

    const listen = (socket: string, onLine: (line: string, reply: (text: string) => void) => void): Promise<Server> =>
        new Promise((resolve) => {
            const server = createServer((connection) => {
                connection.on("data", (chunk) => onLine(String(chunk), (text) => connection.end(text)));
            });
            server.listen(socket, () => resolve(server));
        });

    test("a listener whose hello gives another nonce is not the daemon", async () => {
        const dir = stateFolder();
        forge(dir, "a".repeat(24));
        const server = await listen(daemonPaths(dir).socket, (line, reply) => {
            const { id } = JSON.parse(line);
            const hello = {
                pid: process.pid,
                nonce: "b".repeat(24),
                protocol: DAEMON_PROTOCOL,
                cliVersion: "9.9.9",
                stateDir: dir,
                configDir: "/c",
                origin: "http://localhost:4321",
                port: 4321,
                startedAt: "",
            };
            reply(`${JSON.stringify({ id, ok: true, result: hello })}\n`);
        });
        try {
            await assert.rejects(connectDaemon(dir), (error: DaemonClientError) => error.code === "wrong-daemon");
        } finally {
            server.close();
        }
    });

    test("a live process whose socket never answers is not answering", async () => {
        const dir = stateFolder();
        forge(dir, "a".repeat(24));
        const server = await listen(daemonPaths(dir).socket, () => {});
        try {
            await assert.rejects(
                connectDaemon(dir, { timeoutMs: 300 }),
                (error: DaemonClientError) => error.code === "not-answering",
            );
        } finally {
            server.close();
        }
    });

    test("a token others may read, or a folder others may enter, is refused before connecting", async () => {
        const dir = stateFolder();
        forge(dir, "a".repeat(24));
        const server = await listen(daemonPaths(dir).socket, () => assert.fail("nothing may be sent"));
        try {
            chmodSync(daemonPaths(dir).token, 0o644);
            await assert.rejects(connectDaemon(dir), (error: DaemonClientError) => error.code === "unsafe");
            chmodSync(daemonPaths(dir).token, 0o600);
            chmodSync(daemonPaths(dir).dir, 0o755);
            await assert.rejects(connectDaemon(dir), (error: DaemonClientError) => {
                assert.equal(error.code, "unsafe");
                assert.match(error.message, /0700/);
                return true;
            });
        } finally {
            server.close();
        }
    });

    test("no state.json is no daemon", async () => {
        await assert.rejects(connectDaemon(stateFolder()), (error: DaemonClientError) => error.code === "no-daemon");
    });
});

describe("a start that is refused leaves nothing behind", () => {
    test("a socket path too long for sun_path, before any file is made", async () => {
        const root = stateFolder();
        const dir = path.join(root, "x".repeat(120));
        await assert.rejects(startDaemon(options(dir)), (error: DaemonStartError) => {
            assert.equal(error.code, "socket-path");
            assert.match(error.message, /JIG_STATE_DIR/);
            return true;
        });
        assert.equal(existsSync(dir), false);
    });

    test("Windows", async () => {
        const dir = stateFolder();
        await assert.rejects(startDaemon(options(dir, fakeUi(), { platform: "win32" })), { code: "unsupported" });
        assert.equal(existsSync(dir), false);
    });

    test("an open standalone workbench of another live process", async () => {
        const dir = stateFolder();
        const other = sleeper();
        mkdirSync(path.join(dir, "approvals"), { recursive: true, mode: 0o700 });
        const presence = path.join(dir, "approvals", "workbench.json");
        const note = { version: 1, pid: other.pid, origin: "http://localhost:5555", startedAt: "" };
        writeFileSync(presence, JSON.stringify(note), { mode: 0o600 });
        const ui = fakeUi();
        await assert.rejects(startDaemon(options(dir, ui)), (error: DaemonStartError) => {
            assert.equal(error.code, "workbench-open");
            assert.match(
                error.message,
                new RegExp(`pid ${other.pid}\\) is open at http://localhost:5555; close it first`),
            );
            return true;
        });
        assert.equal(ui.started.length, 0, "no workbench was started");
        assert.equal(existsSync(presence), true, "its note is left alone");
        assert.deepEqual(leftOver(dir), []);
    });

    test("a port in use, never another port instead", async () => {
        const dir = stateFolder();
        const taken = Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
        const ui = fakeUi({ fail: taken });
        await assert.rejects(startDaemon(options(dir, ui, { port: 4800 })), (error: DaemonStartError) => {
            assert.equal(error.code, "port-in-use");
            assert.match(error.message, /port 4800 .* in use/);
            return true;
        });
        assert.equal(ui.started.length, 1);
        assert.deepEqual(leftOver(dir), []);
    });

    test("a port that is not one", async () => {
        await assert.rejects(startDaemon(options(stateFolder(), fakeUi(), { port: 70_000 })), { code: "port" });
    });
});
