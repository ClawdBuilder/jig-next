// The adapter on a home of its own: detect, setup and removal, doctor and skill sync.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { chmodSync, lstatSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import type { AgentSetupContext, DoctorLine, SetupChange } from "@clawdbuilder/jig-protocol";
import {
    PLUGIN_DIRECTORY,
    createClaudeCodeAdapter,
    GATEWAY_ALLOW_RULE,
    PLUGIN_ID,
    pluginInstallHint,
    pluginInstallSteps,
    readSetupManifest,
    SettingsError,
    SKILL_MARKER,
} from "../src/index.ts";
import type { ClaudeCodeAdapterOptions } from "../src/index.ts";

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(): string {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-claude-adapter-")));
    folders.push(folder);
    return folder;
}

function put(file: string, text: string): void {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
}

const read = (file: string) => readFileSync(file, "utf8");
const parsed = (file: string) => JSON.parse(read(file));

/** A machine of its own: a home, and an adapter whose `claude` is a fake. */
function machine(options: ClaudeCodeAdapterOptions & { version?: string | null } = {}) {
    const home = temporary();
    const { version = "2.1.300", ...rest } = options;
    const calls: string[] = [];
    const adapter = createClaudeCodeAdapter({
        runProgram: async (file, args) => {
            calls.push([file, ...args].join(" "));
            if (version === null) throw new Error("no such program");
            return `${version} (Claude Code)\n`;
        },
        env: { HOME: home },
        now: () => new Date("2026-03-04T05:06:07.000Z"),
        ...rest,
    });
    const ctx: AgentSetupContext = {
        env: { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") },
        cwd: path.join(home, "work"),
        configDir: path.join(home, ".config", "jig"),
        stateDir: path.join(home, "state"),
    };
    const files = {
        jig: path.join(ctx.configDir, "jig.json"),
        settings: path.join(home, ".claude", "settings.json"),
        list: path.join(ctx.stateDir, "setup-list.json"),
    };
    const setUp = async () => {
        const changes = await adapter.planSetup(ctx);
        await adapter.applySetup(changes);
        return changes;
    };
    const remove = async () => {
        const manifest = readSetupManifest(ctx.stateDir);
        assert.ok(manifest, "setup recorded what it did");
        await adapter.removeSetup(manifest);
    };
    return { home, adapter, ctx, files, calls, setUp, remove };
}

describe("detect", () => {
    test("gives the folder and the version the program says", async () => {
        const { adapter, ctx, calls, home } = machine();
        assert.deepEqual(await adapter.detect(ctx.env), {
            agent: "claude-code",
            version: "2.1.300",
            configDir: path.join(home, ".claude"),
        });
        assert.deepEqual(calls, ["claude --version"]);
    });

    test("finds a folder without a program, and nothing without either", async () => {
        const { adapter, home } = machine({ version: null });
        const env = { HOME: home, CLAUDE_CONFIG_DIR: path.join(home, "claude-home") };
        assert.equal(await adapter.detect(env), undefined);
        mkdirSync(env.CLAUDE_CONFIG_DIR);
        assert.partialDeepStrictEqual(await adapter.detect(env), { configDir: env.CLAUDE_CONFIG_DIR });
    });
});

describe("setup and removal", () => {
    test("a plan writes nothing", async () => {
        const { adapter, ctx, files, home } = machine();
        const changes = await adapter.planSetup(ctx);
        assert.deepEqual(
            changes.map((change) => [change.kind, change.target]),
            [
                ["write", files.jig],
                ["merge", files.settings],
                ["write", files.list],
            ],
        );
        for (const file of [files.jig, files.settings, files.list, path.join(home, ".claude")]) {
            assert.equal(existsSync(file), false, file);
        }
    });

    test("applies, then has nothing more to plan, and removes every trace", async () => {
        const { adapter, ctx, files, setUp, remove } = machine();
        await setUp();
        assert.equal(read(files.jig), "{}\n");
        const settings = parsed(files.settings);
        assert.equal(settings.sandbox.enabled, true);
        assert.ok(settings.permissions.deny.includes("Edit(~/.claude/settings.json)"));
        assert.ok(settings.permissions.deny.includes("Read(~/.claude/.credentials.json)"));
        assert.equal(settings.permissions.allow, undefined);
        const project = /\/work(?:[/)]|$)/;
        assert.ok(!settings.permissions.deny.some((rule: string) => project.test(rule)), "nothing of one project");
        assert.ok(settings.permissions.deny.some((rule: string) => rule.includes("workflow-holds.json")));
        assert.equal(readSetupManifest(ctx.stateDir)?.appliedAt, "2026-03-04T05:06:07.000Z");
        assert.deepEqual(await adapter.planSetup(ctx), []);
        await remove();
        for (const file of [files.jig, files.settings, files.list]) assert.equal(existsSync(file), false, file);
    });

    test("keeps the person's settings, their file's mode and a link, and puts the text back", async () => {
        const { home, files, setUp, remove } = machine();
        const original =
            '{\n    "model": "x",\n    "permissions": {\n        "deny": [\n            "Read(~/mine)"\n        ]\n    }\n}\n';
        const dotfile = path.join(home, "dotfiles", "claude.json");
        put(dotfile, original);
        chmodSync(dotfile, 0o640);
        mkdirSync(path.dirname(files.settings), { recursive: true });
        symlinkSync(dotfile, files.settings);
        await setUp();
        assert.equal(lstatSync(files.settings).isSymbolicLink(), true);
        assert.equal(statSync(dotfile).mode & 0o777, 0o640);
        assert.equal(parsed(dotfile).permissions.deny[0], "Read(~/mine)");
        await remove();
        assert.equal(read(dotfile), original);
    });

    test("leaves a jig.json the person edited, and their later settings", async () => {
        const { files, setUp, remove } = machine();
        await setUp();
        put(files.jig, '{ "rules": [] }\n');
        const settings = parsed(files.settings);
        settings.permissions.deny.push("Read(~/later)");
        put(files.settings, JSON.stringify(settings, null, 2));
        await remove();
        assert.equal(read(files.jig), '{ "rules": [] }\n');
        assert.deepEqual(parsed(files.settings), { permissions: { deny: ["Read(~/later)"] } });
    });

    test("a second setup adds to the same list, and removal takes out both", async () => {
        const { files, setUp, remove, ctx } = machine();
        await setUp();
        put(files.jig, JSON.stringify({ tracker: { token: "file:~/keys/tracker" } }));
        const again = await setUp();
        assert.deepEqual(
            again.map((change) => change.kind),
            ["merge", "write"],
        );
        assert.equal(readSetupManifest(ctx.stateDir)?.changes.length, 4);
        await remove();
        assert.equal(existsSync(files.settings), false);
    });

    test("says which of the person's values it keeps, and adds the allow rule only when asked to", async () => {
        const { adapter, ctx, files } = machine({ allowGatewayTools: true });
        put(files.settings, '{ "sandbox": { "enabled": false } }');
        const changes = await adapter.planSetup(ctx);
        assert.match(changes.find((change) => change.kind === "merge")?.summary ?? "", /kept: sandbox\.enabled$/);
        await adapter.applySetup(changes);
        assert.equal(parsed(files.settings).sandbox.enabled, false);
        assert.deepEqual(parsed(files.settings).permissions.allow, [GATEWAY_ALLOW_RULE]);
    });

    test("adds sandbox.network.allowedDomains only when asked, and removal keeps the person's own domains", async () => {
        const { adapter, ctx, files, remove } = machine({
            allowedDomains: ["GitHub.com", "github.com", "*.gitlab.com"],
        });
        put(files.settings, '{ "sandbox": { "network": { "allowedDomains": ["corp.example"] } } }');
        const changes = await adapter.planSetup(ctx);
        await adapter.applySetup(changes);
        assert.deepEqual(parsed(files.settings).sandbox.network.allowedDomains, [
            "corp.example",
            "github.com",
            "*.gitlab.com",
        ]);
        await remove();
        assert.deepEqual(parsed(files.settings), { sandbox: { network: { allowedDomains: ["corp.example"] } } });
    });

    test("changes nothing when the settings or the setup list cannot be read", async () => {
        const broken = machine();
        put(broken.files.settings, "{ nope");
        await assert.rejects(broken.adapter.planSetup(broken.ctx), SettingsError);
        const { adapter, ctx, files } = machine();
        const changes = await adapter.planSetup(ctx);
        put(files.list, "[]");
        await assert.rejects(adapter.applySetup(changes), /not a setup list/);
        assert.equal(existsSync(files.jig), false);
        assert.equal(existsSync(files.settings), false);
    });

    test("refuses a change or a manifest that is not its own", async () => {
        const { adapter } = machine();
        const odd: SetupChange = { kind: "remove", target: "/nowhere", summary: "?" };
        await assert.rejects(adapter.applySetup([odd]), /not a change Jig planned/);
        const manifest = { agent: "other", version: "1.0.0", appliedAt: "", changes: [] };
        await assert.rejects(adapter.removeSetup(manifest), /not claude-code/);
    });
});

describe("doctor", () => {
    const problems = (lines: DoctorLine[]) => lines.filter((line) => line.status === "error" || line.status === "warn");
    const noPiWords = (lines: DoctorLine[]) => assert.doesNotMatch(JSON.stringify(lines), /pi install|~\/\.jig\b/);

    test("on a fresh machine, says what is missing and what to do", async () => {
        const { adapter, ctx } = machine();
        const lines = await adapter.doctor(ctx);
        assert.deepEqual(
            problems(lines).map((line) => [line.status, line.label]),
            [
                ["warn", "Jig configuration"],
                ["error", "Sandbox"],
                ["warn", "Sandbox"],
                ["warn", "Deny rules"],
                ["warn", "Jig plugin"],
            ],
        );
        for (const line of problems(lines)) assert.ok(line.fix, line.label);
        noPiWords(lines);
    });

    test("is all ok after setup with the plugin enabled", async () => {
        const { adapter, ctx, files, setUp } = machine();
        await setUp();
        put(files.settings, JSON.stringify({ ...parsed(files.settings), enabledPlugins: { [PLUGIN_ID]: true } }));
        const lines = await adapter.doctor(ctx);
        assert.deepEqual(problems(lines), []);
        assert.deepEqual(
            lines.map((line) => line.label),
            ["Jig configuration", "Claude Code", "Claude Code settings", "Jig plugin"],
        );
    });

    test("reports an extended file's problem, an old Claude Code, disabled hooks and another config folder", async () => {
        const { adapter, ctx, files, home } = machine({ version: "2.1.200" });
        put(files.jig, JSON.stringify({ extends: "./company.json" }));
        put(path.join(ctx.configDir, "company.json"), JSON.stringify({ rules: "all" }));
        put(
            files.settings,
            JSON.stringify({
                disableAllHooks: true,
                enabledPlugins: { [PLUGIN_ID]: true },
                pluginConfigs: { [PLUGIN_ID]: { options: { jig_config_dir: path.join(home, "other") } } },
            }),
        );
        const lines = await adapter.doctor(ctx);
        const text = JSON.stringify(lines);
        for (const expected of [/company\.json: rules/, /older than 2\.1\.295/, /disableAllHooks/, /jig_config_dir/]) {
            assert.match(text, expected);
        }
        noPiWords(lines);
    });

    test("does not call settings ok when a list Jig needs is not a list", async () => {
        const { adapter, ctx, files } = machine();
        const sandbox = { enabled: true, allowUnsandboxedCommands: false, filesystem: { denyRead: "~/x" } };
        put(files.settings, JSON.stringify({ sandbox, permissions: { deny: "everything" } }));
        const lines = await adapter.doctor(ctx);
        assert.ok(!lines.some((line) => line.label === "Claude Code settings" && line.status === "ok"));
        for (const key of [/permissions\.deny is not/, /sandbox\.filesystem\.denyRead is not/]) {
            assert.match(JSON.stringify(lines), key);
        }
    });

    test("reports a missing Claude Code, a disabled plugin and unreadable settings", async () => {
        const absent = machine({ version: null });
        assert.match(JSON.stringify(await absent.adapter.doctor(absent.ctx)), /Install Claude Code/);
        const off = machine();
        put(off.files.settings, JSON.stringify({ enabledPlugins: { [PLUGIN_ID]: false } }));
        assert.match(JSON.stringify(await off.adapter.doctor(off.ctx)), /jig@clawdbuilder is disabled/);
        put(off.files.settings, "{ nope");
        const lines = await off.adapter.doctor(off.ctx);
        assert.partialDeepStrictEqual(lines.at(-1), { status: "error", label: "Claude Code settings" });
    });
});

describe("syncSkills", () => {
    function sources() {
        const folder = temporary();
        put(path.join(folder, "tracker", "SKILL.md"), "---\nname: tracker\n---\n\n# Tracker\n");
        put(path.join(folder, "tracker", "reference.md"), "More.\n");
        put(path.join(folder, "single.md"), "---\nname: single\n---\nOne file.\n");
        put(path.join(folder, "overlay.md"), "---\nname: ignored\n---\n\nUse PROJ-123 in titles.\n");
        return {
            skills: [
                { name: "tracker", path: path.join(folder, "tracker") },
                { name: "single", path: path.join(folder, "single.md") },
            ],
            overlays: [
                { skill: "tracker", displayName: "Orders team", path: path.join(folder, "overlay.md") },
                { skill: "unrelated", displayName: "Nobody", path: path.join(folder, "overlay.md") },
            ],
        };
    }

    test("copies skills into Claude Code's folder and appends the matching overlays", async () => {
        const { adapter, home } = machine();
        const { skills, overlays } = sources();
        await adapter.syncSkills(skills, overlays);
        await adapter.syncSkills(skills, overlays);
        const at = (...parts: string[]) => path.join(home, ".claude", "skills", ...parts);
        assert.equal(
            read(at("tracker", "SKILL.md")),
            "---\nname: tracker\n---\n\n# Tracker\n\n## Orders team rules\n\nUse PROJ-123 in titles.\n",
        );
        assert.equal(read(at("tracker", "reference.md")), "More.\n");
        assert.equal(read(at("single", "SKILL.md")), "---\nname: single\n---\nOne file.\n");
        await adapter.syncSkills(skills, []);
        assert.doesNotMatch(read(at("tracker", "SKILL.md")), /Orders team/);
        assert.ok(existsSync(at("tracker", SKILL_MARKER)));
    });

    test("writes to a folder it is given, and never over a skill of the person's", async () => {
        const target = temporary();
        const { adapter } = machine({ skillsDir: target });
        const { skills, overlays } = sources();
        put(path.join(target, "single", "SKILL.md"), "Mine.\n");
        await assert.rejects(adapter.syncSkills(skills, overlays), /did not write/);
        assert.equal(read(path.join(target, "single", "SKILL.md")), "Mine.\n");
        assert.equal(existsSync(path.join(target, "tracker")), false, "nothing is written when one is refused");
    });

    test("never writes into a folder of the person's that holds other files, and takes an empty one", async () => {
        const target = temporary();
        const { adapter } = machine({ skillsDir: target });
        const { skills, overlays } = sources();
        const notes = path.join(target, "single", "notes.md");
        put(notes, "My notes.\n");
        await assert.rejects(adapter.syncSkills(skills, overlays), /did not write/);
        assert.equal(read(notes), "My notes.\n");
        assert.equal(existsSync(path.join(target, "single", SKILL_MARKER)), false);
        assert.equal(existsSync(path.join(target, "tracker")), false, "nothing is written when one is refused");
        rmSync(notes);
        await adapter.syncSkills(skills, overlays);
        assert.ok(existsSync(path.join(target, "single", SKILL_MARKER)));
        assert.equal(read(path.join(target, "single", "SKILL.md")), "---\nname: single\n---\nOne file.\n");
    });

    test("refuses a name that would leave the skills folder", async () => {
        const { adapter } = machine({ skillsDir: temporary() });
        const [first] = sources().skills;
        for (const name of ["..", "../x", "a/b", ""]) {
            await assert.rejects(adapter.syncSkills([{ name, path: first?.path ?? "" }], []), /not a skill name/, name);
        }
    });

    test("rewrites frontmatter name to match the configured skill name and notes attached overlays in description", async () => {
        const folder = temporary();
        const target = temporary();
        put(
            path.join(folder, "jira", "SKILL.md"),
            "---\nname: jira\ndescription: Generic Jira helper.\n---\n\n# Jira\n",
        );
        put(path.join(folder, "company-jira.md"), "Use ACME-123 keys.\n");
        const { adapter } = machine({ skillsDir: target });
        await adapter.syncSkills(
            [{ name: "acme-jira", path: path.join(folder, "jira") }],
            [{ skill: "acme-jira", displayName: "Acme", path: path.join(folder, "company-jira.md") }],
        );
        assert.equal(
            read(path.join(target, "acme-jira", "SKILL.md")),
            "---\nname: acme-jira\ndescription: Generic Jira helper. Includes Acme rules.\n---\n\n# Jira\n\n## Acme rules\n\nUse ACME-123 keys.\n",
        );
    });
});

describe("the local Claude Code plugin", () => {
    test("manual registration quotes a local folder and installs no npm dependency", () => {
        assert.deepEqual(pluginInstallSteps("/opt/jig install"), {
            commands: ["claude plugin marketplace add '/opt/jig install'", "claude plugin install jig@clawdbuilder"],
            inClaudeCode: ["/plugin marketplace add '/opt/jig install'", "/plugin install jig@clawdbuilder"],
        });
        assert.equal(PLUGIN_ID, "jig@clawdbuilder");
        const market = JSON.parse(read(path.join(PLUGIN_DIRECTORY, ".claude-plugin/marketplace.json")));
        assert.equal(`${market.plugins[0].name}@${market.name}`, PLUGIN_ID);
        assert.equal(pluginInstallSteps().commands[0], `claude plugin marketplace add '${PLUGIN_DIRECTORY}'`);
    });

    function localPlugin() {
        const pluginDir = temporary();
        for (const file of [
            ".claude-plugin/marketplace.json",
            ".claude-plugin/plugin.json",
            "dist/jig-hook.mjs",
            "dist/jig-gateway.mjs",
        ]) {
            put(path.join(pluginDir, file), "{}");
        }
        return pluginDir;
    }

    test("preview, register, repeat and remove leave unrelated settings intact", async () => {
        const pluginDir = localPlugin();
        const { adapter, ctx, files, setUp, remove } = machine({ pluginDir });
        const original = { enabledPlugins: { "other@elsewhere": true }, theme: "dark" };
        put(files.settings, JSON.stringify(original));
        const changes = await adapter.planSetup(ctx);
        assert.ok(changes.some((change) => change.summary.includes(pluginDir)));
        assert.deepEqual(parsed(files.settings), original);
        await setUp();
        const settings = parsed(files.settings);
        assert.equal(settings.enabledPlugins[PLUGIN_ID], true);
        assert.deepEqual(settings.extraKnownMarketplaces.clawdbuilder.source, { source: "directory", path: pluginDir });
        assert.deepEqual(await adapter.planSetup(ctx), []);
        await remove();
        assert.deepEqual(parsed(files.settings), original);
    });

    test("refuses a conflicting marketplace or disabled plugin, even between preview and apply", async () => {
        const { adapter, ctx, files } = machine({ pluginDir: localPlugin() });
        const prior = { clawdbuilder: { source: { source: "directory", path: "/other" } } };
        const plan = await adapter.planSetup(ctx);
        for (const settings of [
            { enabledPlugins: { [PLUGIN_ID]: false } },
            { extraKnownMarketplaces: prior },
            { additionalMarketplaces: prior },
        ]) {
            put(files.settings, JSON.stringify(settings));
            await assert.rejects(adapter.planSetup(ctx), SettingsError);
            await assert.rejects(adapter.applySetup(plan), SettingsError);
            assert.deepEqual(parsed(files.settings), settings);
        }
        put(files.settings, "{}");
        put(path.join(path.dirname(files.settings), "plugins/known_marketplaces.json"), JSON.stringify(prior));
        await assert.rejects(adapter.planSetup(ctx), /marketplace already points elsewhere/);
    });

    test("is doctor's fix when the plugin is not installed", async () => {
        const { adapter, ctx } = machine();
        const line = (await adapter.doctor(ctx)).find((one) => one.label === "Jig plugin");
        assert.equal(line?.status, "warn");
        assert.equal(line?.fix, pluginInstallHint());
        for (const command of pluginInstallSteps().commands) assert.ok(line?.fix?.includes(`\`${command}\``), command);
    });
});
