// Regressions for stale replies and concurrent writers: a delayed tracker read, a replacement while a read is in
// flight, another Node process writing in between, stale lock recovery, and two holds publishers finishing out of order.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { HttpRequest, HttpResponse } from "@clawdbuilder/jig-protocol";
import { status } from "../src/actions-read.ts";
import { planAdvance } from "../src/actions-stages.ts";
import { planStart } from "../src/actions-start.ts";
import { parseWorkflow } from "../src/definition.ts";
import { syncHolds } from "../src/holds.ts";
import { newState, readState, writeState } from "../src/store.ts";
import type { WorkflowState } from "../src/store.ts";
import type { Work } from "../src/work.ts";
import { folder } from "./support.ts";

const JIRA = { site: "https://example.com", auth: { transport: "stub" } };

const reply = (statusCode: number, body: string): HttpResponse => ({
    status: statusCode,
    headers: {},
    cookies: [],
    body,
    bytes: Buffer.byteLength(body),
    truncated: false,
    binary: false,
});

const issue = (name: string, category: string): string =>
    JSON.stringify({ fields: { status: { name, statusCategory: { key: category } } } });

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function delayedTracker() {
    const asked = deferred<void>();
    const answer = deferred<HttpResponse>();
    return {
        request: (_request: HttpRequest) => {
            asked.resolve();
            return answer.promise;
        },
        asked: asked.promise,
        release: (body: string) => answer.resolve(reply(200, body)),
    };
}

const immediateTracker = (body: string) => async () => reply(200, body);

function makeWork(
    stateDir: string,
    workflows: Record<string, unknown>,
    options: {
        request?: (request: HttpRequest) => Promise<HttpResponse>;
        git?: (root: string, args: readonly string[]) => Promise<unknown>;
    } = {},
): Work {
    const loaded = {
        workflows: new Map(),
        failures: [],
        disabled: [],
    };
    for (const [name, spec] of Object.entries(workflows)) {
        const parsed = parseWorkflow(JSON.stringify(spec), name);
        assert.ok("workflow" in parsed, JSON.stringify(parsed));
        loaded.workflows.set(name, { workflow: parsed.workflow, file: path.join(stateDir, `${name}.json`) });
    }
    const work = {
        jig: {
            config: {
                section: (name: string) => (name === "jira" ? JIRA : undefined),
                problems: () => [],
            },
            http: { request: options.request ?? immediateTracker(issue("Open", "new")) },
            exec: {
                git:
                    options.git ?? (async () => ({ code: 1, stdout: "", stderr: "not a repository", timedOut: false })),
            },
        },
        cwd: stateDir,
        places: { stateDir, configDir: stateDir, home: stateDir },
        settings: {
            folders: [],
            disabled: [],
            ticketsDir: path.join(stateDir, "tickets"),
            tests: [],
            testTimeoutSeconds: 900,
            values: {},
        },
        loaded,
        now: () => new Date(),
    };
    return work as unknown as Work;
}

const stateOf = (stateDir: string, ticket: string): WorkflowState => {
    const read = readState(stateDir, ticket);
    assert.equal(read.kind, "state");
    return read.state;
};

const PLANS = {
    name: "feature",
    stages: [{ id: "plan" }, { id: "build" }, { id: "close", exit: ["ticket-closed"] }],
};

describe("stale reads and concurrent writers", () => {
    test("a delayed ticket status does not revert a newer stage and history", async () => {
        const stateDir = folder();
        const ticket = "ACME-1";
        writeState(
            stateDir,
            newState({
                ticket,
                workflow: "feature",
                stage: "plan",
                notes: null,
                now: new Date("2026-01-01T00:00:00.000Z"),
            }),
        );
        const tracker = delayedTracker();
        const work = makeWork(stateDir, { feature: PLANS }, { request: tracker.request });

        const refresh = status(work, { ticket });
        await tracker.asked;
        const advance = await planAdvance(work, { ticket });
        assert.equal(advance.needsApproval, false);
        await advance.run();
        assert.equal(stateOf(stateDir, ticket).stage, "build");

        tracker.release(issue("Open", "new"));
        await refresh;

        const saved = stateOf(stateDir, ticket);
        assert.equal(saved.stage, "build");
        assert.deepEqual(
            saved.history.map((move) => move.to),
            ["plan", "build"],
        );
        assert.equal(saved.ticketStatus?.name, "Open");
        assert.equal(saved.ticketStatus?.category, "new");
    });

    test("a stale ticket status after start with replace changes nothing", async () => {
        const stateDir = folder();
        const ticket = "ACME-1";
        const old = newState({
            ticket,
            workflow: "feature",
            stage: "plan",
            notes: "old notes",
            now: new Date("2026-01-01T00:00:00.000Z"),
        });
        old.stage = "build";
        old.repos = [folder()];
        old.tests["/work/orders-api"] = {
            head: "a".repeat(40),
            passed: true,
            exitCode: 0,
            command: "npm test",
            ranAt: "2026-01-01T00:00:00.000Z",
            summary: "passed",
            clean: true,
            sandboxed: true,
        };
        writeState(stateDir, old);
        const tracker = delayedTracker();
        const work = makeWork(stateDir, { feature: PLANS }, { request: tracker.request });

        const refresh = status(work, { ticket });
        await tracker.asked;
        const planned = await planStart(work, { ticket, workflow: "feature", replace: true });
        await planned.run();
        const expected = stateOf(stateDir, ticket);
        assert.notEqual(expected.startedAt, old.startedAt);
        assert.equal(expected.stage, "plan");
        assert.deepEqual(expected.repos, []);
        assert.deepEqual(expected.tests, {});

        tracker.release(issue("Open", "new"));
        await refresh;

        assert.deepEqual(stateOf(stateDir, ticket), expected);
    });

    test("a second node process writing newer evidence during a delayed status is merged on reread", async () => {
        const stateDir = folder();
        const ticket = "ACME-1";
        const root = path.join(stateDir, "orders-api");
        writeState(
            stateDir,
            newState({
                ticket,
                workflow: "feature",
                stage: "plan",
                notes: null,
                now: new Date("2026-01-01T00:00:00.000Z"),
            }),
        );
        const tracker = delayedTracker();
        const work = makeWork(stateDir, { feature: PLANS }, { request: tracker.request });

        const refresh = status(work, { ticket });
        await tracker.asked;
        const storeUrl = pathToFileURL(
            path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/store.ts"),
        ).href;
        const script = `
            const { readState, writeState } = await import(process.env.JIG_STORE_URL);
            const read = readState(process.env.JIG_STATE_DIR, process.env.JIG_TICKET);
            if (read.kind !== "state") process.exit(2);
            const head = "a".repeat(40);
            const at = new Date().toISOString();
            writeState(process.env.JIG_STATE_DIR, {
                ...read.state,
                stage: "build",
                stageSince: at,
                history: [...read.state.history, { at, via: "advance", from: "plan", to: "build" }],
                tests: {
                    ...read.state.tests,
                    [process.env.JIG_ROOT]: {
                        head,
                        passed: true,
                        exitCode: 0,
                        command: "npm test",
                        ranAt: at,
                        summary: "passed",
                        clean: true,
                        sandboxed: true,
                    },
                },
            });
        `;
        const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
            encoding: "utf8",
            env: {
                ...process.env,
                JIG_STORE_URL: storeUrl,
                JIG_STATE_DIR: stateDir,
                JIG_TICKET: ticket,
                JIG_ROOT: root,
            },
        });
        assert.equal(child.status, 0, child.stderr);

        tracker.release(issue("Open", "new"));
        await refresh;

        const saved = stateOf(stateDir, ticket);
        assert.equal(saved.stage, "build");
        assert.equal(saved.history.at(-1)?.to, "build");
        assert.equal(saved.tests[root]?.passed, true);
        assert.equal(saved.ticketStatus?.name, "Open");
    });

    test("a per-ticket lock left by a dead process is recovered", async () => {
        const stateDir = folder();
        const ticket = "ACME-1";
        writeState(
            stateDir,
            newState({
                ticket,
                workflow: "feature",
                stage: "plan",
                notes: null,
                now: new Date("2026-01-01T00:00:00.000Z"),
            }),
        );
        const exited = spawnSync(process.execPath, ["-e", ""]);
        assert.ok((exited.pid ?? 0) > 0);
        const lock = path.join(stateDir, "workflows", ticket, ".lock");
        writeFileSync(lock, JSON.stringify({ pid: exited.pid, at: new Date().toISOString() }), { mode: 0o600 });
        const work = makeWork(stateDir, { feature: PLANS }, { request: immediateTracker(issue("Open", "new")) });

        await status(work, { ticket });

        assert.equal(stateOf(stateDir, ticket).ticketStatus?.name, "Open");
        assert.equal(existsSync(lock), false);
    });

    test("a lock older than the limit is broken", async () => {
        const stateDir = folder();
        const ticket = "ACME-1";
        writeState(
            stateDir,
            newState({
                ticket,
                workflow: "feature",
                stage: "plan",
                notes: null,
                now: new Date("2026-01-01T00:00:00.000Z"),
            }),
        );
        const lock = path.join(stateDir, "workflows", ticket, ".lock");
        writeFileSync(lock, JSON.stringify({ pid: process.pid, at: "2025-01-01T00:00:00.000Z" }), { mode: 0o600 });
        const work = makeWork(stateDir, { feature: PLANS }, { request: immediateTracker(issue("Open", "new")) });

        await status(work, { ticket });

        assert.equal(stateOf(stateDir, ticket).ticketStatus?.name, "Open");
        assert.equal(existsSync(lock), false);
    });

    test("two holds publishers finishing out of order leave the newer holds and stage models", async () => {
        const stateDir = folder();
        const ticket = "ACME-1";
        const root = folder();
        const head = "a".repeat(40);
        const flow = {
            name: "flow",
            match: { ticket: "^ACME-\\d+$" },
            stages: [
                { id: "build", exit: ["review-done"], models: ["claude-build-*"] },
                { id: "review", exit: [], models: ["claude-review-*"] },
                { id: "done" },
            ],
            holds: [{ until: "review-done", calls: ["git push"] }],
        };
        const old = newState({
            ticket,
            workflow: "flow",
            stage: "build",
            notes: null,
            now: new Date("2026-01-01T00:00:00.000Z"),
        });
        old.repos = [root];
        writeState(stateDir, old);

        let releaseA!: () => void;
        const aGate = new Promise<void>((resolve) => {
            releaseA = resolve;
        });
        let reachedA!: () => void;
        const aStarted = new Promise<void>((resolve) => {
            reachedA = resolve;
        });
        let blockA = true;
        const gitAnswer = (args: readonly string[]) => {
            const command = args.join(" ");
            if (command.startsWith("rev-parse --verify --quiet HEAD"))
                return { code: 0, stdout: `${head}\n`, stderr: "", timedOut: false };
            if (command.startsWith("symbolic-ref --short -q HEAD"))
                return { code: 0, stdout: "main\n", stderr: "", timedOut: false };
            if (command === "status --porcelain") return { code: 0, stdout: "", stderr: "", timedOut: false };
            if (command === "remote get-url origin")
                return { code: 0, stdout: "https://github.com/acme/orders-api.git\n", stderr: "", timedOut: false };
            return { code: 0, stdout: "", stderr: "", timedOut: false };
        };
        const git = async (_root: string, args: readonly string[]) => {
            if (blockA && args[0] === "rev-parse") {
                blockA = false;
                reachedA();
                await aGate;
            }
            return gitAnswer(args);
        };
        const work = makeWork(stateDir, { flow }, { git });
        const holdsFile = path.join(stateDir, "workflow-holds.json");

        const first = syncHolds(work);
        await aStarted;
        writeState(stateDir, {
            ...old,
            stage: "review",
            reviews: { [root]: { head, at: "2026-01-02T00:00:00.000Z" } },
        });
        const second = syncHolds(work);
        // Let the unfixed second publisher finish while the first is still paused.
        for (let turn = 0; turn < 5; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(existsSync(holdsFile), false, "the second publisher waits for the holds lock");
        releaseA();
        await Promise.all([first, second]);

        const file = JSON.parse(readFileSync(holdsFile, "utf8")) as {
            holds: Array<{ ticket: string; until: string; metAt?: Record<string, string> }>;
            models?: Array<{ ticket: string; stage: string; allowed: string[] }>;
        };
        const hold = file.holds.find((entry) => entry.ticket === ticket && entry.until === "review-done");
        assert.ok(hold !== undefined);
        assert.deepEqual(hold.metAt, { [root]: head });
        assert.deepEqual(file.models, [
            {
                ticket,
                workflow: "flow",
                stage: "review",
                allowed: ["claude-review-*"],
                repos: [root],
            },
        ]);
    });
});
