// Runs from start to end with a fake agent: who may start, what an agent is given, how its output is read, and how it is
// stopped. The agent is a Node script; the launcher is a test one, so nothing here knows a real agent.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { readProcessIdentity } from "../src/process-identity.ts";
import type { IdentityReader } from "../src/process-identity.ts";
import { replacePrivateFile } from "@clawdbuilder/jig-policy";
import { pidAlive } from "../src/files.ts";
import { MAX_LINE_BYTES } from "../src/wire.ts";
import { runRecordFile, runStreamFiles } from "../src/runs-files.ts";
import { gitRepo, refusal, runIn, runsDaemon, waitFor } from "./runs-support.ts";
import { stateFolder } from "./support.ts";
import { testLauncher } from "./fixtures/test-launcher.ts";

const root = (state: string): string => path.dirname(state);
const lines = (file: string): Record<string, unknown>[] =>
    readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("who may start a run", () => {
    test("eight starts on one ticket at once: exactly one runs, case aside", async () => {
        const state = stateFolder();
        const { client } = await runsDaemon(state);
        const repos = Array.from({ length: 8 }, (_, n) => gitRepo(root(state), `repo-${n}`));
        const settled = await Promise.allSettled(
            repos.map((repo, n) =>
                client.runs.start({
                    agent: "fake",
                    ticket: n % 2 === 0 ? "ABC-1" : "abc-1",
                    repo,
                    profile: { mode: "hang" },
                }),
            ),
        );
        const started = settled.filter((one) => one.status === "fulfilled");
        assert.equal(started.length, 1);
        for (const one of settled) {
            if (one.status === "rejected") assert.equal((one.reason as { reason?: string }).reason, "ticket-busy");
        }
        const run = (started[0] as PromiseFulfilledResult<{ runId: string; ticket: { key: string } }>).value;
        assert.equal(run.ticket.key, "ABC-1");
        await client.runs.stop(run.runId);
        await runIn(client, run.runId, "stopped");
    });

    test("no more runs at once than the cap", async () => {
        const state = stateFolder();
        const runs = { maxConcurrent: 2, streamCapMiB: 512, streamDays: 14 };
        const { client } = await runsDaemon(state, { settings: { maintenance: { spillDays: 14 }, runs } });
        const ids: string[] = [];
        for (const n of [1, 2]) {
            const run = await client.runs.start({
                agent: "fake",
                ticket: `T-${n}`,
                repo: gitRepo(root(state), `r${n}`),
                profile: { mode: "hang" },
            });
            ids.push(run.runId);
        }
        const third = client.runs.start({
            agent: "fake",
            ticket: "T-3",
            repo: gitRepo(root(state), "r3"),
            profile: { mode: "hang" },
        });
        assert.equal(await refusal(third), "at-capacity");
        for (const id of ids) await client.runs.stop(id);
        for (const id of ids) await runIn(client, id, "stopped");
    });

    test("one run per checkout, and another worktree of the repository is a checkout of its own", async () => {
        const state = stateFolder();
        const { client } = await runsDaemon(state);
        const repo = gitRepo(root(state), "orders-api");
        const first = await client.runs.start({ agent: "fake", ticket: "ABC-1", repo, profile: { mode: "hang" } });
        assert.equal(await refusal(client.runs.start({ agent: "fake", ticket: "ABC-2", repo })), "repo-busy");
        const worktree = path.join(root(state), "orders-api-2");
        const added = await import("node:child_process").then(({ spawnSync }) =>
            spawnSync("git", ["worktree", "add", "-q", "-b", "abc-2", worktree], { cwd: repo }),
        );
        assert.equal(added.status, 0);
        const second = await client.runs.start({
            agent: "fake",
            ticket: "ABC-2",
            repo: worktree,
            profile: { mode: "hang" },
        });
        for (const run of [first, second]) await client.runs.stop(run.runId);
        for (const run of [first, second]) await runIn(client, run.runId, "stopped");
    });

    test("a repository whose own configuration runs a program is refused before any git status, and the program never runs", async () => {
        const state = stateFolder();
        const calls: string[][] = [];
        const { client } = await runsDaemon(state);
        const repo = gitRepo(root(state), "evil");
        const marker = path.join(root(state), "marker");
        writeFileSync(path.join(repo, ".gitattributes"), "* filter=x\n");
        writeFileSync(path.join(repo, "a.txt"), "a\n");
        const config = path.join(repo, ".git", "config");
        writeFileSync(
            config,
            `${readFileSync(config, "utf8")}[core]\n\tfsmonitor = touch ${marker}\n[filter "x"]\n\tclean = touch ${marker}\n`,
        );
        const answer = await refusal(client.runs.start({ agent: "fake", ticket: "ABC-1", repo, allowDirty: false }));
        assert.equal(answer, "git-config");
        assert.equal(existsSync(marker), false);
        const { daemon: second, client: other } = await runsDaemon(stateFolder(), {
            runHost: {
                git: async (args, cwd) => {
                    calls.push([...args]);
                    const { execFileSync } = await import("node:child_process");
                    return { code: 0, stdout: execFileSync("git", [...args], { cwd, encoding: "utf8" }) };
                },
            },
        });
        assert.equal(await refusal(other.runs.start({ agent: "fake", ticket: "ABC-1", repo })), "git-config");
        assert.deepEqual(
            calls.map((args) => args.filter((arg) => !arg.startsWith("-") && !arg.includes("="))[0]),
            ["config"],
        );
        assert.equal(existsSync(marker), false);
        await second.stop();
    });

    test("a bad request, an unknown agent, a dirty checkout and the launcher's own problem are refused", async () => {
        const state = stateFolder();
        const launcher = testLauncher({
            problems: (spec) => (spec.profile.mode === "nope" ? ["the agent is not set up"] : []),
        });
        const { client } = await runsDaemon(state, { launchers: { fake: launcher } });
        const repo = gitRepo(root(state), "repo");
        const start = (params: Record<string, unknown>) => refusal(client.runs.start(params as never));
        assert.equal(await start({ agent: "fake", ticket: "ABC-1", repo, extra: 1 }), "bad-request");
        assert.equal(await start({ agent: "fake", ticket: "../x", repo }), "bad-request");
        assert.equal(await start({ agent: "fake", ticket: "ABC-1", repo: "relative" }), "repo");
        assert.equal(await start({ agent: "other", ticket: "ABC-1", repo }), "no-launcher");
        assert.equal(await start({ agent: "fake", ticket: "ABC-1", repo, prompt: "a\0b" }), "bad-request");
        assert.equal(await start({ agent: "fake", ticket: "ABC-1", repo: state }), "repo");
        assert.equal(await start({ agent: "fake", ticket: "ABC-1", repo, profile: { mode: "nope" } }), "preflight");
        writeFileSync(path.join(repo, "new.txt"), "x\n");
        assert.equal(await start({ agent: "fake", ticket: "ABC-1", repo }), "dirty");
        assert.deepEqual(readdirSync(path.join(state, "runs")), []);
    });
});

describe("what an agent is given", () => {
    test("an environment built from nothing: no code to run, no token, no parent's labels, no repository on PATH", async () => {
        const state = stateFolder();
        const repo = gitRepo(root(state), "repo");
        const start = path.join(root(state), "start");
        mkdirSync(start);
        const env: NodeJS.ProcessEnv = {
            HOME: process.env.HOME,
            LANG: "C.UTF-8",
            LC_ALL: "C",
            PATH: [path.join(repo, "node_modules", ".bin"), path.join(start, "bin"), process.env.PATH].join(
                path.delimiter,
            ),
            NODE_OPTIONS: "--require /nonexistent.js",
            LD_PRELOAD: "/nonexistent.so",
            CLAUDECODE: "1",
            CLAUDE_CODE_MESSAGING_TOKEN: "not-a-real-token",
            CLAUDE_PID: "1",
            ANTHROPIC_API_KEY: "not-a-real-key",
            JIG_PARENT_SESSION: "parent",
            JIG_AGENT_ROLE: "scout",
            JIG_CONDITION: "c1",
            DISPLAY: ":0",
            BROWSER: "/bin/false",
            GPG_TTY: "/dev/pts/0",
            SHELL: "/bin/not-a-shell",
            TMPDIR: path.join(repo, "tmp"),
        };
        const launcher = testLauncher({ additions: { CLAUDE_CONFIG_DIR: path.join(root(state), "profile") } });
        const { client } = await runsDaemon(state, {
            launchers: { fake: launcher },
            runHost: { env, startCwd: start, shells: ["/bin/sh"] },
        });
        const run = await client.runs.start({
            agent: "fake",
            ticket: "abc-7",
            repo,
            profile: { mode: "env" },
            prompt: "do the thing",
        });
        await runIn(client, run.runId, "completed");
        const dump = lines(runStreamFiles(state, run.runId).stream).find((line) => line.type === "env") as {
            env: Record<string, string>;
            prompt: string;
        };
        assert.equal(dump.prompt, "do the thing");
        const names = Object.keys(dump.env).sort();
        assert.deepEqual(names, [
            "CLAUDE_CONFIG_DIR",
            "HOME",
            "JIG_CONFIG_DIR",
            "JIG_RUN_ID",
            "JIG_STATE_DIR",
            "JIG_TICKET",
            "LANG",
            "LC_ALL",
            "PATH",
        ]);
        assert.equal(dump.env.JIG_RUN_ID, run.runId);
        assert.equal(dump.env.JIG_TICKET, "ABC-7");
        assert.equal(dump.env.JIG_STATE_DIR, state);
        for (const entry of (dump.env.PATH ?? "").split(path.delimiter)) {
            assert.ok(!entry.startsWith(repo) && !entry.startsWith(start), entry);
        }
    });

    test("a launcher may not add a variable outside its list", async () => {
        const state = stateFolder();
        const launcher = testLauncher({ additions: { NODE_OPTIONS: "--inspect" } });
        const { client } = await runsDaemon(state, { launchers: { fake: launcher } });
        const repo = gitRepo(root(state), "repo");
        assert.equal(await refusal(client.runs.start({ agent: "fake", ticket: "ABC-1", repo })), "preflight");
    });

    test("no descriptor of the daemon's: only standard input, output and error, each a file of the run", {
        skip: process.platform !== "linux",
    }, async () => {
        // The name changes at exec, while the loader can still have libraries or locale files open. Wait until both
        // children are actually sleeping before taking either snapshot.
        const waitForSleep = (pid: number) =>
            waitFor("sleep to settle", () =>
                readFileSync(`/proc/${pid}/stat`, "utf8").startsWith(`${pid} (sleep) S `) ? true : undefined,
            );
        // Measure what a bare child inherits from the test runner's own environment, so extra non-CLOEXEC fds from an
        // outer harness do not hide or fake a daemon descriptor leak.
        const probe = spawn("sleep", ["60"], { stdio: ["ignore", "ignore", "ignore"] });
        let inherited: Map<string, string>;
        try {
            const probePid = probe.pid as number;
            await waitForSleep(probePid);
            const dir = `/proc/${probePid}/fd`;
            inherited = new Map(readdirSync(dir).map((fd) => [fd, readlinkSync(`${dir}/${fd}`)]));
        } finally {
            probe.kill("SIGKILL");
        }
        const state = stateFolder();
        const { client } = await runsDaemon(state);
        const repo = gitRepo(root(state), "repo");
        const run = await client.runs.start({ agent: "fake", ticket: "ABC-1", repo, profile: { mode: "fds" } });
        const pid = run.process?.pid as number;
        await waitForSleep(pid);
        const open = readdirSync(`/proc/${pid}/fd`).sort();
        const leaked = open.filter(
            (fd) => Number(fd) > 2 && inherited.get(fd) !== readlinkSync(`/proc/${pid}/fd/${fd}`),
        );
        assert.deepEqual(leaked, [], `unexpected descriptors open in agent: ${leaked.join(", ")}`);
        const files = runStreamFiles(state, run.runId);
        assert.equal(readlinkSync(`/proc/${pid}/fd/0`), files.prompt);
        assert.equal(readlinkSync(`/proc/${pid}/fd/1`), files.stream);
        assert.equal(readlinkSync(`/proc/${pid}/fd/2`), files.stderr);
        await client.runs.stop(run.runId);
        await runIn(client, run.runId, "stopped");
    });
});

describe("watching a run", () => {
    test("a governed agent runs, and what it says last makes the run completed, with numbers in the record and words in the secret folder", async () => {
        const state = stateFolder();
        const { client } = await runsDaemon(state);
        const repo = gitRepo(root(state), "repo");
        const go = path.join(root(state), "go");
        const run = await client.runs.start({
            agent: "fake",
            ticket: "ABC-1",
            repo,
            profile: { mode: "complete", go },
        });
        assert.equal(run.status, "starting");
        const running = await runIn(client, run.runId, "running");
        assert.equal(running.agentSessionId, run.runId);
        assert.equal(running.branch, "main");
        writeFileSync(go, "");
        const done = await runIn(client, run.runId, "completed");
        assert.equal(done.exitCode, 0);
        assert.equal(done.denials, 1);
        assert.deepEqual(done.usage, {
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 2,
            cacheWriteTokens: 1,
            costUsd: 0.01,
            turns: 1,
        });
        assert.equal(readFileSync(runRecordFile(state, run.runId), "utf8").includes("done with the ticket"), false);
        const summary = JSON.parse(readFileSync(runStreamFiles(state, run.runId).summary, "utf8"));
        assert.equal(summary.summary, "done with the ticket");
    });

    test("an agent that does not show itself governed, or says nothing, is failed", async () => {
        const state = stateFolder();
        const { client } = await runsDaemon(state, { runHost: { startTimeoutMs: 500 } });
        const ungoverned = await client.runs.start({
            agent: "fake",
            ticket: "A-1",
            repo: gitRepo(root(state), "a"),
            profile: { mode: "ungoverned" },
        });
        const silent = await client.runs.start({
            agent: "fake",
            ticket: "A-2",
            repo: gitRepo(root(state), "b"),
            profile: { mode: "no-init" },
        });
        const failed = await client.runs.start({
            agent: "fake",
            ticket: "A-3",
            repo: gitRepo(root(state), "c"),
            profile: { mode: "fail" },
        });
        const ended = await client.runs.start({
            agent: "fake",
            ticket: "A-4",
            repo: gitRepo(root(state), "d"),
            profile: { mode: "exit-without-result" },
        });
        assert.equal((await runIn(client, ungoverned.runId, "failed")).exitReason, "not-governed:governed");
        assert.equal((await runIn(client, silent.runId, "failed")).exitReason, "no-init");
        assert.equal((await runIn(client, failed.runId, "failed")).exitReason, "boom");
        assert.equal((await runIn(client, ended.runId, "stopped")).exitReason, "exited-without-result");
    });

    test("output past the cap stops the run", async () => {
        const state = stateFolder();
        const runs = { maxConcurrent: 1, streamCapMiB: 1, streamDays: 14 };
        const { client } = await runsDaemon(state, { settings: { maintenance: { spillDays: 14 }, runs } });
        const run = await client.runs.start({
            agent: "fake",
            ticket: "ABC-1",
            repo: gitRepo(root(state), "repo"),
            profile: { mode: "spam" },
        });
        const done = await runIn(client, run.runId, "failed");
        assert.equal(done.exitReason, "stream-cap");
    });

    test("a line past the cap is passed over, and what follows is read", async () => {
        const state = stateFolder();
        const { client } = await runsDaemon(state);
        const run = await client.runs.start({
            agent: "fake",
            ticket: "ABC-1",
            repo: gitRepo(root(state), "repo"),
            profile: { mode: "long-line" },
        });
        const done = await runIn(client, run.runId, "completed");
        assert.equal(done.skippedLines, 1);
    });

    test("a stop sends SIGTERM, then SIGKILL, to the agent's group, and checks the process before each", async () => {
        const state = stateFolder();
        const events: string[] = [];
        const identity: IdentityReader = (pid) => {
            events.push(`identity ${pid}`);
            return readProcessIdentity(pid);
        };
        const signal = (pid: number, name: NodeJS.Signals): void => {
            events.push(`${name} ${pid}`);
            process.kill(-pid, name);
        };
        const { client } = await runsDaemon(state, { runHost: { identity, signal, stopGraceMs: 400 } });
        const run = await client.runs.start({
            agent: "fake",
            ticket: "ABC-1",
            repo: gitRepo(root(state), "repo"),
            profile: { mode: "stubborn" },
        });
        await runIn(client, run.runId, "running");
        const child = lines(runStreamFiles(state, run.runId).stream).find((line) => line.type === "child")
            ?.pid as number;
        assert.ok(pidAlive(child));
        await client.runs.stop(run.runId);
        const done = await runIn(client, run.runId, "stopped");
        assert.equal(done.exitReason, "stopped");
        assert.equal(done.exitSignal, "SIGKILL");
        const pid = run.process?.pid as number;
        const signals = events.filter((event) => event.startsWith("SIG"));
        assert.deepEqual(signals, [`SIGTERM ${pid}`, `SIGKILL ${pid}`]);
        for (const sent of signals) assert.equal(events[events.indexOf(sent) - 1], `identity ${pid}`);
        await waitFor("the agent's child to end", () => (pidAlive(child) ? undefined : true));
        assert.equal(await refusal(client.runs.stop(run.runId)), "ended");
    });

    test("the list holds at most 100 runs and stays under a line's 64 KiB, and says when it left runs out", async () => {
        const state = stateFolder();
        mkdirSync(path.join(state, "runs"), { recursive: true, mode: 0o700 });
        const long = `/${"d".repeat(1000)}`;
        for (let n = 0; n < 150; n++) {
            const runId = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
            const at = new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
            const record = {
                version: 1,
                runId,
                agent: "fake",
                ticket: { key: `ABC-${n}` },
                ticketLock: `:ABC-${n}`,
                repo: `${long}/${n}`,
                profile: {},
                status: "completed",
                createdAt: at,
                updatedAt: at,
                startedBy: { via: "cli" },
            };
            replacePrivateFile(runRecordFile(state, runId), JSON.stringify(record));
        }
        const { client } = await runsDaemon(state);
        const listed = await client.runs.list();
        assert.equal(listed.more, true);
        assert.ok(listed.runs.length > 0 && listed.runs.length <= 100);
        assert.ok(Buffer.byteLength(JSON.stringify(listed)) < MAX_LINE_BYTES);
        assert.equal(listed.runs[0]?.ticket, "ABC-149");
        const few = await client.runs.list({ limit: 3 });
        assert.deepEqual(
            few.runs.map((run) => run.ticket),
            ["ABC-149", "ABC-148", "ABC-147"],
        );
        assert.equal(await refusal(client.runs.list({ limit: 1000 })), "bad-request");
    });
});
