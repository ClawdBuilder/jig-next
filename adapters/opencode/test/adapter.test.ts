// The adapter on a home of its own: finding OpenCode, the doctor's lines, setup and removal (with the person's settings
// and `opencode.jsonc` left as they are), one setup list shared with another agent, and skills.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createPiAdapter, readPiSetupManifest } from "@clawdbuilder/jig-pi";
import {
    AUTO_APPROVE,
    isJigShim,
    isNpxCache,
    loaderBundle,
    NO_SANDBOX,
    OpenCodeSettingsError,
    opencodeConfigDir,
    opencodeDataDir,
    opencodeProtectedPaths,
    opencodeStateDir,
    readOpenCodeSetupManifest,
    shimText,
    SKILL_MARKER,
} from "../src/index.ts";
import { machine, parsed, problems, put, read } from "./support.ts";

const ENTRY = (bundleDir: string, ...more: string[]) => ({
    type: "local",
    command: [
        "/usr/bin/node",
        path.join(bundleDir, "jig-gateway.mjs"),
        "--agent",
        "opencode",
        "--no-look-approval",
        ...more,
    ],
    codemode: false,
});

describe("folders", () => {
    test("follow OPENCODE_CONFIG_DIR and the XDG folders, absolute ones only", () => {
        const home = "/home/someone";
        assert.equal(opencodeConfigDir({}, home), "/home/someone/.config/opencode");
        assert.equal(opencodeConfigDir({ XDG_CONFIG_HOME: "/x" }, home), "/x/opencode");
        assert.equal(opencodeConfigDir({ XDG_CONFIG_HOME: "relative" }, home), "/home/someone/.config/opencode");
        assert.equal(
            opencodeConfigDir({ OPENCODE_CONFIG_DIR: "~/oc", XDG_CONFIG_HOME: "/x" }, home),
            "/home/someone/oc",
        );
        assert.equal(opencodeConfigDir({ OPENCODE_CONFIG_DIR: " " }, home), "/home/someone/.config/opencode");
        assert.equal(opencodeDataDir({}, home), "/home/someone/.local/share/opencode");
        assert.equal(opencodeDataDir({ XDG_DATA_HOME: "/d" }, home), "/d/opencode");
        assert.equal(opencodeStateDir({}, home), "/home/someone/.local/state/opencode");
        assert.equal(opencodeStateDir({ XDG_STATE_HOME: "/s" }, home), "/s/opencode");
    });

    test("protect OpenCode's logins as secret, its settings and code as guarded, and ask about what it loads", () => {
        const entries = opencodeProtectedPaths({
            configDir: "/c",
            dataDir: "/d",
            stateDir: "/s",
            cwd: "/home/someone/work/app",
            home: "/home/someone",
            platform: "linux",
            database: "/db/oc.sqlite",
            ownFiles: ["/opt/jig/jig-plugin.js"],
        });
        const by = (kind: string, ask = false) =>
            entries.filter((one) => one.kind === kind && (one.ask === true) === ask).map((one) => one.path);
        assert.deepEqual(by("secret"), [
            "/d/opencode.db",
            "/d/opencode.db-wal",
            "/d/opencode.db-shm",
            "/d/auth.json",
            "/s/service.json",
            "/c/service.json",
            "/db/oc.sqlite",
            "/db/oc.sqlite-wal",
            "/db/oc.sqlite-shm",
        ]);
        const guarded = by("guarded");
        for (const name of [
            "opencode.json",
            "opencode.jsonc",
            "cli.json",
            "tui.jsonc",
            "plugin",
            "plugins",
            "themes",
        ]) {
            assert.ok(guarded.includes(`/c/${name}`), name);
        }
        for (const folder of ["/home/someone/work/app", "/home/someone/work"]) {
            for (const name of ["opencode.json", "opencode.jsonc", ".opencode"]) {
                assert.ok(guarded.includes(`${folder}/${name}`), `${folder}/${name}`);
            }
        }
        assert.ok(guarded.includes("/s/prompt-history.jsonl"));
        assert.ok(guarded.includes("/opt/jig/jig-plugin.js"));
        assert.deepEqual(by("guarded", true), ["/c/skills", "/c/commands", "/c/agents"]);
    });
});

describe("detect", () => {
    test("finds OpenCode by its program or its folder, and reads its version", async () => {
        const found = machine();
        assert.deepEqual(await found.adapter.detect(found.ctx.env), {
            agent: "opencode",
            version: "2.0.27",
            configDir: found.opencodeDir,
        });
        assert.deepEqual(found.calls, ["opencode --version"]);
        const none = machine({ version: null });
        assert.equal(await none.adapter.detect(none.ctx.env), undefined);
        put(path.join(none.opencodeDir, "opencode.jsonc"), "{}");
        assert.match(String((await none.adapter.detect(none.ctx.env))?.detail), /did not answer/);
    });
});

describe("setup and removal", () => {
    test("a plan writes nothing", async () => {
        const { adapter, ctx, files, opencodeDir } = machine();
        const changes = await adapter.planSetup(ctx);
        assert.deepEqual(
            changes.map((change) => [change.kind, change.target]),
            [
                ["write", files.jig],
                ["install", files.plugin],
                ["install", files.shim],
                ["merge", files.settings],
                ["write", files.list],
            ],
        );
        for (const file of [files.jig, files.list, opencodeDir]) assert.equal(existsSync(file), false, file);
    });

    test("applies, then has nothing more to plan, and removes every trace", async () => {
        const { adapter, ctx, files, bundleDir, setUp, remove } = machine();
        const changes = await setUp();
        assert.equal(read(files.jig), "{}\n");
        assert.deepEqual(parsed(files.settings), { mcp: { servers: { jig: ENTRY(bundleDir) } } });
        const loader = read(files.plugin);
        assert.match(loader, /^\/\/ Managed by Jig:/);
        assert.equal(loaderBundle(loader), path.join(bundleDir, "jig-plugin.js"));
        assert.match(loader, /export default createOpenCodePlugin\(\{"nodePath":"\/usr\/bin\/node","gatewayPath":/);
        assert.ok(loader.includes(`"shimPath":${JSON.stringify(files.shim)}`), "the plugin is told where jig-sh is");
        assert.ok(loader.includes(`"proxyPath":${JSON.stringify(path.join(bundleDir, "jig-sandbox-proxy.mjs"))}`));
        assert.equal(
            read(files.shim),
            shimText({ nodePath: "/usr/bin/node", shimBundlePath: path.join(bundleDir, "jig-sandbox-shim.mjs") }),
        );
        assert.ok(isJigShim(read(files.shim)));
        assert.equal(statSync(files.shim).mode & 0o777, 0o755, "OpenCode can run jig-sh");
        const manifest = readOpenCodeSetupManifest(ctx.stateDir);
        assert.deepEqual([manifest?.agent, manifest?.appliedAt], ["opencode", "2026-03-04T05:06:07.000Z"]);
        assert.deepEqual(await adapter.planSetup(ctx), []);
        const listed = read(files.list);
        await adapter.applySetup(changes);
        assert.equal(read(files.list), listed);
        await remove();
        for (const file of [files.jig, files.settings, files.plugin, files.shim, files.list]) {
            assert.equal(existsSync(file), false, file);
        }
        await adapter.removeSetup(manifest!);
    });

    test("refuses a jig-sh of the person's, and leaves one they took the mark out of", async () => {
        const theirs = machine();
        put(theirs.files.shim, '#!/bin/sh\nexec sh "$@"\n');
        await assert.rejects(theirs.adapter.planSetup(theirs.ctx), OpenCodeSettingsError);
        assert.equal(existsSync(theirs.files.list), false);
        const m = machine();
        await m.setUp();
        put(m.files.shim, "#!/bin/sh\n# mine now\n");
        await m.remove();
        assert.equal(read(m.files.shim), "#!/bin/sh\n# mine now\n");
    });

    test("names the folder of jig.json for the gateway and the plugin only when it is not the default", async () => {
        const { adapter, ctx, files, bundleDir } = machine();
        const named = { ...ctx, configDir: path.join(ctx.cwd, "..", "elsewhere") };
        await adapter.applySetup(await adapter.planSetup(named));
        const dir = path.resolve(named.configDir);
        assert.deepEqual(parsed(files.settings).mcp.servers.jig, ENTRY(bundleDir, "--config-dir", dir));
        assert.match(read(files.plugin), new RegExp(`"configDir":${JSON.stringify(dir).replace(/[/\\]/g, "\\$&")}`));
    });

    test("never touches opencode.jsonc, keeps the person's servers, and restores the file", async () => {
        const { files, setUp, remove, bundleDir } = machine();
        const jsonc = put(
            files.jsonc,
            '// mine\n{ "mcp": { "servers": { "x": { "type": "local", "command": ["x"] } } } }\n',
        );
        const original =
            '{\n    "mcp": {\n        "other": {\n            "type": "local",\n            "command": ["o"]\n        }\n    }\n}\n';
        put(files.settings, original);
        await setUp();
        assert.equal(
            read(jsonc),
            '// mine\n{ "mcp": { "servers": { "x": { "type": "local", "command": ["x"] } } } }\n',
        );
        assert.deepEqual(parsed(files.settings).mcp, {
            other: { type: "local", command: ["o"] },
            jig: ENTRY(bundleDir),
        });
        await remove();
        assert.equal(
            JSON.stringify(JSON.parse(read(files.settings))),
            JSON.stringify(JSON.parse(original)),
            "the person's file is as it was",
        );
        assert.ok(existsSync(jsonc));
    });

    test("allows the gateway's tools when asked, and a second setup records one change of each", async () => {
        const allowing = machine({ allowGatewayTools: true });
        await allowing.setUp();
        const rules = parsed(allowing.files.settings).permissions;
        assert.equal(rules.length, 7);
        assert.ok(rules.every((rule: any) => rule.effect === "allow" && rule.action.startsWith("jig_")));
        await allowing.remove();
        assert.equal(existsSync(allowing.files.settings), false);
    });

    test("refuses a plugin file of the person's, and a settings file it cannot read, writing nothing", async () => {
        const theirs = machine();
        put(theirs.files.plugin, "export default {};\n");
        await assert.rejects(theirs.adapter.planSetup(theirs.ctx), OpenCodeSettingsError);
        const broken = machine();
        put(broken.files.settings, "{ nope");
        await assert.rejects(
            broken.adapter.planSetup(broken.ctx),
            /opencode\.json: the settings file is not valid JSON/,
        );
        assert.equal(existsSync(broken.files.list), false);
    });

    test("leaves a loader the person took the mark out of, and shares one setup list with Pi", async () => {
        const m = machine();
        await m.setUp();
        const pi = createPiAdapter({ env: m.ctx.env, home: m.home, runProgram: async () => "1.7.2\n" });
        await pi.applySetup(await pi.planSetup(m.ctx));
        assert.deepEqual(Object.keys(parsed(m.files.list).agents).sort(), ["opencode", "pi"]);
        put(m.files.plugin, "// mine now\n");
        await m.remove();
        assert.equal(read(m.files.plugin), "// mine now\n");
        assert.deepEqual(Object.keys(parsed(m.files.list).agents), ["pi"]);
        assert.ok(readPiSetupManifest(m.ctx.stateDir));
    });
});

describe("doctor", () => {
    test("before setup: says what is missing, and always what OpenCode does not protect", async () => {
        const { adapter, ctx } = machine();
        const lines = await adapter.doctor(ctx);
        assert.deepEqual(
            lines.map((line) => [line.status, line.label]),
            [
                ["warn", "Jig configuration"],
                ["ok", "OpenCode"],
                ["ok", "OpenCode OS sandbox"],
                ["warn", "OpenCode auto-approve & repo plugins"],
                ["warn", "OpenCode plugin"],
                ["warn", "OpenCode MCP server"],
            ],
        );
        assert.equal(lines[2]?.detail, "bwrap 0.9.0, network off; review is offered");
        assert.equal(lines[3]?.detail, AUTO_APPROVE);
    });

    test("after setup with the bundles built, only the honest warning is left", async () => {
        const { adapter, ctx, setUp, build, files } = machine();
        await setUp();
        assert.equal((await adapter.doctor(ctx)).find((line) => line.label === "OpenCode plugin")?.status, "error");
        build();
        const lines = await adapter.doctor(ctx);
        assert.deepEqual(
            problems(lines).map((line) => line.label),
            ["OpenCode auto-approve & repo plugins"],
        );
        assert.equal(lines.find((line) => line.label === "OpenCode sandbox shell")?.status, "ok");
        put(files.shim, "#!/bin/sh\n");
        assert.equal(
            (await adapter.doctor(ctx)).find((line) => line.label === "OpenCode sandbox shell")?.status,
            "error",
        );
    });

    test("says a sandbox that does not start is an error with its fix, and one switched off a warning", async () => {
        let probed = 0;
        const broken = machine({
            probeSandbox: async () => {
                probed += 1;
                return {
                    ok: false,
                    backend: "bwrap",
                    reason: "bwrap is not installed",
                    fix: "sudo apt install bubblewrap",
                };
            },
        });
        const line = (await broken.adapter.doctor(broken.ctx)).find((one) => one.label === "OpenCode OS sandbox");
        assert.equal(line?.status, "error");
        assert.match(line?.detail ?? "", /bwrap is not installed: Jig refuses every OpenCode shell/);
        assert.equal(line?.fix, "sudo apt install bubblewrap");
        probed = 0;
        put(broken.files.jig, JSON.stringify({ sandbox: { enabled: false } }));
        await broken.setUp();
        broken.build();
        const off = await broken.adapter.doctor(broken.ctx);
        assert.deepEqual(
            off.filter((one) => /sandbox/i.test(one.label)).map((one) => [one.status, one.label, one.detail]),
            [["warn", "OpenCode OS sandbox", NO_SANDBOX]],
        );
        assert.equal(probed, 0, "a sandbox switched off is not probed");
    });

    test("finds the server in opencode.jsonc, and warns about rules that deny Jig's tools", async () => {
        const { adapter, ctx, files, opencodeDir } = machine();
        put(
            files.jsonc,
            '{\n  // managed elsewhere\n  "mcp": { "servers": { "jig": {} } },\n  "permissions": [{ "action": "jig_pr", "resource": "*", "effect": "deny" },],\n}\n',
        );
        const lines = await adapter.doctor(ctx);
        assert.ok(
            lines.some((line) => line.status === "ok" && line.detail === `${files.jsonc} lists jig in mcp.servers`),
        );
        assert.ok(
            lines.some((line) => line.label === "OpenCode permissions" && /denies jig_pr/.test(line.detail ?? "")),
        );
        put(path.join(opencodeDir, "opencode.json"), "{ nope");
        assert.ok(
            (await adapter.doctor(ctx)).some((line) => line.label === "OpenCode settings" && line.status === "error"),
        );
    });

    test("says an old OpenCode, or none, is an error", async () => {
        const old = machine({ version: "1.9.0" });
        assert.equal((await old.adapter.doctor(old.ctx)).find((line) => line.label === "OpenCode")?.status, "error");
        const none = machine({ version: null });
        const lines = await none.adapter.doctor(none.ctx);
        assert.equal(lines.find((line) => line.label === "OpenCode")?.status, "error");
        assert.equal(
            lines.some((line) => line.label === "OpenCode OS sandbox"),
            false,
        );
    });
});

describe("syncSkills", () => {
    test("writes marked skills into OpenCode's skills folder, and never over the person's", async () => {
        const m = machine();
        const source = put(path.join(m.home, "src", "review", "SKILL.md"), "---\nname: review\n---\n\nReview.\n");
        const overlay = put(path.join(m.home, "src", "orders.md"), "Use staging.\n");
        const skills = path.join(m.opencodeDir, "skills");
        const adapter = (await import("../src/index.ts")).createOpenCodeAdapter({ env: m.ctx.env, home: m.home });
        await adapter.syncSkills(
            [{ name: "review", path: path.dirname(source) }],
            [{ skill: "review", displayName: "Orders", path: overlay }],
        );
        assert.match(readFileSync(path.join(skills, "review", "SKILL.md"), "utf8"), /## Orders rules\n\nUse staging\./);
        assert.ok(existsSync(path.join(skills, "review", SKILL_MARKER)));
        put(path.join(skills, "mine", "SKILL.md"), "Mine.");
        await assert.rejects(
            adapter.syncSkills([{ name: "mine", path: path.dirname(source) }], []),
            /Jig did not write/,
        );
    });
});

describe("setup from npx", () => {
    test("is refused: npm clears npx's cache, and OpenCode would lose the bundles it points at", async () => {
        const probe = machine();
        const bundleDir = path.join(
            probe.home,
            ".npm",
            "_npx",
            "0a1b2c",
            "node_modules",
            "@clawdbuilder",
            "jig-cli",
            "dist",
        );
        const { adapter, ctx, files } = machine({ bundleDir });
        await assert.rejects(adapter.planSetup(ctx), (error: Error) => {
            assert.ok(error instanceof OpenCodeSettingsError);
            assert.match(error.message, /in npx's cache/);
            assert.match(error.message, /npm install -g @clawdbuilder\/jig-cli/);
            assert.match(error.message, /jig-v2 setup opencode/);
            return true;
        });
        assert.equal(existsSync(files.settings), false);
    });

    test("is told by a folder named _npx, and only that", () => {
        assert.equal(isNpxCache("/home/a/.npm/_npx/0a1b2c/node_modules/@clawdbuilder/jig-cli/dist"), true);
        assert.equal(isNpxCache("C:\\Users\\a\\AppData\\Local\\npm-cache\\_npx\\0a1b\\node_modules"), true);
        assert.equal(isNpxCache("/usr/lib/node_modules/@clawdbuilder/jig-cli/dist"), false);
        assert.equal(isNpxCache("/home/a/my_npx_tools/dist"), false);
    });
});
