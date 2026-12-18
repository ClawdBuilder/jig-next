// `jig work` and `jig runs` end to end: a daemon of the test's own with the real Claude Code launcher, the fake `claude`
// named in jig.json, a Jig-ready profile, and a git checkout. Then `jig lens --run` finds the run's turn record.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { readRunRecords } from "@clawdbuilder/jig-daemon/runs-files";
import { fakeMode } from "../../../adapters/claude-code/test/launcher-support.ts";
import { HEAVY_MODULES, loadedBy } from "./module-audit.ts";
import { bench, ended } from "./runs-support.ts";
import { machine } from "./support.ts";

describe("jig work", () => {
    test("starts Claude Code governed; runs list and show tell how it went; lens --run finds its turn", async () => {
        const b = await bench();
        const started = await b.run(["work", "abc-12", "--repo", b.repo, "--json"]);
        assert.equal(started.code, 0, started.stderr);
        const { run, profile } = started.json();
        assert.deepEqual(profile, { dir: b.m.claudeDir, from: "CLAUDE_CONFIG_DIR" });
        assert.equal(run.ticket.key, "ABC-12");
        assert.deepEqual(run.profile, { claudeConfigDir: b.m.claudeDir });
        const done = await ended(b.m, run.runId);
        assert.equal(done.status, "completed");
        assert.equal(done.agentSessionId, run.runId);
        assert.equal(done.usage?.costUsd, 0.0123);

        const list = await b.run(["runs"]);
        assert.equal(list.code, 0);
        assert.match(list.stdout, new RegExp(`${run.runId.slice(0, 8)}\\s+ABC-12\\s+claude-code\\s+completed`));
        const show = await b.run(["runs", "show", run.runId.slice(0, 8)]);
        assert.equal(show.code, 0, show.stderr);
        assert.match(show.stdout, /Summary:\s+Done: the ticket's change is committed\./);
        assert.match(show.stdout, /Usage:\s+1200 in, 340 out, 5000 cache read, 3 turns, \$0\.0123/);

        const lens = await b.run(["lens", "--run", run.runId, "--kind", "turn", "--json"]);
        assert.equal(lens.code, 0, lens.stderr);
        const turns = lens.json().records;
        assert.equal(turns.length, 1);
        assert.deepEqual(
            { ...turns[0], id: undefined, time: undefined },
            {
                id: undefined,
                kind: "turn",
                time: undefined,
                session: run.runId,
                agentRole: "main",
                ticket: "ABC-12",
                runId: run.runId,
                agent: "claude-code",
                model: "claude-fable-5-2",
                input: 1200,
                output: 340,
                cacheRead: 5000,
                cacheWrite: 800,
                cost: 0.0123,
                costFrom: "agent",
                runTotal: true,
            },
        );
        const other = await b.run(["lens", "--run", "00000000-0000-4000-8000-000000000000", "--json"]);
        assert.equal(other.json().records.length, 0);
    });

    test("stop, then resume the same session in the same checkout and profile", async () => {
        const b = await bench({ mode: "hang" });
        const started = await b.run(["work", "ABC-13", "--repo", b.repo]);
        assert.equal(started.code, 0, started.stderr);
        assert.match(started.stdout, /^Claude Code profile: .* \(from CLAUDE_CONFIG_DIR\)$/m);
        assert.match(started.stdout, /running governed/);
        const runId = readRunRecords(b.m.stateDir)[0]?.runId as string;
        const stopped = await b.run(["runs", "stop", runId]);
        assert.equal(stopped.code, 0, stopped.stderr);
        const record = await ended(b.m, runId);
        assert.equal(record.status, "stopped");
        assert.equal(record.exitReason, "stopped");

        fakeMode(b.m.claudeDir, "complete");
        const resumed = await b.run(["runs", "resume", runId, "--prompt", "Carry on.", "--json"]);
        assert.equal(resumed.code, 0, resumed.stderr);
        const again = await ended(b.m, resumed.json().run.runId);
        assert.equal(again.status, "completed");
        assert.equal(again.resumedFrom, runId);
        assert.equal(again.agentSessionId, runId);
        assert.deepEqual(again.profile, record.profile);
        // Stopping what has ended is refused.
        const late = await b.run(["runs", "stop", runId]);
        assert.equal(late.code, 1);
        assert.match(late.stderr, /already ended/);
    });

    test("a resume of a session Claude Code no longer has fails with its reason; an old one says the cache is gone", async () => {
        const b = await bench();
        const first = (await b.run(["work", "ABC-14", "--repo", b.repo, "--json"])).json().run;
        await ended(b.m, first.runId);
        fakeMode(b.m.claudeDir, "resume-not-found");
        const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
        const resumed = await b.run(["runs", "resume", first.runId], { now: () => later });
        assert.equal(resumed.code, 1);
        assert.match(resumed.stderr, /ended 2 h ago, so its conversation is no longer cached/);
        const runs = readRunRecords(b.m.stateDir);
        const failed = await ended(b.m, runs[0]?.runId as string);
        assert.equal(failed.status, "failed");
        assert.equal(failed.exitReason, "resume_target_not_found");
    });

    for (const [mode, reason] of [
        ["ungoverned-plugin", "not-governed:plugin"],
        ["project-mcp", "not-governed:project-mcp"],
        ["no-init", "no-init"],
    ] as const) {
        test(`fake mode ${mode}: never runs, and ends failed (${reason})`, async () => {
            const b = await bench({ mode });
            const started = await b.run(["work", "ABC-20", "--repo", b.repo, "--json"]);
            assert.equal(started.code, 1);
            const record = await ended(b.m, started.json().run.runId);
            assert.equal(record.status, "failed");
            assert.equal(record.exitReason, reason);
        });
    }

    for (const [mode, status, reason] of [
        ["fail", "failed", "error_max_turns"],
        ["exit-without-result", "stopped", "exited-without-result"],
    ] as const) {
        test(`fake mode ${mode}: ends ${status} (${reason})`, async () => {
            const b = await bench({ mode });
            const started = await b.run(["work", "ABC-21", "--repo", b.repo, "--json"]);
            const record = await ended(b.m, started.json().run.runId);
            assert.equal(record.status, status);
            assert.equal(record.exitReason, reason);
        });
    }

    test("fake mode spam: stopped at the stream cap", async () => {
        const b = await bench({ mode: "spam", streamCapMiB: 1 });
        const started = await b.run(["work", "ABC-22", "--repo", b.repo, "--json"]);
        const record = await ended(b.m, started.json().run.runId);
        assert.equal(record.status, "failed");
        assert.equal(record.exitReason, "stream-cap");
    });

    test("the daemon refuses a profile without Jig's plugin, and nothing starts", async () => {
        const b = await bench({ change: (s) => delete s.enabledPlugins });
        const refused = await b.run(["work", "ABC-15", "--repo", b.repo]);
        assert.equal(refused.code, 1);
        assert.match(refused.stderr, /Jig plugin: jig@clawdbuilder is not installed/);
        assert.deepEqual(readRunRecords(b.m.stateDir), []);
    });

    test("a jig.json variable not on the list is refused at the start, without a daemon restart", async () => {
        const b = await bench();
        b.m.settings({ agents: { "claude-code": { command: b.claude, env: { NODE_OPTIONS: "--require x" } } } });
        const refused = await b.run(["work", "ABC-16", "--repo", b.repo]);
        assert.equal(refused.code, 1);
        assert.match(refused.stderr, /agents\.claude-code\.env\.NODE_OPTIONS: not allowed/);
    });

    test("the profile: the flag, then jig.json, then CLAUDE_CONFIG_DIR, then ~/.claude; and no daemon is an error", async () => {
        const m = machine();
        const repo = path.join(m.root, "repo");
        const work = (argv: string[] = []) => m.run(["work", "ABC-1", "--repo", repo, ...argv]);
        const flag = path.join(m.root, "flag-profile");
        mkdirSync(flag);
        let result = await work(["--claude-config-dir", flag]);
        assert.equal(result.code, 1);
        assert.match(result.stdout, new RegExp(`Claude Code profile: ${flag} \\(from --claude-config-dir\\)`));
        assert.match(result.stderr, /no Jig daemon runs for this state folder\. Start it with `jig-v2 daemon start`/);
        m.settings({ agents: { "claude-code": { configDir: "~/.claude-jig" } } });
        result = await work();
        assert.match(result.stdout, /\.claude-jig \(from agents\.claude-code\.configDir in jig\.json\)/);
        m.settings({});
        result = await work();
        assert.match(result.stdout, new RegExp(`${m.claudeDir} \\(from CLAUDE_CONFIG_DIR\\)`));
        delete m.env.CLAUDE_CONFIG_DIR;
        result = await work();
        assert.match(result.stdout, /home\/\.claude \(from the default\)/);
        assert.equal((await m.run(["work", "not a ticket", "--repo", repo])).code, 2);
        assert.equal((await m.run(["work", "ABC-1"])).code, 2);
    });

    test("runs list and show read files only: no daemon, no socket, no network module", async () => {
        const m = machine();
        const runs = await m.run(["runs"]);
        assert.equal(runs.code, 0);
        assert.match(runs.stdout, /No runs/);
        const loaded = loadedBy([["runs"], ["runs", "list", "--json"], ["lens", "--run", "0b6f2a8e"]], m.env, m.cwd);
        assert.deepEqual(
            loaded.filter((url) => HEAVY_MODULES.test(url)),
            [],
        );
    });
});
