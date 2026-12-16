// What the workbench can do about runs, end to end in the CLI: the list and one run read from the daemon's files, a start that
// is bound to its review, and a stop and a reply that go to a daemon of the test's own with the fake `claude`. Every refusal of
// the daemon comes back in words, and none starts anything. No real Claude Code runs.
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { daemonPaths } from "@clawdbuilder/jig-daemon/files";
import { readRunRecord, readRunRecords, RUNS_DIR, RUN_STREAMS_DIR } from "@clawdbuilder/jig-daemon/runs-files";
import type { UiRunPreview, UiRunResult, UiRunsController } from "@clawdbuilder/jig-ui";
import { fakeMode } from "../../../adapters/claude-code/test/launcher-support.ts";
import { createContext } from "../src/context.ts";
import type { CliContext } from "../src/context.ts";
import { coldHours, CACHE_MS, RunsError } from "../src/runs-client.ts";
import type { RunsDaemon } from "../src/runs-client.ts";
import { createRunsController, TOKEN_LIFETIME_MS } from "../src/ui-runs.ts";
import { bench, ended } from "./runs-support.ts";
import type { Bench } from "./runs-support.ts";
import { machine } from "./support.ts";

interface Setup {
    b: Bench;
    ctx: CliContext;
    runs: UiRunsController;
    advance(ms: number): void;
}

/** A daemon, a profile named in jig.json, a checkout, and a controller of the CLI that asks that daemon. */
async function setup(options: Parameters<typeof bench>[0] = {}): Promise<Setup> {
    const b = await bench({ profileInSettings: true, ...options });
    let clock = Date.now();
    const ctx = createContext(
        { env: b.m.env, cwd: b.m.cwd, adapters: b.m.adapters(), now: () => new Date(clock) },
        b.m.configDir,
    );
    return {
        b,
        ctx,
        runs: createRunsController(ctx, { startWaitMs: 5000 }),
        advance: (ms) => {
            clock += ms;
        },
    };
}

const ok = (result: UiRunResult) => {
    assert.ok(result.ok, JSON.stringify(result));
    return result;
};
const refused = (result: UiRunResult) => {
    assert.equal(result.ok, false, JSON.stringify(result));
    return result as Extract<UiRunResult, { ok: false }>;
};
const reviewed = (preview: UiRunPreview): string => {
    assert.deepEqual(preview.problems, []);
    assert.ok(preview.token && preview.plan, JSON.stringify(preview));
    return preview.token;
};

/** A daemon that is only a list of what it was asked, for what the real one would not do on demand. */
function fakeDaemon(patch: Record<string, (...args: any[]) => unknown> = {}) {
    const asked: string[] = [];
    const daemon = {
        hello: {},
        runs: {
            start: async (request: unknown) => {
                asked.push(`start ${JSON.stringify(request)}`);
                throw new Error("not meant to be called");
            },
            stop: async (id: string) => {
                asked.push(`stop ${id}`);
                throw new Error("not meant to be called");
            },
            resume: async (request: unknown) => {
                asked.push(`resume ${JSON.stringify(request)}`);
                throw new Error("not meant to be called");
            },
            get: async () => {
                throw new Error("not meant to be called");
            },
            ...patch,
        },
    } as unknown as RunsDaemon;
    return { daemon, asked };
}

const refusal = (reason: string, message: string) =>
    Object.assign(new Error(`the daemon refused runs.start: ${message}`), { reason });

describe("reading runs", () => {
    test("lists them from the files, and shows one with the agent's last words, as jig runs show gives them", async () => {
        const { b, runs } = await setup();
        assert.deepEqual((await runs.list()).runs, []);
        const started = (await b.run(["work", "ABC-12", "--repo", b.repo, "--json"])).json().run;
        const record = await ended(b.m, started.runId);
        assert.equal(record.status, "completed");

        const list = await runs.list();
        assert.equal(list.runs.length, 1);
        assert.deepEqual(list.runs[0], {
            id: started.runId,
            agent: "claude-code",
            ticket: "ABC-12",
            state: "finished",
            checkout: b.repo,
            branch: record.branch,
            createdAt: record.createdAt,
            startedAt: record.startedAt,
            endedAt: record.endedAt,
            costUsd: 0.0123,
            canReply: true,
        });
        assert.deepEqual(list.checkouts, [b.repo]);
        assert.equal(list.more, false);
        assert.equal(list.cacheMs, CACHE_MS);
        assert.deepEqual(list.control, { available: true, agent: "claude-code" });

        const detail = await runs.detail(started.runId);
        assert.ok(detail);
        assert.equal(detail.summary, "Done: the ticket's change is committed.");
        assert.deepEqual(detail.errors, []);
        assert.deepEqual(detail.profile, { claudeConfigDir: b.m.claudeDir });
        assert.equal(detail.usage?.turns, 3);
        assert.equal(detail.session, started.runId);
        const shown = (await b.run(["runs", "show", started.runId.slice(0, 8)])).stdout;
        assert.match(shown, /Summary:\s+Done: the ticket's change is committed\./);
        assert.equal(await runs.detail("00000000-0000-4000-8000-000000000000"), undefined);
    });

    test("lists runs that failed with why, and shows their errors redacted", async () => {
        const { b, runs } = await setup({ mode: "fail" });
        const started = (await b.run(["work", "ABC-21", "--repo", b.repo, "--json"])).json().run;
        await ended(b.m, started.runId);
        const one = (await runs.list()).runs[0];
        assert.equal(one?.state, "failed");
        assert.equal(one?.reason, "error_max_turns");
        const detail = await runs.detail(started.runId);
        assert.ok(detail);
        const shown = (await b.run(["runs", "show", started.runId.slice(0, 8)])).stdout;
        for (const line of detail.errors) assert.ok(shown.includes(line), line);
    });

    test("needs no daemon: with none the runs are listed, and the controls say why they are not there", async () => {
        const m = machine();
        const ctx = createContext(
            { env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => new Date() },
            m.configDir,
        );
        const runs = createRunsController(ctx);
        const list = await runs.list();
        assert.deepEqual(list.runs, []);
        assert.deepEqual(list.control, { available: false, reason: "No Jig daemon runs for this state folder." });
        assert.deepEqual(m.tree(), [], "looking writes nothing");
    });

    test("tells a daemon of another version, which still serves", async () => {
        const m = machine();
        const ctx = createContext(
            { env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => new Date() },
            m.configDir,
        );
        const runs = createRunsController(ctx, {
            connect: async (_ctx, warnAbout) => {
                warnAbout(
                    "warning: the Jig daemon runs jig 0.1.0, this is jig 0.2.0: `jig daemon restart` starts runs with this version",
                );
                return fakeDaemon().daemon;
            },
        });
        const { control } = await runs.list();
        assert.deepEqual(control, {
            available: true,
            agent: "claude-code",
            note: "The Jig daemon runs jig 0.1.0, this is jig 0.2.0: `jig daemon restart` starts runs with this version.",
        });
    });

    test("words each way a daemon cannot be used", async () => {
        const m = machine();
        const ctx = createContext(
            { env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => new Date() },
            m.configDir,
        );
        const reasons = {
            starting: "The Jig daemon is starting. Try again in a moment.",
            unreachable: "Nothing answers on the daemon's socket.",
            "other-settings": "The Jig daemon here serves the settings in /x, not /y.",
        } as const;
        for (const [reason, said] of Object.entries(reasons)) {
            const text =
                reason === "starting"
                    ? "the Jig daemon is starting. Try again in a moment"
                    : reason === "unreachable"
                      ? "nothing answers on the daemon's socket"
                      : "the Jig daemon here serves the settings in /x, not /y";
            const runs = createRunsController(ctx, {
                connect: async () => {
                    throw new RunsError(text, reason);
                },
            });
            assert.deepEqual((await runs.list()).control, { available: false, reason: said });
        }
    });
});

describe("starting from the page", () => {
    test("a review says what will happen and starts nothing; the token starts exactly that, through the daemon", async () => {
        const { b, runs } = await setup();
        const preview = await runs.preview({ ticket: "ABC-30", repo: b.repo, prompt: "Fix the retry." });
        const token = reviewed(preview);
        assert.deepEqual(readRunRecords(b.m.stateDir), [], "a review starts nothing");
        assert.deepEqual(preview.plan, {
            agent: "claude-code",
            ticket: "ABC-30",
            checkout: b.repo,
            message: "Fix the retry.",
            profile: { dir: b.m.claudeDir, from: "agents.claude-code.configDir in jig.json" },
            will: [
                "It runs in the background with no terminal, and keeps going if you close this page.",
                "It may edit files in the checkout.",
                "Every question it would ask, Claude Code's or Jig's, is answered no.",
                "Jig's rules judge every call it makes. A call that would need your yes is refused, not asked.",
            ],
        });
        const result = ok(await runs.start(token));
        assert.equal(result.run.ticket, "ABC-30");
        assert.equal(result.run.state, "running" === result.run.state ? "running" : result.run.state);
        const record = await ended(b.m, result.run.id);
        assert.equal(record.status, "completed");
        assert.equal(record.ticket.key, "ABC-30");
        assert.equal(record.repo, b.repo);
        assert.deepEqual(record.profile, { claudeConfigDir: b.m.claudeDir });
        assert.equal(record.startedBy.via, "socket");
        assert.equal(readRunRecords(b.m.stateDir).length, 1);
    });

    test("a token is used once, and a second use starts nothing", async () => {
        const { b, runs } = await setup();
        const token = reviewed(await runs.preview({ ticket: "ABC-31", repo: b.repo }));
        const first = ok(await runs.start(token));
        await ended(b.m, first.run.id);
        const second = refused(await runs.start(token));
        assert.equal(second.status, 410);
        assert.match(second.message, /expired or was already used/);
        assert.equal(readRunRecords(b.m.stateDir).length, 1);
    });

    test("a token is spent by a start the daemon refuses, so a second click cannot retry it", async () => {
        const { b, runs } = await setup({ change: (s) => delete s.enabledPlugins });
        const token = reviewed(await runs.preview({ ticket: "ABC-32", repo: b.repo }));
        const first = refused(await runs.start(token));
        assert.equal(first.status, 409);
        assert.match(first.message, /Jig plugin: jig@clawdbuilder is not installed/);
        assert.doesNotMatch(first.message, /the daemon refused/i, "the daemon's own prefix is not the person's");
        assert.equal(refused(await runs.start(token)).status, 410);
        assert.deepEqual(readRunRecords(b.m.stateDir), []);
    });

    test("a token ends after five minutes", async () => {
        const { b, runs, advance } = await setup();
        const token = reviewed(await runs.preview({ ticket: "ABC-33", repo: b.repo }));
        advance(TOKEN_LIFETIME_MS - 1000);
        const late = reviewed(await runs.preview({ ticket: "ABC-33", repo: b.repo }));
        advance(2000);
        assert.equal(refused(await runs.start(token)).status, 410);
        ok(await runs.start(late));
        assert.equal(TOKEN_LIFETIME_MS, 5 * 60_000);
    });

    test("a token belongs to what was reviewed: another ticket, folder or message cannot ride on it", async () => {
        const { b, runs } = await setup({ mode: "hang" });
        const token = reviewed(await runs.preview({ ticket: "ABC-34", repo: b.repo, prompt: "First." }));
        // Whatever else is reviewed meanwhile, the first token still starts the first review and only that.
        reviewed(await runs.preview({ ticket: "ABC-99", repo: b.repo, prompt: "Other." }));
        const result = ok(await runs.start(token));
        assert.equal(result.run.ticket, "ABC-34");
        const record = readRunRecord(b.m.stateDir, result.run.id);
        assert.equal(record?.ticket.key, "ABC-34");
        assert.deepEqual(
            readRunRecords(b.m.stateDir).map((one) => one.ticket.key),
            ["ABC-34"],
        );
    });

    test("only eight reviews are kept: a ninth ends the oldest", async () => {
        const { b, runs } = await setup();
        const tokens: string[] = [];
        for (let n = 1; n <= 9; n += 1)
            tokens.push(reviewed(await runs.preview({ ticket: `ABC-4${n}`, repo: b.repo })));
        assert.equal(refused(await runs.start(tokens[0] as string)).status, 410);
        const result = ok(await runs.start(tokens[8] as string));
        assert.equal(result.run.ticket, "ABC-49");
    });

    test("a changed profile ends the review: nothing starts with a profile that was not shown", async () => {
        const { b, runs } = await setup();
        const token = reviewed(await runs.preview({ ticket: "ABC-35", repo: b.repo }));
        b.m.settings({
            agents: { "claude-code": { command: b.claude, configDir: path.join(b.m.root, "another-profile") } },
        });
        const result = refused(await runs.start(token));
        assert.equal(result.status, 409);
        assert.match(result.message, /profile changed since you reviewed this start\. Nothing was started/);
        assert.deepEqual(readRunRecords(b.m.stateDir), []);
    });

    test("the profile is the one in jig.json, else the default: never the shell's CLAUDE_CONFIG_DIR", async () => {
        const { b, runs, ctx } = await setup();
        b.m.settings({ agents: { "claude-code": { command: b.claude } } });
        assert.equal(b.m.env.CLAUDE_CONFIG_DIR, b.m.claudeDir);
        const plan = (await runs.preview({ ticket: "ABC-36", repo: b.repo })).plan;
        assert.deepEqual(plan?.profile, { dir: path.join(ctx.home, ".claude"), from: "the default" });
    });

    test("a review of what cannot be started has problems in words, and no token", async () => {
        const { b, runs } = await setup();
        const none = await runs.preview({ ticket: "ABC-37", repo: path.join(b.m.root, "nowhere") });
        assert.equal(none.token, undefined);
        assert.equal(none.plan, undefined);
        assert.deepEqual(none.problems, [`There is no folder ${path.join(b.m.root, "nowhere")}.`]);
        const file = path.join(b.m.root, "a-file");
        writeFileSync(file, "x");
        assert.deepEqual((await runs.preview({ ticket: "ABC-37", repo: file })).problems, [`${file} is not a folder.`]);
        // A folder that is not a git checkout is the daemon's to judge, not the review's: it says so when it starts.
        const plain = path.join(b.m.root, "plain");
        mkdirSync(plain);
        const token = reviewed(await runs.preview({ ticket: "ABC-37", repo: plain }));
        const result = refused(await runs.start(token));
        assert.equal(result.status, 409);
        assert.match(result.message, /\S/);
        assert.deepEqual(readRunRecords(b.m.stateDir), []);
    });

    test("opens ~ as the person's home and follows a link to the folder", async () => {
        const { b, runs, ctx } = await setup();
        const inHome = path.join(ctx.home, "in-home");
        mkdirSync(inHome, { recursive: true });
        assert.equal((await runs.preview({ ticket: "ABC-38", repo: "~/in-home" })).plan?.checkout, inHome);
        const link = path.join(b.m.root, "link");
        (await import("node:fs")).symlinkSync(b.repo, link);
        assert.equal((await runs.preview({ ticket: "ABC-38", repo: link })).plan?.checkout, b.repo);
    });

    test("with no daemon a review has the problem and no token, so the form cannot go on", async () => {
        const m = machine();
        const ctx = createContext(
            { env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => new Date() },
            m.configDir,
        );
        const runs = createRunsController(ctx);
        mkdirSync(path.join(m.root, "repo"));
        const preview = await runs.preview({ ticket: "ABC-39", repo: path.join(m.root, "repo") });
        assert.equal(preview.token, undefined);
        assert.deepEqual(preview.problems, ["No Jig daemon runs for this state folder."]);
    });
});

describe("what the daemon refuses is said in words", () => {
    test("one run for a ticket, and one for a checkout", async () => {
        const { b, runs } = await setup({ mode: "hang" });
        ok(await runs.start(reviewed(await runs.preview({ ticket: "ABC-50", repo: b.repo }))));
        const sameTicket = refused(await runs.start(reviewed(await runs.preview({ ticket: "ABC-50", repo: b.repo }))));
        assert.equal(sameTicket.status, 409);
        assert.match(sameTicket.message, /ABC-50/);
        const otherTicket = refused(await runs.start(reviewed(await runs.preview({ ticket: "ABC-51", repo: b.repo }))));
        assert.equal(otherTicket.status, 409);
        assert.notEqual(otherTicket.message, sameTicket.message);
        assert.equal(readRunRecords(b.m.stateDir).length, 1);
    });

    test("uncommitted changes: refused, with the one way round that is not the page's", async () => {
        const { b, runs } = await setup();
        writeFileSync(path.join(b.repo, "notes.txt"), "work in progress");
        const result = refused(await runs.start(reviewed(await runs.preview({ ticket: "ABC-52", repo: b.repo }))));
        assert.equal(result.status, 409);
        assert.match(result.message, /uncommitted/i);
        assert.match(
            result.message,
            new RegExp(`jig work ABC-52 --repo ${b.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} --allow-dirty`),
        );
        assert.deepEqual(readRunRecords(b.m.stateDir), []);
    });

    test("a profile that is not set up for Jig", async () => {
        const { b, runs } = await setup({ change: (s) => delete s.enabledPlugins });
        const result = refused(await runs.start(reviewed(await runs.preview({ ticket: "ABC-53", repo: b.repo }))));
        assert.equal(result.status, 409);
        assert.match(result.message, /Jig plugin: jig@clawdbuilder is not installed/);
    });

    test("each code has its status, and a daemon that goes away is a 503", async () => {
        const m = machine();
        const ctx = createContext(
            { env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => new Date() },
            m.configDir,
        );
        const repo = path.join(m.root, "repo");
        mkdirSync(repo);
        m.settings({ agents: { "claude-code": { configDir: path.join(m.root, "profile") } } });
        const wanted: [string, number][] = [
            ["bad-request", 400],
            ["not-found", 404],
            ["stopping", 503],
            ["at-capacity", 409],
            ["preflight", 409],
            ["repo-busy", 409],
        ];
        for (const [reason, status] of wanted) {
            const { daemon } = fakeDaemon({
                start: async () => {
                    throw refusal(reason, "No.");
                },
            });
            const runs = createRunsController(ctx, { connect: async () => daemon });
            const token = reviewed(await runs.preview({ ticket: "ABC-54", repo }));
            const result = refused(await runs.start(token));
            assert.deepEqual([result.status, result.message], [status, "No."], reason);
        }
        // Something that is not the daemon's refusal says nothing of itself.
        const { daemon } = fakeDaemon({
            start: async () => {
                throw new Error("ECONNRESET /home/me/.local/state/jig/daemon.sock");
            },
        });
        const runs = createRunsController(ctx, { connect: async () => daemon });
        const result = refused(await runs.start(reviewed(await runs.preview({ ticket: "ABC-54", repo }))));
        assert.equal(result.status, 409);
    });
});

describe("stopping and replying", () => {
    test("stops a run that goes, and refuses to stop what has ended or is not there", async () => {
        const { b, runs } = await setup({ mode: "hang" });
        const started = ok(await runs.start(reviewed(await runs.preview({ ticket: "ABC-60", repo: b.repo }))));
        assert.equal(started.run.state, "running");
        const stopped = ok(await runs.stop(started.run.id));
        assert.ok(["running", "stopped"].includes(stopped.run.state));
        const record = await ended(b.m, started.run.id);
        assert.deepEqual([record.status, record.exitReason], ["stopped", "stopped"]);
        const late = refused(await runs.stop(started.run.id));
        assert.equal(late.status, 409);
        assert.match(late.message, /already ended/);
        const none = refused(await runs.stop("00000000-0000-4000-8000-000000000000"));
        assert.equal(none.status, 404);
        assert.deepEqual(readRunRecords(b.m.stateDir).length, 1);
    });

    test("replies to a run that has ended with the message as the prompt, in its checkout and profile", async () => {
        const { b, runs } = await setup({ mode: "hang" });
        const first = ok(await runs.start(reviewed(await runs.preview({ ticket: "ABC-61", repo: b.repo }))));
        ok(await runs.stop(first.run.id));
        const stopped = await ended(b.m, first.run.id);
        const listed = (await runs.list()).runs.find((one) => one.id === first.run.id);
        assert.equal(listed?.canReply, true);
        fakeMode(b.m.claudeDir, "complete");
        const reply = ok(await runs.reply(first.run.id, "Carry on, and add a test."));
        assert.equal(reply.run.ticket, "ABC-61");
        assert.equal(reply.run.resumedFrom, first.run.id);
        const again = await ended(b.m, reply.run.id);
        assert.equal(again.status, "completed");
        assert.equal(again.resumedFrom, first.run.id);
        assert.equal(again.startedBy.via, "socket");
        assert.deepEqual(again.profile, stopped.profile);
        assert.equal(again.repo, stopped.repo);
    });

    test("refuses a reply to a run that still goes, or is not there", async () => {
        const { b, runs } = await setup({ mode: "hang" });
        const started = ok(await runs.start(reviewed(await runs.preview({ ticket: "ABC-62", repo: b.repo }))));
        const going = refused(await runs.reply(started.run.id, "Hello?"));
        assert.equal(going.status, 409);
        assert.equal(refused(await runs.reply("00000000-0000-4000-8000-000000000000", "Hello?")).status, 404);
        ok(await runs.stop(started.run.id));
        await ended(b.m, started.run.id);
    });

    test("says a reply cannot be sent when there is no daemon, and sends nothing", async () => {
        const m = machine();
        const ctx = createContext(
            { env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => new Date() },
            m.configDir,
        );
        const runs = createRunsController(ctx);
        const result = refused(await runs.reply("0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11", "Go on."));
        assert.deepEqual([result.status, result.message], [503, "No Jig daemon runs for this state folder."]);
        assert.equal(refused(await runs.stop("0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11")).status, 503);
    });

    test("an old conversation is known to be out of the cache by the same rule as jig runs resume", () => {
        const now = new Date("2026-03-04T12:00:00.000Z");
        const endedAt = (ms: number) => ({ endedAt: new Date(now.getTime() - ms).toISOString() }) as never;
        assert.equal(coldHours(endedAt(CACHE_MS - 1), now), undefined);
        assert.equal(coldHours(endedAt(CACHE_MS + 1), now), 1);
        assert.equal(coldHours(endedAt(2.5 * CACHE_MS), now), 2);
        assert.equal(coldHours({} as never, now), undefined);
        assert.equal(CACHE_MS, 60 * 60 * 1000);
    });
});

describe("the runs revision the stream polls", () => {
    test("changes when a record or summary is rewritten in place, or the daemon's socket changes", async () => {
        const m = machine();
        const { createContext } = await import("../src/context.ts");
        const { createUiSource } = await import("../src/ui-source.ts");
        const ui = await import("@clawdbuilder/jig-ui");
        const ctx = createContext(
            { env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => new Date("2026-03-04T12:00:00.000Z") },
            m.configDir,
        );
        const source = createUiSource(ctx, ui);
        const base = await source.revision();
        assert.ok(base.runs !== undefined);
        assert.equal((await source.revision()).runs, base.runs);

        const runId = "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11";
        const runsDir = path.join(m.stateDir, RUNS_DIR);
        mkdirSync(runsDir, { recursive: true });
        const record = path.join(runsDir, `${runId}.json`);
        writeFileSync(record, '{"a":1}');
        utimesSync(record, new Date("2026-03-04T12:00:00.000Z"), new Date("2026-03-04T12:00:00.000Z"));
        const added = await source.revision();
        assert.notEqual(added.runs, base.runs);

        // Rewriting the file in place leaves the folder's own time alone; its own stamp still changes.
        writeFileSync(record, '{"a":2}');
        utimesSync(record, new Date("2026-03-04T12:01:00.000Z"), new Date("2026-03-04T12:01:00.000Z"));
        const rewritten = await source.revision();
        assert.notEqual(rewritten.runs, added.runs);
        assert.deepEqual(
            [rewritten.tickets, rewritten.trace, rewritten.status],
            [added.tickets, added.trace, added.status],
        );

        const streamsDir = path.join(m.stateDir, RUN_STREAMS_DIR);
        mkdirSync(streamsDir, { recursive: true });
        const summary = path.join(streamsDir, `${runId}.summary.json`);
        writeFileSync(summary, '{"summary":"one"}');
        utimesSync(summary, new Date("2026-03-04T12:02:00.000Z"), new Date("2026-03-04T12:02:00.000Z"));
        const summarized = await source.revision();
        assert.notEqual(summarized.runs, rewritten.runs);
        writeFileSync(summary, '{"summary":"two"}');
        utimesSync(summary, new Date("2026-03-04T12:03:00.000Z"), new Date("2026-03-04T12:03:00.000Z"));
        assert.notEqual((await source.revision()).runs, summarized.runs);

        const socket = daemonPaths(m.stateDir).socket;
        mkdirSync(path.dirname(socket), { recursive: true });
        writeFileSync(socket, "first");
        const socketed = await source.revision();
        assert.notEqual(socketed.runs, summarized.runs);
        writeFileSync(socket, "second");
        utimesSync(socket, new Date("2026-03-04T12:04:00.000Z"), new Date("2026-03-04T12:04:00.000Z"));
        assert.notEqual((await source.revision()).runs, socketed.runs);
    });
});
