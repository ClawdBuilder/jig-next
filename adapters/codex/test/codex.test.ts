// The Codex adapter on a home of its own: folders, detection, marked TOML setup and removal, skills, protected paths,
// the doctor's honest lines and the outer-session builder.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import {
    buildCodexOuterArgs,
    CODEX_NO_HOOKS_INFO,
    CODEX_SKILL_MARKER,
    CodexSettingsError,
    codexHomeDir,
    codexProtectedPaths,
    inspectCodexConfig,
    mergeCodexConfig,
    prepareCodexOuterSession,
    readCodexSetupManifest,
    tomlString,
    unmergeCodexConfig,
    validateCodexToml,
} from "../src/index.ts";
import type { CodexOuterSessionOptions } from "../src/index.ts";
import { machine, problems, put, read, temporary } from "./support.ts";

describe("folders and detection", () => {
    test("follows CODEX_HOME when absolute or ~/, else ~/.codex", () => {
        const home = "/home/someone";
        assert.equal(codexHomeDir({}, home), "/home/someone/.codex");
        assert.equal(codexHomeDir({ CODEX_HOME: "/opt/codex" }, home), "/opt/codex");
        assert.equal(codexHomeDir({ CODEX_HOME: "~/cx" }, home), "/home/someone/cx");
        assert.equal(codexHomeDir({ CODEX_HOME: "relative" }, home), "/home/someone/.codex");
        assert.equal(codexHomeDir({ CODEX_HOME: " " }, home), "/home/someone/.codex");
    });

    test("finds Codex by its program or folder, reads versions like codex-cli 0.25.0, and reports absence", async () => {
        const found = machine();
        assert.deepEqual(await found.adapter.detect(found.ctx.env), {
            agent: "codex",
            version: "0.25.0",
            configDir: found.codexHome,
        });
        assert.deepEqual(found.calls, ["codex --version"]);
        const none = machine({ version: null });
        assert.equal(await none.adapter.detect(none.ctx.env), undefined);
        put(path.join(none.codexHome, "config.toml"), "");
        assert.match(String((await none.adapter.detect(none.ctx.env))?.detail), /did not answer/);
    });
});

describe("TOML managed block", () => {
    test("renders, escapes, is idempotent, and removes only its own block", () => {
        const entry = { nodePath: "/usr/bin/node", gatewayPath: "/opt/jig/jig-gateway.mjs" };
        const merged = mergeCodexConfig(undefined, entry);
        assert.equal(merged.changed, true);
        assert.equal(merged.createdFile, true);
        assert.equal(
            merged.text,
            '# BEGIN JIG MANAGED\n[mcp_servers.jig]\ncommand = "/usr/bin/node"\nargs = ["/opt/jig/jig-gateway.mjs", "--agent", "codex"]\n# END JIG MANAGED\n',
        );
        const again = mergeCodexConfig(merged.text, entry);
        assert.deepEqual([again.changed, again.text], [false, merged.text]);
        assert.equal(unmergeCodexConfig(merged.text), undefined);
        assert.equal(tomlString('a"b\\c\n'), '"a\\"b\\\\c\\n"');
        const named = mergeCodexConfig(undefined, { ...entry, configDir: "/etc/jig" });
        assert.match(named.text, /"--agent", "codex", "--config-dir", "\/etc\/jig"/);
    });

    test("keeps every user comment, blank line and table verbatim, and puts it back", () => {
        const original = '# mine\nmodel = "o3"\n\n[mcp_servers.other]\ncommand = "other"\n';
        const entry = { nodePath: "/usr/bin/node", gatewayPath: "/opt/jig/jig-gateway.mjs" };
        const merged = mergeCodexConfig(original, entry);
        assert.ok(merged.text.startsWith(original));
        assert.ok(merged.text.includes("[mcp_servers.jig]"));
        assert.equal(unmergeCodexConfig(merged.text), original);
        const crlf = 'model = "o3"\r\n';
        const mergedCrlf = mergeCodexConfig(crlf, entry);
        assert.ok(mergedCrlf.text.includes("\r\n# BEGIN JIG MANAGED\r\n"));
        assert.equal(unmergeCodexConfig(mergedCrlf.text), crlf);
    });

    test("refuses malformed markers and a user [mcp_servers.jig] outside the block", () => {
        const entry = { nodePath: "/usr/bin/node", gatewayPath: "/opt/jig/jig-gateway.mjs" };
        const bad = [
            "# BEGIN JIG MANAGED\n[mcp_servers.jig]\n",
            "[mcp_servers.jig]\n# END JIG MANAGED\n",
            "# BEGIN JIG MANAGED\n# BEGIN JIG MANAGED\n# END JIG MANAGED\n",
            "# BEGIN JIG MANAGED\n# END JIG MANAGED\n# END JIG MANAGED\n",
            '[mcp_servers.jig]\ncommand = "mine"\n',
            '[mcp_servers]\njig = { command = "mine" }\n',
            'mcp_servers.jig = { command = "mine" }\n',
        ];
        for (const text of bad) {
            assert.throws(() => mergeCodexConfig(text, entry), CodexSettingsError, text);
        }
    });

    test("inspects and validates config.toml, and reports errors without quoting content", () => {
        const entry = { nodePath: "/usr/bin/node", gatewayPath: "/opt/jig/jig-gateway.mjs" };
        const merged = mergeCodexConfig('model = "o3"\n', entry);
        assert.deepEqual(inspectCodexConfig(merged.text), { managed: true, unmanaged: false });
        assert.equal(inspectCodexConfig('mcp_servers.jig = { command = "x" }\n').unmanaged, true);
        assert.match(inspectCodexConfig("# BEGIN JIG MANAGED\n").markerProblem ?? "", /malformed/);
        assert.match(validateCodexToml('command = "unterminated\n') ?? "", /unterminated/);
        assert.match(validateCodexToml("[mcp_servers.jig\n") ?? "", /unclosed/);
        assert.match(validateCodexToml("not toml\n") ?? "", /expected key/);
        assert.equal(validateCodexToml('args = [\n  "a",\n  "b",\n]\n'), undefined);
        assert.equal(validateCodexToml('multi = """a\nb"""\n'), undefined);
    });
});

describe("setup, removal and doctor", () => {
    test("plans without writing, applies, is idempotent, and removes every trace", async () => {
        const m = machine();
        const changes = await m.adapter.planSetup(m.ctx);
        assert.deepEqual(
            changes.map((one) => [one.kind, one.target]),
            [
                ["write", m.files.jig],
                ["merge", m.files.configToml],
                ["write", m.files.list],
            ],
        );
        assert.equal(existsSync(m.files.configToml), false);
        await m.setUp();
        assert.equal(read(m.files.jig), "{}\n");
        assert.equal(
            read(m.files.configToml),
            `# BEGIN JIG MANAGED\n[mcp_servers.jig]\ncommand = "/usr/bin/node"\nargs = ["${path.join(m.bundleDir, "jig-gateway.mjs")}", "--agent", "codex"]\n# END JIG MANAGED\n`,
        );
        const manifest = readCodexSetupManifest(m.ctx.stateDir);
        assert.deepEqual([manifest?.agent, manifest?.appliedAt], ["codex", "2026-03-04T05:06:07.000Z"]);
        assert.deepEqual(await m.adapter.planSetup(m.ctx), []);
        await m.remove();
        for (const file of [m.files.jig, m.files.configToml, m.files.list]) assert.ok(!existsSync(file), file);
        await m.adapter.removeSetup(manifest!);
    });

    test("names a custom jig config folder, keeps user TOML, and refuses partial or conflicting config", async () => {
        const m = machine();
        const original = '# mine\nmodel = "o3"\n';
        put(m.files.configToml, original);
        const named = { ...m.ctx, configDir: path.join(m.ctx.cwd, "..", "elsewhere") };
        await m.adapter.applySetup(await m.adapter.planSetup(named));
        assert.match(read(m.files.configToml), /"--agent", "codex", "--config-dir"/);
        await m.setUp();
        await m.remove();
        assert.equal(read(m.files.configToml), original);

        const broken = machine();
        put(broken.files.configToml, "# BEGIN JIG MANAGED\n");
        await assert.rejects(
            broken.adapter.planSetup(broken.ctx),
            /config\.toml: the Jig managed markers in config\.toml are malformed/,
        );
        const conflict = machine();
        put(conflict.files.configToml, '[mcp_servers.jig]\ncommand = "mine"\n');
        await assert.rejects(conflict.adapter.planSetup(conflict.ctx), /outside Jig's managed block/);
        assert.equal(existsSync(conflict.files.list), false);
    });

    test("doctor: healthy after setup and skills sync, missing MCP block, broken sandbox, honest no-hook line", async () => {
        const m = machine();
        await m.setUp();
        put(path.join(m.codexHome, "skills", "review", "SKILL.md"), "---\nname: review\n---\n");
        put(path.join(m.codexHome, "skills", "review", CODEX_SKILL_MARKER), "managed\n");
        const healthy = await m.adapter.doctor(m.ctx);
        assert.deepEqual(
            healthy.map((one) => [one.status, one.label]),
            [
                ["ok", "Jig configuration"],
                ["ok", "Codex"],
                ["ok", "Codex MCP server"],
                ["ok", "Jig skills"],
                ["ok", "Codex OS sandbox"],
                ["info", "Codex no hooks"],
            ],
        );
        const info = healthy.find((one) => one.label === "Codex no hooks");
        assert.equal(info?.detail, CODEX_NO_HOOKS_INFO);
        assert.match(info?.detail ?? "", /no Jig PreToolUse\/PostToolUse hooks/);
        assert.match(info?.detail ?? "", /no shell git push hold/);
        assert.deepEqual(problems(healthy), []);

        const missing = machine();
        await missing.setUp();
        put(missing.files.configToml, '# user\nmodel = "o3"\n');
        const noBlock = (await missing.adapter.doctor(missing.ctx)).find((one) => one.label === "Codex MCP server");
        assert.equal(noBlock?.status, "warn");
        assert.equal(noBlock?.fix, "Run `jig setup codex`");

        const broken = machine({
            probeSandbox: async () => ({
                ok: false,
                backend: "bwrap",
                reason: "bwrap is not installed",
                fix: "sudo apt install bubblewrap",
            }),
        });
        const line = (await broken.adapter.doctor(broken.ctx)).find((one) => one.label === "Codex OS sandbox");
        assert.equal(line?.status, "error");
        assert.match(line?.detail ?? "", /Jig refuses Codex outer sessions/);
        assert.equal(line?.fix, "sudo apt install bubblewrap");
    });
});

describe("skills", () => {
    test("copies marked skills with overlays, removes stale marked folders, and never deletes a user's skill", async () => {
        const m = machine();
        const source = put(path.join(m.home, "src", "review", "SKILL.md"), "---\nname: review\n---\n\nReview.\n");
        const overlay = put(path.join(m.home, "src", "orders.md"), "Use staging.\n");
        const skills = path.join(m.codexHome, "skills");
        await m.adapter.syncSkills(
            [{ name: "review", path: path.dirname(source) }],
            [{ skill: "review", displayName: "Orders", path: overlay }],
        );
        assert.match(read(path.join(skills, "review", "SKILL.md")), /## Orders rules\n\nUse staging\./);
        assert.equal(read(path.join(skills, "review", CODEX_SKILL_MARKER)).includes("Written by Jig"), true);
        put(path.join(skills, "mine", "SKILL.md"), "Mine.");
        const stale = put(path.join(skills, "stale", "SKILL.md"), "Old.");
        put(path.join(skills, "stale", CODEX_SKILL_MARKER), "managed\n");
        await m.adapter.syncSkills([{ name: "review", path: path.dirname(source) }], []);
        assert.equal(existsSync(path.join(skills, "stale")), false, stale);
        assert.equal(read(path.join(skills, "mine", "SKILL.md")), "Mine.");
        await assert.rejects(
            m.adapter.syncSkills([{ name: "mine", path: path.dirname(source) }], []),
            /Jig did not write/,
        );
        assert.equal(read(path.join(skills, "mine", "SKILL.md")), "Mine.");
    });
});

describe("protected paths and outer session", () => {
    test("guards Codex config, hides auth.json in proxy mode and approvals, and leaves auth visible only in explicit modes", () => {
        const input = {
            configDir: "/c",
            cwd: "/home/someone/work/app",
            home: "/home/someone",
            stateDir: "/s",
            platform: "linux" as const,
        };
        const entries = codexProtectedPaths(input);
        const by = (kind: string, ask = false) =>
            entries.filter((one) => one.kind === kind && (one.ask === true) === ask).map((one) => one.path);
        assert.deepEqual(by("secret"), ["/c/auth.json", "/home/someone/.codex/auth.json", "/s/approvals"]);
        const guarded = by("guarded");
        for (const name of ["config.toml", "prompts", "skills", "rules", "agents.md", "AGENTS.md", "instructions.md"]) {
            assert.ok(guarded.includes(`/c/${name}`), name);
            assert.ok(guarded.includes(`/home/someone/.codex/${name}`), name);
        }
        for (const folder of ["/home/someone/work/app", "/home/someone/work"]) {
            assert.ok(guarded.includes(`${folder}/.codex/config.toml`), folder);
            assert.ok(guarded.includes(`${folder}/.codex`), folder);
        }
        assert.deepEqual(by("guarded", true), []);
        for (const llmAuth of ["scoped-credential", "direct"] as const) {
            const paths = codexProtectedPaths({ ...input, llmAuth });
            assert.equal(
                paths.some((one) => one.path.endsWith("auth.json")),
                false,
                llmAuth,
            );
        }
    });

    test("builds outer CLI args with inner sandbox off, MCP bridge override, and filtered user passthrough", () => {
        const args = buildCodexOuterArgs({
            nodePath: "/usr/bin/node",
            mcpBridgePath: "/opt/jig/jig-mcp-bridge.mjs",
            userArgs: ["--model", "o3", "-c", 'sandbox_mode="read-only"', "--dangerously-bypass-approvals-and-sandbox"],
        });
        assert.deepEqual(args.slice(0, 6), [
            "-c",
            'sandbox_mode="danger-full-access"',
            "-c",
            'mcp_servers.jig.command="/usr/bin/node"',
            "-c",
            'mcp_servers.jig.args=["/opt/jig/jig-mcp-bridge.mjs", "--socket", "/tmp/.jig-mcp.sock"]',
        ]);
        assert.deepEqual(args.slice(6), ["--model", "o3"]);
        assert.equal(args.filter((one) => one.startsWith("sandbox_mode=")).length, 1);
    });

    test("prepares CODEX_HOME, writable runtime subdirs, protected paths, auth warnings, and trusted checks", () => {
        const root = temporary("jig-codex-outer-");
        const home = path.join(root, "home");
        const sessionRoot = path.join(root, "work", "orders-api");
        const codexHome = path.join(root, "codex-home");
        const configDir = path.join(home, ".config", "jig");
        const stateDir = path.join(root, "state");
        const tools = path.join(root, "tools");
        for (const dir of [home, sessionRoot, codexHome, configDir, stateDir, tools]) {
            mkdirSync(dir, { recursive: true, mode: 0o700 });
        }
        for (const dir of [home, sessionRoot, codexHome, configDir, stateDir, tools]) {
            // mkdir's mode is masked by umask; the profile checks require private folders.
            chmodSync(dir, 0o700);
        }
        const codex = put(path.join(tools, "codex"), "#!/bin/sh\nexit 0\n", 0o700);
        const node = put(
            path.join(tools, "node"),
            `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`,
            0o700,
        );
        const bridge = put(path.join(tools, "jig-mcp-bridge.mjs"), "// bridge\n");
        const env: NodeJS.ProcessEnv = {
            PATH: process.env.PATH,
            HOME: home,
            XDG_CONFIG_HOME: path.join(home, ".config"),
            JIG_STATE_DIR: stateDir,
            CODEX_HOME: codexHome,
        };
        const prepare = (over: Partial<CodexOuterSessionOptions> = {}) =>
            prepareCodexOuterSession({
                sessionRoot,
                env,
                home,
                stateDir,
                configDir,
                codexHomeDir: codexHome,
                codexCommand: codex,
                nodePath: node,
                mcpBridgePath: bridge,
                ...over,
            });
        const prepared = prepare();
        try {
            assert.equal(prepared.codexCommand, realpathSync(codex));
            assert.equal(prepared.codexHomeDir, realpathSync(codexHome));
            assert.deepEqual(prepared.forbiddenRootContains, [realpathSync(codexHome)]);
            assert.equal(prepared.sandboxEnv.CODEX_HOME, realpathSync(codexHome));
            for (const name of ["sessions", "log", "logs", "cache", "tmp"]) {
                assert.ok(prepared.extraWritableRoots.includes(path.join(realpathSync(codexHome), name)), name);
            }
            for (const name of ["config.toml", "prompts", "skills", "rules"]) {
                assert.ok(!prepared.extraWritableRoots.includes(path.join(realpathSync(codexHome), name)), name);
            }
            for (const needed of [prepared.nodePath, prepared.mcpBridgePath, prepared.codexHomeDir]) {
                assert.ok(prepared.neededReadPaths.includes(needed), needed);
            }
            assert.ok(
                prepared.extraProtectedPaths.some(
                    (one) => one.path === path.join(stateDir, "approvals") && one.kind === "secret",
                ),
            );
            assert.ok(
                prepared.extraProtectedPaths.some(
                    (one) => one.path === path.join(realpathSync(codexHome), "auth.json") && one.kind === "secret",
                ),
            );
            assert.equal(prepared.warnings.length, 0);
            prepared.cleanup();
            prepared.cleanup();
        } finally {
            prepared.cleanup();
        }

        const auth = put(path.join(codexHome, "auth.json"), "{}\n");
        const note = prepare();
        try {
            assert.equal(note.warnings.length, 1);
            assert.match(note.warnings[0] ?? "", /auth\.json/);
            assert.match(note.warnings[0] ?? "", /OPENAI_API_KEY/);
        } finally {
            note.cleanup();
        }
        const withKey = prepare({ env: { ...env, OPENAI_API_KEY: "test-key" } });
        try {
            assert.equal(withKey.warnings.length, 0);
        } finally {
            withKey.cleanup();
        }
        for (const llmAuth of ["scoped-credential", "direct"] as const) {
            const explicit = prepare({ llmAuth });
            try {
                assert.equal(
                    explicit.extraProtectedPaths.some((one) => one.path.endsWith("auth.json")),
                    false,
                    llmAuth,
                );
                assert.ok(explicit.extraWritableRoots.includes(realpathSync(auth)), llmAuth);
                assert.equal(explicit.warnings.length, 1, llmAuth);
                assert.match(explicit.warnings[0] ?? "", /warning/i);
                assert.match(explicit.warnings[0] ?? "", /Bash/);
                assert.match(explicit.warnings[0] ?? "", /uid/);
                assert.match(explicit.warnings[0] ?? "", /credential/i);
            } finally {
                explicit.cleanup();
            }
        }

        assert.throws(() => prepare({ codexCommand: "codex" }), /absolute/);
        assert.throws(() => prepare({ codexCommand: path.join(root, "missing-codex") }), /was not found/);
        const wide = put(path.join(tools, "wide-codex"), "#!/bin/sh\n", 0o666);
        assert.throws(() => prepare({ codexCommand: wide }), /world-writable/);
        const inside = put(path.join(sessionRoot, "codex-inside"), "#!/bin/sh\n", 0o700);
        assert.throws(() => prepare({ codexCommand: inside }), /inside the session/);
        assert.throws(() => prepare({ codexHomeDir: path.join(root, "no-codex-home") }), /is not a folder/);
        const weak = path.join(root, "weak-codex-home");
        mkdirSync(weak);
        chmodSync(weak, 0o777);
        assert.throws(() => prepare({ codexHomeDir: weak }), /other users/);
    });
});
