// The route that says a git rule in words while it is typed: held to the same rules as the routes that change connections
// (the exact Origin, a session, a source that has it, a JSON body of limited size), and it hands the source the request
// as it came.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { UiRuleExplanation, UiSource } from "../src/index.ts";
import { ask, bearer, idleSource, startedWith } from "./support.ts";

const PATH = "/api/connections/explain-git";
const SAID: UiRuleExplanation = { sentence: "A branch is feature/<ticket>.", pass: ["feature/ABC-123"], fail: ["wip"] };
const REQUEST = { name: "branchName", value: { formats: ["feature/{ticket}"] }, ticketKeys: ["ABC"] };

function explaining(patch: Partial<UiSource> = {}) {
    const asked: unknown[] = [];
    const source = {
        ...idleSource,
        explainGitRule: (request: unknown) => {
            asked.push(request);
            return SAID;
        },
        ...patch,
    } as UiSource;
    return { asked, source };
}

const post = (port: number, token: string | undefined, body: unknown, headers?: Record<string, string>) =>
    ask(port, {
        method: "POST",
        path: PATH,
        headers: {
            origin: `http://localhost:${port}`,
            "content-type": "application/json",
            ...headers,
            ...(token === undefined ? {} : bearer(token)),
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });

describe("explaining a git rule", () => {
    test("is for the page only: the exact Origin and a session, before the source is asked", async () => {
        const { asked, source } = explaining();
        const { port, token } = await startedWith({ source });
        for (const origin of [undefined, "http://localhost:1", "null", `http://127.0.0.1:${port}`]) {
            const headers: Record<string, string> = { "content-type": "application/json" };
            if (origin !== undefined) headers.origin = origin;
            const reply = await ask(port, {
                method: "POST",
                path: PATH,
                headers: { ...headers, ...bearer(token) },
                body: JSON.stringify({ request: REQUEST }),
            });
            assert.equal(reply.status, 403, String(origin));
        }
        assert.equal((await post(port, undefined, { request: REQUEST })).status, 401);
        assert.equal((await post(port, "A".repeat(43), { request: REQUEST })).status, 401);
        assert.deepEqual(asked, []);
    });

    test("is 404 where the source cannot, and /api/meta says so", async () => {
        const { port, token } = await startedWith();
        const reply = await post(port, token, { request: REQUEST });
        assert.equal(reply.status, 404);
        assert.deepEqual(reply.json(), { error: "Not found" });
        const meta = await ask(port, { path: "/api/meta", headers: bearer(token) });
        assert.equal(meta.json().connections.explain, false);
        const full = await startedWith({ source: explaining().source });
        const yes = await ask(full.port, { path: "/api/meta", headers: bearer(full.token) });
        assert.equal(yes.json().connections.explain, true);
    });

    test("is by POST only", async () => {
        const { port, token } = await startedWith({ source: explaining().source });
        for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
            const reply = await ask(port, { method, path: PATH, headers: bearer(token) });
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.allow, "POST");
        }
    });

    test("takes a small JSON body with a request that is an object, and gives it to the source as it came", async () => {
        const { asked, source } = explaining();
        const { port, token } = await startedWith({ source });
        assert.equal((await post(port, token, { request: REQUEST }, { "content-type": "text/plain" })).status, 415);
        assert.equal((await post(port, token, "{ not json")).status, 400);
        for (const body of [
            {},
            [],
            null,
            "x",
            { request: "x" },
            { request: [] },
            { request: null },
            { requests: REQUEST },
        ]) {
            const reply = await post(port, token, JSON.stringify(body));
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(reply.json(), { error: "That is not a rule to explain." });
        }
        assert.equal((await post(port, token, { request: { ...REQUEST, value: "x".repeat(17_000) } })).status, 413);
        assert.deepEqual(asked, []);
        const odd = { ...REQUEST, extra: [1, { two: 2 }] };
        const reply = await post(port, token, { request: odd });
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.json(), SAID);
        assert.deepEqual(asked, [odd]);
    });

    test("never tells what a source that throws had in it", async () => {
        const { source } = explaining({
            explainGitRule: () => {
                throw new Error("/home/dev/.config/jig/secret-path exploded");
            },
        });
        const { port, token } = await startedWith({ source });
        const reply = await post(port, token, { request: REQUEST });
        assert.equal(reply.status, 500);
        assert.deepEqual(reply.json(), { error: "The rule could not be explained." });
        assert.ok(!reply.body.includes("secret-path"));
    });

    test("does not wait for a test: it is no connection, so it shares no lock with one", async () => {
        let finish: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
            finish = resolve;
        });
        const { source } = explaining({
            testConnection: async () => {
                await held;
                return { ok: true, summary: "Reached it", at: "2026-12-12T09:00:00.000Z" };
            },
        });
        const { port, token } = await startedWith({ source });
        const running = post(port, token, { id: "logs" });
        void running;
        const reply = await post(port, token, { request: REQUEST });
        assert.equal(reply.status, 200);
        finish();
    });
});
