// Regressions for coordinated writers: stage and start plans checked under the lock, a child process holding the ticket
// lock while the parent waits, and a live busy lock failing without changing the state.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { planAdvance } from "../src/actions-stages.ts";
import { planStart } from "../src/actions-start.ts";
import { parseWorkflow } from "../src/definition.ts";
import { newState, readState, stateLockPath, statePath, updateState, writeState } from "../src/store.ts";
import type { WorkflowState } from "../src/store.ts";
import type { Work } from "../src/work.ts";
import { folder } from "./support.ts";

const JIRA = { site: "https://example.com", auth: { transport: "stub" } };

function makeWork(
    stateDir: string,
    workflows: Record<string, unknown>,
    options: { calls?: { run: (call: unknown, signal?: AbortSignal) => Promise<unknown> } } = {},
): Work {
    const loaded = { workflows: new Map(), failures: [], disabled: [] };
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
            http: {
                request: async () => ({
                    status: 200,
                    headers: {},
                    cookies: [],
                    body: "{}",
                    bytes: 2,
                    truncated: false,
                    binary: false,
                }),
            },
            exec: { git: async () => ({ code: 1, stdout: "", stderr: "not a repository", timedOut: false }) },
            ...(options.calls === undefined ? {} : { calls: options.calls }),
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

const FLOW = {
    name: "feature",
    stages: [
        { id: "plan" },
        {
            id: "build",
            onStart: [{ tool: "jira", action: "comment", input: { key: "{ticket}" } }],
        },
        { id: "done" },
    ],
};

describe("writers coordinated under the ticket lock", () => {
    test("two advances planned from the same stage run once", async () => {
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
        let runs = 0;
        const work = makeWork(
            stateDir,
            { feature: FLOW },
            {
                calls: {
                    run: async () => {
                        runs++;
                        return { text: "ok", isError: false };
                    },
                },
            },
        );
        const first = await planAdvance(work, { ticket });
        const second = await planAdvance(work, { ticket });
        assert.equal(first.needsApproval, false);
        await first.run();
        await assert.rejects(
            () => second.run(),
            /the stage of ACME-1 changed while the call ran \(now build\); call it again/,
        );
        const saved = stateOf(stateDir, ticket);
        assert.equal(saved.stage, "build");
        assert.equal(saved.history.length, 2);
        assert.deepEqual(
            saved.history.filter((move) => move.from === "plan" && move.to === "build"),
            [saved.history[1]],
        );
        assert.equal(runs, 1);
    });

    test("start refuses under the lock when the state appeared after a plan that saw none", async () => {
        const stateDir = folder();
        const ticket = "ACME-1";
        const work = makeWork(stateDir, { feature: FLOW });
        const planned = await planStart(work, { ticket, workflow: "feature" });
        const appeared = newState({
            ticket,
            workflow: "feature",
            stage: "plan",
            notes: null,
            now: new Date("2026-02-02T00:00:00.000Z"),
        });
        appeared.stage = "build";
        writeState(stateDir, appeared);
        const before = stateOf(stateDir, ticket);
        await assert.rejects(
            () => planned.run(),
            /the workflow state of ACME-1 changed while the call ran; call it again/,
        );
        assert.deepEqual(stateOf(stateDir, ticket), before);
        assert.equal(existsSync(path.join(stateDir, "tickets")), false);
    });

    test("start refuses under the lock when startedAt changed after a plan that saw one", async () => {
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
        const work = makeWork(stateDir, { feature: FLOW });
        const planned = await planStart(work, { ticket, workflow: "feature", replace: true });
        const changed = stateOf(stateDir, ticket);
        writeState(stateDir, {
            ...changed,
            stage: "build",
            stageSince: "2026-03-03T00:00:00.000Z",
            startedAt: "2026-03-03T00:00:00.000Z",
        });
        const before = stateOf(stateDir, ticket);
        await assert.rejects(
            () => planned.run(),
            /the workflow state of ACME-1 changed while the call ran; call it again/,
        );
        assert.deepEqual(stateOf(stateDir, ticket), before);
        assert.equal(existsSync(path.join(stateDir, "workflows", ticket, "workflow-history")), false);
    });

    test("updateState waits for another process's lock and keeps both changes", async () => {
        const stateDir = folder();
        const ticket = "ACME-1";
        const root = path.join(stateDir, "orders-api");
        const head = "a".repeat(40);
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
        const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
        const script = `
            const { acquireFileLock } = await import(process.env.JIG_LOCK_URL);
            const { readState, writeState } = await import(process.env.JIG_STORE_URL);
            const lock = acquireFileLock(process.env.JIG_LOCK_FILE, "child test");
            try {
                const read = readState(process.env.JIG_STATE_DIR, process.env.JIG_TICKET);
                if (read.kind !== "state") process.exit(2);
                const at = new Date().toISOString();
                const head = "a".repeat(40);
                writeState(process.env.JIG_STATE_DIR, {
                    ...read.state,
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
                process.stdout.write("held\\n");
                await new Promise((resolve) => setTimeout(resolve, 500));
                // Written while the lock is still held: the parent's change must start after this moment.
                writeState(process.env.JIG_STATE_DIR, { ...readState(process.env.JIG_STATE_DIR, process.env.JIG_TICKET).state, notesAtStage: String(Date.now()) });
            } finally {
                lock.release();
            }
        `;
        const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
            env: {
                ...process.env,
                JIG_LOCK_URL: pathToFileURL(path.join(source, "lock.ts")).href,
                JIG_STORE_URL: pathToFileURL(path.join(source, "store.ts")).href,
                JIG_LOCK_FILE: stateLockPath(stateDir, ticket),
                JIG_STATE_DIR: stateDir,
                JIG_TICKET: ticket,
                JIG_ROOT: root,
            },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stderr = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
            stderr += chunk;
        });
        const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
        await new Promise<void>((resolve, reject) => {
            let out = "";
            child.stdout.setEncoding("utf8");
            child.stdout.on("data", (chunk: string) => {
                out += chunk;
                if (out.includes("held\n")) resolve();
            });
            child.on("error", reject);
            child.on("exit", (code) => {
                if (!out.includes("held\n")) reject(new Error(`child exited ${code}: ${stderr}`));
            });
        });
        let releasedAt = 0;
        let entered = 0;
        updateState(stateDir, ticket, (state) => {
            entered = Date.now();
            releasedAt = Number(state.notesAtStage);
            state.reviews[root] = { head, at: new Date().toISOString() };
        });
        // The parent saw the child's last write, made just before it released the lock, so it ran after the release.
        assert.ok(
            releasedAt > 0 && entered >= releasedAt,
            `updateState ran inside the child's lock (${entered} < ${releasedAt})`,
        );
        assert.equal(await exited, 0, stderr);
        const saved = stateOf(stateDir, ticket);
        assert.equal(saved.tests[root]?.passed, true);
        assert.equal(saved.reviews[root]?.head, head);
        assert.equal(existsSync(stateLockPath(stateDir, ticket)), false);
    });

    test("a fresh lock held by a live pid makes updateState fail without changing the state", () => {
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
        const lock = stateLockPath(stateDir, ticket);
        const lockText = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), nonce: "held-elsewhere" });
        writeFileSync(lock, lockText, { mode: 0o600 });
        const file = statePath(stateDir, ticket);
        const before = readFileSync(file, "utf8");
        const started = Date.now();
        assert.throws(
            () =>
                updateState(stateDir, ticket, (state) => {
                    state.stage = "build";
                }),
            /call it again/,
        );
        const waited = Date.now() - started;
        assert.ok(waited >= 2500, `updateState did not wait for the busy lock (${waited} ms)`);
        assert.equal(readFileSync(file, "utf8"), before);
        assert.equal(readFileSync(lock, "utf8"), lockText);
        unlinkSync(lock);
    });
});
