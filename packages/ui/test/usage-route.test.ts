// `GET /api/usage?month=YYYY-MM`: what the agents cost in a month, from the source, behind the same session as every other
// `/api` read. The month is checked before the source sees it, and a source with no usage is a 404, not an empty report.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { UsageReport } from "@clawdbuilder/jig-protocol";
import type { UiSource } from "../src/index.ts";
import { usageMonth } from "../src/server.ts";
import { ask, bearer, idleSource, startedWith } from "./support.ts";

const empty = {
    turns: 0,
    input: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    cacheRead: 0,
    output: 0,
    tokens: 0,
    cacheHitPct: null,
    cost: 0,
    unpriced: 0,
};

const reportOf = (month: string): UsageReport => ({
    schema: 1,
    month,
    total: { ...empty, turns: 2, input: 10, cacheRead: 30, output: 5, tokens: 45, cacheHitPct: 75, cost: 0.5 },
    byModel: [{ key: "claude-sonnet-5-5", ...empty, turns: 2, cost: 0.5 }],
    byAgent: [],
    byTicket: [],
    byDay: [],
    bySession: [],
    sessions: 0,
    unpricedModels: [],
    skippedLines: 0,
    skippedFiles: 0,
});

function withUsage() {
    const asked: string[] = [];
    const source = {
        ...idleSource,
        usage: (month: string) => {
            asked.push(month);
            return reportOf(month);
        },
    } as UiSource;
    return { asked, source };
}

describe("GET /api/usage", () => {
    test("needs a session, as every other read of the API does, before the source is asked", async () => {
        const { asked, source } = withUsage();
        const { port, token } = await startedWith({ source });
        for (const headers of [{}, { authorization: "Bearer " }, bearer("A".repeat(43)), { authorization: token }]) {
            assert.equal(
                (await ask(port, { path: "/api/usage?month=2026-03", headers })).status,
                401,
                JSON.stringify(headers),
            );
        }
        assert.deepEqual(asked, []);
        const reply = await ask(port, { path: "/api/usage?month=2026-03", headers: bearer(token) });
        assert.equal(reply.status, 200);
        assert.deepEqual(asked, ["2026-03"]);
        assert.deepEqual(reply.json(), reportOf("2026-03"));
        assert.match(reply.headers["content-type"] ?? "", /^application\/json/);
    });

    test("is a read: any other method is 405", async () => {
        const { source } = withUsage();
        const { port, token } = await startedWith({ source });
        for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
            const reply = await ask(port, { method, path: "/api/usage?month=2026-03", headers: bearer(token) });
            assert.equal(reply.status, 405, method);
        }
    });

    test("takes the month of now when none is named, and checks one that is", async () => {
        const { asked, source } = withUsage();
        const { port, token } = await startedWith({ source, now: () => Date.UTC(2026, 11, 14, 10) });
        // The token was minted at the real time, so the session still lives: ask with the fake clock only for the month.
        const get = (query: string) => ask(port, { path: `/api/usage${query}`, headers: bearer(token) });
        assert.equal((await get("")).status, 200);
        assert.equal((await get("?month=")).status, 200);
        assert.deepEqual(asked, ["2026-12", "2026-12"]);
        for (const query of [
            "?month=2026-3",
            "?month=2026-13",
            "?month=2026-00",
            "?month=26-03",
            "?month=2026-03-01",
            "?month=../x",
            "?month=2026-03%0A",
        ]) {
            const reply = await get(query);
            assert.equal(reply.status, 400, query);
            assert.match(reply.json().error, /month must be written YYYY-MM/);
        }
        assert.deepEqual(asked, ["2026-12", "2026-12"]);
    });

    test("is 404 when the source has no usage", async () => {
        const { port, token } = await startedWith({ source: idleSource });
        const reply = await ask(port, { path: "/api/usage?month=2026-03", headers: bearer(token) });
        assert.equal(reply.status, 404);
        assert.deepEqual(reply.json(), { error: "Not found" });
    });

    test("does not tell what went wrong inside the source", async () => {
        const source = {
            ...idleSource,
            usage: () => {
                throw new Error("cannot read /home/someone/state");
            },
        } as UiSource;
        const { port, token } = await startedWith({ source });
        const reply = await ask(port, { path: "/api/usage?month=2026-03", headers: bearer(token) });
        assert.equal(reply.status, 500);
        assert.doesNotMatch(reply.body, /someone/);
    });
});

describe("the month of a usage request", () => {
    test("is the one named, or the month of the clock", () => {
        const at = Date.UTC(2026, 0, 31, 23, 59);
        assert.equal(usageMonth(new URLSearchParams("month=2025-02"), at), "2025-02");
        assert.equal(usageMonth(new URLSearchParams(), at), "2026-01");
        assert.equal(usageMonth(new URLSearchParams(), at + 60_000), "2026-02");
    });
});
