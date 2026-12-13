// The routes that change connections, as a hostile local program and as the page see them: a form to fill, a preview of a
// change, its save, and the test of a draft. Who may ask is checked before the source is, the source gets nothing but the
// draft object or the token, one test runs at a time, and a source that cannot do these shows the page nothing to press.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { UiConnectionForm, UiConnectionPreview, UiConnectionTest, UiSaveResult, UiSource } from "../src/index.ts";
import { ask, bearer, idleSource, startedWith } from "./support.ts";

const FORM: UiConnectionForm = {
    connector: "jira",
    id: "jira",
    exists: true,
    own: true,
    values: { site: "https://jira.example.com" },
    defaults: {},
    locked: [],
    environments: [{ name: "external", kind: "external", masked: false }],
    secretBackends: ["pass"],
};
const PREVIEW: UiConnectionPreview = {
    diff: "--- a\n+++ b\n",
    warnings: [],
    problems: [],
    token: "t".repeat(32),
    file: "/x/jig.json",
};
const FOUND: UiConnectionTest = { ok: true, summary: "Reached it", at: "2026-12-12T09:00:00.000Z" };

interface Asked {
    forms: unknown[];
    previews: unknown[];
    saves: unknown[];
    drafts: unknown[];
}

/** A source that can do all four, and remembers what it was asked. */
function editing(patch: Partial<UiSource> = {}) {
    const asked: Asked = { forms: [], previews: [], saves: [], drafts: [] };
    const source = {
        ...idleSource,
        connectionForm: (query: unknown) => {
            asked.forms.push(query);
            return FORM;
        },
        previewConnection: (draft: unknown) => {
            asked.previews.push(draft);
            return PREVIEW;
        },
        saveConnection: (token: string): UiSaveResult => {
            asked.saves.push(token);
            return { ok: true, message: "Saved.", file: "/x/jig.json", history: "/s/h.json" };
        },
        testConnectionDraft: (draft: unknown) => {
            asked.drafts.push(draft);
            return FOUND;
        },
        ...patch,
    } as UiSource;
    return { asked, source };
}

const PATHS = ["/api/connections/preview", "/api/connections/save", "/api/connections/test-draft"] as const;
const DRAFT = { id: "jira", connector: "jira", action: "edit", values: { site: "https://j.example.com" } };
const bodyFor = (path: string): unknown => (path.endsWith("/save") ? { token: "t".repeat(32) } : { draft: DRAFT });

const post = (
    port: number,
    token: string | undefined,
    path: string,
    body: unknown,
    headers: Record<string, string> = { origin: `http://localhost:${port}`, "content-type": "application/json" },
) =>
    ask(port, {
        method: "POST",
        path,
        headers: { ...headers, ...(token === undefined ? {} : bearer(token)) },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });

describe("who may change connections", () => {
    test("is the page only: the exact Origin and a session, before the source or the body", async () => {
        const { asked, source } = editing();
        const { port, token } = await startedWith({ source });
        const json = "application/json";
        for (const path of PATHS) {
            const wrong: Record<string, string>[] = [
                { "content-type": json },
                { origin: "http://localhost:1", "content-type": json },
                { origin: "null", "content-type": json },
                { origin: `http://127.0.0.1:${port}`, "content-type": json },
            ];
            for (const headers of wrong) {
                assert.equal(
                    (await post(port, token, path, bodyFor(path), headers)).status,
                    403,
                    `${path} ${JSON.stringify(headers)}`,
                );
            }
            const own = { origin: `http://localhost:${port}`, "content-type": json };
            for (const given of [undefined, "A".repeat(43)]) {
                assert.equal(
                    (await post(port, given, path, bodyFor(path), own)).status,
                    401,
                    `${path} ${String(given)}`,
                );
            }
            assert.equal(
                (await post(port, token, path, bodyFor(path), { ...own, host: "evil.example" })).status,
                403,
                path,
            );
        }
        assert.equal(
            (await ask(port, { path: "/api/connections/form?id=jira" })).status,
            401,
            "the form needs a session too",
        );
        assert.deepEqual(asked, { forms: [], previews: [], saves: [], drafts: [] });
    });

    test("is nobody when the source cannot: 404 after the session check, and the page is told so", async () => {
        const { port, token } = await startedWith();
        for (const path of PATHS) {
            assert.equal((await post(port, undefined, path, bodyFor(path))).status, 401, path);
            const reply = await post(port, token, path, bodyFor(path));
            assert.equal(reply.status, 404, path);
            assert.deepEqual(reply.json(), { error: "Not found" });
        }
        assert.equal((await ask(port, { path: "/api/connections/form?id=jira", headers: bearer(token) })).status, 404);
        const meta = await ask(port, { path: "/api/meta", headers: bearer(token) });
        assert.deepEqual(meta.json().connections, { edit: false, testDraft: false, explain: false });
    });

    test("says in /api/meta what the source can do", async () => {
        const full = await startedWith({ source: editing().source });
        const all = await ask(full.port, { path: "/api/meta", headers: bearer(full.token) });
        assert.deepEqual(all.json().connections, { edit: true, testDraft: true, explain: false });
        const { connectionForm: _form, ...noForm } = editing().source;
        const partial = await startedWith({ source: noForm as UiSource });
        const some = await ask(partial.port, { path: "/api/meta", headers: bearer(partial.token) });
        assert.deepEqual(some.json().connections, { edit: false, testDraft: true, explain: false });
    });

    test("is by POST only: the other methods are 405 with Allow: POST", async () => {
        const { port, token } = await startedWith({ source: editing().source });
        for (const path of PATHS) {
            for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
                const reply = await ask(port, { method, path, headers: bearer(token) });
                assert.equal(reply.status, 405, `${method} ${path}`);
                assert.equal(reply.headers.allow, "POST");
            }
        }
        const form = await ask(port, { method: "POST", path: "/api/connections/form", headers: bearer(token) });
        assert.equal(form.status, 405);
        assert.equal(form.headers.allow, "GET");
    });
});

describe("what the page may send", () => {
    test("is a small JSON body: a draft of at most 16 KiB, a token of at most a KiB", async () => {
        const { asked, source } = editing();
        const { port, token } = await startedWith({ source });
        const own = { origin: `http://localhost:${port}`, "content-type": "text/plain" };
        for (const path of PATHS) {
            assert.equal((await post(port, token, path, bodyFor(path), own)).status, 415, path);
            assert.equal((await post(port, token, path, "{ not json")).status, 400, path);
        }
        const big = { draft: { ...DRAFT, values: { pad: "x".repeat(17_000) } } };
        assert.equal((await post(port, token, "/api/connections/preview", big)).status, 413);
        assert.equal((await post(port, token, "/api/connections/test-draft", big)).status, 413);
        assert.equal((await post(port, token, "/api/connections/save", { token: "t".repeat(1100) })).status, 413);
        assert.deepEqual(asked, { forms: [], previews: [], saves: [], drafts: [] });
    });

    test("is a draft that is an object, and a token that is a short text; the source checks the rest", async () => {
        const { asked, source } = editing();
        const { port, token } = await startedWith({ source });
        for (const body of [{}, [], null, "x", { draft: "x" }, { draft: [] }, { draft: null }, { drafts: DRAFT }]) {
            for (const path of ["/api/connections/preview", "/api/connections/test-draft"]) {
                const reply = await post(port, token, path, JSON.stringify(body));
                assert.equal(reply.status, 400, `${path} ${JSON.stringify(body)}`);
                assert.deepEqual(reply.json(), { error: "That is not a change." });
            }
        }
        for (const body of [{}, [], null, { token: 7 }, { token: "" }, { token: ["a"] }, { token: "a".repeat(201) }]) {
            const reply = await post(port, token, "/api/connections/save", JSON.stringify(body));
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(reply.json(), { error: "That is not a review of a change." });
        }
        assert.deepEqual(asked, { forms: [], previews: [], saves: [], drafts: [] });
        const odd = { ...DRAFT, rules: [{ anything: true }], values: { __proto__x: 1 } };
        assert.equal((await post(port, token, "/api/connections/preview", { draft: odd })).status, 200);
        assert.deepEqual(asked.previews, [odd], "the draft goes to the source as it came, for the source to judge");
    });
});

describe("a preview, a save and a test of a draft", () => {
    test("answer with what the source found", async () => {
        const { asked, source } = editing();
        const { port, token } = await startedWith({ source });
        const preview = await post(port, token, "/api/connections/preview", { draft: DRAFT });
        assert.equal(preview.status, 200);
        assert.deepEqual(preview.json(), PREVIEW);
        assert.equal(preview.headers["access-control-allow-origin"], undefined);
        const saved = await post(port, token, "/api/connections/save", { token: PREVIEW.token });
        assert.equal(saved.status, 200);
        assert.deepEqual(saved.json(), { message: "Saved.", file: "/x/jig.json", history: "/s/h.json" });
        const tested = await post(port, token, "/api/connections/test-draft", { draft: DRAFT });
        assert.deepEqual(tested.json(), FOUND);
        assert.deepEqual(asked, { forms: [], previews: [DRAFT], saves: [PREVIEW.token], drafts: [DRAFT] });
    });

    test("turn a refused save into the status and the words the source gave", async () => {
        for (const status of [403, 409, 410, 500] as const) {
            const { source } = editing({ saveConnection: () => ({ ok: false, status, message: `no ${status}` }) });
            const { port, token } = await startedWith({ source });
            const reply = await post(port, token, "/api/connections/save", { token: "t".repeat(32) });
            assert.equal(reply.status, status);
            assert.deepEqual(reply.json(), { error: `no ${status}` });
        }
    });

    test("never tell what a source that throws had in it", async () => {
        const boom = () => {
            throw new Error("/home/dev/.config/jig/secret-path exploded");
        };
        const { source } = editing({ previewConnection: boom, saveConnection: boom, testConnectionDraft: boom });
        const { port, token } = await startedWith({ source });
        const cases: Array<[string, unknown, string]> = [
            ["/api/connections/preview", { draft: DRAFT }, "The change could not be checked."],
            ["/api/connections/save", { token: "t".repeat(32) }, "The change could not be saved. Nothing was changed."],
            ["/api/connections/test-draft", { draft: DRAFT }, "The test could not run."],
        ];
        for (const [path, body, error] of cases) {
            const reply = await post(port, token, path, body);
            assert.equal(reply.status, 500, path);
            assert.deepEqual(reply.json(), { error });
            assert.ok(!reply.body.includes("secret-path"));
        }
    });

    test("share one test at a time with the test of a saved connection", async () => {
        let finish: (found: UiConnectionTest) => void = () => undefined;
        const first = new Promise<UiConnectionTest>((resolve) => {
            finish = resolve;
        });
        const { asked, source } = editing({
            testConnectionDraft: (draft: unknown) => {
                asked.drafts.push(draft);
                return first;
            },
            testConnection: () => FOUND,
        });
        const { port, token } = await startedWith({ source });
        const running = post(port, token, "/api/connections/test-draft", { draft: DRAFT });
        while (asked.drafts.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
        const refused = await post(port, token, "/api/connections/test", { id: "logs" });
        assert.equal(refused.status, 409);
        const again = await post(port, token, "/api/connections/test-draft", { draft: DRAFT });
        assert.equal(again.status, 409);
        assert.match(again.json().error, /Another connection is being tested/);
        finish(FOUND);
        assert.equal((await running).status, 200);
        assert.equal((await post(port, token, "/api/connections/test", { id: "logs" })).status, 200);
        const preview = await post(port, token, "/api/connections/preview", { draft: DRAFT });
        assert.equal(preview.status, 200, "a preview is not a test, and never waits for one");
    });
});

describe("GET /api/connections/form", () => {
    const form = (port: number, token: string, query: string) =>
        ask(port, { path: `/api/connections/form?${query}`, headers: bearer(token) });

    test("opens the form of a card, or of a new connection of a kind", async () => {
        const { asked, source } = editing();
        const { port, token } = await startedWith({ source });
        const one = await form(port, token, "id=mongo%3Astaging");
        assert.equal(one.status, 200);
        assert.deepEqual(one.json(), FORM);
        assert.equal((await form(port, token, "connector=logs")).status, 200);
        assert.equal((await form(port, token, "id=git")).status, 200);
        assert.equal((await form(port, token, "connector=git")).status, 200);
        assert.deepEqual(asked.forms, [
            { id: "mongo:staging" },
            { connector: "logs" },
            { id: "git" },
            { connector: "git" },
        ]);
    });

    test("wants one thing, of the shape a card has or a kind the page has a form for", async () => {
        const { asked, source } = editing();
        const { port, token } = await startedWith({ source });
        for (const query of [
            "",
            "id=",
            "id=Jira",
            "id=mongo:../x",
            "connector=workflow",
            "connector=",
            "id=jira&connector=jira",
            "id=a%20b",
        ]) {
            const reply = await form(port, token, query);
            assert.equal(reply.status, 400, query);
            assert.deepEqual(reply.json(), { error: "That is not a connection." });
        }
        assert.deepEqual(asked.forms, []);
    });

    test("is 404 when the source has no form for it", async () => {
        const { source } = editing({ connectionForm: () => undefined });
        const { port, token } = await startedWith({ source });
        const reply = await form(port, token, "id=git");
        assert.equal(reply.status, 404);
        assert.deepEqual(reply.json(), { error: "There is no form for that connection." });
    });
});
