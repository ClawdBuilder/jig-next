// Claude Code, Pi, OpenCode and Codex side by side, from one `jig.json` and the file it extends: one doctor, one status,
// a setup of each in one setup list, and one skill sync into all four.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { CLI_VERSION } from "../src/version.ts";
import { HEAVY_MODULES, loadedBy } from "./module-audit.ts";
import { machine, read, readJson } from "./support.ts";
import type { Machine } from "./support.ts";

const JIG = `npm:@clawdbuilder/jig-pi@${CLI_VERSION}`;

/** The four agents installed, your `jig.json` extending a company file that names a skill and its overlay. */
function all() {
    const m = machine();
    m.put(path.join(m.root, "company/skills/review/SKILL.md"), "---\nname: review\n---\n\nCompany review.\n");
    m.put(path.join(m.root, "company/overlays/orders.md"), "Use the staging orders service.\n");
    m.put(path.join(m.root, "company/jig.json"), {
        maskFields: ["nickname"],
        skills: {
            sources: [{ name: "review", path: path.join(m.root, "company/skills/review") }],
            overlays: [
                { skill: "review", displayName: "Orders", path: path.join(m.root, "company/overlays/orders.md") },
            ],
        },
    });
    const adapters = m.adapters("2.1.300", "1.7.2", "2.0.27", "0.25.0");
    const run: Machine["run"] = (argv, options = {}) => m.run(argv, { adapters, ...options });
    const extend = () => m.settings({ extends: path.join(m.root, "company/jig.json") });
    const listed = () => Object.keys(readJson(m.files.list).agents).sort();
    return { ...m, run, extend, listed };
}

/** Doctor errors, but for the bundles OpenCode's loader points at: they are there once `npm run build:opencode` ran. */
const errorsOf = (lines: any[]) =>
    lines.filter(
        (line) =>
            line.status === "error" &&
            !(line.agent === "opencode" && /OpenCode plugin|Jig gateway|OpenCode sandbox shell/.test(line.label)),
    );

describe("Claude Code, Pi, OpenCode and Codex side by side", () => {
    test("doctor and status report all four, and say what the shared settings are once", async () => {
        const m = all();
        m.extend();
        const report = (await m.run(["doctor", "--json"])).json();
        assert.deepEqual(report.agents, [
            { agent: "claude-code", detected: true, version: "2.1.300", configDir: m.claudeDir },
            { agent: "pi", detected: true, version: "1.7.2", configDir: m.piDir },
            { agent: "opencode", detected: true, version: "2.0.27", configDir: m.opencodeDir },
            { agent: "codex", detected: true, version: "0.25.0", configDir: m.codexDir },
        ]);
        assert.equal(report.lines.filter((line: any) => line.label === "Jig configuration").length, 1);
        assert.deepEqual(
            report.lines.filter((line: any) => line.agent === "pi").map((line: any) => [line.status, line.label]),
            [
                ["ok", "Pi"],
                ["ok", "Pi OS sandbox"],
                ["warn", "Pi settings"],
            ],
        );
        assert.deepEqual(
            report.lines.filter((line: any) => line.agent === "opencode").map((line: any) => [line.status, line.label]),
            [
                ["ok", "OpenCode"],
                ["ok", "OpenCode OS sandbox"],
                ["warn", "OpenCode auto-approve & repo plugins"],
                ["warn", "OpenCode plugin"],
                ["warn", "OpenCode MCP server"],
            ],
        );
        const status = await m.run(["status"]);
        assert.match(
            status.stdout,
            /^agent +claude-code 2\.1\.300: detected\nagent +pi 1\.7\.2: detected\nagent +opencode 2\.0\.27: detected\nagent +codex 0\.25\.0: detected$/m,
        );
        assert.match(status.stdout, /^extends +.*company\/jig\.json$/m);
        const json = (await m.run(["status", "--json"])).json();
        assert.deepEqual(
            json.agents.map((agent: any) => agent.agent),
            ["claude-code", "pi", "opencode", "codex"],
        );
    });

    test("doctor takes Pi by name, and shows the hint about an older jig.json", async () => {
        const m = all();
        m.put(path.join(m.piDir, "jig.json"), "{}");
        const found = await m.run(["doctor", "--agent", "pi"]);
        assert.equal(found.code, 0, found.stdout);
        assert.match(found.stdout, /^warn {3}\[pi\] Legacy jig\.json: .*\n {7}fix: Copy /m);
        assert.doesNotMatch(found.stdout, /\[claude-code\]/);
    });

    test("setup needs a name, then each agent's setup goes into the one list and comes out alone", async () => {
        const m = all();
        const unnamed = await m.run(["setup", "--yes"]);
        assert.equal(unnamed.code, 2);
        assert.match(unnamed.stderr, /more than one agent: name one of claude-code, pi, opencode, codex/);
        assert.deepEqual(
            await m.run(["setup", "pi", "--allow-gateway-tools", "--yes"]).then((result) => result.code),
            2,
        );
        const domain = await m.run(["setup", "opencode", "--allow-domain", "github.com", "--yes"]);
        assert.equal(domain.code, 2);
        assert.match(domain.stderr, /opencode has no --allow-domain option/);

        const pi = await m.run(["setup", "pi", "--yes"]);
        assert.equal(pi.code, 0, pi.stderr);
        assert.deepEqual(readJson(m.files.piSettings), { packages: [JIG] });
        const claude = await m.run(["setup", "claude-code", "--yes"]);
        assert.equal(claude.code, 0, claude.stderr);
        const opencode = await m.run(["setup", "opencode", "--allow-gateway-tools", "--yes"]);
        assert.equal(opencode.code, 0, opencode.stderr);
        const settings = readJson(m.files.opencodeSettings);
        assert.equal(settings.mcp.servers.jig.command.includes("--no-look-approval"), true);
        assert.deepEqual(
            settings.permissions.map((rule: any) => rule.action),
            ["jig_jig", "jig_pr", "jig_release", "jig_git", "jig_logs", "jig_jira", "jig_workflow", "jig_review"],
        );
        assert.ok(existsSync(path.join(m.opencodeDir, "plugins", "jig.js")));
        assert.ok(existsSync(path.join(m.opencodeDir, "jig-sh")));
        const codex = await m.run(["setup", "codex", "--yes"]);
        assert.equal(codex.code, 0, codex.stderr);
        assert.match(read(m.files.codexConfig), /# BEGIN JIG MANAGED\n\[mcp_servers\.jig\]/);
        assert.match(read(m.files.codexConfig), /jig-gateway\.mjs/);
        assert.deepEqual(m.listed(), ["claude-code", "codex", "opencode", "pi"]);
        assert.equal(read(m.files.jig), "{}\n");
        for (const name of ["pi", "claude-code", "opencode", "codex"]) {
            assert.match((await m.run(["setup", name, "--yes"])).stdout, /Nothing to change/, name);
        }
        assert.deepEqual(errorsOf((await m.run(["doctor", "--json"])).json().lines), []);

        const which = await m.run(["setup", "--remove", "--yes"]);
        assert.equal(which.code, 2);
        assert.match(which.stderr, /more than one agent is set up: name one of claude-code, pi, opencode, codex/);
        const claudeSettings = read(m.files.settings);
        assert.equal((await m.run(["setup", "pi", "--remove", "--yes"])).code, 0);
        assert.deepEqual(m.listed(), ["claude-code", "codex", "opencode"]);
        assert.ok(!existsSync(m.files.piSettings));
        assert.equal(read(m.files.settings), claudeSettings);
        assert.equal((await m.run(["setup", "opencode", "--remove", "--yes"])).code, 0);
        assert.deepEqual(m.listed(), ["claude-code", "codex"]);
        assert.ok(!existsSync(m.files.opencodeSettings));
        assert.ok(!existsSync(path.join(m.opencodeDir, "plugins", "jig.js")));
        assert.equal((await m.run(["setup", "codex", "--remove", "--yes"])).code, 0);
        assert.deepEqual(m.listed(), ["claude-code"]);
        assert.ok(!existsSync(m.files.codexConfig));
        assert.equal((await m.run(["setup", "--remove", "--yes"])).code, 0);
        for (const file of [m.files.list, m.files.settings, m.files.codexConfig, m.files.jig]) {
            assert.ok(!existsSync(file), file);
        }
    });

    test("one skills sync copies the extended skill and its overlay into all four", async () => {
        const m = all();
        m.extend();
        const result = await m.run(["skills", "sync", "--json"]);
        assert.equal(result.code, 0, result.stderr);
        assert.deepEqual(result.json().agents, [
            { agent: "claude-code", ok: true },
            { agent: "pi", ok: true },
            { agent: "opencode", ok: true },
            { agent: "codex", ok: true },
        ]);
        for (const folder of [m.claudeDir, m.piDir, m.opencodeDir, m.codexDir]) {
            assert.match(
                read(path.join(folder, "skills/review/SKILL.md")),
                /Company review\.\n\n## Orders rules\n\nUse the staging orders service\./,
            );
        }
    });

    test("a skill of the person's in one agent does not keep the other from being synced", async () => {
        const m = all();
        m.extend();
        const mine = m.put(path.join(m.piDir, "skills/review/SKILL.md"), "Mine.");
        const result = await m.run(["skills", "sync"]);
        assert.equal(result.code, 1);
        assert.match(result.stderr, /were not synced into pi: .*Jig did not write/);
        assert.match(result.stdout, /into claude-code:/);
        assert.equal(read(mine), "Mine.");
        assert.ok(existsSync(path.join(m.claudeDir, "skills/review/SKILL.md")));
    });

    test("with the four adapters at work, a new process loads no Pi, OpenCode plugin, MCP, node:http or marked", () => {
        const m = all();
        m.extend();
        // No real program is run: PATH holds none, and the folders alone make the agents detected.
        const empty = path.join(m.root, "no-programs");
        for (const folder of [empty, m.claudeDir, m.piDir, m.opencodeDir, m.codexDir]) mkdirSync(folder);
        m.env.PATH = empty;
        const commands = [
            ["doctor"],
            ["status"],
            ["setup", "pi", "--yes"],
            ["setup", "claude-code", "--yes"],
            ["setup", "opencode", "--yes"],
            ["setup", "codex", "--yes"],
            ["doctor"],
            ["skills", "sync"],
            ["setup", "pi", "--remove", "--yes"],
            ["setup", "opencode", "--remove", "--yes"],
            ["setup", "codex", "--remove", "--yes"],
        ];
        const loaded = loadedBy(commands, m.env, m.cwd);
        for (const adapter of ["pi", "claude-code", "opencode", "codex"]) {
            for (const part of ["doctor", "setup", "skills"]) {
                assert.ok(
                    loaded.some((url) => url.endsWith(`/adapters/${adapter}/src/${part}.ts`)),
                    `${adapter} ${part}`,
                );
            }
        }
        assert.deepEqual(
            loaded.filter(
                (url) =>
                    HEAVY_MODULES.test(url) || /\/adapters\/opencode\/src\/(plugin|plugin-main|gateway-main)/.test(url),
            ),
            [],
        );
        // The commands did their work in that process, for all four.
        for (const folder of [m.claudeDir, m.piDir, m.opencodeDir, m.codexDir]) {
            assert.ok(existsSync(path.join(folder, "skills/review/SKILL.md")));
        }
        assert.deepEqual(m.listed(), ["claude-code"]);
    });
});
