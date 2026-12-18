// Per-agent profile folders: the defaults, the saved `agents.<agent>.configDir`, folder rules, and the CLI's --profile.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { configuredAgentConfigDir, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import {
    agentProfileMeta,
    checkProfileDir,
    configDirForJig,
    resolveAgentProfileInfo,
    tildeOrPath,
} from "../src/agent-profiles.ts";
import { createContext } from "../src/context.ts";
import { createUiSource } from "../src/ui-source.ts";
import { machine, NOW, read, readJson } from "./support.ts";

describe("profile folders", () => {
    test("the separate and usual folders of all three agents", () => {
        const m = machine();
        const claude = agentProfileMeta(m.env, m.home, "claude-code");
        assert.deepEqual(
            [claude?.separateDir, claude?.usualDir, claude?.envVar],
            [path.join(m.home, ".claude-jig"), m.claudeDir, "CLAUDE_CONFIG_DIR"],
        );
        const pi = agentProfileMeta(m.env, m.home, "pi");
        assert.deepEqual(
            [pi?.separateDir, pi?.usualDir, pi?.envVar],
            [path.join(m.home, ".pi", "jig-next-agent"), m.piDir, "PI_CODING_AGENT_DIR"],
        );
        const opencode = agentProfileMeta(m.env, m.home, "opencode");
        assert.deepEqual(
            [opencode?.separateDir, opencode?.usualDir, opencode?.envVar],
            [path.join(m.home, ".config", "opencode-jig"), m.opencodeDir, "OPENCODE_CONFIG_DIR"],
        );
        assert.equal(agentProfileMeta(m.env, m.home, "other"), undefined);
    });

    test("readers write ~ for folders under home, and the absolute path outside it", () => {
        const m = machine();
        assert.equal(tildeOrPath(path.join(m.home, ".claude-jig"), m.home), "~/.claude-jig");
        assert.equal(configDirForJig(path.join(m.home, ".pi", "jig-next-agent"), m.home), "~/.pi/jig-next-agent");
        const outside = path.join(m.root, "elsewhere", "profile");
        assert.equal(tildeOrPath(outside, m.home), outside);
        assert.equal(tildeOrPath(`${m.home}-other`, m.home), `${m.home}-other`);
    });

    test("reads agents.<agent>.configDir for pi and opencode from merged jig.json, and validates it", () => {
        const m = machine();
        m.settings({
            agents: {
                pi: { configDir: "~/.pi/jig-next-agent" },
                opencode: { configDir: "~/.config/opencode-jig" },
            },
        });
        const jig = loadPolicyConfig({ file: m.files.jig });
        assert.deepEqual(jig.problems, []);
        assert.equal(configuredAgentConfigDir(jig, "pi", m.home), path.join(m.home, ".pi", "jig-next-agent"));
        assert.equal(configuredAgentConfigDir(jig, "opencode", m.home), path.join(m.home, ".config", "opencode-jig"));
        assert.equal(configuredAgentConfigDir(jig, "claude-code", m.home), undefined);

        for (const bad of ["relative/path", "~/.pi\nother", "", 5]) {
            for (const agent of ["pi", "opencode"]) {
                m.settings({ agents: { [agent]: { configDir: bad } } });
                const broken = loadPolicyConfig({ file: m.files.jig });
                assert.ok(
                    broken.problems.some((one) => one.key === `agents.${agent}.configDir`),
                    `${agent} ${JSON.stringify(bad)}`,
                );
                assert.equal(configuredAgentConfigDir(broken, agent, m.home), undefined);
            }
        }
        m.settings({ agents: { pi: { configDir: "~/.pi/agent", extra: true } } });
        const unknown = loadPolicyConfig({ file: m.files.jig });
        assert.ok(unknown.problems.some((one) => one.key === "agents.pi.extra"));
    });

    test("the saved profile reads separate, usual or custom, and a company lock shows", () => {
        const m = machine();
        const ctx = createContext(
            { env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => new Date() },
            m.configDir,
        );
        m.put(path.join(m.configDir, "company.json"), { locks: ["agents.pi.configDir"] });
        m.settings({
            extends: "./company.json",
            agents: {
                "claude-code": { configDir: "~/.claude-jig" },
                pi: { configDir: "~/my-pi" },
            },
        });
        const jig = loadPolicyConfig({ file: m.files.jig });
        const claude = resolveAgentProfileInfo(ctx, jig, "claude-code");
        assert.deepEqual(
            [claude?.saved, claude?.savedDir, claude?.locked],
            ["separate", path.join(m.home, ".claude-jig"), undefined],
        );
        const pi = resolveAgentProfileInfo(ctx, jig, "pi");
        assert.deepEqual([pi?.saved, pi?.savedDir, pi?.locked], ["custom", path.join(m.home, "my-pi"), true]);
    });

    test("folder rules: absolute or ~/, outside config and state, plain folder of this user", () => {
        const m = machine();
        const where = { home: m.home, configDir: m.configDir, stateDir: m.stateDir };
        assert.deepEqual(checkProfileDir("~/.claude-jig", where), { dir: path.join(m.home, ".claude-jig") });
        const outside = path.join(m.root, "profile");
        assert.deepEqual(checkProfileDir(outside, where), { dir: outside });
        for (const raw of ["relative/x", "", "~/.config/jig/inner", path.join(m.stateDir, "inner")]) {
            assert.ok("problem" in checkProfileDir(raw, where), raw);
        }
        const real = path.join(m.root, "real-profile");
        mkdirSync(real);
        const link = path.join(m.root, "link-profile");
        symlinkSync(real, link);
        assert.match((checkProfileDir(link, where) as { problem: string }).problem, /link/);
        const file = path.join(m.root, "file-profile");
        m.put(file, "{}");
        assert.match((checkProfileDir(file, where) as { problem: string }).problem, /not a folder/);
    });
});

describe("jig setup --profile and agents.<agent>.configDir", () => {
    test("--profile targets a folder, reports it in --dry-run --json, writes nothing and creates it 0700 on apply", async () => {
        const m = machine();
        const target = path.join(m.root, "my-pi-profile");
        const dry = await m.run(["setup", "pi", "--profile", target, "--dry-run", "--json"]);
        assert.equal(dry.code, 0, dry.stderr);
        const json = dry.json();
        assert.equal(json.profileDir, target);
        assert.equal("configDir" in json, false);
        assert.equal(json.applied, false);
        assert.equal(existsSync(target), false);
        assert.deepEqual(m.tree(), []);

        const applied = await m.run(["setup", "pi", "--profile", target, "--yes"]);
        assert.equal(applied.code, 0, applied.stderr);
        assert.ok(existsSync(path.join(target, "settings.json")));
        assert.equal(readJson(path.join(target, "settings.json")).packages.length, 1);
        assert.equal((await import("node:fs")).statSync(target).mode & 0o777, 0o700);
        assert.ok(!existsSync(m.files.piSettings));
        assert.match(read(m.files.list), /"pi"/);
    });

    test("precedence is explicit profile, saved path, environment, then the agent's default", async () => {
        const m = machine();
        const adapters = m.adapters("2.1.300", "1.7.2", "2.0.27");
        const saved = path.join(m.root, "saved-pi");
        const explicit = path.join(m.root, "explicit-pi");
        m.settings({ agents: { pi: { configDir: saved } } });
        const savedDry = await m.run(["setup", "pi", "--dry-run", "--json"], { adapters });
        assert.equal(savedDry.code, 0, savedDry.stderr);
        assert.equal(savedDry.json().profileDir, saved);
        const explicitDry = await m.run(["setup", "pi", "--profile", explicit, "--dry-run", "--json"], { adapters });
        assert.equal(explicitDry.code, 0, explicitDry.stderr);
        assert.equal(explicitDry.json().profileDir, explicit);

        m.settings({});
        const envDry = await m.run(["setup", "pi", "--dry-run", "--json"], { adapters });
        assert.equal(envDry.code, 0, envDry.stderr);
        assert.equal(envDry.json().profileDir, m.piDir);
        const env = { ...m.env };
        delete env.PI_CODING_AGENT_DIR;
        const defaultDry = await m.run(["setup", "pi", "--dry-run", "--json"], { adapters, env });
        assert.equal(defaultDry.code, 0, defaultDry.stderr);
        assert.equal(defaultDry.json().profileDir, path.join(m.home, ".pi", "agent"));
    });

    test("Codex keeps its own route and refuses --profile", async () => {
        const m = machine();
        const profile = path.join(m.root, "codex-profile");
        const refused = await m.run(["setup", "codex", "--profile", profile, "--dry-run"]);
        assert.equal(refused.code, 2);
        assert.match(refused.stderr, /has no profile folder/);
        assert.ok(!existsSync(profile));
        const dry = await m.run(["setup", "codex", "--dry-run", "--json"]);
        assert.equal(dry.code, 0, dry.stderr);
        assert.equal("profileDir" in dry.json(), false);
    });

    test("with no flag setup uses agents.<agent>.configDir when set, for all three agents", async () => {
        const m = machine();
        const adapters = m.adapters("2.1.300", "1.7.2", "2.0.27");
        const claudeProfile = path.join(m.root, "claude-own");
        const piProfile = path.join(m.root, "pi-own");
        const ocProfile = path.join(m.root, "oc-own");
        m.settings({
            agents: {
                "claude-code": { configDir: claudeProfile },
                pi: { configDir: piProfile },
                opencode: { configDir: ocProfile },
            },
        });
        for (const [agent, target, file] of [
            ["claude-code", claudeProfile, "settings.json"],
            ["pi", piProfile, "settings.json"],
            ["opencode", ocProfile, "opencode.json"],
        ] as const) {
            const dry = await m.run(["setup", agent, "--dry-run", "--json"], { adapters });
            assert.equal(dry.code, 0, `${agent} ${dry.stderr}`);
            assert.equal(dry.json().profileDir, target, agent);
            const done = await m.run(["setup", agent, "--yes"], { adapters });
            assert.equal(done.code, 0, `${agent} ${done.stderr}`);
            assert.ok(existsSync(path.join(target, file)), agent);
        }
        assert.ok(!existsSync(m.claudeDir) && !existsSync(m.piDir) && !existsSync(m.opencodeDir));
    });

    test("the workbench status reports the configured profile folder, not the detected usual one", async () => {
        const m = machine();
        const target = path.join(m.home, ".claude-jig");
        m.settings({ agents: { "claude-code": { configDir: "~/.claude-jig" } } });
        const ctx = createContext({ env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => NOW }, m.configDir);
        const ui = await import("@clawdbuilder/jig-ui");
        const status = await createUiSource(ctx, ui).status();
        const claude = status.agents.find((one) => one.agent === "claude-code");
        assert.equal(claude?.configDir, target);
        assert.equal("setup" in (claude ?? {}), false);
        assert.equal(claude?.profile?.saved, "separate");
        assert.equal(claude?.profile?.usualDir, m.claudeDir);
    });

    test("--profile refuses a relative folder, one inside config or state, a symlink, and --remove", async () => {
        const m = machine();
        const link = path.join(m.root, "linked");
        mkdirSync(path.join(m.root, "real"));
        symlinkSync(path.join(m.root, "real"), link);
        for (const flag of ["relative/x", path.join(m.configDir, "profile"), path.join(m.stateDir, "profile"), link]) {
            const result = await m.run(["setup", "pi", "--profile", flag, "--dry-run"]);
            assert.equal(result.code, 2, `${flag}: ${result.stderr}`);
            assert.match(result.stderr, /profile folder/i);
        }
        const removed = await m.run(["setup", "pi", "--profile", path.join(m.root, "x"), "--remove", "--yes"]);
        assert.equal(removed.code, 2);
        assert.match(removed.stderr, /--profile does not go with --remove/);
        assert.ok(!existsSync(m.files.jig));
    });

    test("doctor uses the configured folder when one is set", async () => {
        const m = machine();
        const adapters = m.adapters("2.1.300", "1.7.2", "2.0.27");
        const profile = path.join(m.root, "pi-configured");
        m.settings({ agents: { pi: { configDir: profile } } });
        const before = await m.run(["doctor", "--json", "--agent", "pi"], { adapters });
        assert.ok(before.json().lines.some((line: any) => line.label === "Pi settings" && line.status === "warn"));
        assert.equal((await m.run(["setup", "pi", "--yes"], { adapters })).code, 0);
        const after = await m.run(["doctor", "--json", "--agent", "pi"], { adapters });
        assert.ok(
            after.json().lines.some((line: any) => line.label === "Pi settings" && line.status === "ok"),
            after.stdout,
        );
        assert.ok(existsSync(path.join(profile, "settings.json")));
        chmodSync(profile, 0o700);
    });
});
