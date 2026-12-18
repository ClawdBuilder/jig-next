// Watches through the daemon's socket, as a gateway's runtime uses them: a start, a list, a stop and a resume, what the daemon
// answers on the wire, and each reason there is no daemon to ask.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import { connectDaemon } from "../src/client.ts";
import { pidAlive } from "../src/files.ts";
import { startDaemon } from "../src/serve.ts";
import type { RunningDaemon, StartDaemonOptions } from "../src/serve.ts";
import { daemonWatchBackend, watchesProblem } from "../src/watch-client.ts";
import { methodTimeoutMs } from "../src/wire.ts";
import { fakeUi, stateFolder } from "./support.ts";
import { CONFIG_DIR, FAKE_CHILD, until } from "./watch-support.ts";
import { readFileSync } from "node:fs";

const daemons: RunningDaemon[] = [];
after(async () => {
    for (const daemon of daemons.splice(0)) await daemon.stop();
});

async function daemonWith(stateDir: string, over: Partial<StartDaemonOptions> = {}): Promise<RunningDaemon> {
    const daemon = await startDaemon({
        stateDir,
        configDir: CONFIG_DIR,
        cliVersion: "9.9.9",
        settings: { maintenance: { spillDays: 14 } },
        loadUi: async () => fakeUi().module,
        source: () => ({}) as never,
        watchEntry: FAKE_CHILD,
        watches: { runner: { minPollMs: 5, tickMs: 20 }, child: { stopMs: 1000 } },
        ...over,
    });
    daemons.push(daemon);
    return daemon;
}

const labels = { sessionId: "s-1", ticket: "ABC-1" };

describe("watches through the socket", () => {
    test("start, list, get, stop and resume; the status counts them; the stop of the daemon ends the program", async () => {
        const stateDir = stateFolder();
        const daemon = await daemonWith(stateDir);
        const backend = daemonWatchBackend({ stateDir, configDir: CONFIG_DIR });
        const started = await backend.start({ kind: "fake", spec: { steps: ["slowly"] }, labels });
        assert.equal(started.status, "open");
        assert.equal(started.ticket, "ABC-1");
        assert.equal("spec" in started, false);
        const locked = await backend.start({ kind: "fake", spec: { steps: ["locked", "pending"] }, labels: {} });
        await until("the pause", () =>
            readFileSync(path.join(stateDir, "watches", locked.id, "watch.json"), "utf8").includes('"paused"'),
        );
        assert.deepEqual(
            (await backend.list({ ticket: "ABC-1" })).map((one) => one.id),
            [started.id],
        );
        assert.deepEqual(
            (await backend.list({ status: "paused" })).map((one) => one.id),
            [locked.id],
        );
        assert.equal((await backend.list()).length, 2);
        assert.equal((await backend.get(locked.id))?.paused?.code, "locked");
        assert.equal(backend.problem?.(), undefined);

        const client = await connectDaemon(stateDir);
        assert.equal(client.hello.watchProtocol, 1);
        assert.deepEqual((await client.status()).watches, { open: 1, paused: 1, program: "running" });
        assert.equal(await backend.resume(locked.id), true);
        assert.equal(await backend.resume(started.id), false, "it is not paused");
        assert.equal(await backend.stop(started.id), true);
        assert.equal(await backend.stop(started.id), false, "it ended");
        assert.equal((await backend.get(started.id))?.result?.outcome, "stopped");

        const log = path.join(stateDir, "daemon", "fake-watch.log");
        const pids = [...readFileSync(log, "utf8").matchAll(/^start (\d+)$/gm)].map((match) => Number(match[1]));
        assert.equal(pids.length, 1);
        await daemon.stop();
        assert.equal(pidAlive(pids[0] as number), false);
        assert.match(backend.problem?.() ?? "", /no Jig daemon runs/);
        assert.equal((await backend.list()).length, 2, "reading needs no daemon");
    });

    test("a refusal carries its reason, and a start without the program says so", async () => {
        const stateDir = stateFolder();
        await daemonWith(stateDir);
        const client = await connectDaemon(stateDir);
        const reason = (work: Promise<unknown>) =>
            work.then(
                () => "not refused",
                (error: { reason?: string }) => error.reason,
            );
        assert.equal(await reason(client.watches.start({ kind: "fake", spec: { refuse: "denied" } })), "denied");
        assert.equal(
            await reason(client.watches.start({ kind: "fake", spec: {}, origin: "person" } as never)),
            "bad-request",
        );
        const bare = stateFolder();
        const daemon = await startDaemon({
            stateDir: bare,
            configDir: CONFIG_DIR,
            cliVersion: "9.9.9",
            settings: { maintenance: { spillDays: 14 } },
            loadUi: async () => fakeUi().module,
            source: () => ({}) as never,
        });
        daemons.push(daemon);
        const other = await connectDaemon(bare);
        assert.equal(await reason(other.watches.start({ kind: "fake", spec: {} })), "no-program");
        assert.equal((await other.status()).watches?.program, "missing");
        assert.equal(existsSync(path.join(bare, "watches")), true);
    });
});

describe("when there is no daemon to ask", () => {
    test("none runs: the person is told what to start", async () => {
        const stateDir = stateFolder();
        mkdirSync(stateDir, { recursive: true, mode: 0o700 });
        const backend = daemonWatchBackend({ stateDir, configDir: CONFIG_DIR });
        await assert.rejects(backend.start({ kind: "fake", spec: {}, labels }), /Start it with `jig-v2 daemon start`/);
        assert.deepEqual(await backend.list(), []);
    });

    test("it reads other settings, or is of a version without watches or with other ones", async () => {
        const stateDir = stateFolder();
        await daemonWith(stateDir);
        const backend = daemonWatchBackend({ stateDir, configDir: "/elsewhere" });
        await assert.rejects(
            backend.start({ kind: "fake", spec: {}, labels }),
            /reads the settings in .*, not \/elsewhere/,
        );
        await assert.rejects(backend.stop("0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e"), /not \/elsewhere/);
        const { hello } = await connectDaemon(stateDir);
        assert.equal(watchesProblem(hello, CONFIG_DIR), undefined);
        assert.equal(watchesProblem({ ...hello, protocol: 7 }, CONFIG_DIR), undefined, "what counts is what it can do");
        assert.match(watchesProblem({ ...hello, methods: ["hello"] }, CONFIG_DIR) ?? "", /jig-v2 daemon restart/);
        assert.match(watchesProblem({ ...hello, watchProtocol: 2 }, CONFIG_DIR) ?? "", /jig-v2 daemon restart/);
    });

    test("a start and a resume get the time that starting the program takes", () => {
        assert.equal(methodTimeoutMs("watches.start", 2000), 30_000);
        assert.equal(methodTimeoutMs("watches.resume", 2000), 30_000);
        assert.equal(methodTimeoutMs("watches.stop", 2000), 2000);
    });
});
