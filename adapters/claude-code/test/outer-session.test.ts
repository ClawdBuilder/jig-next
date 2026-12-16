// The Claude Code outer session builder: trusted binary/profile checks, read-only plugin overlay with the gateway MCP
// identity and all hook events, pinned CLI settings, profile-derived sandbox lists, llmAuth credential trade-offs,
// managed settings refusal and cleanup.
import assert from "node:assert/strict";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { buildClaudeOuterArgs, CLAUDE_OUTER_SETTINGS_PIN, prepareClaudeOuterSession } from "../src/outer.ts";
import type { ClaudeOuterSessionOptions, PreparedClaudeOuterSession } from "../src/outer.ts";
import { ADAPTER_VERSION } from "../src/setup.ts";

const temps: string[] = [];
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
    const base = existsSync("/tmp") ? "/tmp" : tmpdir();
    const dir = realpathSync(mkdtempSync(path.join(base, prefix)));
    temps.push(dir);
    return dir;
}

function put(file: string, text: string, mode = 0o644): string {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, { mode });
    chmodSync(file, mode);
    return file;
}

interface Place {
    root: string;
    home: string;
    sessionRoot: string;
    profile: string;
    configDir: string;
    stateDir: string;
    claude: string;
    node: string;
    hookOuter: string;
    mcpBridge: string;
    skillsDir: string;
    env: NodeJS.ProcessEnv;
}

function place(): Place {
    const root = tempDir("jig-outer-session-");
    const home = path.join(root, "home");
    const sessionRoot = path.join(root, "work", "orders-api");
    const profile = path.join(root, "profile");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const tools = path.join(root, "tools");
    const skillsDir = path.join(root, "skills");
    for (const dir of [home, sessionRoot, profile, configDir, stateDir, tools]) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        chmodSync(dir, 0o700);
    }
    const claude = put(path.join(tools, "claude"), "#!/bin/sh\nexit 0\n", 0o700);
    const node = put(
        path.join(tools, "node"),
        `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`,
        0o700,
    );
    const hookOuter = put(path.join(tools, "jig-hook-outer.mjs"), "// outer hook client\n");
    const mcpBridge = put(path.join(tools, "jig-mcp-bridge.mjs"), "// mcp bridge\n");
    put(path.join(skillsDir, "jig", "SKILL.md"), "---\nname: jig\ndescription: test skill\n---\n");
    const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        JIG_STATE_DIR: stateDir,
        CLAUDE_CONFIG_DIR: profile,
    };
    return {
        root,
        home,
        sessionRoot,
        profile,
        configDir,
        stateDir,
        claude,
        node,
        hookOuter,
        mcpBridge,
        skillsDir,
        env,
    };
}

function prepare(p: Place, overrides: Partial<ClaudeOuterSessionOptions> = {}): PreparedClaudeOuterSession {
    return prepareClaudeOuterSession({
        sessionRoot: p.sessionRoot,
        env: p.env,
        home: p.home,
        stateDir: p.stateDir,
        configDir: p.configDir,
        claudeConfigDir: p.profile,
        claudeCommand: p.claude,
        nodePath: p.node,
        hookOuterPath: p.hookOuter,
        mcpBridgePath: p.mcpBridge,
        skillsDir: p.skillsDir,
        tempRoot: "/tmp",
        managedDir: null,
        ...overrides,
    });
}

function flagValue(args: readonly string[], flag: string): string | undefined {
    const index = args.indexOf(flag);
    return index < 0 ? undefined : args[index + 1];
}

describe("prepareClaudeOuterSession", () => {
    test("writes a read-only overlay keeping jig's plugin identity, gateway bridge and all seven hook events", () => {
        const p = place();
        const prepared = prepare(p);
        try {
            assert.equal(prepared.claudeCommand, realpathSync(p.claude));
            assert.equal(prepared.profileDir, realpathSync(p.profile));
            assert.equal(prepared.nodePath, realpathSync(p.node));
            const pluginFile = path.join(prepared.outerPluginDir, ".claude-plugin", "plugin.json");
            const plugin = JSON.parse(readFileSync(pluginFile, "utf8")) as Record<string, any>;
            assert.equal(plugin.name, "jig");
            assert.equal(plugin.version, ADAPTER_VERSION);
            assert.equal(plugin.hooks, "./hooks/hooks.json");
            assert.equal(plugin.skills, "./skills");
            assert.deepEqual(plugin.mcpServers, {
                gateway: {
                    command: realpathSync(p.node),
                    args: [realpathSync(p.mcpBridge), "--socket", "/tmp/.jig-mcp.sock"],
                },
            });
            assert.equal(
                readFileSync(path.join(prepared.outerPluginDir, "skills", "jig", "SKILL.md"), "utf8"),
                "---\nname: jig\ndescription: test skill\n---\n",
            );

            const hooks = JSON.parse(
                readFileSync(path.join(prepared.outerPluginDir, "hooks", "hooks.json"), "utf8"),
            ) as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>> };
            assert.deepEqual(Object.keys(hooks.hooks), [
                "SessionStart",
                "PreToolUse",
                "PostToolUse",
                "PostToolUseFailure",
                "Stop",
                "SubagentStop",
                "SessionEnd",
            ]);
            for (const [event, groups] of Object.entries(hooks.hooks)) {
                assert.equal(groups.length, 1, event);
                const handler = groups[0]?.hooks[0];
                assert.equal(handler?.type, "command", event);
                assert.equal(handler?.command, realpathSync(p.node), event);
                assert.deepEqual(handler?.args, [realpathSync(p.hookOuter)], event);
                assert.equal(handler?.onFailure, event === "PreToolUse" ? "block" : undefined, event);
                assert.equal(
                    groups[0]?.matcher,
                    ["SessionStart", "Stop", "SubagentStop", "SessionEnd"].includes(event) ? undefined : "*",
                    event,
                );
            }

            assert.equal(statSync(path.join(prepared.outerPluginDir, "hooks", "hooks.json")).mode & 0o222, 0);
            assert.equal(statSync(prepared.outerPluginDir).mode & 0o222, 0);
        } finally {
            prepared.cleanup();
        }
    });

    test("pins safe CLI arguments, refuses dangerous overrides and places Jig's settings last", () => {
        const p = place();
        const prepared = prepare(p);
        try {
            assert.deepEqual(
                { ...CLAUDE_OUTER_SETTINGS_PIN, enabledPlugins: { ...CLAUDE_OUTER_SETTINGS_PIN.enabledPlugins } },
                {
                    disableAllHooks: false,
                    enabledPlugins: { "jig@clawdbuilder": false },
                    sandbox: { enabled: false },
                },
            );
            const args = buildClaudeOuterArgs(prepared);
            assert.equal(flagValue(args, "--plugin-dir"), prepared.outerPluginDir);
            assert.equal(flagValue(args, "--setting-sources"), "user");
            assert.deepEqual(JSON.parse(flagValue(args, "--settings") ?? "{}"), {
                disableAllHooks: false,
                enabledPlugins: { "jig@clawdbuilder": false },
                sandbox: { enabled: false },
            });
            assert.equal(flagValue(args, "--allowedTools"), "mcp__plugin_jig_gateway__*");
            assert.equal(args.indexOf("--settings"), args.lastIndexOf("--settings"));

            const withUser = buildClaudeOuterArgs(prepared, [
                "--model",
                "opus",
                "--settings",
                '{"disableAllHooks":true}',
                "--plugin-dir",
                "/elsewhere",
                "--setting-sources",
                "all",
            ]);
            assert.equal(flagValue(withUser, "--model"), "opus");
            assert.equal(flagValue(withUser, "--plugin-dir"), prepared.outerPluginDir);
            assert.equal(flagValue(withUser, "--setting-sources"), "user");
            assert.equal(withUser.indexOf("--settings"), withUser.lastIndexOf("--settings"));
            assert.equal(withUser.filter((arg) => arg === "--plugin-dir").length, 1);
            assert.deepEqual(JSON.parse(flagValue(withUser, "--settings") ?? "{}"), {
                disableAllHooks: false,
                enabledPlugins: { "jig@clawdbuilder": false },
                sandbox: { enabled: false },
            });

            const noGateway = prepare(p, { allowGatewayTools: false });
            try {
                const noGatewayArgs = buildClaudeOuterArgs(noGateway);
                assert.equal(flagValue(noGatewayArgs, "--allowedTools"), undefined);
            } finally {
                noGateway.cleanup();
            }
        } finally {
            prepared.cleanup();
        }
    });

    test("computes profile mounts, secret approvals and outer guarded paths with llmAuth warnings", () => {
        const p = place();
        put(path.join(p.profile, "settings.json"), "{}\n");
        put(path.join(p.profile, ".credentials.json"), "{}\n");
        put(path.join(p.profile, "skills", "x", "SKILL.md"), "# x\n");

        const proxy = prepare(p);
        try {
            const roots = proxy.extraWritableRoots;
            assert.ok(roots.includes(path.join(realpathSync(p.profile), "projects")));
            assert.ok(roots.includes(path.join(realpathSync(p.profile), "todos")));
            assert.ok(!roots.includes(path.join(realpathSync(p.profile), "settings.json")));
            assert.deepEqual(proxy.forbiddenRootContains, [realpathSync(p.profile)]);
            assert.equal(proxy.sandboxEnv.CLAUDE_CONFIG_DIR, realpathSync(p.profile));
            for (const needed of [
                proxy.outerPluginDir,
                proxy.hookOuterPath,
                proxy.mcpBridgePath,
                proxy.nodePath,
                proxy.profileDir,
            ]) {
                assert.ok(proxy.neededReadPaths.includes(needed), needed);
            }
            assert.equal(proxy.warnings.length, 0);
            const credentials = path.join(realpathSync(p.profile), ".credentials.json");
            assert.ok(proxy.extraProtectedPaths.some((entry) => entry.path === credentials && entry.kind === "secret"));
            assert.ok(
                proxy.extraProtectedPaths.some(
                    (entry) => entry.path === path.join(p.stateDir, "approvals") && entry.kind === "secret",
                ),
            );
            for (const name of ["skills", "agents", "commands"]) {
                const entry = proxy.extraProtectedPaths.find(
                    (one) => one.path === path.join(realpathSync(p.profile), name),
                );
                assert.equal(entry?.kind, "guarded", name);
                assert.notEqual(entry?.ask, true, name);
            }
            assert.ok(
                proxy.extraProtectedPaths
                    .filter((entry) => entry.kind === "guarded")
                    .every((entry) => entry.ask !== true),
            );
        } finally {
            proxy.cleanup();
        }

        for (const llmAuth of ["scoped-credential", "direct"] as const) {
            const prepared = prepare(p, { llmAuth });
            try {
                const credentials = path.join(realpathSync(p.profile), ".credentials.json");
                assert.equal(
                    prepared.extraProtectedPaths.some((entry) => entry.path.endsWith(".credentials.json")),
                    false,
                    llmAuth,
                );
                assert.ok(prepared.extraWritableRoots.includes(credentials), llmAuth);
                assert.equal(prepared.warnings.length, 1, llmAuth);
                assert.match(prepared.warnings[0] ?? "", /warning/i);
                assert.match(prepared.warnings[0] ?? "", /Bash/);
                assert.match(prepared.warnings[0] ?? "", /uid/);
                assert.match(prepared.warnings[0] ?? "", /credential/i);
            } finally {
                prepared.cleanup();
            }
        }
    });

    test("cleanup removes the temporary overlay directory and is idempotent", () => {
        const p = place();
        const prepared = prepare(p);
        assert.ok(existsSync(prepared.outerPluginDir));
        const pluginDir = prepared.outerPluginDir;
        prepared.cleanup();
        prepared.cleanup();
        assert.equal(existsSync(pluginDir), false);
        assert.equal(existsSync(path.dirname(pluginDir)), false);
    });

    test("refuses untrusted binaries and profiles", () => {
        const p = place();
        assert.throws(() => prepare(p, { claudeCommand: "claude" }), /relative|absolute/);
        assert.throws(
            () => prepare(p, { claudeCommand: path.join(p.root, "missing-claude") }),
            /not found|was not found/,
        );
        const writable = put(path.join(p.root, "tools", "wide-claude"), "#!/bin/sh\n", 0o666);
        assert.throws(() => prepare(p, { claudeCommand: writable }), /world-writable/);
        const inside = put(path.join(p.sessionRoot, "claude-inside"), "#!/bin/sh\n", 0o700);
        assert.throws(() => prepare(p, { claudeCommand: inside }), /inside the session/);
        const missingProfile = path.join(p.root, "no-profile");
        assert.throws(() => prepare(p, { claudeConfigDir: missingProfile }), /not a folder/);
        const weakProfile = path.join(p.root, "weak-profile");
        mkdirSync(weakProfile, { mode: 0o777 });
        chmodSync(weakProfile, 0o777);
        assert.throws(() => prepare(p, { claudeConfigDir: weakProfile }), /other users/);
    });

    test("refuses managed settings that turn hooks off or allow only managed hooks", () => {
        const p = place();
        const managed = path.join(p.root, "managed");
        put(path.join(managed, "managed-settings.json"), JSON.stringify({ disableAllHooks: true }));
        assert.throws(() => prepare(p, { managedDir: managed }), /turn every hook off/);
        put(path.join(managed, "managed-settings.json"), JSON.stringify({ allowManagedHooksOnly: true }));
        assert.throws(() => prepare(p, { managedDir: managed }), /only managed hooks/);
    });
});
