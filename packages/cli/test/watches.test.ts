// `jig watches`, and the watches in `jig status` and `jig doctor`: a daemon of the test's own with the fake program that
// polls, then the same files with no daemon.
import assert from "node:assert/strict";
import path from "node:path";
import { after, describe, test } from "node:test";
import { startDaemon } from "@clawdbuilder/jig-daemon";
import type { RunningDaemon, UiModule } from "@clawdbuilder/jig-daemon";
import { daemonWatchBackend } from "@clawdbuilder/jig-daemon/watch-client";
import { readWatchRecord } from "@clawdbuilder/jig-daemon/watches-files";
import type { WatchLabels, WatchRecord } from "@clawdbuilder/jig-protocol";
import { HEAVY_MODULES, loadedBy } from "./module-audit.ts";
import { machine } from "./support.ts";
import type { Machine } from "./support.ts";

const FAKE_CHILD = path.resolve(import.meta.dirname, "../../daemon/test/fixtures/fake-watch-child.mjs");
const daemons: RunningDaemon[] = [];
after(async () => {
    for (const daemon of daemons.splice(0)) await daemon.stop();
});

const fakeUi = {
    openBrowserUrl: async () => false,
    startUi: async () => ({
        url: "http://localhost:4321/#t=first",
        origin: "http://localhost:4321",
        port: 4321,
        opened: Promise.resolve(false),
        bootUrl: () => "http://localhost:4321/#t=boot",
        listeners: () => 0,
        polling: () => false,
        close: async () => {},
    }),
} as unknown as UiModule;

interface Bench {
    m: Machine;
    daemon: RunningDaemon;
    start(steps: string[], labels?: WatchLabels, title?: string): Promise<string>;
    until(id: string, status: WatchRecord["status"]): Promise<WatchRecord>;
}

async function bench(): Promise<Bench> {
    const m = machine();
    m.settings({});
    const daemon = await startDaemon({
        stateDir: m.stateDir,
        configDir: m.configDir,
        cliVersion: "9.9.9",
        settings: { maintenance: { spillDays: 14 } },
        loadUi: async () => fakeUi,
        source: () => ({}) as never,
        watchEntry: FAKE_CHILD,
        watches: { runner: { minPollMs: 5, tickMs: 20 }, child: { stopMs: 1000 } },
    });
    daemons.push(daemon);
    const backend = daemonWatchBackend({ stateDir: m.stateDir, configDir: m.configDir });
    return {
        m,
        daemon,
        start: async (steps, labels = {}, title) => {
            const spec = { steps, ...(title === undefined ? {} : { title }) };
            return (await backend.start({ kind: "fake", spec, labels })).id;
        },
        until: async (id, status) => {
            const end = Date.now() + 10_000;
            for (;;) {
                const record = readWatchRecord(m.stateDir, id);
                if (record?.status === status) return record;
                if (Date.now() > end) throw new Error(`watch ${id} is ${record?.status}`);
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
        },
    };
}

describe("jig watches", () => {
    test("list, show, stop and resume, as a table and as JSON; status and doctor count them", async () => {
        const b = await bench();
        const { m } = b;
        const open = await b.start(["slowly"], { ticket: "ABC-1", agent: "claude-code" });
        const locked = await b.start(["locked", "pending"], { ticket: "ABC-2" });
        const done = await b.start(["update", "done"]);
        await b.until(locked, "paused");
        await b.until(done, "done");

        const list = await m.run(["watches"]);
        assert.equal(list.code, 0, list.stderr);
        assert.match(list.stdout, new RegExp(`${open.slice(0, 8)}\\s+open\\s+ABC-1\\s+test`));
        assert.match(list.stdout, new RegExp(`${locked.slice(0, 8)}\\s+paused \\(locked\\)\\s+ABC-2`));
        assert.match(list.stdout, new RegExp(`${done.slice(0, 8)}\\s+passed`));
        assert.equal(list.stderr, "");
        const ids = async (...flags: string[]): Promise<string[]> =>
            (await m.run(["watches", "list", ...flags, "--json"])).json().watches.map((one: { id: string }) => one.id);
        assert.deepEqual((await ids("--open")).sort(), [open, locked].sort());
        assert.deepEqual(await ids("--ticket", "abc-1"), [open]);
        assert.equal((await ids()).at(-1), done, "those that have not ended come first");

        const shown = await m.run(["watches", "show", done.slice(0, 8)]);
        assert.equal(shown.code, 0, shown.stderr);
        assert.match(shown.stdout, /Status:\s+passed/);
        assert.match(shown.stdout, /Result:\s+all passed/);
        assert.match(shown.stdout, /Last news:\s+news 0/);
        assert.match(shown.stdout, /ended: passed/);
        const json = (await m.run(["watches", "show", locked, "--json"])).json();
        assert.equal(json.watch.paused.code, "locked");
        assert.equal("spec" in json.watch, false);
        assert.deepEqual(
            json.events.map((event: { type: string }) => event.type),
            ["started", "paused"],
        );

        const status = await m.run(["status"]);
        assert.match(status.stdout, /^watches\s+1 open, 1 paused \(see `jig-v2 watches`\)$/m);
        assert.deepEqual((await m.run(["status", "--json"])).json().watches, { open: 1, paused: 1 });
        const doctor = (await m.run(["doctor", "--json"], { gatewayEntry: FAKE_CHILD })).json();
        const lines = doctor.lines.filter((line: { label: string }) => line.label === "Watches");
        assert.equal(lines.length, 1);
        assert.equal(lines[0].status, "warn");
        assert.match(lines[0].detail, /a fake watch is paused: the poll said locked/);
        assert.match(lines[0].fix, new RegExp(`jig watches resume ${locked.slice(0, 8)}`));

        const notPaused = await m.run(["watches", "resume", open]);
        assert.equal(notPaused.code, 1);
        assert.match(notPaused.stderr, /is not paused/);
        const resumed = await m.run(["watches", "resume", locked.slice(0, 13), "--json"]);
        assert.equal(resumed.code, 0, resumed.stderr);
        assert.equal(resumed.json().watch.id, locked);
        const stopped = await m.run(["watches", "stop", open]);
        assert.equal(stopped.code, 0, stopped.stderr);
        assert.match(stopped.stdout, new RegExp(`^Watch ${open}: stopped`));
        const again = await m.run(["watches", "stop", open]);
        assert.equal(again.code, 1);
        assert.match(again.stderr, /has already ended \(stopped\)/);
    });

    test("text a poll found cannot drive the terminal", async () => {
        const b = await bench();
        const id = await b.start(["slowly"], {}, "orders\u001b[31m-api");
        const shown = await b.m.run(["watches", "show", id]);
        assert.ok(!shown.stdout.includes("\u001b"));
    });

    test("with no daemon the files still tell, with a note that nothing is polled; a stop says what to start", async () => {
        const b = await bench();
        const id = await b.start(["slowly"]);
        await b.daemon.stop();
        const list = await b.m.run(["watches"]);
        assert.equal(list.code, 0);
        assert.match(list.stdout, /open/);
        assert.match(list.stderr, /no Jig daemon runs, so no watch is polled until `jig-v2 daemon start`/);
        const stop = await b.m.run(["watches", "stop", id]);
        assert.equal(stop.code, 1);
        assert.match(stop.stderr, /Start it with `jig-v2 daemon start`/);
        const doctor = (await b.m.run(["doctor", "--json"], { gatewayEntry: FAKE_CHILD })).json();
        assert.ok(doctor.lines.some((line: { fix?: string }) => line.fix === "Run `jig daemon start`"));
    });

    test("a watch must be named by at least eight characters, and one watch only", async () => {
        const m = machine();
        assert.match((await m.run(["watches"])).stdout, /No watches/);
        for (const argv of [
            ["show"],
            ["show", "0c4f"],
            ["show", "../../etc"],
            ["list", "x"],
            ["pause"],
            ["--ticket", "../x"],
            ["show", "0c4f3b8e", "--open"],
        ]) {
            assert.equal((await m.run(["watches", ...argv])).code, 2, argv.join(" "));
        }
        assert.equal((await m.run(["watches", "show", "0c4f3b8e"])).code, 1);
        const record = (id: string) => ({
            version: 1,
            id,
            kind: "fake",
            plugin: "ops",
            tool: "ci",
            environment: "test",
            title: "a watch",
            status: "open",
            startedAt: "2026-03-04T05:00:00.000Z",
            updatedAt: "2026-03-04T05:00:00.000Z",
            timeoutAt: "2026-03-04T06:00:00.000Z",
            polls: 0,
            errors: 0,
            intervalMs: 1000,
            spec: {},
        });
        const { chmodSync } = await import("node:fs");
        const twins = ["0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e", "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5f"];
        for (const id of twins) chmodSync(m.put(path.join(m.stateDir, "watches", id, "watch.json"), record(id)), 0o600);
        const two = await m.run(["watches", "show", "0c4f3b8e"]);
        assert.equal(two.code, 1);
        for (const id of twins) assert.ok(two.stderr.includes(id), "each match is named");
    });

    test("show tells how the wake of a watch's run went", async () => {
        const m = machine();
        const id = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";
        const runId = "1c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";
        const record = {
            version: 1,
            id,
            kind: "fake",
            plugin: "ops",
            tool: "ci",
            environment: "test",
            title: "a watch",
            status: "done",
            startedAt: "2026-03-04T05:00:00.000Z",
            updatedAt: "2026-03-04T05:05:00.000Z",
            timeoutAt: "2026-03-04T06:00:00.000Z",
            polls: 1,
            errors: 0,
            intervalMs: 1000,
            spec: {},
            endedAt: "2026-03-04T05:05:00.000Z",
            result: { outcome: "passed", summary: "all passed" },
            wake: { at: "2026-03-04T05:05:00.000Z", status: "woken", runId },
        };
        const { chmodSync } = await import("node:fs");
        chmodSync(m.put(path.join(m.stateDir, "watches", id, "watch.json"), record), 0o600);
        const said = await m.run(["watches", "show", id]);
        assert.equal(said.code, 0, said.stderr);
        assert.match(said.stdout, /^Wake:\s+woken run 1c4f3b8e$/m);
        const json = (await m.run(["watches", "show", id, "--json"])).json();
        assert.equal(json.watch.wake.status, "woken");
        assert.equal(json.watch.wake.runId, runId);
    });

    test("doctor warns about pending and interrupted wakes when no daemon runs", async () => {
        const m = machine();
        const ids = ["0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e", "1c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e"];
        const base = {
            version: 1,
            kind: "fake",
            plugin: "ops",
            tool: "ci",
            environment: "test",
            title: "a watch",
            status: "done",
            startedAt: "2026-03-04T05:00:00.000Z",
            updatedAt: "2026-03-04T05:05:00.000Z",
            timeoutAt: "2026-03-04T06:00:00.000Z",
            polls: 1,
            errors: 0,
            intervalMs: 1000,
            spec: {},
            endedAt: "2026-03-04T05:05:00.000Z",
            result: { outcome: "passed", summary: "all passed" },
        };
        const wakes = [
            { at: "2026-03-04T05:05:00.000Z", status: "pending" },
            { at: "2026-03-04T05:05:00.000Z", status: "skipped", reason: "interrupted" },
        ];
        const { chmodSync } = await import("node:fs");
        wakes.forEach((wake, index) => {
            const id = ids[index] as string;
            chmodSync(m.put(path.join(m.stateDir, "watches", id, "watch.json"), { ...base, id, wake }), 0o600);
        });
        const doctor = (await m.run(["doctor", "--json"], { gatewayEntry: FAKE_CHILD })).json();
        const lines = doctor.lines.filter((line: { label: string }) => line.label === "Watches");
        assert.ok(
            lines.some((line: { detail: string }) => /1 watch wake is waiting for the daemon/.test(line.detail)),
            JSON.stringify(lines),
        );
        assert.ok(
            lines.some((line: { detail: string }) =>
                /1 watch wake was interrupted by a daemon restart and will not retry/.test(line.detail),
            ),
            JSON.stringify(lines),
        );
    });

    test("list and show load no socket and no network module", () => {
        const m = machine();
        const loaded = loadedBy(
            [["watches"], ["watches", "list", "--open", "--json"], ["watches", "show", "0c4f3b8e"]],
            m.env,
            m.cwd,
        );
        assert.deepEqual(
            loaded.filter((url) => HEAVY_MODULES.test(url)),
            [],
        );
    });
});
