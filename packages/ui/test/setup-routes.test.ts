// The routes that set up or remove a detected agent: the page only (exact Origin and a session), POST only, strict
// small JSON bodies (agent, profile, optional folder and action; or one token), what the controller decides, and that a
// failing controller says nothing of its own.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { UiSetupPreview, UiSetupResult, UiSource } from "../src/index.ts";
import { ask, bearer, idleSource, startedWith } from "./support.ts";

const PREVIEW: UiSetupPreview = {
    agent: "claude-code",
    action: "install",
    profile: "separate",
    profileDir: "/home/me/.claude-jig",
    envVar: "CLAUDE_CONFIG_DIR",
    changes: [
        {
            kind: "write",
            target: "/home/me/.config/jig/jig.json",
            summary: "Remember claude-code profile (~/.claude-jig) in jig.json",
        },
        {
            kind: "merge",
            target: "/home/me/.claude-jig/settings.json",
            summary: "Add 3 sandbox and permission entries",
        },
    ],
    jigConfigFile: "/home/me/.config/jig/jig.json",
    jigConfigChange: {
        kind: "write",
        summary: "Remember claude-code profile (~/.claude-jig) in jig.json",
        key: "agents.claude-code.configDir",
        file: "/home/me/.config/jig/jig.json",
        value: "~/.claude-jig",
        diff: "--- jig.json (now)\n+++ jig.json (after setup)\n@@ -1 +1 @@\n-{}\n+{}\n",
    },
    warnings: [],
    problems: [],
    nextSteps: {
        about: "Sign in once, then start Claude Code by hand:",
        signInCommand: "CLAUDE_CONFIG_DIR=~/.claude-jig claude",
        signInThen: "Then run /login inside Claude Code.",
        launchCommand: "CLAUDE_CONFIG_DIR=~/.claude-jig claude",
    },
    token: "t".repeat(32),
};
const APPLIED: UiSetupResult = {
    ok: true,
    agent: "claude-code",
    action: "install",
    profile: "separate",
    profileDir: "/home/me/.claude-jig",
    message: "Setup applied for claude-code in ~/.claude-jig.",
    history: "/home/me/.local/state/jig/settings-history/2026-03-04T05-06-07Z-jig.json",
    nextSteps: PREVIEW.nextSteps,
};

interface Asked {
    previews: unknown[];
    applies: unknown[];
}

function withSetup(patch: { preview?: (request: unknown) => unknown; apply?: (token: unknown) => unknown } = {}) {
    const asked: Asked = { previews: [], applies: [] };
    const source = {
        ...idleSource,
        agentSetup: {
            preview: (request: unknown) => {
                asked.previews.push(request);
                return PREVIEW;
            },
            apply: (token: unknown) => {
                asked.applies.push(token);
                return APPLIED;
            },
            ...patch,
        },
    } as UiSource;
    return { asked, source };
}

const PATHS = ["/api/agents/preview", "/api/agents/apply"] as const;
const GOOD: Record<string, unknown> = {
    "/api/agents/preview": { agent: "claude-code", profile: "separate" },
    "/api/agents/apply": { token: "t".repeat(32) },
};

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

describe("who may set an agent up", () => {
    test("is the page only: the exact Origin and a session, before the controller or the body", async () => {
        const { asked, source } = withSetup();
        const { port, token } = await startedWith({ source });
        for (const path of PATHS) {
            const wrong: Record<string, string>[] = [
                { "content-type": "application/json" },
                { origin: "http://localhost:1", "content-type": "application/json" },
                { origin: "null", "content-type": "application/json" },
                { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
            ];
            for (const headers of wrong) {
                assert.equal(
                    (await post(port, token, path, GOOD[path], headers)).status,
                    403,
                    `${path} ${JSON.stringify(headers)}`,
                );
            }
            const own = { origin: `http://localhost:${port}`, "content-type": "application/json" };
            for (const given of [undefined, "A".repeat(43)]) {
                assert.equal((await post(port, given, path, GOOD[path], own)).status, 401, `${path} ${String(given)}`);
            }
            assert.equal(
                (await post(port, token, path, GOOD[path], { ...own, host: "evil.example" })).status,
                403,
                path,
            );
        }
        assert.deepEqual(asked, { previews: [], applies: [] });
    });

    test("is a source with agents: without it the routes are 404 and the page is told", async () => {
        const { port, token } = await startedWith();
        for (const path of PATHS) {
            assert.equal((await post(port, undefined, path, GOOD[path])).status, 401, path);
            const reply = await post(port, token, path, GOOD[path]);
            assert.equal(reply.status, 404, path);
            assert.deepEqual(reply.json(), { error: "Not found" });
        }
        const meta = await ask(port, { path: "/api/meta", headers: bearer(token) });
        assert.deepEqual(Object.keys(meta.json()).sort(), ["agentSetup", "connections", "runs", "version"]);
        assert.equal(meta.json().agentSetup, false);
    });

    test("is told to the page when the source has setup", async () => {
        const { port, token } = await startedWith({ source: withSetup().source });
        const meta = await ask(port, { path: "/api/meta", headers: bearer(token) });
        assert.equal(meta.json().agentSetup, true);
        assert.deepEqual(Object.keys(meta.json()).sort(), ["agentSetup", "connections", "runs", "version"]);
    });

    test("is POST only: every other method is 405 with Allow: POST", async () => {
        const { port, token } = await startedWith({ source: withSetup().source });
        for (const path of PATHS) {
            for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]) {
                const reply = await ask(port, { method, path, headers: bearer(token) });
                assert.equal(reply.status, 405, `${method} ${path}`);
                assert.equal(reply.headers.allow, "POST");
            }
        }
    });
});

describe("what the page may send", () => {
    test("is a small JSON body: at most 16 KiB for preview and 1 KiB for apply, and it must parse", async () => {
        const { asked, source } = withSetup();
        const { port, token } = await startedWith({ source });
        for (const path of PATHS) {
            const own = { origin: `http://localhost:${port}`, "content-type": "text/plain" };
            assert.equal((await post(port, token, path, GOOD[path], own)).status, 415, path);
            assert.equal(
                (await post(port, token, path, GOOD[path], { origin: `http://localhost:${port}` })).status,
                415,
            );
            assert.equal((await post(port, token, path, "{not json")).status, 400, path);
        }
        assert.equal(
            (
                await post(port, token, "/api/agents/preview", {
                    agent: "claude-code",
                    profile: "separate",
                    dir: `/tmp/${"x".repeat(17_000)}`,
                })
            ).status,
            413,
        );
        assert.equal(
            (
                await post(
                    port,
                    token,
                    "/api/agents/apply",
                    { token: "t".repeat(1100) },
                    {
                        origin: `http://localhost:${port}`,
                        "content-type": "application/json",
                    },
                )
            ).status,
            413,
        );
        assert.deepEqual(asked, { previews: [], applies: [] });
    });

    test("is one agent name, one profile choice, an optional folder for a separate profile and optional action", async () => {
        const { asked, source } = withSetup();
        const { port, token } = await startedWith({ source });
        const bad: unknown[] = [
            {},
            [],
            null,
            "text",
            { profile: "separate" },
            { agent: "claude-code" },
            { agent: "claude-code", profile: "separate", path: "/tmp/x" },
            { agent: "Claude", profile: "separate" },
            { agent: "", profile: "separate" },
            { agent: 5, profile: "separate" },
            { agent: "a".repeat(33), profile: "separate" },
            { agent: "../claude", profile: "separate" },
            { agent: "claude_code", profile: "separate" },
            { agent: "claude-code", profile: "default" },
            { agent: "claude-code", profile: "SEPARATE" },
            { agent: "claude-code", profile: 5 },
            { agent: "claude-code", profile: "usual", dir: "/tmp/x" },
            { agent: "claude-code", profile: "separate", dir: 5 },
            { agent: "claude-code", profile: "separate", dir: "/tmp/\u0000x" },
            { agent: "claude-code", profile: "separate", action: "delete" },
        ];
        for (const body of bad) {
            const reply = await post(port, token, "/api/agents/preview", body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.match(reply.json().error, /\S/);
        }
        assert.deepEqual(asked.previews, []);
        for (const request of [
            { agent: "claude-code", profile: "separate" },
            { agent: "pi", profile: "usual" },
            { agent: "opencode", profile: "separate", dir: "~/oc-jig" },
            { agent: "pi", profile: "usual", action: "remove" },
        ]) {
            const reply = await post(port, token, "/api/agents/preview", request);
            assert.equal(reply.status, 200, JSON.stringify(request));
        }
        assert.deepEqual(asked.previews, [
            { agent: "claude-code", profile: "separate" },
            { agent: "pi", profile: "usual" },
            { agent: "opencode", profile: "separate", dir: "~/oc-jig" },
            { agent: "pi", profile: "usual", action: "remove" },
        ]);
    });

    test("is one non-empty token of at most 200 characters for apply, and no other field", async () => {
        const { asked, source } = withSetup();
        const { port, token } = await startedWith({ source });
        const bad: unknown[] = [
            {},
            [],
            null,
            "text",
            { token: "" },
            { token: 5 },
            { token: null },
            { token: "t".repeat(201) },
            { token: "t".repeat(32), agent: "claude-code" },
            { token: "t".repeat(32), profile: "separate" },
        ];
        for (const body of bad) {
            const reply = await post(port, token, "/api/agents/apply", body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.match(reply.json().error, /\S/);
        }
        assert.deepEqual(asked.applies, []);
    });
});

describe("previewing and applying setup", () => {
    test("a preview passes the checked request on and answers what the controller found", async () => {
        const { asked, source } = withSetup();
        const { port, token } = await startedWith({ source });
        const reply = await post(port, token, "/api/agents/preview", { agent: "claude-code", profile: "separate" });
        assert.equal(reply.status, 200, reply.body);
        assert.deepEqual(reply.json(), PREVIEW);
        assert.equal(reply.headers["access-control-allow-origin"], undefined);
        assert.deepEqual(asked.previews, [{ agent: "claude-code", profile: "separate" }]);
        assert.deepEqual(asked.applies, []);
    });

    test("an apply passes only the token and answers the applied setup without the internal ok", async () => {
        const { asked, source } = withSetup();
        const { port, token } = await startedWith({ source });
        const reply = await post(port, token, "/api/agents/apply", { token: "t".repeat(32) });
        assert.equal(reply.status, 200, reply.body);
        const { ok: _ok, ...applied } = APPLIED;
        assert.deepEqual(reply.json(), applied);
        assert.deepEqual(asked.applies, ["t".repeat(32)]);
        assert.deepEqual(asked.previews, []);
    });

    test("a controller refusal is its status and words, as { error }", async () => {
        for (const status of [400, 403, 404, 409, 410, 500] as const) {
            const { source } = withSetup({ apply: () => ({ ok: false, status, message: `no ${status}` }) });
            const { port, token } = await startedWith({ source });
            const reply = await post(port, token, "/api/agents/apply", { token: "t".repeat(32) });
            assert.equal(reply.status, status);
            assert.deepEqual(reply.json(), { error: `no ${status}` });
        }
    });

    test("a controller that throws is a generic 500 that says nothing from below", async () => {
        const secret = "/home/me/.config/jig/secret-path";
        const boom = () => {
            throw new Error(`${secret} exploded`);
        };
        const { source } = withSetup({ preview: boom, apply: boom });
        const { port, token } = await startedWith({ source });
        const cases: Array<[string, unknown, string]> = [
            [
                "/api/agents/preview",
                GOOD["/api/agents/preview"],
                "The setup could not be checked. Nothing was changed.",
            ],
            ["/api/agents/apply", GOOD["/api/agents/apply"], "The setup could not be applied. Nothing was changed."],
        ];
        for (const [path, body, error] of cases) {
            const reply = await post(port, token, path, body);
            assert.equal(reply.status, 500, path);
            assert.deepEqual(reply.json(), { error });
            assert.ok(!reply.body.includes("secret-path"));
        }
    });
});
