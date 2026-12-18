// The search loop with a made-up send and a made-up clock: what it asks next when a request gets no reply.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseLogsConfig } from "@clawdbuilder/jig-logs";
import { RequestError } from "../src/failure.ts";
import type { LogQuery } from "../src/query.ts";
import type { Reply, Send } from "../src/request.ts";
import { runSearch } from "../src/search.ts";
import type { SearchOutcome } from "../src/search.ts";
import { summarize } from "../src/summary.ts";
import { DAY_MS, HOUR_MS } from "../src/time.ts";
import { ELASTIC, WINDOW } from "./support.ts";

/** What the Elasticsearch backend sends: a search has a `must`, the check for data and the last minute do not. */
interface Body {
    size: number;
    query: { bool: { filter: Array<{ range: Record<string, { gte: string; lt: string }> }>; must?: unknown[] } };
}

const target = parseLogsConfig(ELASTIC)?.environments.get("staging") ?? assert.fail("no environment");
const end = Date.parse(WINDOW.to);
const isCheck = (request: Body) => request.query.bool.must === undefined;

const searching = (span: number): LogQuery => ({
    environment: "staging",
    target,
    kind: "phrase",
    text: "order",
    size: 50,
    order: "asc",
    range: { from: end - span, to: end },
});

const answered = (total: number, found = Math.min(total, 1), timedOut = false): Reply => ({
    status: 200,
    body: JSON.stringify({
        timed_out: timedOut,
        hits: {
            total: { value: total, relation: "eq" },
            hits: Array.from({ length: found }, () => ({ _source: { "@timestamp": WINDOW.from, message: "order" } })),
        },
    }),
});

interface Run {
    outcome: SearchOutcome;
    sent: Body[];
    /** How long the made-up requests took together. */
    elapsed: number;
}

/**
 * `reply` gets each request and its number from 1, and answers or throws. Each request takes `took` ms: a request
 * that times out takes its whole timeout, 30 s by default, and one that answers is quick.
 */
async function run(span: number, reply: (request: Body, n: number) => Reply, took = 1_000): Promise<Run> {
    let clock = 0;
    const sent: Body[] = [];
    const send: Send = async (request) => {
        sent.push(request as Body);
        clock += took;
        return reply(request as Body, sent.length);
    };
    const outcome = await runSearch(searching(span), { send, now: () => clock });
    return { outcome, sent, elapsed: clock };
}

const noReply = (reason: "timeout" | "connection_lost") => () => {
    throw new RequestError(reason);
};

describe("a backend that gets no reply", () => {
    test("stops after one request and one check of the last minute, with every window missing", async () => {
        for (const reason of ["timeout", "connection_lost"] as const) {
            const { outcome, sent, elapsed } = await run(3 * DAY_MS, noReply(reason), 30_000);
            assert.equal(outcome.status, "failed", reason);
            assert.equal(outcome.requests, 2, reason);
            assert.equal(sent.length, 2, reason);
            assert.equal(outcome.splits, 0);
            assert.equal(outcome.windows.length, 3);
            for (const window of outcome.windows) {
                assert.partialDeepStrictEqual(window, { state: "missing", reason: "not_answering" });
            }
            assert.deepEqual(outcome.total, { value: 0, relation: "gte" });
            assert.equal(outcome.availability, undefined, "no check for data after the check");
            assert.ok(elapsed < 80_000, "the time budget was not used up");
            const [search, check] = sent as [Body, Body];
            assert.equal(isCheck(search), false);
            assert.equal(isCheck(check), true);
            assert.equal(check.size, 0);
            const range = check.query.bool.filter[0]?.range["@timestamp"];
            assert.equal(range?.gte, "2026-03-10T09:59:00Z");
            assert.equal(range?.lt, WINDOW.to);
        }
    });

    test("a relay's code and request id of the last silent request are kept", async () => {
        const { outcome } = await run(HOUR_MS, () => {
            throw new RequestError("timeout", "TIMEOUT", "req-9");
        });
        assert.deepEqual(outcome.transport, { transportCode: "TIMEOUT", requestId: "req-9" });
    });

    test("halves as before when the check is answered, even by an error status", async () => {
        for (const check of [answered(1234), { status: 503, body: "" }]) {
            const { outcome, sent } = await run(HOUR_MS, (_request, n) => {
                if (n === 1) throw new RequestError("timeout");
                return n === 2 ? check : answered(1);
            });
            assert.equal(sent.filter(isCheck).length, 1, "one check");
            assert.equal(sent.length, 4, "the search, the check, and the two halves");
            assert.equal(outcome.status, "complete");
            assert.equal(outcome.splits, 1);
            assert.equal(outcome.windows.length, 2);
            assert.ok(outcome.windows.every((window) => window.state === "searched"));
        }
    });

    test("does not check when an earlier request of the call answered", async () => {
        const { outcome, sent } = await run(3 * DAY_MS, (_request, n) => {
            if (n === 2) throw new RequestError("timeout");
            return n === 1 ? answered(1) : answered(0);
        });
        assert.equal(sent.filter(isCheck).length, 0);
        assert.equal(sent.length, 5, "day one, day two, its two halves, day three");
        assert.equal(outcome.status, "complete");
        assert.equal(outcome.splits, 1);
    });

    test("does not check when the first request got an error status", async () => {
        // A gateway that answers 504 is reachable: the request-level rule is about no reply at all.
        const { outcome, sent } = await run(HOUR_MS, (_request, n) =>
            n === 1 ? { status: 504, body: "" } : answered(1),
        );
        assert.equal(sent.filter(isCheck).length, 0);
        assert.equal(outcome.splits, 1);
        assert.equal(outcome.status, "complete");
    });

    test("does not check after the time budget is spent", async () => {
        const { outcome, sent } = await run(HOUR_MS, noReply("timeout"), 90_000);
        assert.equal(sent.length, 1);
        assert.equal(outcome.status, "failed");
        assert.ok(outcome.windows.every((window) => window.reason === "time_budget"));
    });

    test("a silent backend says to check reachability, and a search succeeds once it answers", async () => {
        const query = searching(HOUR_MS);
        const silent = await run(HOUR_MS, noReply("timeout"), 30_000);
        assert.equal(silent.outcome.status, "failed");
        const text = summarize(query, silent.outcome, { offset: 0 }).text;
        assert.match(text, /Next: The logs backend did not answer at all/);
        assert.match(text, /check that the logs service is reachable/);
        assert.doesNotMatch(text, /Narrow the window|more exact phrase/);
        const recovered = await run(HOUR_MS, () => answered(2));
        assert.equal(recovered.outcome.status, "complete");
        assert.match(summarize(query, recovered.outcome, { offset: 0 }).text, /\n[^\n]*order/);
    });
});

describe("a backend's own search timeout inside an answer", () => {
    test("halves as before, with no check", async () => {
        const { outcome, sent } = await run(HOUR_MS, (_request, n) => (n === 1 ? answered(0, 0, true) : answered(1)));
        assert.equal(sent.filter(isCheck).length, 0);
        assert.equal(sent.length, 3);
        assert.equal(outcome.splits, 1);
        assert.equal(outcome.status, "complete");
        assert.ok(outcome.windows.every((window) => window.reason === undefined));
    });
});
