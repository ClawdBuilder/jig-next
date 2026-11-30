// The pure parts of setup: merging settings and taking them out again, the paths only Claude Code has, and the plan for
// its sandbox and permissions.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import {
    buildClaudePlan,
    claudeCodeProtectedPaths,
    GATEWAY_ALLOW_RULE,
    mergeSettings,
    SettingsError,
    unmergeSettings,
} from "../src/index.ts";

const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(): string {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-claude-settings-")));
    folders.push(folder);
    return folder;
}

function put(file: string, text: string): void {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
}

const WANTS = {
    sandbox: { enabled: true, allowUnsandboxedCommands: false },
    permissions: { deny: ["Edit(~/a)", "Edit(~/b)"] },
};

describe("mergeSettings and unmergeSettings", () => {
    test("keep the byte-order mark, indentation, line endings, final newline and key order", () => {
        const original =
            '\u{feff}{\r\n\t"model": "x",\r\n\t"permissions": {\r\n\t\t"deny": [\r\n\t\t\t"Read(~/mine)"\r\n\t\t]\r\n\t},\r\n\t"env": {}\r\n}';
        const merged = mergeSettings(original, WANTS);
        assert.ok(merged.text.startsWith('\u{feff}{\r\n\t"model"'));
        assert.ok(!merged.text.endsWith("\n"), "there was no final newline");
        assert.ok(!/[^\r]\n/.test(merged.text), "every line ends as before");
        assert.deepEqual(Object.keys(JSON.parse(merged.text.slice(1))), ["model", "permissions", "env", "sandbox"]);
        assert.equal(unmergeSettings(merged.text, merged.record).text, original);
    });

    test("round-trip two spaces and four, one line and an empty object", () => {
        for (const original of [
            '{\n  "a": 1\n}\n',
            '{\n    "a": [\n        1\n    ]\n}\n',
            '{"a":1}\n',
            "{}\n",
            "{}",
        ]) {
            const merged = mergeSettings(original, WANTS);
            assert.equal(merged.changed, true);
            assert.equal(unmergeSettings(merged.text, merged.record).text, original, JSON.stringify(original));
        }
    });

    test("make a file when there is none, and say to delete it when nothing is left", () => {
        const merged = mergeSettings(undefined, WANTS);
        assert.equal(merged.record.createdFile, true);
        assert.deepEqual(JSON.parse(merged.text), WANTS);
        assert.equal(unmergeSettings(merged.text, merged.record).text, undefined);
    });

    test("say what was added, made, there already and in conflict, and keep the person's value", () => {
        const original = JSON.stringify({ sandbox: { enabled: false }, permissions: { deny: ["Edit(~/a)"] } });
        const { text, record } = mergeSettings(original, WANTS);
        assert.deepEqual(
            record.added.map((entry) => [entry.path.join("."), entry.value]),
            [
                ["sandbox.allowUnsandboxedCommands", false],
                ["permissions.deny", "Edit(~/b)"],
            ],
        );
        assert.deepEqual(record.created, []);
        assert.deepEqual(
            record.already.map((entry) => entry.value),
            ["Edit(~/a)"],
        );
        assert.deepEqual(record.conflicts, [{ path: ["sandbox", "enabled"], wanted: true, found: false }]);
        assert.equal(JSON.parse(text).sandbox.enabled, false);
        assert.deepEqual(JSON.parse(unmergeSettings(text, record).text ?? ""), JSON.parse(original));
    });

    test("overwrite only a listed value, and put it back", () => {
        const original = '{\n  "sandbox": {\n    "enabled": false\n  }\n}\n';
        const merged = mergeSettings(original, WANTS, { overwrite: ["sandbox.enabled"] });
        assert.equal(JSON.parse(merged.text).sandbox.enabled, true);
        assert.equal(unmergeSettings(merged.text, merged.record).text, original);
    });

    test("add no second credential entry for a path the person already has", () => {
        const mine = { path: "~/.netrc", mode: "mask" };
        const wants = { sandbox: { credentials: { files: [{ path: "~/.netrc", mode: "deny" }] } } };
        const merged = mergeSettings(JSON.stringify(wants).replace('"deny"', '"mask"'), wants);
        assert.equal(merged.changed, false);
        assert.deepEqual(merged.record.conflicts[0]?.found, mine);
    });

    test("removal leaves what the person added or changed since", () => {
        const merged = mergeSettings(undefined, WANTS);
        const edited = JSON.parse(merged.text);
        edited.sandbox.enabled = false;
        edited.permissions.deny = ["Edit(~/b)", "Read(~/later)"];
        edited.theme = "dark";
        const result = unmergeSettings(JSON.stringify(edited, null, 2), merged.record);
        assert.deepEqual(JSON.parse(result.text ?? ""), {
            sandbox: { enabled: false },
            permissions: { deny: ["Read(~/later)"] },
            theme: "dark",
        });
    });

    test("refuse a file that is not one JSON object, without quoting it", () => {
        for (const text of ["{ secret-word", "[1]", '"x"']) {
            assert.throws(
                () => mergeSettings(text, WANTS),
                (error: Error) => error instanceof SettingsError && !error.message.includes("secret-word"),
            );
        }
    });
});

describe("claudeCodeProtectedPaths", () => {
    const home = "/home/dev";
    const found = (platform: NodeJS.Platform, pluginRoot?: string) =>
        new Map(
            claudeCodeProtectedPaths({
                configDir: `${home}/.claude`,
                cwd: `${home}/work/orders-api`,
                home,
                platform,
                ...(pluginRoot === undefined ? {} : { pluginRoot }),
            }).map((item) => [item.path, item.ask === true ? "ask" : item.kind]),
        );

    test("covers the Claude folder, every project folder up to home, managed settings and the plugin", () => {
        const paths = found("linux", "/opt/jig-plugin");
        const expected: Record<string, string> = {
            [`${home}/.claude/settings.json`]: "guarded",
            [`${home}/.claude/settings.local.json`]: "guarded",
            [`${home}/.claude/plugins`]: "guarded",
            [`${home}/.claude/hooks`]: "guarded",
            [`${home}/.claude/.claude.json`]: "guarded",
            [`${home}/.claude/.credentials.json`]: "secret",
            [`${home}/.claude/skills`]: "ask",
            [`${home}/.claude/agents`]: "ask",
            [`${home}/.claude/commands`]: "ask",
            [`${home}/.claude.json`]: "guarded",
            [`${home}/work/orders-api/.mcp.json`]: "guarded",
            [`${home}/work/orders-api/.claude/hooks`]: "guarded",
            [`${home}/work/orders-api/.claude/agents`]: "ask",
            [`${home}/work/.claude/settings.json`]: "guarded",
            "/etc/claude-code/managed-settings.json": "guarded",
            "/etc/claude-code/managed-settings.d": "guarded",
            "/etc/claude-code/managed-mcp.json": "guarded",
            "/opt/jig-plugin/.claude-plugin": "guarded",
            "/opt/jig-plugin/hooks": "guarded",
            "/opt/jig-plugin/dist": "guarded",
        };
        for (const [file, kind] of Object.entries(expected)) assert.equal(paths.get(file), kind, file);
        assert.equal(paths.has(`${home}/.mcp.json`), false, "project items stop below home");
    });

    test("uses macOS's managed folder there, and adds no plugin paths without a plugin root", () => {
        const paths = [...found("darwin").keys()];
        assert.ok(paths.includes("/Library/Application Support/ClaudeCode/managed-mcp.json"));
        assert.ok(!paths.some((file) => file.startsWith("/etc/") || file.endsWith("/dist")));
    });
});

describe("buildClaudePlan", () => {
    /** `moved` stands for what the caller found the environment to move: folders that are protected as secrets. */
    function planFor(
        jig: Record<string, unknown>,
        options: { extended?: Record<string, unknown>; env?: NodeJS.ProcessEnv; moved?: string[] } = {},
    ) {
        const { extended, env = {}, moved = [] } = options;
        const home = temporary();
        const configDir = path.join(home, ".config", "jig");
        put(path.join(configDir, "jig.json"), JSON.stringify(jig));
        if (extended !== undefined) put(path.join(configDir, "company.json"), JSON.stringify(extended));
        const at = (name: string) => path.join(home, name);
        const entry = (name: string, kind: "secret" | "guarded", ask = false) => ({
            path: at(name),
            shown: name,
            kind,
            source: "default" as const,
            ...(ask ? { ask } : {}),
        });
        const plan = buildClaudePlan({
            jig: loadPolicyConfig({ file: path.join(configDir, "jig.json") }),
            protectedPaths: [
                ...[".ssh", ".config/gh", ".config/glab-cli", ".aws", ".netrc"].map((name) => entry(name, "secret")),
                entry(".bashrc", "guarded"),
                entry(".nvm", "guarded", true),
                ...moved.map((folder) => ({ ...entry("moved", "secret"), path: folder })),
            ],
            home,
            env,
            configDir,
        });
        return { plan, deny: plan.wants.permissions.deny, sandbox: plan.wants.sandbox };
    }

    test("turns the sandbox on with no way out", () => {
        const { sandbox, plan } = planFor({});
        assert.equal(sandbox.enabled, true);
        assert.equal(sandbox.allowUnsandboxedCommands, false);
        assert.deepEqual(plan.allow, [GATEWAY_ALLOW_RULE]);
        assert.equal(GATEWAY_ALLOW_RULE, "mcp__plugin_jig_gateway__*");
        assert.equal("allow" in plan.wants.permissions, false, "the allow rule is only offered");
    });

    test("closes secrets to reading and editing, in the file tools and in the sandbox", () => {
        const { deny, sandbox } = planFor({});
        for (const rule of [
            "Read(~/.aws)",
            "Read(~/.aws/**)",
            "Edit(~/.aws/**)",
            "Read(~/.config/gh)",
            "Read(~/.config/gh/**)",
            "Read(~/.netrc)",
            "Edit(~/.netrc)",
        ]) {
            assert.ok(deny.includes(rule), rule);
        }
        assert.deepEqual(sandbox.filesystem.denyRead, ["~/.config/gh", "~/.config/glab-cli", "~/.aws", "~/.netrc"]);
        assert.deepEqual(sandbox.credentials.files, [
            { path: "~/.config/gh", mode: "deny" },
            { path: "~/.config/glab-cli", mode: "deny" },
            { path: "~/.aws", mode: "deny" },
            { path: "~/.netrc", mode: "deny" },
        ]);
    });

    test("gives ssh an Edit rule only so git push works, while keeping gh and glab tokens closed to Bash", () => {
        const moved = { GH_CONFIG_DIR: "/srv/gh-config", GLAB_CONFIG_DIR: "/srv/glab-config" };
        const { deny, sandbox } = planFor({}, { env: moved, moved: Object.values(moved) });
        assert.ok(deny.includes("Edit(~/.ssh/**)"));
        assert.deepEqual(
            deny.filter((rule) => rule.startsWith("Read(~/.ssh")),
            [],
        );
        const closed = JSON.stringify([sandbox.filesystem.denyRead, sandbox.credentials.files]);
        assert.ok(!closed.includes("ssh"));
        for (const folder of ["~/.config/gh", "~/.config/glab-cli", "/srv/gh-config", "/srv/glab-config"]) {
            assert.ok(sandbox.filesystem.denyRead.includes(folder), folder);
        }
    });

    test("guards what is guarded with Edit rules, and writes none for a path that only asks", () => {
        const { deny } = planFor({});
        assert.ok(deny.includes("Edit(~/.bashrc)") || deny.includes("Edit(~/.bashrc/**)"));
        assert.ok(deny.includes("Edit(~/.config/jig/jig.json)"));
        assert.ok(!deny.some((rule) => rule.startsWith("Read(~/.bashrc")));
        assert.ok(!deny.some((rule) => rule.includes(".nvm")));
    });

    test("follows the secret references of jig.json and of what it extends", () => {
        const upstream = (secretEnv: Record<string, string>) => ({ command: "x", environment: "staging", secretEnv });
        const { deny, sandbox } = planFor(
            {
                extends: "./company.json",
                secrets: { pass: { storeDir: "~/vault/store" } },
                upstreams: { mine: upstream({ A: "file:~/keys/orders-token", B: "env:ORDERS_API_TOKEN" }) },
            },
            {
                extended: {
                    protectedPaths: { secret: ["/srv/company-keys"], guarded: ["~/company-tools"] },
                    tracker: { token: "pass:work/tracker", other: "file:/srv/tokens/ci", third: "env:CI_TOKEN" },
                    docs: { url: "file://localhost/readme", relative: "file:./nearby" },
                },
            },
        );
        assert.deepEqual([...sandbox.filesystem.denyRead].sort(), [
            "/srv/company-keys",
            "/srv/tokens/ci",
            "~/.aws",
            "~/.config/gh",
            "~/.config/glab-cli",
            "~/.netrc",
            "~/keys/orders-token",
            "~/vault/store",
        ]);
        assert.deepEqual(sandbox.credentials.envVars.map((entry) => entry.name).sort(), [
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN",
            "CI_TOKEN",
            "ORDERS_API_TOKEN",
        ]);
        assert.ok(deny.includes("Read(//srv/tokens/ci/**)"));
        assert.ok(deny.includes("Edit(~/company-tools/**)"));
        assert.ok(deny.includes("Edit(~/.config/jig/company.json)"));
    });

    test("finds the password store from the environment, else in the home folder", () => {
        const jig = { tracker: { token: "pass:work/tracker" } };
        assert.ok(planFor(jig).sandbox.filesystem.denyRead.includes("~/.password-store"));
        const moved = planFor(jig, { env: { PASSWORD_STORE_DIR: "/srv/store" } });
        assert.ok(moved.sandbox.filesystem.denyRead.includes("/srv/store"));
        assert.ok(!moved.sandbox.filesystem.denyRead.includes("~/.password-store"));
    });
});
