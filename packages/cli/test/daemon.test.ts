// `jig serve`, `jig daemon` and `jig ui` with a daemon: real processes for the signals and the background start, and a
// daemon of the test's own (with a stand-in workbench) for what `jig ui` checks before it attaches.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import path from "node:path";
import { after, describe, test } from "node:test";
import { daemonPaths, ensureDaemonDir, startDaemon } from "@clawdbuilder/jig-daemon";
import type { RunningDaemon, UiModule } from "@clawdbuilder/jig-daemon";
import { renderSystemdUnit, serviceLayout } from "@clawdbuilder/jig-daemon/service-files";
import { commandLineOf, looksLikeDaemon } from "../src/commands/daemon.ts";
import { daemonEntry, DaemonStartRefused } from "../src/commands/daemon-start.ts";
import { CLI_VERSION } from "../src/version.ts";
import { HEAVY_MODULES, loadedBy } from "./module-audit.ts";
import { machine } from "./support.ts";
import type { Machine } from "./support.ts";

const MAIN = path.resolve(import.meta.dirname, "../src/main.ts");
const linux = process.platform === "linux";

const children: ChildProcess[] = [];
after(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
});

/** Every file a daemon makes, and the workbench's presence note. */
function daemonFiles(m: Machine): string[] {
    const paths = daemonPaths(m.stateDir);
    return [paths.lock, paths.socket, paths.token, paths.state, path.join(m.stateDir, "approvals", "workbench.json")];
}

const exited = (child: ChildProcess): Promise<{ code: number | null; signal: string | null }> =>
    new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null)
            resolve({ code: child.exitCode, signal: child.signalCode });
        else child.once("exit", (code, signal) => resolve({ code, signal }));
    });

async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`waited ${ms} ms for ${what}`)), ms);
    });
    try {
        return await Promise.race([promise, late]);
    } finally {
        clearTimeout(timer);
    }
}

/** `jig serve` as a process of its own, once it has said where its workbench is. */
async function serving(m: Machine, args: string[], ipc = false): Promise<{ child: ChildProcess; said: any }> {
    const child = spawn(process.execPath, [MAIN, "serve", ...args], {
        cwd: m.cwd,
        env: m.env,
        stdio: ipc ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
    });
    children.push(child);
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk) => {
        out += chunk;
    });
    child.stderr?.on("data", (chunk) => {
        err += chunk;
    });
    const said = await within(
        new Promise<any>((resolve, reject) => {
            if (ipc) child.once("message", resolve);
            else {
                child.stdout?.on("data", () => {
                    try {
                        resolve(JSON.parse(out));
                    } catch {}
                });
            }
            child.once("exit", (code) => reject(new Error(`serve exited ${code}: ${out}${err}`)));
        }),
        20_000,
        "jig serve to start",
    );
    return { child, said };
}

/** A workbench that listens nowhere, for a daemon of the test's own. */
function fakeUi(): { module: UiModule; boots: () => number } {
    let boots = 0;
    const module = {
        openBrowserUrl: async () => false,
        startUi: async () => ({
            url: "http://localhost:4321/#t=first",
            origin: "http://localhost:4321",
            port: 4321,
            opened: Promise.resolve(false),
            bootUrl: () => `http://localhost:4321/#t=boot${++boots}`,
            listeners: () => 0,
            polling: () => false,
            close: async () => {},
        }),
    };
    return { module: module as unknown as UiModule, boots: () => boots };
}

async function ownDaemon(m: Machine, over: { configDir?: string; cliVersion?: string } = {}) {
    const ui = fakeUi();
    const daemon: RunningDaemon = await startDaemon({
        stateDir: m.stateDir,
        configDir: over.configDir ?? m.configDir,
        cliVersion: over.cliVersion ?? CLI_VERSION,
        settings: { maintenance: { spillDays: 14 } },
        loadUi: async () => ui.module,
        source: () => ({}) as never,
    });
    return { daemon, ui };
}

/** state.json and a token for `pid`, and a socket that takes connections and never answers. */
async function hungDaemon(m: Machine, pid: number): Promise<Server> {
    ensureDaemonDir(m.stateDir);
    const paths = daemonPaths(m.stateDir);
    const state = {
        version: 1,
        pid,
        nonce: "n".repeat(24),
        origin: "http://localhost:4321",
        port: 4321,
        stateDir: m.stateDir,
        configDir: m.configDir,
        cliVersion: CLI_VERSION,
        protocol: 1,
        startedAt: "2026-12-11T10:00:00.000Z",
    };
    writeFileSync(paths.state, JSON.stringify(state), { mode: 0o600 });
    writeFileSync(paths.token, "k".repeat(43), { mode: 0o600 });
    const server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(paths.socket, resolve));
    return server;
}

function sleeper(): ChildProcess & { pid: number } {
    const child = spawn("sleep", ["60"], { stdio: "ignore" });
    children.push(child);
    return child as ChildProcess & { pid: number };
}

describe("jig serve stops cleanly", () => {
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
        test(`in the foreground, on ${signal}, leaving none of its files`, async () => {
            const m = machine();
            const { child, said } = await serving(m, ["--json"]);
            assert.equal(said.stateDir, m.stateDir);
            assert.match(said.origin, /^http:\/\/localhost:\d+$/);
            for (const file of daemonFiles(m)) assert.equal(existsSync(file), true, file);
            child.kill(signal);
            assert.deepEqual(await within(exited(child), 10_000, `serve to stop on ${signal}`), {
                code: 0,
                signal: null,
            });
            assert.deepEqual(daemonFiles(m).filter(existsSync), []);
        });
    }

    test("as the daemon's child it says it is ready over IPC, ignores SIGHUP, and stops on SIGTERM", async () => {
        const m = machine();
        const { child, said } = await serving(m, ["--daemon-child"], true);
        assert.equal(said.ready, true);
        assert.equal(said.pid, child.pid);
        child.kill("SIGHUP");
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.equal(child.exitCode, null, "SIGHUP did not stop it");
        assert.equal(existsSync(daemonPaths(m.stateDir).state), true);
        child.kill("SIGTERM");
        assert.deepEqual(await within(exited(child), 10_000, "serve to stop on SIGTERM"), { code: 0, signal: null });
        assert.deepEqual(daemonFiles(m).filter(existsSync), []);
    });

    test("a wrong daemon section is refused before anything starts", async () => {
        const m = machine();
        m.settings({ daemon: { port: "high" } });
        const result = await m.run(["serve"]);
        assert.equal(result.code, 1);
        assert.match(result.stderr, /daemon\.port must be a whole number/);
        assert.equal(existsSync(daemonPaths(m.stateDir).dir), false);
        const service = await m.run(["serve", "--service"]);
        assert.equal(service.code, process.platform === "darwin" ? 0 : 78);
        assert.match(service.stderr, /daemon\.port must be a whole number/);
    });

    test("--service ignores SIGHUP, writes nothing to stdout and stops on SIGTERM", async () => {
        const m = machine();
        const env = { ...m.env, NODE_OPTIONS: "--max-old-space-size=300", BROWSER: "/bin/false", GITHUB_TOKEN: "x" };
        const child = spawn(process.execPath, [MAIN, "serve", "--service"], {
            cwd: m.cwd,
            env,
            stdio: ["ignore", "pipe", "pipe"],
        });
        children.push(child);
        let out = "";
        child.stdout?.on("data", (chunk) => {
            out += String(chunk);
        });
        const stateFile = daemonPaths(m.stateDir).state;
        const end = Date.now() + 15_000;
        let state: any;
        while (Date.now() < end) {
            if (child.exitCode !== null || child.signalCode !== null)
                assert.fail(`serve --service exited early: ${out}`);
            if (existsSync(stateFile)) {
                try {
                    state = JSON.parse(readFileSync(stateFile, "utf8"));
                    break;
                } catch {}
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(state?.pid, child.pid);
        assert.equal(out, "", "a service manager's log gets no banner");
        child.kill("SIGHUP");
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(child.exitCode, null, "SIGHUP did not stop it");
        child.kill("SIGTERM");
        assert.deepEqual(await within(exited(child), 10_000, "serve --service to stop"), { code: 0, signal: null });
        assert.deepEqual(daemonFiles(m).filter(existsSync), []);
        assert.equal(out, "", "a clean stop logs nothing to stdout");
    });
});

describe("jig daemon in the background", () => {
    test("start, ui attaches, status, stop: the daemon is started as from nowhere and leaves nothing", async () => {
        const m = machine();
        const env = { ...m.env, NODE_OPTIONS: "--max-old-space-size=300", BROWSER: "/bin/false", GITHUB_TOKEN: "x" };
        const run = (argv: string[]) => m.run(argv, { env, cliEntry: MAIN });
        const started = await run(["daemon", "start", "--json"]);
        assert.equal(started.code, 0, started.stderr);
        const { origin, port } = started.json();
        let { pid } = started.json();
        assert.equal(typeof pid, "number");
        try {
            if (linux) {
                const environ = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
                assert.ok(environ.includes(`JIG_STATE_DIR=${m.stateDir}`));
                for (const name of ["NODE_OPTIONS", "BROWSER", "GITHUB_TOKEN"]) {
                    assert.ok(!environ.some((entry) => entry.startsWith(`${name}=`)), name);
                }
                assert.equal(readlinkSync(`/proc/${pid}/cwd`), daemonPaths(m.stateDir).dir);
                assert.ok(looksLikeDaemon(commandLineOf(pid)));
            }
            const again = await run(["daemon", "start", "--json"]);
            assert.deepEqual(again.json(), { schema: 1, started: false, pid, origin, port });

            const attached = await run(["ui", "--no-open", "--json"]);
            assert.equal(attached.code, 0, attached.stderr);
            assert.equal(attached.json().daemon.pid, pid);
            assert.match(attached.json().url, new RegExp(`^${origin}/#t=[A-Za-z0-9_-]{20,}$`));

            const plain = await run(["ui", "--no-open"]);
            assert.match(
                plain.stdout,
                new RegExp(`Jig workbench: ${origin} \\(served by the Jig daemon, pid ${pid}\\)`),
            );
            assert.doesNotMatch(plain.stdout, /#t=/, "the address is printed only when asked for");
            const printed = await run(["ui", "--no-open", "--print"]);
            assert.match(printed.stdout, new RegExp(`One-time address .*: ${origin}/#t=`));

            const status = await run(["daemon", "status", "--json"]);
            assert.equal(status.code, 0);
            assert.equal(status.json().answering, true);
            assert.equal(status.json().versionMatches, true);
            assert.equal((await run(["status", "--json"])).json().daemon.status, "running");
            assert.match((await run(["status"])).stdout, new RegExp(`daemon    running \\(pid ${pid}, ${origin}`));
            const restarted = await run(["daemon", "restart", "--json"]);
            assert.equal(restarted.code, 0, restarted.stderr);
            const restartedJson = restarted.json();
            assert.equal(restartedJson.started, true);
            assert.notEqual(restartedJson.pid, pid);
            pid = restartedJson.pid;
        } finally {
            const stopped = await run(["daemon", "stop", "--json"]);
            assert.deepEqual(stopped.json(), { schema: 1, stopped: true, pid });
        }
        assert.deepEqual(daemonFiles(m).filter(existsSync), []);
        assert.equal((await run(["daemon", "stop", "--json"])).json().stopped, false);
        assert.equal((await run(["daemon", "status", "--json"])).json().status, "none");
    });

    test("it is never started from npx's cache", async () => {
        const m = machine();
        const npx = m.put(path.join(m.root, "npm", "_npx", "0a1b", "node_modules", ".bin", "jig-v2"), "");
        const result = await m.run(["daemon", "start"], { cliEntry: npx });
        assert.equal(result.code, 1);
        assert.match(result.stderr, /npx's cache.*npm install -g @clawdbuilder\/jig-cli/);
        assert.equal(existsSync(daemonPaths(m.stateDir).lock), false);
        assert.throws(() => daemonEntry(npx), DaemonStartRefused);
        assert.equal(daemonEntry(MAIN), MAIN);
    });

    test("a SIGTERM goes only to a process whose command line is jig ... serve", () => {
        assert.equal(
            looksLikeDaemon(["node", "/usr/lib/node_modules/@clawdbuilder/jig-cli/dist/jig.mjs", "serve"]),
            true,
        );
        assert.equal(looksLikeDaemon(["/usr/local/bin/jig-v2", "serve", "--daemon-child"]), true);
        assert.equal(looksLikeDaemon(["node", "server.js", "serve"]), false);
        assert.equal(looksLikeDaemon(["/usr/local/bin/jig-v2", "status"]), false);
        assert.equal(looksLikeDaemon(undefined), false);
    });
});

describe("jig ui with a daemon", () => {
    test("it attaches to the daemon of the same settings and version, and asks it to open the browser", async () => {
        const m = machine();
        const { daemon, ui } = await ownDaemon(m);
        try {
            const result = await m.run(["ui"]);
            assert.equal(result.code, 0, result.stderr);
            assert.match(result.stdout, /Jig workbench: http:\/\/localhost:4321 \(served by the Jig daemon/);
            assert.match(result.stdout, /No browser could be opened\.\nRun `jig-v2 ui --print`/);
            assert.equal(ui.boots(), 1);
        } finally {
            await daemon.stop();
        }
    });

    test("a daemon that shows another jig.json folder is refused, and nothing is minted", async () => {
        const m = machine();
        const { daemon, ui } = await ownDaemon(m, { configDir: path.join(m.root, "other-config") });
        try {
            const result = await m.run(["ui", "--json"]);
            assert.equal(result.code, 1);
            assert.equal(result.stdout, "");
            assert.match(result.stderr, /serves the settings in .*other-config, not .*jig\b.*jig-v2 ui --standalone/);
            assert.equal(ui.boots(), 0);
        } finally {
            await daemon.stop();
        }
    });

    test("a daemon of another version is refused, with jig daemon restart", async () => {
        const m = machine();
        const { daemon, ui } = await ownDaemon(m, { cliVersion: "0.0.1" });
        try {
            const result = await m.run(["ui"]);
            assert.equal(result.code, 1);
            assert.match(
                result.stderr,
                new RegExp(
                    `daemon is jig 0\\.0\\.1 .* this is jig ${CLI_VERSION.replaceAll(".", "\\.")}.*jig-v2 daemon restart`,
                ),
            );
            assert.equal(ui.boots(), 0);
            const doctor = (await m.run(["doctor", "--json"])).json();
            const line = doctor.lines.find((one: { label: string }) => one.label === "Daemon");
            assert.equal(line?.status, "warn");
            assert.equal(line?.fix, "Run `jig daemon restart`");
        } finally {
            await daemon.stop();
        }
    });

    test("a daemon whose process lives but whose socket does not answer: exit 1, and no second workbench", async () => {
        const m = machine();
        const other = sleeper();
        const server = await hungDaemon(m, other.pid);
        let started = 0;
        const loadUi = async () => {
            started++;
            return fakeUi().module as never;
        };
        try {
            const result = await m.run(["ui"], { loadUi });
            assert.equal(result.code, 1);
            assert.match(result.stderr, /did not answer hello in time.*jig-v2 daemon stop --force/);
            assert.equal(started, 0);
            const status = await m.run(["daemon", "status", "--json"]);
            assert.equal(status.code, 1);
            assert.equal(status.json().answering, false);
            const stop = await m.run(["daemon", "stop"]);
            assert.equal(stop.code, 1);
            assert.match(stop.stderr, /jig-v2 daemon stop --force/);
            const forced = await m.run(["daemon", "stop", "--force"]);
            assert.equal(forced.code, 1);
            assert.match(forced.stderr, new RegExp(`process ${other.pid} is not a Jig daemon .* left alone`));
            assert.equal(other.exitCode, null, "the process that is not a daemon was not signalled");
        } finally {
            server.close();
        }
    });

    test("a daemon that is starting: exit 1, try again", async () => {
        const m = machine();
        ensureDaemonDir(m.stateDir);
        const lock = { version: 1, pid: process.pid, nonce: "l".repeat(24), startedAt: "" };
        writeFileSync(daemonPaths(m.stateDir).lock, JSON.stringify(lock), { mode: 0o600 });
        const result = await m.run(["ui"]);
        assert.equal(result.code, 1);
        assert.match(result.stderr, /is starting\. Run `jig-v2 ui` again in a moment, or `jig-v2 ui --standalone`/);
    });

    test("--standalone starts a workbench of its own all the same", async () => {
        const m = machine();
        const { daemon, ui } = await ownDaemon(m);
        let started = 0;
        const own = fakeUi();
        const loadUi = async () => {
            started++;
            return { ...(own.module as object), readConfinedTextFile: () => undefined } as never;
        };
        try {
            const stop = new AbortController();
            stop.abort();
            const result = await m.run(["ui", "--standalone", "--no-open"], { loadUi, signal: stop.signal });
            assert.equal(result.code, 0, result.stderr);
            assert.equal(started, 1);
            assert.equal(ui.boots(), 0);
        } finally {
            await daemon.stop();
        }
    });
});

describe("the light commands", () => {
    test("status, doctor and daemon status read the daemon's files and a unit fixture on disk, and load no socket or HTTP module", () => {
        const m = machine();
        mkdirSync(m.cwd, { recursive: true });
        const layout = serviceLayout({ platform: "linux", home: m.home, env: m.env });
        mkdirSync(path.dirname(layout.file), { recursive: true });
        writeFileSync(
            layout.file,
            renderSystemdUnit({
                node: "/usr/bin/node",
                entry: "/usr/lib/node_modules/@clawdbuilder/jig-cli/dist/jig.mjs",
                configDir: m.configDir,
                stateDir: m.stateDir,
                port: null,
                env: { PATH: "/usr/bin:/bin" },
            }),
            { mode: 0o600 },
        );
        const loaded = loadedBy([["status"], ["doctor"], ["daemon", "status"]], m.env, m.cwd);
        assert.deepEqual(
            loaded.filter((url) => HEAVY_MODULES.test(url)),
            [],
        );
        assert.ok(loaded.some((url) => url.endsWith("/packages/daemon/src/files.ts")));
        assert.ok(loaded.some((url) => url.endsWith("/packages/daemon/src/service-files.ts")));
    });

    test("status says whether a daemon runs, and doctor says nothing of one that does not", async () => {
        const m = machine();
        assert.match((await m.run(["status"])).stdout, /^daemon {4}not running$/m);
        assert.deepEqual((await m.run(["status", "--json"])).json().daemon, { status: "none" });
        const doctor = (await m.run(["doctor", "--json"])).json();
        assert.equal(
            doctor.lines.some((line: { label: string }) => line.label.startsWith("Daemon")),
            false,
        );
        m.settings({ daemon: { maintenance: { recordDays: 0 } } });
        const wrong = (await m.run(["doctor", "--json"])).json();
        const line = wrong.lines.find((one: { label: string }) => one.label === "Daemon settings");
        assert.equal(line?.status, "error");
        assert.equal(wrong.ok, false);
    });
});
