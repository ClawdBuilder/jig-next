// `jig ui`: the workbench started from the command line over a workspace of its own, read through the real API as the
// page reads it, stopped through its signal; and what it loads, and what the other commands do not.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { describe, test } from "node:test";
import { parseWorkflowState } from "../src/workflow-read.ts";
import { BUILT_IN_CONNECTORS, jiraSiteOf, shellWord } from "../src/ui-source.ts";
import { percentile } from "../src/ui-trace.ts";
import { HEAVY_MODULES, loadedBy } from "./module-audit.ts";
import { machine, NOW, run } from "./support.ts";
import type { Machine, RunOptions } from "./support.ts";
import type { UiStatus } from "@clawdbuilder/jig-ui";

const REPOSITORY = path.resolve(import.meta.dirname, "../../..");
const COMMIT = "a".repeat(40);

/** `promise`, or a failure naming `what` once `ms` have passed. */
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

const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type StopSignal = (typeof STOP_SIGNALS)[number];

/** The listeners of each stop signal now, to tell the command's own from those of the test runner. */
function signalListeners(): Record<StopSignal, unknown[]> {
    return {
        SIGINT: process.listeners("SIGINT"),
        SIGTERM: process.listeners("SIGTERM"),
        SIGHUP: process.listeners("SIGHUP"),
    };
}

/** Calls the listener the command added for `name`, as a signal would, without sending one to this process. */
function deliver(before: Record<StopSignal, unknown[]>, name: StopSignal): void {
    const added = process.listeners(name).filter((listener) => !before[name].includes(listener));
    assert.equal(added.length, 1, `the command listens for ${name}`);
    added[0]?.(name);
}

/** A stand-in for the workbench package: `startUi` is the test's, and the server counts its closes. */
function fakeUi(hooks: {
    load?: () => void;
    start?: () => void;
    opened?: () => Promise<boolean>;
    close?: () => void;
}): { loadUi: NonNullable<RunOptions["loadUi"]>; closed: () => number } {
    let closes = 0;
    const server = {
        url: "http://localhost:4321/#t=fake",
        origin: "http://localhost:4321",
        port: 4321,
        bootUrl: () => "http://localhost:4321/#t=again",
        listeners: () => 0,
        polling: () => false,
        close: async () => {
            closes++;
            hooks.close?.();
        },
    };
    const module = {
        readConfinedTextFile: () => undefined,
        listTicketFiles: () => [],
        isTicketKey: () => false,
        openBrowserUrl: async () => false,
        startUi: async () => {
            hooks.start?.();
            // Made now, so a hook that waits a turn first runs while the command waits for the browser.
            const opened = hooks.opened?.() ?? Promise.resolve(false);
            return { ...server, opened };
        },
    };
    return {
        loadUi: async () => {
            hooks.load?.();
            return module as unknown as Awaited<ReturnType<NonNullable<RunOptions["loadUi"]>>>;
        },
        closed: () => closes,
    };
}

/** A workspace with one ticket in a workflow, a hold, notes, records, an upstream with a pin and a configured connector. */
function workspace(): Machine & { tickets: string; repo: string } {
    const m = machine();
    const tickets = path.join(m.root, "tickets");
    const repo = path.join(m.root, "orders-api");
    m.settings({
        upstreams: { orders: { command: "orders-mcp", environment: "staging", readTools: ["lookup"] } },
        connectors: { extra: "./not-there.mjs" },
        workflow: { ticketsDir: tickets },
        skills: {
            sources: [
                { name: "review", path: "./skills/review" },
                { name: "acme-git-forge", builtIn: "git-forge" },
            ],
        },
    });
    m.put(path.join(m.configDir, "workflows", "feature.json"), {
        name: "feature",
        branch: "feature/{ticket}",
        stages: [
            { id: "plan", exit: ["plan-approved"] },
            { id: "build", exit: ["tests-pass-at-head"] },
            { id: "ship", exit: [] },
        ],
        holds: [],
    });
    m.put(path.join(m.stateDir, "workflows", "ORDERS-12", "workflow.json"), {
        version: 1,
        ticket: "ORDERS-12",
        workflow: "feature",
        startedAt: "2026-03-01T00:00:00.000Z",
        stage: "build",
        stageSince: "2026-03-02T00:00:00.000Z",
        notesAtStage: null,
        repos: [repo],
        planApproved: { fingerprint: "f", at: "2026-03-02T00:00:00.000Z", scenarios: 2 },
        tests: {
            [repo]: {
                head: COMMIT,
                passed: true,
                exitCode: 0,
                command: "npm test",
                ranAt: "2026-03-03T00:00:00.000Z",
                summary: "passed",
                clean: true,
                sandboxed: true,
                outputLines: 2,
            },
        },
        reviews: {},
        scenarios: {
            "1": {
                status: "pass",
                hash: "h",
                at: "2026-03-03T00:00:00.000Z",
                evidence: "Saw the total.",
                source: "agent",
                heads: { [repo]: COMMIT },
            },
            "2": { status: "fail", hash: "h", at: "2026-03-03T00:00:00.000Z" },
        },
        pullRequests: {
            [repo]: {
                at: "2026-03-03T00:30:00.000Z",
                branch: "feature/ORDERS-12",
                head: COMMIT,
                pr: {
                    number: 7,
                    state: "OPEN",
                    isDraft: false,
                    url: "https://github.com/acme/orders-api/pull/7",
                    headRefOid: COMMIT,
                },
                checks: { pass: 1, fail: 0, pending: 0, skipped: 1, total: 2 },
            },
        },
        ticketStatus: { at: "2026-03-03T01:00:00.000Z", name: "In Progress", category: "indeterminate" },
        history: [
            { at: "2026-03-01T00:00:00.000Z", via: "start", from: null, to: "plan" },
            { at: "2026-03-02T00:00:00.000Z", via: "advance", from: "plan", to: "build" },
        ],
    });
    m.put(path.join(m.stateDir, "workflow-holds.json"), {
        version: 1,
        holds: [
            {
                ticket: "ORDERS-12",
                workflow: "feature",
                stage: "build",
                until: "tests-pass-at-head",
                calls: ["git push"],
                repos: [repo],
            },
        ],
    });
    m.put(path.join(tickets, "ORDERS-12", "plan.md"), "# Plan\n\n<script>alert(1)</script>\n");
    m.put(path.join(tickets, "ORDERS-12", "notes.md"), "Notes.\n");
    const spikeNotes = path.join(tickets, "SPIKE-3", "notes.txt");
    m.put(spikeNotes, "A folder with no workflow.\n");
    const earlier = new Date(Date.now() - 10_000);
    utimesSync(spikeNotes, earlier, earlier);
    const line = (fields: object) =>
        JSON.stringify({
            id: Math.random().toString(36).slice(2),
            session: "s1",
            agentRole: "main",
            toolCallId: "t",
            ...fields,
        });
    m.put(
        path.join(m.stateDir, "records", "2026-03-04.jsonl"),
        [
            line({
                kind: "call",
                time: "2026-03-04T01:00:00.000Z",
                tool: "git",
                action: "push",
                outcome: "blocked",
                agent: "claude-code",
                durationMs: 5,
            }),
            line({
                kind: "call",
                time: "2026-03-04T02:00:00.000Z",
                tool: "jira",
                action: "get",
                outcome: "ok",
                agent: "claude-code",
                durationMs: 100,
            }),
            line({
                kind: "call",
                time: "2026-03-04T03:00:00.000Z",
                tool: "logs",
                action: "search",
                outcome: "error",
                error: "timed out",
                agent: "pi",
                durationMs: 900,
            }),
            line({
                kind: "decision",
                time: "2026-03-04T04:00:00.000Z",
                tool: "bash",
                decision: "deny",
                reason: "held by workflow",
                agent: "claude-code",
            }),
            "not a record",
        ].join("\n"),
    );
    m.put(path.join(m.stateDir, "connector-pins", "orders.json"), {
        version: 1,
        name: "orders",
        hash: "sha256:abc",
        pinnedAt: "2026-03-01T00:00:00.000Z",
        tools: [{ name: "lookup", description: "", inputSchema: {} }],
    });
    return { ...m, tickets, repo };
}

interface Reply {
    status: number;
    body: string;
    json(): any;
}

function ask(port: number, path: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const req = httpRequest(
            {
                host: "127.0.0.1",
                port,
                path,
                method: body === undefined ? "GET" : "POST",
                headers: { host: `localhost:${port}`, ...headers },
            },
            (res) => {
                let text = "";
                res.setEncoding("utf8");
                res.on("data", (chunk: string) => {
                    text += chunk;
                });
                res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text, json: () => JSON.parse(text) }));
            },
        );
        req.on("error", reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

describe("jig ui", () => {
    test("serves overview, tickets, a ticket's notes, the trace and the status of a real workspace, then stops on its signal", async () => {
        const m = workspace();
        const stop = new AbortController();
        let stdout = "";
        const io = {
            stdout: (text: string) => {
                stdout += text;
            },
            stderr: () => undefined,
            isTty: false,
        };
        const { runCli } = await import("../src/index.ts");
        const exit = runCli(["ui", "--no-open"], {
            env: m.env,
            cwd: m.cwd,
            adapters: m.adapters(),
            io,
            now: () => NOW,
            signal: stop.signal,
        });
        let port = "";
        try {
            const end = Date.now() + 10_000;
            while (!/http:\/\/localhost:\d+\/#t=/.test(stdout)) {
                assert.ok(Date.now() < end, `no address printed: ${stdout}`);
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            const [, foundPort, token] = /http:\/\/localhost:(\d+)\/#t=([A-Za-z0-9_-]{43})/.exec(
                stdout,
            ) as RegExpExecArray;
            port = foundPort ?? "";
            assert.match(stdout, /The address works once, for five minutes\. Press Ctrl\+C to stop\./);
            const origin = `http://localhost:${port}`;
            const session = await ask(
                Number(port),
                "/api/session",
                { origin, "content-type": "application/json" },
                JSON.stringify({ token }),
            );
            assert.equal(session.status, 200, session.body);
            const auth = { authorization: `Bearer ${session.json().token}` };
            const get = async (where: string) => {
                const reply = await ask(Number(port), where, auth);
                assert.equal(reply.status, 200, `${where}: ${reply.body}`);
                return reply.json();
            };

            // While it runs, the workbench tells the gateways of this state folder that it is open, and no question waits yet.
            const presenceFile = path.join(m.stateDir, "approvals", "workbench.json");
            const presence = JSON.parse(readFileSync(presenceFile, "utf8"));
            assert.deepEqual([presence.version, presence.pid, presence.origin], [1, process.pid, origin]);
            assert.deepEqual(await get("/api/approvals"), { questions: [], passkeys: 0 });

            const overview = await get("/api/overview");
            assert.equal(overview.holds, 1);
            assert.deepEqual(overview.tickets, { active: 2, withWorkflow: 1 });
            assert.deepEqual(overview.today, {
                date: "2026-03-04",
                calls: 3,
                decisions: 1,
                blocked: 2,
                errors: 1,
                turns: 0,
            });
            assert.equal(overview.ticketsDir, m.tickets);

            const tickets = await get("/api/tickets");
            assert.deepEqual(
                tickets.tickets.map((one: any) => one.key),
                ["ORDERS-12", "SPIKE-3"],
            );
            const [orders, spike] = tickets.tickets;
            assert.equal(orders.workflow.stage, "build");
            assert.deepEqual(orders.workflow.stages, ["plan", "build", "ship"]);
            assert.deepEqual(
                orders.holds.map((hold: any) => [hold.until, hold.calls]),
                [["tests-pass-at-head", ["git push"]]],
            );
            assert.deepEqual(orders.repos, [
                {
                    root: m.repo,
                    name: "orders-api",
                    tests: {
                        passed: true,
                        head: COMMIT,
                        ranAt: "2026-03-03T00:00:00.000Z",
                        summary: "passed",
                        outputLines: 2,
                    },
                    pullRequest: {
                        number: 7,
                        state: "OPEN",
                        isDraft: false,
                        url: "https://github.com/acme/orders-api/pull/7",
                        checks: { pass: 1, fail: 0, pending: 0, skipped: 1, total: 2 },
                    },
                },
            ]);
            assert.deepEqual(
                orders.scenarios.map((one: any) => [one.id, one.status]),
                [
                    ["1", "pass"],
                    ["2", "fail"],
                ],
            );
            assert.deepEqual(orders.scenarios[0], {
                id: "1",
                status: "pass",
                at: "2026-03-03T00:00:00.000Z",
                evidence: "Saw the total.",
                source: "agent",
                heads: { [m.repo]: COMMIT },
            });
            assert.deepEqual(
                orders.files.map((one: any) => one.name),
                ["notes.md", "plan.md"],
            );
            assert.deepEqual(orders.ticketStatus, {
                at: "2026-03-03T01:00:00.000Z",
                name: "In Progress",
                category: "indeterminate",
            });
            assert.equal(spike.workflow, undefined);
            assert.equal(spike.ticketStatus, undefined);
            assert.deepEqual(
                spike.files.map((one: any) => one.name),
                ["notes.txt"],
            );

            const plan = await get("/api/ticket-file?key=ORDERS-12&name=plan.md");
            assert.equal(plan.content, "# Plan\n\n<script>alert(1)</script>\n");
            assert.equal(
                (await ask(Number(port), "/api/ticket-file?key=ORDERS-12&name=../../home/x.md", auth)).status,
                400,
            );
            assert.equal((await ask(Number(port), "/api/ticket-file?key=ORDERS-12&name=missing.md", auth)).status, 404);

            const trace = await get("/api/trace");
            assert.equal(trace.summary.total, 4);
            assert.equal(trace.skippedLines, 1);
            assert.deepEqual(trace.summary.durationMs, { p50: 100, p95: 900 });
            assert.deepEqual(
                trace.records.map((one: any) => one.tool),
                ["bash", "logs", "jira", "git"],
                "newest first",
            );
            const blocked = await get("/api/trace?blocked=1&agent=claude-code");
            assert.deepEqual(
                blocked.records.map((one: any) => one.tool),
                ["bash", "git"],
            );
            assert.deepEqual(
                (await get("/api/trace?q=timed")).records.map((one: any) => one.tool),
                ["logs"],
            );
            assert.equal((await get("/api/trace?limit=1")).records.length, 1);

            const status = await get("/api/status");
            assert.equal(status.configFile.path, m.files.jig);
            assert.deepEqual(
                status.agents.map((one: any) => [one.agent, one.detected]),
                [
                    ["claude-code", true],
                    ["pi", false],
                    ["opencode", false],
                    ["codex", false],
                ],
            );
            assert.ok(status.doctor.some((line: any) => line.label === "Jig configuration"));
            assert.deepEqual(status.upstreams, [
                {
                    name: "orders",
                    environment: "staging",
                    pinMode: "strict",
                    pin: { state: "pinned", hash: "sha256:abc", tools: 1, pinnedAt: "2026-03-01T00:00:00.000Z" },
                    commands: [
                        { label: "Check for drift", command: "jig pin orders --check" },
                        { label: "Accept its tools", command: "jig pin orders --accept" },
                    ],
                },
            ]);
            assert.deepEqual(
                status.connectors.filter((one: any) => one.origin === "configured"),
                [{ name: "extra", origin: "configured", module: "./not-there.mjs" }],
            );
            assert.equal(
                status.connectors.filter((one: any) => one.origin === "built-in").length,
                BUILT_IN_CONNECTORS.length,
            );
            // The built-ins nobody named, then jig.json's: its review and its name for git-forge take those built-ins' places.
            assert.deepEqual(status.skills.sources, [
                {
                    name: "workflow",
                    path: path.join(REPOSITORY, "connectors/workflow/skills/workflow"),
                    origin: "built-in",
                },
                { name: "review", path: path.join(m.configDir, "skills/review"), origin: "configured" },
                {
                    name: "acme-git-forge",
                    path: path.join(REPOSITORY, "connectors/git-forge/skills/git-forge"),
                    origin: "configured",
                },
            ]);
            assert.deepEqual(status.skills.problems, []);
            // The workflow section is the only one a connector reads: Plugins already shows upstreams, connectors and skills.
            assert.deepEqual(
                status.connections.sections.map((one: any) => [
                    one.name,
                    one.connector,
                    one.rows.map((row: any) => row.path),
                ]),
                [["workflow", "workflow", ["ticketsDir"]]],
            );
            assert.ok(status.commands.some((one: any) => one.command === "jig setup claude-code"));
            assert.equal((await get("/api/status?refresh=1")).configFile.path, m.files.jig);
        } finally {
            stop.abort();
        }
        assert.equal(await exit, 0);
        await assert.rejects(ask(Number(port), "/"));
        assert.equal(
            existsSync(path.join(m.stateDir, "approvals", "workbench.json")),
            false,
            "stopping takes the note away",
        );
    });

    test("Ctrl+C stops a real process, which takes away its note that the workbench is open", async () => {
        const m = workspace();
        const env = { ...process.env, ...m.env };
        delete env.NODE_TEST_CONTEXT;
        delete env.NODE_OPTIONS;
        const child = spawn(process.execPath, [path.join(REPOSITORY, "packages/cli/src/main.ts"), "ui", "--no-open"], {
            cwd: m.cwd,
            env,
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
            stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
            stderr += chunk;
        });
        const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
        try {
            const end = Date.now() + 20_000;
            while (!/Jig workbench: http:\/\/localhost:\d+\//.test(stdout)) {
                assert.ok(Date.now() < end, `no address printed: ${stdout} ${stderr}`);
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
            const file = path.join(m.stateDir, "approvals", "workbench.json");
            assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, child.pid);
            child.kill("SIGINT");
            // Bounded, so a process that never exits fails here with what it said, not as a test-runner timeout.
            assert.equal(await within(exited, 15_000, "the process to exit after SIGINT"), 0, stderr);
            assert.equal(existsSync(file), false, "the note is gone");
        } finally {
            child.kill("SIGKILL");
        }
    });

    test("--json gives the address once started, and a signal aborted before it starts still exits 0", async () => {
        const m = workspace();
        const stop = new AbortController();
        stop.abort();
        const result = await run(["ui", "--no-open", "--json"], {
            env: m.env,
            cwd: m.cwd,
            adapters: m.adapters(),
            signal: stop.signal,
        });
        assert.equal(result.code, 0, result.stderr);
        const json = result.json();
        assert.equal(json.schema, 1);
        assert.match(json.url, /^http:\/\/localhost:\d+\/#t=[A-Za-z0-9_-]{43}$/);
        assert.equal(json.opened, false);
        await assert.rejects(ask(json.port, "/"));
    });

    test("--config-dir carries into the commands the page shows", async () => {
        const m = workspace();
        const stop = new AbortController();
        stop.abort();
        const { createUiSource } = await import("../src/ui-source.ts");
        const { createContext } = await import("../src/context.ts");
        const ui = await import("@clawdbuilder/jig-ui");
        const ctx = createContext({ env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => NOW }, m.configDir);
        const status = await createUiSource(ctx, ui).status();
        assert.ok(status.commands.some((one) => one.command === `jig doctor --config-dir ${m.configDir}`));
        assert.ok(
            status.upstreams[0]?.commands.some(
                (one) => one.command === `jig pin orders --check --config-dir ${m.configDir}`,
            ),
        );
    });

    test("its revision changes for the section that changed, and only that one", async () => {
        const m = workspace();
        const { createUiSource } = await import("../src/ui-source.ts");
        const { createContext } = await import("../src/context.ts");
        const ui = await import("@clawdbuilder/jig-ui");
        const source = createUiSource(
            createContext({ env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => NOW }, undefined),
            ui,
        );
        const first = await source.revision();
        assert.deepEqual(await source.revision(), first);
        m.put(path.join(m.tickets, "ORDERS-12", "notes.md"), "Notes, longer now.\n");
        const second = await source.revision();
        assert.notEqual(second.tickets, first.tickets);
        assert.deepEqual([second.trace, second.status], [first.trace, first.status]);
        m.put(path.join(m.stateDir, "records", "2026-03-04.jsonl"), "");
        const third = await source.revision();
        assert.notEqual(third.trace, second.trace);
        m.put(path.join(m.stateDir, "connector-pins", "orders.json"), "{}");
        assert.notEqual((await source.revision()).status, third.status);
    });
});

describe("jig ui stops cleanly whenever the stop comes", () => {
    for (const when of ["load", "start"] as const) {
        test(`a Ctrl+C while the workbench ${when === "load" ? "loads" : "starts"} closes it once it is up, and exits 0`, async () => {
            const m = machine();
            const before = signalListeners();
            const ui = fakeUi({ [when]: () => deliver(before, "SIGINT") });
            const result = await within(
                run(["ui", "--no-open"], { env: m.env, cwd: m.cwd, adapters: m.adapters(), loadUi: ui.loadUi }),
                10_000,
                "jig ui to stop",
            );
            assert.equal(result.code, 0, result.stderr);
            assert.equal(ui.closed(), 1, "the server is closed once");
            assert.deepEqual(signalListeners(), before, "no listener is left behind");
        });
    }

    test("--json: a stop while the browser opens still prints the address, closes the server and exits 0", async () => {
        const m = machine();
        const before = signalListeners();
        const ui = fakeUi({
            opened: async () => {
                // One turn later `jig ui` has the server and waits for `opened`.
                await new Promise((resolve) => setImmediate(resolve));
                deliver(before, "SIGTERM");
                return false;
            },
        });
        const result = await within(
            run(["ui", "--json"], { env: m.env, cwd: m.cwd, adapters: m.adapters(), loadUi: ui.loadUi }),
            10_000,
            "jig ui to stop",
        );
        assert.equal(result.code, 0, result.stderr);
        assert.deepEqual(result.json(), { schema: 1, url: "http://localhost:4321/#t=fake", port: 4321, opened: false });
        assert.equal(ui.closed(), 1);
        assert.deepEqual(signalListeners(), before);
    });

    test("a second Ctrl+C while the server closes is taken in, not left to Node to kill the process", async () => {
        const m = machine();
        const before = signalListeners();
        let second = false;
        const ui = fakeUi({
            start: () => deliver(before, "SIGINT"),
            close: () => {
                deliver(before, "SIGINT");
                second = true;
            },
        });
        const result = await within(
            run(["ui", "--no-open"], { env: m.env, cwd: m.cwd, adapters: m.adapters(), loadUi: ui.loadUi }),
            10_000,
            "jig ui to stop",
        );
        assert.equal(result.code, 0, result.stderr);
        assert.ok(second, "the command still listened while it closed");
        assert.equal(ui.closed(), 1);
        assert.deepEqual(signalListeners(), before);
    });
});

describe("what jig ui loads", () => {
    test("the workbench and node:http, and no MCP, gateway, runtime, connector, Pi or marked", () => {
        const m = workspace();
        const loaded = loadedBy([["ui", "--no-open"]], m.env, m.cwd);
        for (const part of ["/packages/ui/src/server.ts", "/packages/cli/src/commands/ui.ts"]) {
            assert.ok(
                loaded.some((url) => url.endsWith(part)),
                part,
            );
        }
        assert.ok(loaded.includes("node:http"));
        assert.deepEqual(
            loaded.filter((url) =>
                /@modelcontextprotocol|@earendil-works|typebox|\/marked\/|\/packages\/(gateway|runtime)\/|\/connectors\/|\/plugins\//.test(
                    url,
                ),
            ),
            [],
        );
    });

    test("doctor, status, lens, setup and skills load neither the workbench nor node:http", () => {
        const m = workspace();
        // No real `claude` is run: the folder alone makes the agent detected.
        const empty = path.join(m.root, "no-programs");
        mkdirSync(empty);
        mkdirSync(m.claudeDir);
        m.env.PATH = empty;
        const loaded = loadedBy(
            [["doctor"], ["status"], ["lens"], ["setup", "claude-code", "--dry-run"], ["skills", "sync"]],
            m.env,
            m.cwd,
        );
        assert.deepEqual(
            loaded.filter(
                (url) =>
                    url.includes("/packages/ui/") ||
                    url.includes("jig-ui") ||
                    HEAVY_MODULES.test(url) ||
                    // The built-in skills are found, never loaded.
                    url.includes("/connectors/"),
            ),
            [],
        );
    });
});

describe("pieces", () => {
    test("a skill source without an origin, as an older CLI gives it, is still one the workbench takes", () => {
        const older = { name: "review", path: "/skills/review" } satisfies UiStatus["skills"]["sources"][number];
        const newer = { ...older, origin: "built-in" } satisfies UiStatus["skills"]["sources"][number];
        assert.equal("origin" in older, false);
        assert.equal(newer.origin, "built-in");
    });

    test("the built-in connectors are the ones the gateway bundle builds in", () => {
        const main = readFileSync(path.join(REPOSITORY, "adapters/claude-code/src/gateway-main.ts"), "utf8");
        const built = [
            ...main.matchAll(/^import \{ create\w+Connector \} from "@clawdbuilder\/jig-([a-z-]+)";$/gm),
        ].map((match) => match[1]);
        assert.deepEqual(BUILT_IN_CONNECTORS.map((one) => one.name).sort(), [...built].sort());
    });

    test("a workflow state is read field by field, and refused when it is not one", () => {
        assert.equal(parseWorkflowState([], "A-1"), "not a JSON object");
        assert.equal(parseWorkflowState({ version: 2 }, "A-1"), "a version this reader does not know");
        assert.equal(
            parseWorkflowState(
                { version: 1, ticket: "B-2", workflow: "f", startedAt: "x", stage: "s", stageSince: "x" },
                "A-1",
            ),
            "it names another ticket",
        );
        const state = parseWorkflowState(
            {
                version: 1,
                ticket: "A-1",
                workflow: "f",
                startedAt: "x",
                stage: "s",
                stageSince: "x",
                repos: ["relative", "/abs"],
                tests: { "/abs": { head: "h" } },
                history: [{ at: "x", via: "jump", to: "s" }],
            },
            "A-1",
        );
        assert.ok(typeof state !== "string");
        assert.deepEqual([state.repos, state.tests, state.history], [["/abs"], {}, []]);
        // A file from before the ticket's status was kept has none.
        assert.equal(state.ticketStatus, undefined);
    });

    test("the ticket's status and a pull request's merge time are read when whole, and dropped when not", () => {
        const base = { version: 1, ticket: "A-1", workflow: "f", startedAt: "x", stage: "s", stageSince: "x" };
        const status = { at: "2026-03-03T01:00:00.000Z", name: "Closed", category: "done", error: "Jira said 503" };
        const pr = { number: 7, state: "MERGED", url: "u", headRefOid: "h", mergedAt: "2026-03-02T00:00:00.000Z" };
        const read = parseWorkflowState(
            { ...base, ticketStatus: status, pullRequests: { "/abs": { at: "x", branch: "b", head: "h", pr } } },
            "A-1",
        );
        assert.ok(typeof read !== "string");
        assert.deepEqual(read.ticketStatus, status);
        assert.equal(read.pullRequests["/abs"]?.pr?.mergedAt, "2026-03-02T00:00:00.000Z");
        for (const broken of [
            { at: status.at, name: "Closed" },
            { ...status, name: "" },
            { ...status, category: "x".repeat(300) },
            { ...status, name: "two\nlines" },
            "Closed",
        ]) {
            const dropped = parseWorkflowState({ ...base, ticketStatus: broken }, "A-1");
            assert.ok(typeof dropped !== "string");
            assert.equal(dropped.ticketStatus, undefined, JSON.stringify(broken));
        }
        // A bad error is left out; the name and category stay.
        const noisy = parseWorkflowState({ ...base, ticketStatus: { ...status, error: "a\nb" } }, "A-1");
        assert.ok(typeof noisy !== "string");
        assert.equal(noisy.ticketStatus?.error, undefined);
        assert.equal(noisy.ticketStatus?.name, "Closed");
    });

    test("skipped checks, test output lines and scenario provenance are kept, and bad values dropped", () => {
        const base = { version: 1, ticket: "A-1", workflow: "f", startedAt: "x", stage: "s", stageSince: "x" };
        const head = "a".repeat(40);
        const read = parseWorkflowState(
            {
                ...base,
                tests: {
                    "/abs": {
                        head,
                        passed: true,
                        exitCode: 0,
                        command: "npm test",
                        ranAt: "x",
                        summary: "command succeeded (exit 0)",
                        clean: true,
                        sandboxed: false,
                        outputLines: 0,
                    },
                },
                scenarios: {
                    "1": {
                        status: "pass",
                        hash: "h",
                        at: "x",
                        evidence: "Saw it.",
                        source: "agent",
                        heads: { "/abs": head, "": head, "/bad": "not-a-commit" },
                    },
                    "2": {
                        status: "waived",
                        hash: "h",
                        at: "x",
                        reason: "Not needed.",
                        source: "bogus",
                        heads: "not a map",
                    },
                },
                pullRequests: {
                    "/abs": {
                        at: "x",
                        branch: "b",
                        head,
                        checks: { pass: 1, fail: 0, pending: 0, skipped: 2, total: 3 },
                    },
                },
            },
            "A-1",
        );
        assert.ok(typeof read !== "string");
        assert.equal(read.tests["/abs"]?.outputLines, 0);
        assert.deepEqual(read.scenarios["1"], {
            status: "pass",
            hash: "h",
            at: "x",
            evidence: "Saw it.",
            source: "agent",
            heads: { "/abs": head },
        });
        assert.deepEqual(read.scenarios["2"], {
            status: "waived",
            hash: "h",
            at: "x",
            reason: "Not needed.",
        });
        assert.equal(read.pullRequests["/abs"]?.checks?.skipped, 2);
        const noSkip = parseWorkflowState(
            {
                ...base,
                pullRequests: {
                    "/abs": { at: "x", branch: "b", head, checks: { pass: 1, fail: 0, pending: 0, total: 1 } },
                },
            },
            "A-1",
        );
        assert.ok(typeof noSkip !== "string");
        assert.equal(noSkip.pullRequests["/abs"]?.checks?.skipped, undefined);
    });

    test("percentiles by nearest rank, and shell words", () => {
        assert.equal(percentile([], 0.5), null);
        assert.equal(percentile([5], 0.95), 5);
        assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
        assert.equal(percentile([1, 2, 3, 4], 0.95), 4);
        assert.equal(shellWord("/home/me/.config/jig"), "/home/me/.config/jig");
        assert.equal(shellWord("/home/me/my jig"), "'/home/me/my jig'");
        assert.equal(shellWord("it's"), "'it'\\''s'");
    });
});

describe("the Jira site tickets link to", () => {
    test("is jira.site as a plain https address, with no / at the end", () => {
        assert.equal(jiraSiteOf({ site: "https://jira.example.com" }), "https://jira.example.com");
        assert.equal(jiraSiteOf({ site: "https://jira.example.com/" }), "https://jira.example.com");
        assert.equal(jiraSiteOf({ site: "https://example.com/jira/" }), "https://example.com/jira");
    });

    test("is missing without a jira section or site, and for any other address", () => {
        for (const section of [
            undefined,
            null,
            "https://jira.example.com",
            {},
            { site: 42 },
            { site: "not an address" },
            { site: "http://jira.example.com" },
            { site: "javascript:alert(1)" },
            { site: "https://me:secret@jira.example.com" },
            { site: "https://jira.example.com/?a=1" },
            { site: "https://jira.example.com/#top" },
        ]) {
            assert.equal(jiraSiteOf(section), undefined, JSON.stringify(section));
        }
    });
});
