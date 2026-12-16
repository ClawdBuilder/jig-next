// The headless Codex launcher: preflight's trusted checks, the fixed exec args, JSONL parsing with redaction, initial
// attestation, and a real run of the fake-codex fixture script.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { LaunchCommand, LaunchSpec, RunEvent } from "@clawdbuilder/jig-protocol";
import {
    attestCodexInit,
    CODEX_LAUNCHER_AGENT,
    createCodexLauncher,
    mergeCodexConfig,
    parseCodexLine,
} from "../src/index.ts";
import { put, read, temporary, WORKING_SANDBOX } from "./support.ts";

const FAKE_CODEX = path.join(import.meta.dirname, "fixtures", "fake-codex.mjs");
const RUN_ID = "0b6f2a8e-6c55-4a43-9d7b-2f1e0e0c9a11";
const REPO = "/repo";

function installFakeCodex(dir: string): string {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const target = path.join(dir, "fake-codex.mjs");
    copyFileSync(FAKE_CODEX, target);
    chmodSync(target, 0o700);
    return realpathSync(target);
}

interface Place {
    root: string;
    home: string;
    repo: string;
    codexHome: string;
    codex: string;
    env: Record<string, string>;
    spec: LaunchSpec;
}

function place(mode?: string): Place {
    const root = temporary("jig-codex-launch-");
    const home = path.join(root, "home");
    const repo = path.join(root, "repo");
    const codexHome = path.join(root, "codex-home");
    for (const dir of [home, repo, codexHome]) mkdirSync(dir, { mode: 0o700 });
    for (const dir of [home, repo, codexHome]) chmodSync(dir, 0o700);
    const entry = { nodePath: "/usr/bin/node", gatewayPath: "/opt/jig/jig-gateway.mjs" };
    put(path.join(codexHome, "config.toml"), mergeCodexConfig(undefined, entry).text);
    if (mode !== undefined) put(path.join(codexHome, "fake-codex.json"), JSON.stringify({ mode }));
    const codex = installFakeCodex(path.join(root, "tools"));
    const env = {
        HOME: home,
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        CODEX_HOME: codexHome,
    };
    const spec: LaunchSpec = {
        runId: RUN_ID,
        repo,
        ticket: { key: "ABC-1" },
        prompt: "go",
        profile: { codexHome },
    };
    return { root, home, repo, codexHome, codex, env, spec };
}

function launcher(p: Place, over: Parameters<typeof createCodexLauncher>[0] = {}) {
    return createCodexLauncher({
        codexCommand: p.codex,
        probeSandbox: async () => WORKING_SANDBOX,
        uid: typeof process.getuid === "function" ? process.getuid() : undefined,
        ...over,
    });
}

describe("preflight and command", () => {
    test("accepts a trusted codex, a private CODEX_HOME, valid config.toml and a working sandbox", async () => {
        const p = place();
        const it = launcher(p);
        assert.equal(it.agent, CODEX_LAUNCHER_AGENT);
        assert.deepEqual(await it.preflight(p.spec, p.env), []);
        const command = it.command(p.spec, p.env);
        assert.equal(command.file, p.codex);
        assert.deepEqual(command.args, ["exec", "--json", "--cd", p.repo]);
        assert.deepEqual(command.env, { CODEX_HOME: realpathSync(p.codexHome) });
        assert.equal(command.sessionId, undefined);
        assert.ok(!command.args.includes(p.spec.prompt));
        assert.equal(it.command(p.spec, p.env).file, "/", "a reattached run only needs its session id");
    });

    test("resume passes the session id and returns it to the daemon", async () => {
        const p = place();
        const it = launcher(p);
        assert.deepEqual(await it.preflight(p.spec, p.env), []);
        const command = it.command({ ...p.spec, resumeSessionId: "thread-1" }, p.env);
        assert.deepEqual(command.args, ["exec", "--json", "--cd", p.repo, "resume", "thread-1"]);
        assert.equal(command.sessionId, "thread-1");
    });

    test("refuses untrusted binaries, bad CODEX_HOME, malformed TOML and a broken sandbox", async () => {
        const p = place();
        assert.match((await launcher(p, { codexCommand: "codex" }).preflight(p.spec, p.env))[0] ?? "", /absolute/);
        assert.match(
            (await launcher(p, { codexCommand: path.join(p.root, "missing") }).preflight(p.spec, p.env))[0] ?? "",
            /was not found/,
        );
        const wide = put(path.join(p.root, "tools", "wide"), "#!/bin/sh\n", 0o666);
        assert.match((await launcher(p, { codexCommand: wide }).preflight(p.spec, p.env))[0] ?? "", /world-writable/);
        const inside = installFakeCodex(p.repo);
        assert.match((await launcher(p, { codexCommand: inside }).preflight(p.spec, p.env))[0] ?? "", /inside/);
        const insideHome = path.join(p.repo, "codex-home");
        mkdirSync(insideHome, { mode: 0o700 });
        chmodSync(insideHome, 0o700);
        assert.match(
            (await launcher(p).preflight({ ...p.spec, profile: { codexHome: insideHome } }, p.env))[0] ?? "",
            /inside/,
        );
        const weak = path.join(p.root, "weak-home");
        mkdirSync(weak);
        chmodSync(weak, 0o777);
        assert.match(
            (await launcher(p).preflight({ ...p.spec, profile: { codexHome: weak } }, p.env))[0] ?? "",
            /other users/,
        );
        put(path.join(p.codexHome, "config.toml"), 'command = "unterminated\n');
        assert.match((await launcher(p).preflight(p.spec, p.env))[0] ?? "", /not valid TOML/);
        put(
            path.join(p.codexHome, "config.toml"),
            mergeCodexConfig(undefined, { nodePath: "/usr/bin/node", gatewayPath: "/opt/jig/g.mjs" }).text,
        );
        const broken = launcher(p, {
            probeSandbox: async () => ({ ok: false, backend: "bwrap", reason: "bwrap missing", fix: "install bwrap" }),
        });
        const problems = await broken.preflight(p.spec, p.env);
        assert.ok(problems.some((one) => /OS sandbox is not available/.test(one) && /install bwrap/.test(one)));
    });
});

describe("lines and attestation", () => {
    test("parses thread.started, turn.completed with usage and redaction, failures, errors, other and invalid", () => {
        const init = parseCodexLine(
            JSON.stringify({ type: "thread.started", thread_id: "s-1", cwd: "/repo", model: "gpt-5-codex" }),
        );
        assert.equal(init?.kind, "init");
        assert.equal(init?.sessionId, "s-1");
        assert.deepEqual(init?.detail, { cwd: "/repo", model: "gpt-5-codex" });

        const token = `ghp_${"a".repeat(36)}`;
        const result = parseCodexLine(
            JSON.stringify({
                type: "turn.completed",
                thread_id: "s-1",
                summary: `Done with ${token}`,
                usage: { input_tokens: 1200, output_tokens: 340, cached_input_tokens: 5000 },
            }),
        );
        assert.equal(result?.kind, "result");
        assert.equal(result?.ok, true);
        assert.deepEqual(result?.usage, {
            inputTokens: 1200,
            outputTokens: 340,
            cacheReadTokens: 5000,
            cacheWriteTokens: 0,
            costUsd: 0,
            turns: 1,
        });
        assert.ok(result?.summary?.includes("[redacted]"));
        assert.ok(!result?.summary?.includes(token));

        const failed = parseCodexLine(
            JSON.stringify({
                type: "turn.failed",
                error: { message: `failed with ${token}`, code: "turn_limit" },
            }),
        );
        assert.equal(failed?.ok, false);
        assert.equal(failed?.failure, "turn_limit");
        assert.ok(failed?.errors?.[0]?.includes("[redacted]"));
        assert.ok(!failed?.errors?.[0]?.includes(token));

        const error = parseCodexLine(JSON.stringify({ type: "error", message: "the model refused" }));
        assert.equal(error?.kind, "result");
        assert.equal(error?.ok, false);
        assert.deepEqual(error?.errors, ["the model refused"]);
        assert.deepEqual(parseCodexLine(JSON.stringify({ type: "item.completed" })), { kind: "other" });
        assert.deepEqual(parseCodexLine("42"), { kind: "other" });
        assert.equal(parseCodexLine("not json"), undefined);
        assert.equal(parseCodexLine(""), undefined);
    });

    test("attests the session (and match on resume) and cwd when present", () => {
        const p = place();
        const command: LaunchCommand = { file: p.codex, args: [], env: {}, sessionId: undefined };
        const fresh: RunEvent = { kind: "init", sessionId: "s-1", detail: { cwd: REPO } };
        assert.equal(attestCodexInit(fresh, { ...p.spec, repo: REPO }, command), undefined);
        assert.equal(attestCodexInit({ kind: "init", detail: {} }, { ...p.spec, repo: REPO }, command), "session");
        assert.equal(
            attestCodexInit({ kind: "init", sessionId: "s-1", detail: {} }, { ...p.spec, repo: REPO }, command),
            undefined,
        );
        assert.equal(
            attestCodexInit(
                { kind: "init", sessionId: "s-2", detail: {} },
                { ...p.spec, repo: REPO, resumeSessionId: "s-1" },
                command,
            ),
            "session",
        );
        assert.equal(
            attestCodexInit(
                { kind: "init", sessionId: "s-1", detail: {} },
                { ...p.spec, repo: REPO, resumeSessionId: "s-1" },
                { ...command, sessionId: "s-1" },
            ),
            undefined,
        );
        assert.equal(
            attestCodexInit(
                { kind: "init", sessionId: "s-1", detail: { cwd: "/other" } },
                { ...p.spec, repo: REPO },
                command,
            ),
            "cwd",
        );
    });
});

describe("the fake Codex script", () => {
    test("runs complete and fail modes through the launcher's command and parses the output", async () => {
        const p = place("complete");
        const it = launcher(p);
        assert.deepEqual(await it.preflight(p.spec, p.env), []);
        const command = it.command(p.spec, p.env);
        const done = spawnSync(command.file, command.args, {
            cwd: p.repo,
            env: { ...p.env, ...command.env },
            input: "Work on ticket ABC-1.",
            encoding: "utf8",
            timeout: 3000,
        });
        assert.equal(done.status, 0, done.stderr);
        const events = done.stdout
            .split("\n")
            .map(parseCodexLine)
            .filter((one): one is RunEvent => one !== undefined && one.kind !== "other");
        assert.deepEqual(
            events.map((one) => one.kind),
            ["init", "result"],
        );
        assert.equal(events[0]?.sessionId, "thread-0b6f2a8e");
        assert.equal(attestCodexInit(events[0]!, { ...p.spec, repo: realpathSync(p.repo) }, command), undefined);
        assert.equal(events[1]?.ok, true);
        assert.equal(events[1]?.usage?.inputTokens, 1200);
        assert.equal(read(path.join(p.codexHome, "config.toml")).includes("[mcp_servers.jig]"), true);

        put(path.join(p.codexHome, "fake-codex.json"), JSON.stringify({ mode: "fail" }));
        const failed = spawnSync(command.file, command.args, {
            cwd: p.repo,
            env: { ...p.env, ...command.env },
            input: "Work on ticket ABC-1.",
            encoding: "utf8",
            timeout: 3000,
        });
        assert.notEqual(failed.status, 0);
        const failEvents = failed.stdout
            .split("\n")
            .map(parseCodexLine)
            .filter((one): one is RunEvent => one !== undefined && one.kind === "result");
        assert.equal(failEvents[0]?.ok, false);
        assert.equal(failEvents[0]?.failure, "turn_limit");
    });
});
