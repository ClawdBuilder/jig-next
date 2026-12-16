// The routes that show and change runs, as a hostile local program and as the page see them. Who may ask is checked before the
// source is, the controller gets only what the page may say (a run id, a message, the ticket, the folder, or the token alone),
// no GET starts or stops anything, and a workbench whose source has no runs shows the page nothing to press.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import type { UiRun, UiRunDetail, UiRunPreview, UiRunResult, UiRuns, UiSource } from "../src/index.ts";
import { ask, bearer, idleSource, startedWith } from "./support.ts";

const RUN: UiRun = {
    id: "0b3f2a52-2b5e-4a55-9a43-4a9f0b7d6c11",
    agent: "claude-code",
    ticket: "ORDERS-12",
    state: "finished",
    checkout: "/work/orders-api",
    createdAt: "2026-12-12T09:00:00.000Z",
    endedAt: "2026-12-12T09:10:00.000Z",
    costUsd: 0.42,
    canReply: true,
};
const LIST: UiRuns = {
    runs: [RUN],
    more: false,
    checkouts: ["/work/orders-api"],
    control: { available: true, agent: "claude-code" },
    cacheMs: 3_600_000,
};
const DETAIL: UiRunDetail = {
    run: RUN,
    profile: { claudeConfigDir: "/home/me/.claude" },
    summary: "Done.",
    errors: [],
};
const PREVIEW: UiRunPreview = {
    problems: [],
    token: "t".repeat(32),
    plan: {
        agent: "claude-code",
        ticket: "ORDERS-12",
        checkout: "/work/orders-api",
        profile: { dir: "/home/me/.claude", from: "the default" },
        will: ["It runs in the background with no terminal."],
    },
};
const OK: UiRunResult = { ok: true, run: RUN };

interface Asked {
    lists: number;
    details: string[];
    stops: string[];
    replies: [string, string][];
    previews: unknown[];
    starts: string[];
}

/** A source with runs that remembers what it was asked. */
function running(patch: Partial<NonNullable<UiSource["runs"]>> = {}) {
    const asked: Asked = { lists: 0, details: [], stops: [], replies: [], previews: [], starts: [] };
    const source = {
        ...idleSource,
        runs: {
            list: () => {
                asked.lists += 1;
                return LIST;
            },
            detail: (id: string) => {
                asked.details.push(id);
                return id === RUN.id ? DETAIL : undefined;
            },
            stop: (id: string) => {
                asked.stops.push(id);
                return OK;
            },
            reply: (id: string, message: string) => {
                asked.replies.push([id, message]);
                return OK;
            },
            preview: (request: unknown) => {
                asked.previews.push(request);
                return PREVIEW;
            },
            start: (token: string) => {
                asked.starts.push(token);
                return OK;
            },
            ...patch,
        },
    } as UiSource;
    return { asked, source };
}

const JSON_TYPE = "application/json";
const post = (
    port: number,
    token: string | undefined,
    path: string,
    body: unknown,
    headers: Record<string, string> = { origin: `http://localhost:${port}`, "content-type": JSON_TYPE },
) =>
    ask(port, {
        method: "POST",
        path,
        headers: { ...headers, ...(token === undefined ? {} : bearer(token)) },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });

const BODIES: Record<string, unknown> = {
    "/api/runs/preview": { ticket: "ORDERS-12", repo: "/work/orders-api" },
    "/api/runs/start": { token: "t".repeat(32) },
    "/api/runs/stop": { id: RUN.id },
    "/api/runs/reply": { id: RUN.id, message: "Go on." },
};
const PATHS = Object.keys(BODIES);

const empty = (asked: Asked): void =>
    assert.deepEqual(asked, { lists: 0, details: [], stops: [], replies: [], previews: [], starts: [] });

describe("who may change runs", () => {
    test("is the page only: the exact Origin and a session, before the controller or the body", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        for (const path of PATHS) {
            const wrong: Record<string, string>[] = [
                { "content-type": JSON_TYPE },
                { origin: "http://localhost:1", "content-type": JSON_TYPE },
                { origin: "null", "content-type": JSON_TYPE },
                { origin: `http://127.0.0.1:${port}`, "content-type": JSON_TYPE },
            ];
            for (const headers of wrong) {
                assert.equal(
                    (await post(port, token, path, BODIES[path], headers)).status,
                    403,
                    `${path} ${JSON.stringify(headers)}`,
                );
            }
            const own = { origin: `http://localhost:${port}`, "content-type": JSON_TYPE };
            for (const given of [undefined, "A".repeat(43)]) {
                assert.equal(
                    (await post(port, given, path, BODIES[path], own)).status,
                    401,
                    `${path} ${String(given)}`,
                );
            }
            assert.equal(
                (await post(port, token, path, BODIES[path], { ...own, host: "evil.example" })).status,
                403,
                path,
            );
        }
        for (const path of ["/api/runs", `/api/runs/detail?id=${RUN.id}`]) {
            assert.equal((await ask(port, { path })).status, 401, `${path} needs a session too`);
        }
        empty(asked);
    });

    test("is a JSON body only, of limited size, and one that parses", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        for (const path of PATHS) {
            const own = { origin: `http://localhost:${port}` };
            assert.equal(
                (await post(port, token, path, JSON.stringify(BODIES[path]), { ...own, "content-type": "text/plain" }))
                    .status,
                415,
                path,
            );
            assert.equal(
                (await post(port, token, path, JSON.stringify(BODIES[path]), own)).status,
                415,
                `${path}: no content type`,
            );
            // Just over the limit for the route: a little for a run id or a token, a message's worth for the others.
            const over = path.endsWith("/start") || path.endsWith("/stop") ? 1100 : 256 * 1024 + 100;
            assert.equal(
                (await post(port, token, path, "x".repeat(over), { ...own, "content-type": JSON_TYPE })).status,
                413,
                path,
            );
            assert.equal(
                (await post(port, token, path, "{not json", { ...own, "content-type": JSON_TYPE })).status,
                400,
                path,
            );
        }
        empty(asked);
    });

    test("is a source with runs: without them the routes are not there, and the page is told", async () => {
        const { port, token } = await startedWith({ source: idleSource });
        for (const path of PATHS) assert.equal((await post(port, token, path, BODIES[path])).status, 404, path);
        assert.equal((await ask(port, { path: "/api/runs", headers: bearer(token) })).status, 404);
        assert.equal((await ask(port, { path: `/api/runs/detail?id=${RUN.id}`, headers: bearer(token) })).status, 404);
        const meta = (await ask(port, { path: "/api/meta", headers: bearer(token) })).json();
        assert.equal(meta.runs, false);
    });

    test("tells the page it has runs when the source does", async () => {
        const { source } = running();
        const { port, token } = await startedWith({ source });
        const meta = (await ask(port, { path: "/api/meta", headers: bearer(token) })).json();
        assert.equal(meta.runs, true);
    });
});

describe("reading runs", () => {
    test("lists them and shows one, and a GET changes nothing", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        const list = await ask(port, { path: "/api/runs", headers: bearer(token) });
        assert.equal(list.status, 200);
        assert.deepEqual(list.json(), LIST);
        const one = await ask(port, { path: `/api/runs/detail?id=${RUN.id}`, headers: bearer(token) });
        assert.equal(one.status, 200);
        assert.deepEqual(one.json(), DETAIL);
        assert.equal(
            (await ask(port, { path: `/api/runs/detail?id=${randomUUID()}`, headers: bearer(token) })).status,
            404,
        );
        assert.deepEqual(asked, {
            lists: 1,
            details: [RUN.id, asked.details[1]],
            stops: [],
            replies: [],
            previews: [],
            starts: [],
        });
        // No GET can reach a route that changes anything, however it is spelled.
        for (const path of PATHS) {
            const reply = await ask(port, { path, headers: bearer(token) });
            assert.equal(reply.status, 405, path);
            assert.match(String(reply.headers.allow), /POST/);
        }
        assert.deepEqual([asked.stops, asked.replies, asked.previews, asked.starts], [[], [], [], []]);
    });

    test("refuses an id that is not a run's before asking the controller", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        for (const id of ["", "x", "../../etc/passwd", `${RUN.id}0`, RUN.id.toUpperCase().replace(/-/g, "_")]) {
            const reply = await ask(port, {
                path: `/api/runs/detail?id=${encodeURIComponent(id)}`,
                headers: bearer(token),
            });
            assert.equal(reply.status, 400, id);
        }
        assert.equal((await ask(port, { path: "/api/runs/detail", headers: bearer(token) })).status, 400);
        assert.deepEqual(asked.details, []);
    });
});

describe("starting an agent", () => {
    test("is checked first, and what was checked is only the ticket, the folder and the message", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        const reply = await post(port, token, "/api/runs/preview", {
            ticket: "orders-12",
            repo: "~/dev/orders-api",
            prompt: "Fix the retry.\nThen test.",
        });
        assert.equal(reply.status, 200, reply.body);
        assert.deepEqual(reply.json(), PREVIEW);
        assert.deepEqual(asked.previews, [
            { ticket: "ORDERS-12", repo: "~/dev/orders-api", prompt: "Fix the retry.\nThen test." },
        ]);
        assert.deepEqual(asked.starts, [], "a preview starts nothing");
    });

    test("refuses a request with a field it does not know, or one that is not what it should be", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        const good = { ticket: "ORDERS-12", repo: "/work/orders-api" };
        const bad: unknown[] = [
            [],
            "text",
            null,
            {},
            { ...good, extra: 1 },
            { ...good, allowDirty: true },
            { ...good, profile: "/x" },
            { ...good, agent: "claude-code" },
            { ...good, via: "cli" },
            { ...good, ticket: "not a key!" },
            { ...good, ticket: 12 },
            { ...good, ticket: "../x" },
            { ticket: "ORDERS-12" },
            { ...good, repo: "relative/dir" },
            { ...good, repo: "" },
            { ...good, repo: "/a\nb" },
            { ...good, repo: "/a\u0000b" },
            { ...good, repo: 5 },
            { ...good, repo: `/${"a".repeat(5000)}` },
            { ...good, prompt: "" },
            { ...good, prompt: "   " },
            { ...good, prompt: 5 },
            { ...good, prompt: "a\u0000b" },
            { ...good, prompt: "x".repeat(40 * 1024) },
        ];
        for (const body of bad) {
            const reply = await post(port, token, "/api/runs/preview", body);
            assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 80));
            assert.match(reply.json().error, /\S/);
        }
        assert.deepEqual(asked.previews, []);
    });

    test("is started by the token alone, which the controller judges", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        const reply = await post(port, token, "/api/runs/start", { token: "t".repeat(32) });
        assert.equal(reply.status, 200, reply.body);
        assert.deepEqual(reply.json(), { run: RUN });
        assert.deepEqual(asked.starts, ["t".repeat(32)]);
        const wrong: unknown[] = [
            {},
            [],
            "t",
            { token: "" },
            { token: 5 },
            { token: "t".repeat(201) },
            { token: "t".repeat(32), ticket: "ORDERS-12" },
            { token: "t".repeat(32), repo: "/x" },
            { token: "t".repeat(32), prompt: "hi" },
            { ticket: "ORDERS-12", repo: "/work/orders-api" },
        ];
        for (const body of wrong) {
            assert.equal(
                (await post(port, token, "/api/runs/start", body)).status,
                400,
                JSON.stringify(body).slice(0, 80),
            );
        }
        assert.deepEqual(asked.starts, ["t".repeat(32)], "nothing but the one token reached the controller");
    });

    test("answers a refusal in words, with the status the controller chose", async () => {
        for (const status of [404, 409, 410, 503] as const) {
            const { source } = running({ start: () => ({ ok: false, status, message: "It is not allowed." }) });
            const { port, token } = await startedWith({ source });
            const reply = await post(port, token, "/api/runs/start", BODIES["/api/runs/start"]);
            assert.equal(reply.status, status);
            assert.deepEqual(reply.json(), { error: "It is not allowed." });
        }
    });

    test("tells nothing of a controller that fails, and says to look before trying again", async () => {
        const secret = "/home/me/.config/jig/secret-path";
        const boom = () => {
            throw new Error(secret);
        };
        const { source } = running({ start: boom, stop: boom, reply: boom, preview: boom });
        const { port, token } = await startedWith({ source });
        for (const path of PATHS) {
            const reply = await post(port, token, path, BODIES[path]);
            assert.equal(reply.status, 500, path);
            assert.doesNotMatch(reply.body, /secret-path|\/home/, path);
        }
    });
});

describe("stopping and replying", () => {
    test("stop takes a run id and nothing else", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        assert.equal((await post(port, token, "/api/runs/stop", { id: RUN.id })).status, 200);
        assert.deepEqual(asked.stops, [RUN.id]);
        for (const body of [{}, { id: "x" }, { id: 5 }, { id: RUN.id, force: true }, [RUN.id], { id: `${RUN.id}x` }]) {
            assert.equal((await post(port, token, "/api/runs/stop", body)).status, 400, JSON.stringify(body));
        }
        assert.deepEqual(asked.stops, [RUN.id]);
    });

    test("reply takes a run id and a message, which may run over lines and must not be blank", async () => {
        const { asked, source } = running();
        const { port, token } = await startedWith({ source });
        const message = "Use the retry helper.\n\nAnd add a test.";
        const ok = await post(port, token, "/api/runs/reply", { id: RUN.id, message });
        assert.equal(ok.status, 200, ok.body);
        assert.deepEqual(asked.replies, [[RUN.id, message]]);
        const wrong: unknown[] = [
            { id: RUN.id },
            { id: RUN.id, message: "" },
            { id: RUN.id, message: " \n " },
            { id: RUN.id, message: 5 },
            { id: RUN.id, message: "a\u0000b" },
            { id: RUN.id, message: "x".repeat(40 * 1024) },
            { id: RUN.id, message: "hi", allowDirty: true },
            { id: "x", message: "hi" },
            { message: "hi" },
        ];
        for (const body of wrong) {
            assert.equal(
                (await post(port, token, "/api/runs/reply", body)).status,
                400,
                JSON.stringify(body).slice(0, 80),
            );
        }
        assert.equal(asked.replies.length, 1);
    });

    test("answers a refusal of the daemon as the controller words it", async () => {
        const { source } = running({
            stop: () => ({ ok: false, status: 409, message: "That run has already ended." }),
            reply: () => ({ ok: false, status: 503, message: "No Jig daemon runs for this state folder." }),
        });
        const { port, token } = await startedWith({ source });
        const stop = await post(port, token, "/api/runs/stop", BODIES["/api/runs/stop"]);
        assert.equal(stop.status, 409);
        assert.deepEqual(stop.json(), { error: "That run has already ended." });
        const reply = await post(port, token, "/api/runs/reply", BODIES["/api/runs/reply"]);
        assert.equal(reply.status, 503);
        assert.deepEqual(reply.json(), { error: "No Jig daemon runs for this state folder." });
    });
});
