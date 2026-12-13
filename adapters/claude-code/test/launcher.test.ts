// The launcher for Claude Code: its fixed launch, its reading of Claude Code's lines, its check of the first one, and
// the preflight the daemon runs before every start. The fake `claude` stands in for the real one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import type { LaunchSpec, RunEvent } from "@clawdbuilder/jig-protocol";
import {
    attestClaudeInit,
    createClaudeCodeLauncher,
    LAUNCH_PIN,
    launchArgs,
    managedProblems,
    parseClaudeLaunchSection,
    parseClaudeLine,
} from "../src/index.ts";
import type { ProgramRunner } from "../src/index.ts";
import { runProgram } from "../src/install.ts";
import { FAKE_CLAUDE, fakeMode, installFakeClaude, installNodeShim, jigProfile } from "./launcher-support.ts";

const roots: string[] = [];
after(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const RUN_ID = "0b6f2a8e-6c55-4a43-9d7b-2f1e0e0c9a11";

interface Place {
    root: string;
    home: string;
    repo: string;
    configDir: string;
    stateDir: string;
    profile: string;
    claude: string;
    env: Record<string, string>;
    spec: LaunchSpec;
}

function place(change?: (settings: Record<string, any>) => void): Place {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-launch-")));
    roots.push(root);
    const home = path.join(root, "home");
    const repo = path.join(root, "repo");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    for (const dir of [home, repo, configDir, stateDir]) mkdirSync(dir, { recursive: true });
    const profile = jigProfile({
        profile: path.join(root, "profile"),
        home,
        configDir,
        stateDir,
        ...(change ? { change } : {}),
    });
    const env = {
        HOME: home,
        PATH: [installNodeShim(root), "/usr/bin", "/bin"].join(":"),
        JIG_CONFIG_DIR: configDir,
        JIG_STATE_DIR: stateDir,
    };
    const spec: LaunchSpec = {
        runId: RUN_ID,
        repo,
        ticket: { key: "ABC-1" },
        prompt: "go",
        profile: { claudeConfigDir: profile },
    };
    const claude = installFakeClaude(root);
    return { root, home, repo, configDir, stateDir, profile, claude, env, spec };
}

function launcher(p: Place, over: { command?: string; managedDir?: string | null; run?: ProgramRunner } = {}) {
    return createClaudeCodeLauncher({
        configDir: p.configDir,
        stateDir: p.stateDir,
        home: p.home,
        managedDir: over.managedDir === undefined ? null : over.managedDir,
        ...(over.run === undefined ? {} : { runProgram: over.run }),
        readSettings: () => ({ settings: { command: over.command ?? p.claude, env: {} }, problems: [] }),
    });
}

/** Runs the fake as the daemon would, and gives what the launcher reads of its lines. */
function launch(p: Place, mode: string, resumeSessionId?: string): { code: number | null; events: RunEvent[] } {
    fakeMode(p.profile, mode);
    const spec = { ...p.spec, ...(resumeSessionId === undefined ? {} : { resumeSessionId }) };
    const done = spawnSync(FAKE_CLAUDE, launchArgs(spec), {
        cwd: p.repo,
        env: { ...p.env, CLAUDE_CONFIG_DIR: p.profile },
        input: "Work on ticket ABC-1.",
        encoding: "utf8",
        timeout: 2000,
    });
    const events = done.stdout
        .split("\n")
        .map(parseClaudeLine)
        .filter((one): one is RunEvent => one !== undefined && one.kind !== "other");
    return { code: done.status, events };
}

const command = (sessionId = RUN_ID) => ({ file: FAKE_CLAUDE, args: [], env: {}, sessionId });

describe("the launch", () => {
    test("is fixed: headless, user settings only, the pin, the gateway allowed, and the run's own session id", () => {
        const args = launchArgs({ runId: RUN_ID });
        assert.deepEqual(args, [
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-mode",
            "acceptEdits",
            "--permission-prompts",
            "none",
            "--setting-sources",
            "user",
            "--settings",
            JSON.stringify(LAUNCH_PIN),
            "--allowedTools",
            "mcp__plugin_jig_gateway__*",
            "--no-chrome",
            "--session-id",
            RUN_ID,
        ]);
        assert.deepEqual(JSON.parse(args[11] as string), {
            disableAllHooks: false,
            enabledPlugins: { "jig@clawdbuilder": true },
            sandbox: { enabled: true, allowUnsandboxedCommands: false },
        });
        for (const never of ["--bare", "--dangerously-skip-permissions", "--mcp-config", "--plugin-dir", "--add-dir"]) {
            assert.ok(!args.includes(never), never);
        }
    });

    test("a resume continues the agent's session instead of naming a new one", () => {
        const args = launchArgs({ runId: RUN_ID, resumeSessionId: "11111111-1111-4111-8111-111111111111" });
        assert.deepEqual(args.slice(-2), ["--resume", "11111111-1111-4111-8111-111111111111"]);
        assert.ok(!args.includes("--session-id"));
    });

    test("the command adds only the profile and jig.json's literal variables, and is prepared by preflight alone", async () => {
        const p = place();
        const it = createClaudeCodeLauncher({
            configDir: p.configDir,
            stateDir: p.stateDir,
            home: p.home,
            managedDir: null,
            readSettings: () => ({
                settings: { command: p.claude, env: { AWS_REGION: "eu-west-1" } },
                problems: [],
            }),
        });
        // A daemon watching a run again only needs its session id; nothing is prepared to start.
        assert.equal(it.command(p.spec, {}).file, "/");
        assert.deepEqual(await it.preflight(p.spec, p.env), []);
        const made = it.command(p.spec, p.env);
        assert.equal(made.file, p.claude);
        assert.deepEqual(made.env, { AWS_REGION: "eu-west-1", CLAUDE_CONFIG_DIR: p.profile });
        assert.equal(made.sessionId, RUN_ID);
        assert.ok(!made.args.includes(p.spec.prompt));
    });
});

describe("Claude Code's lines", () => {
    test("init: what attestation reads; result: numbers for the record, redacted text for the summary", () => {
        const p = place();
        const { code, events } = launch(p, "complete");
        assert.equal(code, 0);
        const [init, result] = events;
        assert.equal(init?.kind, "init");
        assert.equal(init?.sessionId, RUN_ID);
        assert.equal(init?.detail?.model, "claude-fable-5-2");
        assert.equal(attestClaudeInit(init as RunEvent, p.spec, command()), undefined);
        assert.deepEqual(result, {
            kind: "result",
            sessionId: RUN_ID,
            ok: true,
            usage: {
                inputTokens: 1200,
                outputTokens: 340,
                cacheReadTokens: 5000,
                cacheWriteTokens: 800,
                costUsd: 0.0123,
                turns: 3,
            },
            denials: 0,
            summary: "Done: the ticket's change is committed.",
        });
        const token = `ghp_${"a".repeat(36)}`;
        const secret = parseClaudeLine(
            JSON.stringify({ type: "result", subtype: "success", result: `pushed with ${token}` }),
        );
        assert.equal(secret?.summary, "pushed with [redacted]");
    });

    test("a resume of an unknown session fails with Claude Code's own reason", () => {
        const p = place();
        const { code, events } = launch(p, "resume-not-found", "22222222-2222-4222-8222-222222222222");
        assert.equal(code, 1);
        assert.equal(events.length, 1);
        assert.equal(events[0]?.ok, false);
        assert.equal(events[0]?.failure, "resume_target_not_found");
    });

    test("a failed run says why in a code; other and broken lines are passed over", () => {
        const p = place();
        const { events } = launch(p, "fail");
        assert.equal(events[1]?.ok, false);
        assert.equal(events[1]?.failure, "error_max_turns");
        assert.deepEqual(parseClaudeLine('{"type":"assistant"}'), { kind: "other" });
        assert.equal(parseClaudeLine("not json"), undefined);
        assert.equal(parseClaudeLine("[1,2]"), undefined);
    });

    test("the fake refuses what the real one refuses: stream-json without --verbose, and no prompt", () => {
        const p = place();
        const args = launchArgs({ runId: RUN_ID }).filter((one) => one !== "--verbose");
        const noVerbose = spawnSync(FAKE_CLAUDE, args, { input: "go", encoding: "utf8", env: p.env });
        assert.equal(noVerbose.status, 1);
        assert.match(noVerbose.stderr, /requires --verbose/);
        const noPrompt = spawnSync(FAKE_CLAUDE, launchArgs({ runId: RUN_ID }), {
            input: "",
            encoding: "utf8",
            env: p.env,
        });
        assert.equal(noPrompt.status, 1);
        assert.match(noPrompt.stderr, /Input must be provided/);
    });
});

describe("attestation", () => {
    const p = place();
    const init = launch(p, "complete").events[0] as RunEvent;
    const changed = (over: Record<string, unknown>, sessionId?: string): RunEvent => ({
        ...init,
        ...(sessionId === undefined ? {} : { sessionId }),
        detail: { ...init.detail, ...over },
    });

    test("names the first thing that shows the run is not governed", () => {
        const cases: [RunEvent, string][] = [
            [changed({}, "33333333-3333-4333-8333-333333333333"), "session"],
            [changed({ cwd: "/elsewhere" }), "cwd"],
            [changed({ permissionMode: "bypassPermissions" }), "permission-mode"],
            [changed({ sandboxEnabled: false }), "sandbox"],
            [changed({ plugins: [{ name: "jig", source: "jig@elsewhere" }] }), "plugin"],
            [changed({ mcpServers: [] }), "gateway"],
            [changed({ version: "2.1.100" }), "version"],
            [changed({ version: undefined }), "version"],
        ];
        for (const [event, code] of cases) assert.equal(attestClaudeInit(event, p.spec, command()), code, code);
    });

    test("an ungoverned plugin list and a checkout's own MCP server are caught from the fake's real lines", () => {
        assert.equal(
            attestClaudeInit(launch(p, "ungoverned-plugin").events[0] as RunEvent, p.spec, command()),
            "plugin",
        );
        assert.equal(
            attestClaudeInit(launch(p, "project-mcp").events[0] as RunEvent, p.spec, command()),
            "project-mcp",
        );
    });
});

describe("preflight", () => {
    test("a profile with Jig set up passes", async () => {
        const p = place();
        assert.deepEqual(await launcher(p).preflight(p.spec, p.env), []);
    });

    const refused = async (p: Place, over: Parameters<typeof launcher>[1], pattern: RegExp) => {
        const problems = await launcher(p, over).preflight(p.spec, p.env);
        assert.ok(
            problems.some((one) => pattern.test(one)),
            problems.join("\n"),
        );
    };

    test("the plugin not enabled, a way out of the sandbox, missing deny rules, another jig.json folder", async () => {
        await refused(
            place((s) => delete s.enabledPlugins),
            {},
            /^Jig plugin: .*not installed/,
        );
        await refused(
            place((s) => (s.enabledPlugins = { "jig@clawdbuilder": false })),
            {},
            /^Jig plugin: .*disabled/,
        );
        await refused(
            place((s) => (s.sandbox.allowUnsandboxedCommands = true)),
            {},
            /^Sandbox: /,
        );
        await refused(
            place((s) => (s.permissions.deny = [])),
            {},
            /^Deny rules: \d+ protection entries are missing/,
        );
        await refused(
            place(
                (s) => (s.pluginConfigs = { "jig@clawdbuilder": { options: { jig_config_dir: "/somewhere/else" } } }),
            ),
            {},
            /^Jig plugin: the plugin reads jig.json in \/somewhere\/else/,
        );
        await refused(
            place((s) => (s.disableAllHooks = true)),
            {},
            /^Hooks: /,
        );
    });

    test("a settings.json that is not a JSON object", async () => {
        const p = place();
        writeFileSync(path.join(p.profile, "settings.json"), "{ not json");
        await refused(p, {}, /settings.json is not a JSON object/);
        writeFileSync(path.join(p.profile, "settings.json"), "[]");
        await refused(p, {}, /settings.json is not a JSON object/);
    });

    test("managed settings that turn hooks off, or allow only managed ones", async () => {
        const p = place();
        const managed = path.join(p.root, "managed");
        mkdirSync(path.join(managed, "managed-settings.d"), { recursive: true });
        writeFileSync(path.join(managed, "managed-settings.json"), JSON.stringify({ allowManagedHooksOnly: true }));
        writeFileSync(
            path.join(managed, "managed-settings.d", "10-org.json"),
            JSON.stringify({ disableAllHooks: true }),
        );
        const problems = managedProblems(managed);
        assert.equal(problems.length, 2);
        await refused(p, { managedDir: managed }, /allow only managed hooks/);
        await refused(p, { managedDir: managed }, /turn every hook off/);
        writeFileSync(path.join(managed, "managed-settings.json"), "{");
        assert.match(managedProblems(managed)[0] ?? "", /cannot be read/);
        assert.deepEqual(managedProblems(path.join(p.root, "none")), []);
    });

    test("claude: missing, writable by others, inside the checkout; node too old", async () => {
        const p = place();
        await refused(p, { command: path.join(p.root, "no-such-claude") }, /claude at .* cannot be used/);
        const groupWritable = path.join(p.root, "claude-group-writable");
        copyFileSync(FAKE_CLAUDE, groupWritable);
        chmodSync(groupWritable, 0o775);
        assert.deepEqual(await launcher(p, { command: groupWritable }).preflight(p.spec, p.env), []);
        const writable = path.join(p.root, "claude-writable");
        copyFileSync(FAKE_CLAUDE, writable);
        chmodSync(writable, 0o777);
        await refused(p, { command: writable }, /can be changed by other users/);
        const inside = path.join(p.repo, "claude");
        copyFileSync(FAKE_CLAUDE, inside);
        chmodSync(inside, 0o755);
        await refused(p, { command: inside }, /inside the checkout/);
        const oldNode: ProgramRunner = (file, args, env) =>
            path.basename(file) === "node" ? Promise.resolve("v20.11.0\n") : runProgram(file, args, env);
        await refused(p, { run: oldNode }, /node 20.11.0 is older than 22.19.0/);
    });

    test("the profile: named, a folder of this user's, outside the checkout", async () => {
        const p = place();
        const it = launcher(p);
        assert.match((await it.preflight({ ...p.spec, profile: {} }, p.env))[0] ?? "", /names no Claude Code profile/);
        const missing = { ...p.spec, profile: { claudeConfigDir: path.join(p.root, "none") } };
        assert.match((await it.preflight(missing, p.env))[0] ?? "", /is not a folder/);
        chmodSync(p.profile, 0o777);
        assert.ok((await it.preflight(p.spec, p.env)).some((one) => /can be changed by other users/.test(one)));
    });
});

describe("the agents.claude-code section of jig.json", () => {
    test("takes a profile, an absolute command and allowed variables as plain values", () => {
        const { settings, problems } = parseClaudeLaunchSection(
            { configDir: "~/.claude-jig", command: "/usr/local/bin/claude", env: { AWS_REGION: "eu-west-1" } },
            "/home/a",
        );
        assert.deepEqual(problems, []);
        assert.deepEqual(settings, {
            configDir: "/home/a/.claude-jig",
            command: "/usr/local/bin/claude",
            env: { AWS_REGION: "eu-west-1" },
        });
    });

    test("refuses other keys, a relative command and any variable not on the list, naming no value", () => {
        const { settings, problems } = parseClaudeLaunchSection(
            {
                command: "claude",
                env: { ANTHROPIC_API_KEY: "sk-secret", NODE_OPTIONS: "--require x", AWS_PROFILE: "a\nb" },
                extra: 1,
            },
            "/home/a",
        );
        assert.deepEqual(settings.env, {});
        assert.equal(problems.length, 5);
        assert.ok(problems.every((one) => !one.includes("sk-secret")));
        assert.ok(problems.some((one) => one.startsWith("agents.claude-code.env.ANTHROPIC_API_KEY: not allowed")));
        assert.ok(problems.some((one) => one.startsWith("agents.claude-code.command:")));
    });
});
