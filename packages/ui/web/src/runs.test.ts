// The Runs view's pure words: how a run's state reads and is coloured, how it ended, the ticket's runs, the commands to
// copy where a control cannot be shown, the cold-cache threshold and what the Start form checks before it asks the server.
import { describe, expect, test } from "vitest";
import type { UiRun, UiRuns } from "../../src/types.ts";
import {
    agentName,
    coldHours,
    costOf,
    daemonCommand,
    EMPTY_START,
    endingOf,
    goingCount,
    isGoing,
    replyCommand,
    runsMeta,
    runsOfTicket,
    shellQuote,
    startProblems,
    startRequestOf,
    startedWords,
    STATE_WORD,
    stateTone,
    stopCommand,
    workCommand,
} from "./runs.ts";

const ID = "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11";

const run = (patch: Partial<UiRun> = {}): UiRun => ({
    id: ID,
    agent: "claude-code",
    ticket: "ORDERS-12",
    state: "finished",
    checkout: "/work/orders-api",
    createdAt: "2026-03-04T05:06:07.000Z",
    canReply: true,
    ...patch,
});

const runs = (list: UiRun[], patch: Partial<UiRuns> = {}): UiRuns => ({
    runs: list,
    more: false,
    checkouts: [],
    control: { available: true, agent: "claude-code" },
    cacheMs: 3_600_000,
    ...patch,
});

describe("a run's state", () => {
    test("is named in the page's words and is going only before it has ended", () => {
        expect(STATE_WORD).toEqual({
            starting: "starting",
            running: "running",
            finished: "finished",
            failed: "failed",
            stopped: "stopped",
        });
        expect((["starting", "running"] as const).map(isGoing)).toEqual([true, true]);
        expect((["finished", "failed", "stopped"] as const).map(isGoing)).toEqual([false, false, false]);
    });

    test("is coloured only when it needs a look: a failure denies, an unchosen stop asks, the rest stay quiet", () => {
        expect(stateTone(run({ state: "failed" }))).toBe("deny");
        expect(stateTone(run({ state: "stopped", reason: "no-init" }))).toBe("ask");
        expect(stateTone(run({ state: "stopped", reason: "stream-cap" }))).toBe("ask");
        expect(stateTone(run({ state: "stopped" }))).toBe("ask");
        expect(stateTone(run({ state: "stopped", reason: "stopped" }))).toBe("quiet");
        for (const state of ["starting", "running", "finished"] as const) {
            expect(stateTone(run({ state, reason: "no-init" })), state).toBe("quiet");
        }
    });

    test("tells how a run ended in a sentence, with the daemon's code when it has one", () => {
        expect(endingOf(run({ state: "starting" }))).toBeUndefined();
        expect(endingOf(run({ state: "running" }))).toBeUndefined();
        expect(endingOf(run({ state: "finished", reason: "anything" }))).toEqual({ words: "It ended on its own, with a result." });
        expect(endingOf(run({ state: "failed" }))).toEqual({ words: "It failed." });
        expect(endingOf(run({ state: "stopped" }))).toEqual({ words: "It was stopped." });
        expect(endingOf(run({ state: "stopped", reason: "stopped" }))).toEqual({
            words: "It was stopped.",
            code: "stopped",
        });
        expect(endingOf(run({ state: "stopped", reason: "no-init" }))).toEqual({
            words: "It did not show within 30 seconds that it was running under Jig's rules, so it was stopped.",
            code: "no-init",
        });
        expect(endingOf(run({ state: "stopped", reason: "stream-cap" }))?.words).toMatch(/more output than is allowed/);
        expect(endingOf(run({ state: "failed", reason: "error_max_turns" }))).toEqual({
            words: "It used all the turns it was allowed.",
            code: "error_max_turns",
        });
        expect(endingOf(run({ state: "failed", reason: "resume_target_not_found" }))?.words).toBe(
            "Claude Code no longer has the conversation this run was to continue.",
        );
        expect(endingOf(run({ state: "stopped", reason: "not-governed:plugin" }))).toEqual({
            words: "It did not run under Jig's rules (plugin), so it was stopped.",
            code: "not-governed:plugin",
        });
        // A code this page does not know is still shown, with the general sentence for the state.
        expect(endingOf(run({ state: "stopped", reason: "some-new-code" }))).toEqual({
            words: "It was stopped.",
            code: "some-new-code",
        });
        expect(endingOf(run({ state: "failed", reason: "some-new-code" }))).toEqual({
            words: "It failed.",
            code: "some-new-code",
        });
    });

    test("names the agent, mapping Claude Code and leaving any other name as it is", () => {
        expect(agentName("claude-code")).toBe("Claude Code");
        expect(agentName("opencode")).toBe("opencode");
    });
});

describe("a ticket's runs", () => {
    test("are the runs whose ticket matches, whatever the key's case, in the order given", () => {
        const list = [
            run({ id: "a", ticket: "AB-1" }),
            run({ id: "b", ticket: "ORDERS-12" }),
            run({ id: "c", ticket: "orders-12" }),
            run({ id: "d", ticket: "ORDERS-120" }),
        ];
        expect(runsOfTicket(list, "orders-12").map((one) => one.id)).toEqual(["b", "c"]);
        expect(runsOfTicket(list, "ORDERS-12").map((one) => one.id)).toEqual(["b", "c"]);
        expect(runsOfTicket([], "ORDERS-12")).toEqual([]);
    });

    test("counts the runs that are going, treating none as no runs", () => {
        expect(goingCount(undefined)).toBe(0);
        expect(goingCount([])).toBe(0);
        expect(
            goingCount([
                run({ id: "a", state: "starting" }),
                run({ id: "b", state: "running" }),
                run({ id: "c", state: "finished" }),
                run({ id: "d", state: "failed" }),
                run({ id: "e", state: "stopped" }),
            ]),
        ).toBe(2);
    });

    test("gives the Runs head its counts, with a plus when the list left older runs out", () => {
        const list = [run({ id: "a", state: "running" }), run({ id: "b", state: "finished" })];
        expect(runsMeta(runs(list))).toBe("1 going, 2 runs");
        expect(runsMeta(runs([run({ state: "finished" })]))).toBe("1 run");
        expect(runsMeta(runs([run({ state: "failed" })], { more: true }))).toBe("1+ runs");
        expect(runsMeta(runs([]))).toBe("0 runs");
        expect(runsMeta(runs(list, { more: true }))).toBe("1 going, 2+ runs");
        expect(runsMeta(runs([run({ state: "running" })], { more: true }))).toBe("1 going, 1+ runs");
    });
});

describe("the commands the page shows to copy", () => {
    test("quotes a shell word only when it is not plain, and escapes a single quote", () => {
        for (const plain of ["ORDERS-12", "/work/orders-api", "jig", "a=b", "a:b@c+d", "/"]) {
            expect(shellQuote(plain), plain).toBe(plain);
        }
        expect(shellQuote("")).toBe("''");
        expect(shellQuote("~")).toBe("'~'");
        expect(shellQuote("~/dev/orders api")).toBe("'~/dev/orders api'");
        expect(shellQuote("it's")).toBe("'it'\\''s'");
        expect(shellQuote("$HOME")).toBe("'$HOME'");
        expect(shellQuote("a;b")).toBe("'a;b'");
    });

    test("appends --config-dir only when jig.json is not in the usual place", () => {
        expect(daemonCommand(undefined)).toBe("jig daemon start");
        expect(daemonCommand("--config-dir /work/settings")).toBe("jig daemon start --config-dir /work/settings");
        expect(stopCommand(ID, undefined)).toBe("jig runs stop 0b3f2a52");
        expect(stopCommand(ID, "--config-dir '/work/my settings'")).toBe(
            "jig runs stop 0b3f2a52 --config-dir '/work/my settings'",
        );
        expect(replyCommand(ID, "", undefined)).toBe("jig runs resume 0b3f2a52");
        expect(replyCommand(ID, "   ", "--config-dir /x")).toBe("jig runs resume 0b3f2a52 --config-dir /x");
        expect(replyCommand(ID, "Carry on, please.", undefined)).toBe("jig runs resume 0b3f2a52 --prompt 'Carry on, please.'");
        expect(replyCommand(ID, "It's done", "--config-dir /x")).toBe(
            "jig runs resume 0b3f2a52 --prompt 'It'\\''s done' --config-dir /x",
        );
    });

    test("writes the form as the jig work command, with placeholders for blank fields", () => {
        expect(workCommand(EMPTY_START, undefined)).toBe("jig work <TICKET> --repo <path>");
        expect(workCommand({ ticket: " ORDERS-12 ", repo: " /work/orders-api ", prompt: "" }, undefined)).toBe(
            "jig work ORDERS-12 --repo /work/orders-api",
        );
        expect(workCommand({ ticket: "ORDERS-12", repo: "~/dev/orders-api", prompt: "Fix the retry." }, "--config-dir /x")).toBe(
            "jig work ORDERS-12 --repo '~/dev/orders-api' --prompt 'Fix the retry.' --config-dir /x",
        );
    });

    test("says when a reply's conversation is out of the agent's cache, in whole hours", () => {
        const cacheMs = 3_600_000;
        const now = Date.parse("2026-03-04T12:00:00.000Z");
        expect(coldHours({ endedAt: undefined }, cacheMs, now)).toBeUndefined();
        expect(coldHours({ endedAt: "not a date" }, cacheMs, now)).toBeUndefined();
        expect(coldHours({ endedAt: "2026-03-04T11:30:00.000Z" }, cacheMs, now)).toBeUndefined();
        expect(coldHours({ endedAt: "2026-03-04T11:00:00.000Z" }, cacheMs, now)).toBeUndefined();
        expect(coldHours({ endedAt: "2026-03-04T10:59:59.000Z" }, cacheMs, now)).toBe(1);
        expect(coldHours({ endedAt: "2026-03-04T09:30:00.000Z" }, cacheMs, now)).toBe(2);
        expect(coldHours({ endedAt: "2026-03-04T13:00:00.000Z" }, cacheMs, now)).toBeUndefined();
    });
});

describe("the Start form", () => {
    test("asks only for a ticket and a checkout before reviewing", () => {
        expect(startProblems(EMPTY_START)).toEqual([
            "Write the ticket's key, such as ORDERS-12.",
            "Give the checkout's full path, such as ~/dev/orders-api.",
        ]);
        expect(startProblems({ ticket: "  ", repo: "  ", prompt: "Something" })).toHaveLength(2);
        expect(startProblems({ ticket: "ORDERS-12", repo: "/work/orders-api", prompt: "" })).toEqual([]);
    });

    test("sends trimmed values and leaves the message out when it is blank", () => {
        expect(startRequestOf({ ticket: " ORDERS-12 ", repo: " /work/orders-api ", prompt: "  " })).toEqual({
            ticket: "ORDERS-12",
            repo: "/work/orders-api",
        });
        expect(startRequestOf({ ticket: "ORDERS-12", repo: "/work/orders-api", prompt: " Fix  it. " })).toEqual({
            ticket: "ORDERS-12",
            repo: "/work/orders-api",
            prompt: " Fix  it. ",
        });
    });

    test("says what a started or continued run came to, with the server's note when there is one", () => {
        const answer = { run: run({ id: ID }), note: "It has not yet shown that it runs under Jig's rules." };
        expect(startedWords({ run: run({ id: ID }) }, "started")).toBe("The agent was started as run 0b3f2a52.");
        expect(startedWords(answer, "started")).toBe(
            "The agent was started as run 0b3f2a52. It has not yet shown that it runs under Jig's rules.",
        );
        expect(startedWords({ run: run({ id: ID }) }, "continued")).toBe(
            "The agent was started again to continue this conversation as run 0b3f2a52.",
        );
        expect(startedWords({ ...answer, note: undefined }, "continued")).toBe(
            "The agent was started again to continue this conversation as run 0b3f2a52.",
        );
    });

    test("shows a cost with two decimals, or a dash when the agent did not say", () => {
        expect(costOf(run({ costUsd: undefined }))).toBe("–");
        expect(costOf(run({ costUsd: 0.42 }))).toBe("$0.42");
        expect(costOf(run({ costUsd: 12.3 }))).toBe("$12.30");
        expect(costOf(run({ costUsd: 0 }))).toBe("$0.00");
    });
});
