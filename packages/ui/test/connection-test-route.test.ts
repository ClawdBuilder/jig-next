// POST /api/connections/test as a hostile local program and as the page see it: who may ask, what the id must look like, that
// one test runs at a time, and that the server hands the source nothing but an id of the shape a card has.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { UiConnectionTest, UiSource } from "../src/index.ts";
import { ask, bearer, idleSource, startedWith } from "./support.ts";

const PATH = "/api/connections/test";
const FOUND: UiConnectionTest = {
    ok: true,
    summary: "Signed in as Dana",
    environment: "external",
    ms: 41,
    at: "2026-12-11T09:00:00.000Z",
};

/** A source that can test, and remembers each id it was asked about. */
function testing(answer: (id: string) => UiConnectionTest | Promise<UiConnectionTest> = () => FOUND) {
    const asked: string[] = [];
    const source = {
        ...idleSource,
        testConnection: (id: string) => {
            asked.push(id);
            return answer(id);
        },
    } as UiSource;
    return { asked, source };
}

const post = (
    port: number,
    token: string | undefined,
    body: unknown,
    headers: Record<string, string> = { origin: `http://localhost:${port}`, "content-type": "application/json" },
) =>
    ask(port, {
        method: "POST",
        path: PATH,
        headers: { ...headers, ...(token === undefined ? {} : bearer(token)) },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });

describe("POST /api/connections/test", () => {
    test("tests the connection a card names and answers with what the source found", async () => {
        const { asked, source } = testing();
        const { port, token } = await startedWith({ source });
        const reply = await post(port, token, { id: "jira" });
        assert.equal(reply.status, 200, reply.body);
        assert.deepEqual(reply.json(), FOUND);
        assert.match(String(reply.headers["content-type"]), /^application\/json/);
        assert.equal(reply.headers["access-control-allow-origin"], undefined);
        assert.deepEqual(asked, ["jira"]);
        for (const id of ["mongo:staging", "logs", "mongo:prod-eu_1.2"]) {
            assert.equal((await post(port, token, { id })).status, 200, id);
        }
        assert.deepEqual(asked.slice(1), ["mongo:staging", "logs", "mongo:prod-eu_1.2"]);
    });

    test("is for the page only: the exact Origin and a session, checked before the source or the body", async () => {
        const { asked, source } = testing();
        const { port, token } = await startedWith({ source });
        const json = "application/json";
        const wrong: Record<string, string>[] = [
            { "content-type": json },
            { origin: "http://localhost:1", "content-type": json },
            { origin: "null", "content-type": json },
            { origin: `http://127.0.0.1:${port}`, "content-type": json },
        ];
        for (const headers of wrong) {
            assert.equal((await post(port, token, { id: "jira" }, headers)).status, 403, JSON.stringify(headers));
        }
        const own = { origin: `http://localhost:${port}`, "content-type": json };
        for (const given of [undefined, "A".repeat(43)]) {
            assert.equal((await post(port, given, { id: "jira" }, own)).status, 401, String(given));
        }
        const wrongHost = await post(port, token, { id: "jira" }, { ...own, host: "evil.example" });
        assert.equal(wrongHost.status, 403);
        assert.deepEqual(asked, []);
    });

    test("is 404 when the source cannot test, after the session check", async () => {
        const { port, token } = await startedWith();
        assert.equal((await post(port, undefined, { id: "jira" })).status, 401);
        const reply = await post(port, token, { id: "jira" });
        assert.equal(reply.status, 404);
        assert.deepEqual(reply.json(), { error: "Not found" });
    });

    test("wants a small JSON body with an id of the shape a card has", async () => {
        const { asked, source } = testing();
        const { port, token } = await startedWith({ source });
        const own = { origin: `http://localhost:${port}`, "content-type": "text/plain" };
        assert.equal((await post(port, token, { id: "jira" }, own)).status, 415);
        assert.equal((await post(port, token, "{ not json")).status, 400);
        assert.equal((await post(port, token, JSON.stringify({ id: "jira", pad: "x".repeat(1100) }))).status, 413);
        const bad: unknown[] = [
            {},
            [],
            null,
            "jira",
            { id: 7 },
            { id: ["jira"] },
            { id: "" },
            { id: "Jira" },
            { id: "1jira" },
            { id: "jira:" },
            { id: ":staging" },
            { id: "mongo:../etc" },
            { id: "mongo:a b" },
            { id: "mongo:staging:extra" },
            { id: "a".repeat(33) },
            { id: `mongo:${"a".repeat(65)}` },
            { id: "jira\n" },
        ];
        for (const body of bad) {
            const reply = await post(port, token, JSON.stringify(body));
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(reply.json(), { error: "That is not a connection." });
        }
        assert.deepEqual(asked, [], "the source is never asked about a bad id");
    });

    test("runs one test at a time: a second is refused until the first is done", async () => {
        let finish: (found: UiConnectionTest) => void = () => undefined;
        const first = new Promise<UiConnectionTest>((resolve) => {
            finish = resolve;
        });
        const { asked, source } = testing((id) => (id === "jira" ? first : FOUND));
        const { port, token } = await startedWith({ source });
        const running = post(port, token, { id: "jira" });
        while (asked.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
        const refused = await post(port, token, { id: "logs" });
        assert.equal(refused.status, 409);
        assert.match(refused.json().error, /Another connection is being tested/);
        assert.deepEqual(asked, ["jira"], "the second was never started");
        finish(FOUND);
        assert.equal((await running).status, 200);
        assert.equal((await post(port, token, { id: "logs" })).status, 200);
    });

    test("answers a source that throws with 500 and a plain line, and is free again afterwards", async () => {
        let fail = true;
        const { source } = testing((): UiConnectionTest => {
            if (fail) throw new Error("/home/dev/.config/jig/secret-path exploded");
            return FOUND;
        });
        const { port, token } = await startedWith({ source });
        const broken = await post(port, token, { id: "jira" });
        assert.equal(broken.status, 500);
        assert.deepEqual(broken.json(), { error: "The test could not run." });
        assert.ok(!broken.body.includes("secret-path"));
        fail = false;
        assert.equal((await post(port, token, { id: "jira" })).status, 200);
    });

    test("is the only route of its kind besides the answer: the other methods are 405 with Allow: POST", async () => {
        const { port, token } = await startedWith({ source: testing().source });
        for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
            const reply = await ask(port, { method, path: PATH, headers: bearer(token) });
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.allow, "POST");
        }
        for (const path of ["/api/connections", "/api/connections/test/x", "/api/connections/tests"]) {
            const reply = await ask(port, { method: "POST", path, headers: bearer(token) });
            assert.equal(reply.status, 405, path);
            assert.equal(reply.headers.allow, "GET", path);
        }
    });
});
