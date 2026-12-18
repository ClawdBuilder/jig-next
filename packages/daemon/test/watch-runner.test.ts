// The daemon's watches over a fake program that polls them: how one ends, what pauses it, the caps, the clock, what a restart
// finds, and what is written in which order.
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { readWatchEvents, readWatchRecords, readWatchState, watchFiles } from "../src/watches-files.ts";
import { bench, inStatus, refused, until } from "./watch-support.ts";

const types = (stateDir: string, id: string): string[] => readWatchEvents(stateDir, id).map((event) => event.type);

describe("a watch from start to end", () => {
    test("it is polled with the state of the last poll, its news is kept, and its result ends it", async () => {
        const b = bench();
        const id = await b.start(["pending", "update", "done"], {
            labels: { sessionId: "s-1", ticket: "ABC-1", agent: "claude-code" },
        });
        const done = await inStatus(b, id, "done");
        assert.equal(done.result?.outcome, "passed");
        assert.equal(done.result?.details, "d");
        assert.deepEqual(done.result?.facts, { checks: 2 });
        assert.equal(done.polls, 3);
        assert.equal(done.lastUpdate?.summary, "news 1");
        assert.equal(done.environment, "test");
        assert.equal(done.ticket, "ABC-1");
        assert.deepEqual(types(b.stateDir, id), ["started", "update", "done"]);
        const files = watchFiles(b.stateDir, id);
        assert.equal(existsSync(files.state), false, "the state, which nothing cleaned, goes with the end");
        assert.equal(lstatSync(files.dir).mode & 0o777, 0o700);
        assert.equal(lstatSync(files.record).mode & 0o777, 0o600);
        assert.equal(lstatSync(files.events).mode & 0o777, 0o600);
        assert.deepEqual(b.runner.status(), { open: 0, paused: 0, program: "running" });
        assert.ok(!b.logs.join().includes("news"), "the log holds ids and counts only");
    });

    test("a kind may ask for the next poll later than its interval", async () => {
        const b = bench();
        const id = await b.start(["slowly", "done"]);
        await until("the first poll", () => b.record(id)?.polls === 1);
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(b.record(id)?.polls, 1);
        b.pass(2);
        assert.equal((await inStatus(b, id, "done")).polls, 2);
    });

    test("but never sooner than the least wait", async () => {
        const b = bench({ runner: { minPollMs: 60_000 } });
        const id = await b.start(["pending"]);
        await until("the first poll", () => b.record(id)?.polls === 1);
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(b.record(id)?.polls, 1);
    });

    test("a stop during a poll ends it at once, cancels the poll, and drops what it says later", async () => {
        const b = bench();
        const id = await b.start(["wait"]);
        await until("the poll", () => b.asked().some((line) => line.startsWith("poll")));
        const reply = b.runner.stop({ id });
        assert.equal(reply.changed, true);
        assert.equal(reply.watch?.result?.outcome, "stopped");
        await until("the cancel", () => b.asked().includes("cancel"));
        // Another watch's answer comes after the late one on the same pipe.
        await inStatus(b, await b.start(["done"]), "done");
        assert.equal(b.record(id)?.result?.outcome, "stopped");
        assert.deepEqual(types(b.stateDir, id), ["started", "done"]);
        assert.equal(readWatchState(b.stateDir, id), undefined);
        assert.deepEqual(b.runner.stop({ id }), { changed: false });
    });
});

describe("what pauses a watch", () => {
    test("three failed polls in a row, and a resume starts the count again", async () => {
        const b = bench();
        const id = await b.start(["failed"]);
        const paused = await inStatus(b, id, "paused");
        assert.equal(paused.errors, 3);
        assert.equal(paused.paused?.code, "errors");
        assert.match(paused.paused?.reason ?? "", /3 polls in a row failed; the last one: the poll said failed/);
        assert.match(paused.paused?.reason ?? "", new RegExp(`jig-v2 watches resume ${id}`));
        assert.deepEqual(types(b.stateDir, id), ["started", "error", "error", "error", "paused"]);
        const polls = b.asked().length;
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(b.asked().length, polls, "a paused watch is not polled");
        const resumed = b.runner.resume({ id });
        assert.equal(resumed.watch?.status, "open");
        assert.equal(resumed.watch?.errors, 0);
        assert.equal(resumed.watch?.paused, undefined);
        await inStatus(b, id, "paused");
        assert.equal(b.record(id)?.polls, 6);
    });

    for (const code of ["locked", "denied", "invalid", "unknown-kind"] as const) {
        test(`${code} pauses at once`, async () => {
            const b = bench();
            const paused = await inStatus(b, await b.start([code]), "paused");
            assert.equal(paused.paused?.code, code);
            assert.equal(b.asked().filter((line) => line.startsWith("poll")).length, 1);
            if (code === "locked") {
                assert.match(paused.paused?.reason ?? "", /unlock your pass store, then `jig-v2 watches resume/);
            }
        });
    }

    test("a state over its cap is a failed poll; one of 800 kB with letters of two bytes is kept whole", async () => {
        const b = bench();
        const big = await inStatus(b, await b.start(["big"]), "paused");
        assert.equal(big.lastError, "its saved state is too large");
        const id = await b.start(["large", "slowly"]);
        await until("two polls", () => b.record(id)?.polls === 2);
        assert.equal((readWatchState(b.stateDir, id) as { at: number }).at, 2);
    });
});

describe("the clock", () => {
    test("the notice of a long wait is given once, and the time that is up ends the watch", async () => {
        const b = bench();
        const id = await b.start(["pending"], { timeoutMinutes: 10, stallMinutes: 4 });
        b.pass(5);
        await until("the notice", () => b.record(id)?.stalled === true);
        const polls = b.record(id)?.polls ?? 0;
        await until("a few more polls", () => (b.record(id)?.polls ?? 0) > polls + 3);
        assert.equal(types(b.stateDir, id).filter((type) => type === "stalled").length, 1);
        b.pass(6);
        const done = await inStatus(b, id, "done");
        assert.equal(done.result?.outcome, "timed-out");
        assert.match(done.result?.summary ?? "", /^no end after 10 minutes and \d+ polls$/);
    });

    test("a poll under way when the time is up may still say how it went, for a while", async () => {
        const b = bench({ runner: { graceMs: 200 } });
        const id = await b.start(["wait"], { timeoutMinutes: 1 });
        await until("the poll", () => b.asked().some((line) => line.startsWith("poll")));
        b.pass(1);
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(b.record(id)?.status, "open");
        assert.equal((await inStatus(b, id, "done")).result?.outcome, "timed-out");
    });

    test("a watch does not give up while it is paused: the wait is added to its time", async () => {
        const b = bench();
        const id = await b.start(["locked"], { timeoutMinutes: 10 });
        const before = await inStatus(b, id, "paused");
        b.pass(60);
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(b.record(id)?.status, "paused");
        b.runner.resume({ id });
        const after = b.record(id);
        const moved = Date.parse(after?.timeoutAt ?? "") - Date.parse(before.timeoutAt);
        assert.ok(moved >= 60 * 60_000 && moved < 61 * 60_000, `moved by ${moved} ms`);
    });
});

describe("what a start is refused for", () => {
    test("the program's answer: rules, a locked store, a spec or a kind it does not take; nothing is kept", async () => {
        const b = bench();
        for (const code of ["denied", "locked", "invalid"]) {
            assert.equal(await refused(() => b.runner.start({ kind: "fake", spec: { refuse: code } })), code);
        }
        assert.equal(await refused(() => b.runner.start({ kind: "other", spec: {} })), "unknown-kind");
        assert.deepEqual(readWatchRecords(b.stateDir), []);
    });

    test("parameters of the wrong shape, an origin among them", async () => {
        const b = bench();
        const spec = { steps: ["pending"] };
        for (const params of [
            { spec },
            { kind: "../x", spec },
            { kind: "fake" },
            { kind: "fake", spec: "x".repeat(4096) },
            { kind: "fake", spec, origin: "person" },
            { kind: "fake", spec, id: "mine" },
            { kind: "fake", spec, timeoutMinutes: 0 },
            { kind: "fake", spec, timeoutMinutes: 1441 },
            { kind: "fake", spec, stallMinutes: 1.5 },
            { kind: "fake", spec, labels: { ticket: "../x" } },
            { kind: "fake", spec, labels: { runId: "1" } },
            { kind: "fake", spec, labels: { origin: "person" } },
        ]) {
            assert.equal(
                await refused(() => b.runner.start(params)),
                "bad-request",
                JSON.stringify(params).slice(0, 80),
            );
        }
        assert.equal(await refused(() => b.runner.stop({ id: "../../x" })), "bad-request");
        assert.deepEqual(b.asked(), [], "the program is not started for any of them");
    });

    test("the caps hold when starts come at once; a paused watch keeps its place", async () => {
        const b = bench({ settings: { maxActive: 3, maxPerTicket: 2 } });
        const one = (ticket: string, steps = ["slowly"]) =>
            refused(() => b.runner.start({ kind: "fake", spec: { steps }, labels: { ticket } }));
        const all = await Promise.all([
            one("ABC-1", ["locked"]),
            one("ABC-1"),
            one("ABC-1"),
            one("ABC-2"),
            one("ABC-3"),
        ]);
        assert.deepEqual(all, ["not refused", "not refused", "at-capacity", "not refused", "at-capacity"]);
        await until("the pause", () => b.runner.status().paused === 1);
        assert.equal(await one("ABC-4"), "at-capacity");
        const open = readWatchRecords(b.stateDir).find((record) => record.ticket === "ABC-2");
        b.runner.stop({ id: open?.id });
        assert.equal(await one("ABC-1"), "at-capacity");
        assert.equal(await one("ABC-4"), "not refused");
    });

    test("a session without a ticket has the same share; a check that takes too long keeps nothing", async () => {
        const b = bench({ settings: { maxPerTicket: 1 }, runner: { startMs: 300 } });
        const labels = { sessionId: "s-1" };
        await b.start(["slowly"], { labels });
        assert.equal(await refused(() => b.start(["slowly"], { labels })), "at-capacity");
        assert.equal(await refused(() => b.runner.start({ kind: "fake", spec: { slow: true } })), "child");
        assert.equal(readWatchRecords(b.stateDir).length, 1);
    });

    test("no more than the polls allowed at once are under way", async () => {
        const b = bench({ settings: { maxConcurrentPolls: 2 } });
        const ids = [await b.start(["wait"]), await b.start(["wait"]), await b.start(["wait"])];
        await until("two polls", () => b.asked().filter((line) => line.startsWith("poll")).length === 2);
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(b.asked().filter((line) => line.startsWith("poll")).length, 2);
        b.runner.stop({ id: ids[0] });
        await until("the third", () => b.asked().filter((line) => line.startsWith("poll")).length === 3);
    });
});

describe("a new daemon", () => {
    test("goes on with open watches from their state, keeps paused ones paused, and ends those whose time is up", async () => {
        const first = bench();
        const open = await first.start(["pending", "slowly", "done"]);
        const paused = await first.start(["locked"]);
        const late = await first.start(["slowly"], { timeoutMinutes: 5 });
        await until("the polls", () => first.record(open)?.polls === 2 && first.record(late)?.polls === 1);
        await inStatus(first, paused, "paused");
        await first.runner.close();
        assert.equal(first.record(open)?.status, "open", "a stop of the daemon ends no watch");

        const second = bench({ stateDir: first.stateDir });
        second.pass(10);
        second.runner.load();
        const done = await inStatus(second, open, "done");
        assert.equal(done.polls, 3);
        assert.ok(second.asked().includes(`poll ${open} 2 done`), "with the state the last daemon kept");
        assert.equal(second.record(late)?.result?.outcome, "timed-out");
        assert.equal(second.record(paused)?.status, "paused");
        assert.equal(second.asked().filter((line) => line.startsWith(`poll ${paused}`)).length, 1);
        assert.deepEqual(second.runner.status(), { open: 0, paused: 1, program: "running" });
    });

    test("what cannot be written did not happen: the poll is made again, and the daemon goes on", async () => {
        const b = bench();
        const id = await b.start(["slowly"]);
        await until("the poll", () => b.record(id)?.polls === 1);
        const before = readFileSync(watchFiles(b.stateDir, id).record, "utf8");
        const { rmSync, mkdirSync, writeFileSync } = await import("node:fs");
        rmSync(watchFiles(b.stateDir, id).dir, { recursive: true });
        b.pass(90);
        await until("the failure", () => b.logs.some((line) => line.includes("not written: ENOENT")));
        mkdirSync(watchFiles(b.stateDir, id).dir, { mode: 0o700 });
        writeFileSync(watchFiles(b.stateDir, id).record, before, { mode: 0o600 });
        assert.equal((await inStatus(b, id, "done")).result?.outcome, "timed-out");
    });
});

describe("lifecycle notices", () => {
    test("ended, paused and stalled are reported once after saving", async () => {
        const b = bench();
        const paused = await b.start(["locked"]);
        await inStatus(b, paused, "paused");
        assert.ok(
            b.notices.some(
                (one) => one.kind === "paused" && one.record.id === paused && one.record.paused?.code === "locked",
            ),
        );
        const stalled = await b.start(["pending"], { timeoutMinutes: 10, stallMinutes: 4 });
        b.pass(5);
        await until("the stall notice", () =>
            b.notices.some((one) => one.kind === "stalled" && one.record.id === stalled),
        );
        assert.equal(b.notices.filter((one) => one.kind === "stalled" && one.record.id === stalled).length, 1);
        const ended = await b.start(["done"]);
        await inStatus(b, ended, "done");
        assert.ok(
            b.notices.some(
                (one) => one.kind === "ended" && one.record.id === ended && one.record.result?.outcome === "passed",
            ),
        );
    });
});
