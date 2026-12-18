// `doctor` on settings that are missing, right, broken, extended and unpinned; and `setup` from a dry run to removal,
// on a machine of temporary folders.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { GATEWAY_ALLOW_RULE, pluginInstallSteps } from "@clawdbuilder/jig-claude-code";
import { CLI_VERSION } from "../src/version.ts";
import { pinFilePath, savePin } from "@clawdbuilder/jig-gateway";
import type { AgentAdapter, DoctorLine } from "@clawdbuilder/jig-protocol";
import type { RegisteredAdapter } from "../src/index.ts";
import { machine, read, readJson } from "./support.ts";
import type { Machine } from "./support.ts";

type Line = DoctorLine & { agent?: string };

async function doctor(m: Machine, argv: string[] = []) {
    const result = await m.run(["doctor", "--json", ...argv]);
    const report = result.json();
    const lines: Line[] = report.lines;
    const labelled = (label: string) => lines.filter((line) => line.label === label);
    return { code: result.code, report, lines, labelled, text: result.stdout };
}

const orders = (more: Record<string, unknown> = {}) => ({
    command: "orders-mcp",
    environment: "staging",
    readTools: ["lookup"],
    ...more,
});

/** An adapter that is only found, or not. */
function stranger(name: string, found = true, over: Partial<AgentAdapter> = {}): RegisteredAdapter {
    const adapter: AgentAdapter = {
        name,
        detect: async () => (found ? { agent: name } : undefined),
        doctor: async () => [],
        planSetup: async () => [],
        applySetup: async () => {},
        removeSetup: async () => {},
        syncSkills: async () => {},
        ...over,
    };
    return { adapter };
}

describe("doctor", () => {
    test("with no jig.json warns once, says how to set up, and changes nothing", async () => {
        const m = machine();
        const { code, report, labelled } = await doctor(m);
        assert.deepEqual(Object.keys(report), ["schema", "ok", "configFile", "extendsFiles", "agents", "lines"]);
        assert.deepEqual([report.schema, report.configFile, report.extendsFiles], [1, m.files.jig, []]);
        const said = labelled("Jig configuration");
        assert.deepEqual([said.length, said[0]?.status, said[0]?.fix], [1, "warn", "Run `jig setup`"]);
        assert.match((await m.run(["doctor"])).stdout, /Run `jig-v2 setup`/);
        assert.deepEqual(report.agents, [
            { agent: "claude-code", detected: true, version: "2.1.300", configDir: m.claudeDir },
        ]);
        // Claude Code is not set up yet, so its sandbox is an error.
        assert.deepEqual([code, report.ok], [1, false]);
        assert.deepEqual(m.tree(), []);
    });

    test("after setup is clean of errors and exits 0, with warnings", async () => {
        const m = machine();
        const setup = await m.run(["setup", "--yes"]);
        assert.equal(setup.code, 0);
        assert.match(setup.stdout, /`jig-v2 doctor`/);
        const { code, report, lines } = await doctor(m);
        assert.deepEqual(
            lines.filter((line) => line.status === "error"),
            [],
        );
        assert.deepEqual([code, report.ok], [0, true]);
        const human = await m.run(["doctor"]);
        assert.equal(human.code, 0);
        assert.match(human.stdout, /^ok {5}Jig configuration: /m);
        assert.match(human.stdout, /^warn {3}\[claude-code\] Jig plugin: .* is not installed\n {7}fix: /m);
        assert.match(human.stdout, /\n0 errors, \d+ warnings?\n$/);
        assert.doesNotMatch(human.stdout, /\bPi\b|launcher|~\/\.jig/);
    });

    test("warns about enabled desktop notifications without a desktop, and validates the daemon settings", async () => {
        const m = machine();
        m.settings({ daemon: { notifications: { enabled: true } } });
        const found = await doctor(m);
        const said = found.labelled("Desktop notifications");
        assert.equal(said.length, 1, found.text);
        if (process.platform === "linux") {
            assert.equal(said[0]?.status, "warn");
            assert.match(said[0]?.detail ?? "", /DISPLAY, WAYLAND_DISPLAY and DBUS_SESSION_BUS_ADDRESS are not set/);
            assert.match(said[0]?.detail ?? "", /Linux login service omits them/);
        } else if (process.platform === "darwin") {
            assert.match(said[0]?.detail ?? "", /enabled \(osascript\)/);
        }
        m.settings({
            daemon: { notifications: { enabled: "yes" }, watches: { wake: { enabled: true, maxDepth: 0 } } },
        });
        const wrong = await doctor(m);
        assert.equal(wrong.code, 1);
        const problems = wrong.labelled("Daemon settings").map((line) => line.detail ?? "");
        assert.ok(
            problems.some((detail) => /daemon\.notifications\.enabled must be true or false/.test(detail)),
            wrong.text,
        );
        assert.ok(
            problems.some((detail) =>
                /daemon\.watches\.wake\.maxDepth must be a whole number from 1 to 10/.test(detail),
            ),
            wrong.text,
        );
    });

    test("reports a jig.json that is not JSON once, as an error", async () => {
        const m = machine();
        m.settings("{ not json");
        const { code, labelled } = await doctor(m);
        assert.equal(code, 1);
        const said = labelled("Jig configuration");
        assert.equal(said.length, 1);
        assert.equal(said[0]?.status, "error");
        assert.match(said[0]?.detail ?? "", /not valid JSON/);
    });

    test("lists extended files, and reports each problem in them and each one missing", async () => {
        const m = machine();
        const team = m.put(path.join(m.configDir, "team.json"), { maskFields: ["nickname"] });
        m.settings({ extends: "./team.json" });
        let found = await doctor(m, ["--agent", "claude-code"]);
        assert.deepEqual(found.report.extendsFiles, [team]);
        assert.deepEqual(found.labelled("Extended policy file"), [
            { status: "ok", label: "Extended policy file", detail: team },
        ]);
        m.put(team, { rules: "all of them", secrets: { disabledBackends: ["env"] } });
        m.settings({ extends: ["./team.json", "./gone.json"] });
        found = await doctor(m);
        const errors = found.labelled("Jig configuration");
        assert.ok(errors.length >= 3, found.text);
        assert.ok(errors.every((line) => line.status === "error"));
        assert.match(found.text, /gone\.json is not there/);
        assert.deepEqual(found.labelled("Extended policy file"), []);
        assert.equal(found.code, 1);
    });

    test("says which git rules are enforced, and names each one that cannot be read", async () => {
        const m = machine();
        assert.deepEqual((await doctor(m)).labelled("Git rules"), []);
        m.settings({
            git: {
                ticketKeys: ["ABC"],
                protected: ["main", "release/*"],
                branchName: { formats: ["feature/{ticket}"] },
                commitMessage: { startsWith: "ticket" },
            },
        });
        const fine = (await doctor(m)).labelled("Git rules");
        assert.deepEqual(fine, [
            {
                status: "ok",
                label: "Git rules",
                detail: "enforced for agents: branch names, commit messages, 2 protected branches",
            },
        ]);
        m.settings({ git: { branchName: { formats: ["feature/{tikcet}"] }, commitMessage: { startsWith: "word" } } });
        const broken = await doctor(m);
        const lines = broken.labelled("Git rules");
        assert.equal(lines.length, 2);
        assert.ok(lines.every((line) => line.status === "error" && /jig\.json/.test(line.fix ?? "")));
        assert.match(lines.map((line) => line.detail).join("\n"), /git\.branchName\.formats\[0\].*{tikcet}/);
        assert.match(lines.map((line) => line.detail).join("\n"), /git\.commitMessage/);
        assert.equal(broken.code, 1);
    });

    test("says how many models jig.json prices, and warns about a price it leaves out, without failing", async () => {
        const m = machine();
        assert.deepEqual((await doctor(m)).labelled("Usage prices"), []);
        m.settings({
            usage: { prices: { "acme-model-1": { input: 3, output: 15 }, "acme-model-2": { input: 1, output: 2 } } },
        });
        assert.deepEqual((await doctor(m)).labelled("Usage prices"), [
            { status: "ok", label: "Usage prices", detail: "2 models priced by jig.json" },
        ]);
        m.settings({
            usage: {
                prices: { "acme-model-1": { input: -3, output: "free" }, "acme-model-2": { input: 1, output: 2 } },
            },
        });
        const broken = await doctor(m);
        const lines = broken.labelled("Usage prices");
        assert.ok(
            lines.length >= 1 &&
                lines.every((line) => line.status === "warn" && /usage section of jig\.json/.test(line.fix ?? "")),
        );
        assert.match(lines.map((line) => line.detail).join("\n"), /usage\.prices\.acme-model-1\.input/);
        // A warning is not an error: the rest of Jig works, and that model is counted as unpriced.
        assert.deepEqual(
            broken.labelled("Jig configuration").map((line) => line.status),
            ["ok"],
        );
    });

    test("warns about a JIG_CONDITION that records would drop", async () => {
        const m = machine();
        m.env.JIG_CONDITION = "has spaces";
        assert.equal((await doctor(m)).labelled("JIG_CONDITION")[0]?.status, "warn");
    });

    test("says which upstreams are unpinned, pinned or have a pin it cannot read", async () => {
        const m = machine();
        m.put(path.join(m.configDir, "team.json"), { upstreams: { shared: orders({ pin: "tofu" }) } });
        m.settings({ extends: "./team.json", upstreams: { orders: orders() } });
        let found = await doctor(m);
        const strict = found.labelled("Upstream orders")[0];
        assert.deepEqual([strict?.status, strict?.fix], ["warn", "Run `jig pin orders --accept`"]);
        assert.equal(found.labelled("Upstream shared")[0]?.status, "info");

        savePin({
            stateDir: m.stateDir,
            name: "orders",
            tools: [{ name: "lookup", description: "", inputSchema: {} }],
        });
        found = await doctor(m);
        assert.deepEqual(found.labelled("Upstream orders"), [
            { status: "ok", label: "Upstream orders", detail: "its tools are pinned (1 tool)" },
        ]);

        m.put(pinFilePath(m.stateDir, "orders"), "{ cut");
        found = await doctor(m);
        assert.equal(found.labelled("Upstream orders")[0]?.status, "error");
        assert.equal(found.code, 1);
    });

    test("checks the shape of upstreams without quoting a value that may be a secret", async () => {
        const m = machine();
        const pasted = ["pasted", "value", "7f3a9c"].join("-");
        m.settings({ upstreams: { orders: orders({ secretEnv: { TOKEN: pasted }, readTool: ["x"] }) } });
        const { code, labelled, text } = await doctor(m);
        const errors = labelled("Upstreams");
        assert.equal(errors.length, 2, text);
        assert.ok(errors.every((line) => line.status === "error"));
        assert.ok(!text.includes(pasted), text);
        assert.equal(code, 1);
    });

    test("only warns when an extended file's section is not complete on its own", async () => {
        const m = machine();
        m.put(path.join(m.configDir, "team.json"), { upstreams: { orders: { environment: "staging" } } });
        m.settings({ extends: "./team.json" });
        assert.equal((await doctor(m)).labelled("Upstreams")[0]?.status, "warn");
    });

    test("names connectors and never loads one", async () => {
        const m = machine();
        const marker = path.join(m.root, "loaded");
        m.put(
            path.join(m.configDir, "connector.mjs"),
            `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "x");`,
        );
        m.settings({ connectors: { extra: "./connector.mjs" } });
        const found = await doctor(m);
        assert.equal(found.labelled("Connector extra")[0]?.status, "info");
        await m.run(["status"]);
        assert.ok(!existsSync(marker));
        m.settings({ connectors: { extra: 7 } });
        assert.equal((await doctor(m)).labelled("Connectors")[0]?.status, "error");
    });

    test("takes an agent by name, says when none is detected and reports a check that fails", async () => {
        const m = machine();
        assert.equal((await m.run(["doctor", "--agent", "other"])).code, 2);
        const none = [stranger("one", false)];
        const nothing = await m.run(["doctor", "--json"], { adapters: none });
        assert.equal(nothing.code, 0);
        assert.deepEqual(nothing.json().agents, []);
        assert.match(nothing.stdout, /no supported agent was detected \(looked for: one\)/);
        const named = await m.run(["doctor", "--json", "--agent", "one"], { adapters: none });
        assert.deepEqual(named.json().agents, [{ agent: "one", detected: false }]);
        const broken = stranger("two", true, {
            doctor: async () => {
                throw new Error("it broke");
            },
        });
        const failed = await m.run(["doctor"], { adapters: [broken] });
        assert.equal(failed.code, 1);
        assert.match(failed.stdout, /error {2}\[two\] two: could not be checked: it broke/);
    });
});

describe("setup", () => {
    test("--dry-run shows the plan and writes nothing, even with --yes", async () => {
        const m = machine();
        for (const argv of [
            ["setup", "--dry-run"],
            ["setup", "claude-code", "--dry-run", "--yes"],
        ]) {
            const result = await m.run(argv);
            assert.equal(result.code, 0);
            assert.match(result.stdout, /Planned changes for claude-code:/);
            assert.ok(result.stdout.includes(m.files.jig) && result.stdout.includes(m.files.settings));
            assert.match(result.stdout, /Dry run: nothing was changed\./);
        }
        assert.deepEqual(m.tree(), []);
        const json = (await m.run(["setup", "--dry-run", "--json"])).json();
        assert.deepEqual([json.action, json.dryRun, json.applied, json.changes.length], ["install", true, false, 3]);
        assert.deepEqual(Object.keys(json.changes[0]), ["kind", "target", "summary"]);
        // Claude Code installs its plugin itself: setup says how, from npm, at this version.
        assert.deepEqual(json.nextSteps.commands, pluginInstallSteps(CLI_VERSION).commands);
    });

    test("for Claude Code ends with the commands that install its plugin from npm", async () => {
        const m = machine();
        const result = await m.run(["setup", "claude-code", "--yes"]);
        assert.equal(result.code, 0, result.stderr);
        const tail = result.stdout.slice(result.stdout.indexOf("Done."));
        assert.match(tail, /Claude Code installs Jig's plugin itself\. To install it from npm:/);
        for (const command of pluginInstallSteps(CLI_VERSION).commands)
            assert.ok(tail.includes(`  ${command}\n`), command);
        assert.match(tail, /\/plugin install jig@clawdbuilder/);
        const again = await m.run(["setup", "claude-code", "--yes"]);
        assert.match(again.stdout, /already set up[\s\S]*npm install -g @clawdbuilder\/jig-claude-code@/);
        const removed = await m.run(["setup", "claude-code", "--remove", "--yes", "--json"]);
        assert.equal(removed.json().nextSteps, undefined, "removal has nothing left to install");
    });

    test("with no terminal and no --yes refuses with exit 2", async () => {
        const m = machine();
        const result = await m.run(["setup"]);
        assert.equal(result.code, 2);
        assert.match(result.stderr, /Pass --yes to apply without prompting, or --dry-run to inspect\./);
        const json = await m.run(["setup", "--json"]);
        assert.deepEqual([json.code, json.stdout], [2, ""]);
        assert.deepEqual(m.tree(), []);
    });

    test("at a terminal asks: a no changes nothing, a yes applies", async () => {
        const m = machine();
        const no = await m.run(["setup"], { answer: false });
        assert.deepEqual([no.code, no.asked], [1, ["Apply 3 changes?"]]);
        assert.deepEqual(m.tree(), []);
        const yes = await m.run(["setup", "--json"], { answer: true });
        assert.equal(yes.code, 0);
        assert.equal(yes.json().applied, true);
        assert.match(yes.stderr, /Planned changes for claude-code:/, "the one who is asked sees what about");
        assert.ok(existsSync(m.files.jig) && existsSync(m.files.settings));
    });

    test("--yes applies without a question, and a second run finds nothing to change", async () => {
        const m = machine();
        const first = await m.run(["setup", "claude-code", "-y"]);
        assert.deepEqual([first.code, first.asked], [0, []]);
        assert.equal(readJson(m.files.settings).sandbox.enabled, true);
        const before = [read(m.files.jig), read(m.files.settings), read(m.files.list)];
        for (const argv of [["setup", "--yes"], ["setup"], ["setup", "--dry-run"]]) {
            const again = await m.run(argv);
            assert.equal(again.code, 0);
            assert.match(again.stdout, /already set up for claude-code\. Nothing to change/);
        }
        assert.deepEqual([read(m.files.jig), read(m.files.settings), read(m.files.list)], before);
    });

    test("allows the gateway's tools only with --allow-gateway-tools, also after a first setup", async () => {
        const m = machine();
        await m.run(["setup", "--yes"]);
        assert.ok(!read(m.files.settings).includes(GATEWAY_ALLOW_RULE));
        const result = await m.run(["setup", "--yes", "--allow-gateway-tools"]);
        assert.equal(result.code, 0, result.stderr);
        assert.deepEqual(readJson(m.files.settings).permissions.allow, [GATEWAY_ALLOW_RULE]);
    });

    test("allows sandbox network hosts only with --allow-domain, and removes them cleanly", async () => {
        const m = machine();
        await m.run(["setup", "--yes"]);
        assert.equal(readJson(m.files.settings).sandbox.network, undefined);
        const result = await m.run([
            "setup",
            "--yes",
            "--allow-domain",
            "GitHub.com",
            "--allow-domain",
            "github.com",
            "--allow-domain",
            "*.gitlab.com",
        ]);
        assert.equal(result.code, 0, result.stderr);
        assert.deepEqual(readJson(m.files.settings).sandbox.network.allowedDomains, ["github.com", "*.gitlab.com"]);
        const removed = await m.run(["setup", "--remove", "--yes"]);
        assert.equal(removed.code, 0, removed.stderr);
        assert.ok(!existsSync(m.files.settings));
    });

    test("--remove takes out what was applied and keeps what was the person's", async () => {
        const m = machine();
        const mine = { theme: "dark", permissions: { deny: ["Read(~/mine)"] } };
        m.put(m.files.settings, mine);
        await m.run(["setup", "--yes", "--allow-gateway-tools"]);
        const applied = [read(m.files.jig), read(m.files.settings), read(m.files.list)];

        const dry = await m.run(["setup", "--remove", "--dry-run"]);
        assert.equal(dry.code, 0);
        assert.match(dry.stdout, /Setup of claude-code to take out:\n {2}undo /);
        const refused = await m.run(["setup", "--remove"]);
        assert.equal(refused.code, 2);
        assert.match(refused.stderr, /Pass --yes/);
        const declined = await m.run(["setup", "--remove"], { answer: false });
        assert.deepEqual([declined.code, declined.asked], [1, ["Take these out?"]]);
        assert.deepEqual([read(m.files.jig), read(m.files.settings), read(m.files.list)], applied);

        const removed = await m.run(["setup", "--remove", "--yes", "--json"]);
        assert.equal(removed.code, 0, removed.stderr);
        assert.deepEqual([removed.json().action, removed.json().applied], ["remove", true]);
        assert.deepEqual(readJson(m.files.settings), mine);
        assert.ok(!existsSync(m.files.jig) && !existsSync(m.files.list));
        const again = await m.run(["setup", "--remove", "--yes"]);
        assert.equal(again.code, 0);
        assert.match(again.stdout, /Nothing to remove/);
    });

    test("--remove works when the agent is no longer detected", async () => {
        const m = machine();
        await m.run(["setup", "--yes"]);
        const gone = m.adapters(null);
        const result = await m.run(["setup", "--remove", "--yes"], { adapters: gone });
        assert.equal(result.code, 0, result.stderr);
        assert.ok(!existsSync(m.files.list));
    });

    test("needs one agent: unknown, none or several are refused with exit 2", async () => {
        const m = machine();
        const cases: [string[], RegisteredAdapter[], RegExp][] = [
            [
                ["setup", "other"],
                m.adapters(),
                /unknown agent "other"; the agents are: claude-code, pi, opencode, codex$/m,
            ],
            [
                ["setup"],
                m.adapters(null),
                /no supported agent was detected; name one of claude-code, pi, opencode, codex$/m,
            ],
            [["setup"], [stranger("one"), stranger("two")], /more than one agent: name one of one, two/],
            [["setup", "one", "--allow-gateway-tools"], [stranger("one")], /one has no --allow-gateway-tools option/],
            [["setup", "one", "--allow-domain", "github.com"], [stranger("one")], /one has no --allow-domain option/],
            [["setup", "one", "--remove"], [stranger("one")], /cannot be removed by this command/],
            [["setup", "--remove", "--allow-gateway-tools"], m.adapters(), /does not go with --remove/],
            [["setup", "--remove", "--allow-domain", "github.com"], m.adapters(), /does not go with --remove/],
            [["setup", "--allow-domain", "*"], m.adapters(), /invalid --allow-domain/],
            [["setup", "--allow-domain", "https://github.com"], m.adapters(), /invalid --allow-domain/],
            [["setup", "--allow-domain", "github.com:22"], m.adapters(), /invalid --allow-domain/],
        ];
        for (const [argv, adapters, message] of cases) {
            const result = await m.run([...argv, "--yes"], { adapters });
            assert.equal(result.code, 2, argv.join(" "));
            assert.match(result.stderr, message);
        }
        assert.deepEqual(m.tree(), []);
    });

    test("writes jig.json in the folder --config-dir names, and warns about settings with a problem", async () => {
        const m = machine();
        const other = path.join(m.root, "elsewhere");
        assert.equal((await m.run(["setup", "--yes", "--config-dir", other])).code, 0);
        assert.ok(existsSync(path.join(other, "jig.json")) && !existsSync(m.files.jig));
        m.settings({ rules: 4 });
        assert.match((await m.run(["setup", "--dry-run"])).stderr, /warning: jig\.json has problems/);
    });
});
