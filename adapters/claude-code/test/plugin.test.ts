// What the plugin ships: its manifests, and the two bundles, built into a temporary folder and each run by a fresh Node
// that has no `node_modules` in reach.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { buildClaudePlugin } from "../../../scripts/build-claude-plugin.mjs";
import { manifestProblems } from "../../../scripts/published.mjs";
import { ADAPTER_VERSION } from "../src/index.ts";

const PLUGIN = path.resolve(import.meta.dirname, "..");
const json = (file: string) => JSON.parse(readFileSync(path.join(PLUGIN, file), "utf8"));
const HOOK = `\${CLAUDE_PLUGIN_ROOT}/dist/jig-hook.mjs`;

/** Every folder and file of the adapter, without what npm and the build put there. */
function entries(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === "node_modules") return [];
        const full = path.join(folder, entry.name);
        return entry.isDirectory() ? [full, ...entries(full)] : [full];
    });
}

describe("the plugin's files", () => {
    test("no bin folder anywhere: Claude Code puts a plugin's bin on PATH", () => {
        assert.deepEqual(
            entries(PLUGIN).filter((file) => path.basename(file) === "bin"),
            [],
        );
        assert.equal(json("package.json").bin, undefined);
    });

    test("plugin.json names the hooks, the skills and the gateway", () => {
        const plugin = json(".claude-plugin/plugin.json");
        assert.equal(plugin.name, "jig");
        assert.deepEqual(plugin.author, { name: "Jig Contributors" });
        assert.partialDeepStrictEqual(plugin.userConfig.jig_config_dir, { type: "directory", required: false });
        assert.match(plugin.userConfig.jig_config_dir.description, /~\/\.config\/jig\/jig\.json/);
        assert.deepEqual(plugin.mcpServers.gateway, {
            command: "node",
            args: [
                `\${CLAUDE_PLUGIN_ROOT}/dist/jig-gateway.mjs`,
                "--agent",
                "claude-code",
                "--config-dir",
                `\${user_config.jig_config_dir}`,
            ],
        });
        assert.equal(plugin.skills, "./skills");
        assert.equal(plugin.hooks, "./hooks/hooks.json");
    });

    test("package.json is what npm publishes: the plugin's files, no dependencies, no sources", () => {
        const manifest = json("package.json");
        assert.deepEqual(manifest.files, [
            ".claude-plugin/**",
            "hooks/**",
            "skills/**",
            "dist/**",
            "README.md",
            "LICENSE",
        ]);
        assert.equal(manifest.dependencies, undefined);
        assert.deepEqual(manifestProblems(manifest, "adapters/claude-code"), []);
    });

    test("one version everywhere, and the marketplace lists the plugin", () => {
        const market = json(".claude-plugin/marketplace.json");
        assert.equal(market.name, "clawdbuilder");
        assert.partialDeepStrictEqual(market.plugins, [{ name: "jig", source: "./" }]);
        const manifest = json("package.json");
        const versions = [
            json(".claude-plugin/plugin.json").version,
            market.plugins[0].version,
            ADAPTER_VERSION,
            ...Object.values(manifest.devDependencies),
            JSON.parse(readFileSync(path.join(PLUGIN, "../../package.json"), "utf8")).version,
        ];
        assert.deepEqual([...new Set(versions)], [manifest.version]);
    });

    test("every hook runs the bundle without a shell, and a failing PreToolUse hook blocks", () => {
        const { hooks } = json("hooks/hooks.json");
        assert.deepEqual(Object.keys(hooks), [
            "SessionStart",
            "PreToolUse",
            "PostToolUse",
            "PostToolUseFailure",
            "Stop",
            "SubagentStop",
            "SessionEnd",
        ]);
        for (const [event, groups] of Object.entries<any[]>(hooks)) {
            assert.equal(groups.length, 1);
            const handler = groups[0].hooks[0];
            assert.partialDeepStrictEqual(handler, { type: "command", command: "node", args: [HOOK] }, event);
            assert.equal(handler.onFailure, event === "PreToolUse" ? "block" : undefined, event);
            if (event === "SessionStart") continue;
            // The events that count a session's cost run on no tool, so they have no matcher, and they are short.
            assert.equal(
                groups[0].matcher,
                ["Stop", "SubagentStop", "SessionEnd"].includes(event) ? undefined : "*",
                event,
            );
            assert.equal(handler.timeout, 10, event);
        }
    });

    test("the skill has Agent Skills frontmatter and says what not to do", () => {
        const skill = readFileSync(path.join(PLUGIN, "skills/jig/SKILL.md"), "utf8");
        const [, frontmatter = ""] = /^---\n([\s\S]*?)\n---\n/.exec(skill) ?? [];
        assert.match(frontmatter, /^name: jig$/m);
        const description = /^description: (.+)$/m.exec(frontmatter)?.[1] ?? "";
        assert.ok(description.length > 20 && description.length < 1024);
        assert.match(skill, /action: "status"/);
        assert.match(skill, /Do not retry a call the person declined/);
        assert.match(skill, /`logs`/);
        assert.match(skill, /`jira`/);
        assert.match(skill, /`workflow`/);
        assert.match(skill, /`review`/);
        assert.match(skill, /held by workflow/);
        assert.match(skill, /allowed_domains/);
    });
});

describe("the bundles", () => {
    let root = "";
    let dist = "";
    before(async () => {
        root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-claude-bundle-")));
        dist = path.join(root, "plugin", "dist");
        await buildClaudePlugin({ outDir: dist });
        mkdirSync(path.join(root, "home", "project"), { recursive: true });
    });
    after(() => rmSync(root, { recursive: true, force: true }));

    const environment = () => ({
        PATH: process.env.PATH,
        HOME: path.join(root, "home"),
        XDG_CONFIG_HOME: path.join(root, "home", ".config"),
        JIG_STATE_DIR: path.join(root, "home", "state"),
    });
    const project = () => path.join(root, "home", "project");
    const textOf = (name: string) => readFileSync(path.join(dist, name), "utf8");

    test("import Node's own modules only, and nothing of Pi", () => {
        for (let folder = dist; folder !== path.dirname(folder); folder = path.dirname(folder)) {
            assert.ok(!existsSync(path.join(folder, "node_modules")), `a node_modules is in reach at ${folder}`);
        }
        for (const name of ["jig-hook.mjs", "jig-gateway.mjs"]) {
            const text = textOf(name);
            const imported = [...text.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gm)].map((match) => match[1] ?? "");
            assert.ok(imported.length > 0, name);
            assert.deepEqual(
                imported.filter((specifier) => !isBuiltin(specifier)),
                [],
                name,
            );
            assert.ok(!text.includes("@earendil-works"), name);
        }
    });

    test("the hook bundle holds no network, no Markdown, no MCP and no connector code, and stays small", () => {
        const text = textOf("jig-hook.mjs");
        for (const word of ["node:http", "node:https", "node:net", "node:child_process", "marked"]) {
            assert.ok(!text.includes(word), word);
        }
        assert.ok(!text.includes("@modelcontextprotocol"));
        const connectors = ["git-forge", "createGitForgeConnector", "jig-logs", "connectors/", "createLogsConnector"];
        const jira = ["jig-jira", "createJiraConnector", "jira-preview", "/rest/api/2"];
        const workflow = ["jig-workflow", "createWorkflowConnector", "workflowGate", "planSubmit"];
        const review = ["jig-review", "createReviewConnector", "verifyAssertion", "ReviewServer"];
        for (const word of [...connectors, ...jira, ...workflow, ...review, "query_range", "runGatewayMain"]) {
            assert.ok(!text.includes(word), word);
        }
        // 128 KiB until the git rules (templates, git command reading, protected branches) joined the hook: they are about 55 KiB.
        // The usage events (the price table, the transcript reader and its state) are about 16 KiB of it.
        assert.ok(Buffer.byteLength(text) < 192 * 1024, `the hook bundle is ${Buffer.byteLength(text)} bytes`);
    });

    function runHook(tool: string, input: Record<string, unknown>) {
        const started = performance.now();
        const result = spawnSync(process.execPath, [path.join(dist, "jig-hook.mjs")], {
            cwd: project(),
            env: environment(),
            input: JSON.stringify({
                hook_event_name: "PreToolUse",
                session_id: "bundle",
                cwd: project(),
                tool_name: tool,
                tool_input: input,
            }),
            encoding: "utf8",
            timeout: 10_000,
        });
        return { ...result, ms: performance.now() - started };
    }

    test("the built hook blocks, allows and starts fast", (t) => {
        const blocked = runHook("Bash", { command: "gh pr merge 5" });
        assert.equal(blocked.status, 0, blocked.stderr);
        assert.equal(
            blocked.stdout,
            `${JSON.stringify({
                hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: "deny",
                    permissionDecisionReason:
                        "`gh pr merge` is refused by Jig's shipped rules. Use Jig's `pr` tool. It shows the change before it is sent.",
                },
            })}\n`,
        );
        const reads = [1, 2, 3].map(() => runHook("Read", { file_path: path.join(project(), "a.ts") }));
        for (const read of reads) {
            assert.equal(read.status, 0, read.stderr);
            assert.equal(read.stdout, "");
            assert.equal(read.stderr, "");
        }
        // The best of three, so that a busy machine does not decide. Claude Code gives the hook 10 seconds.
        const fastest = Math.min(...reads.map((read) => read.ms));
        t.diagnostic(`cold start: ${Math.round(fastest)} ms`);
        assert.ok(fastest < 1500, `the hook took ${Math.round(fastest)} ms to start and answer`);
    });

    test("the built hook holds the agent to the git rules of jig.json", () => {
        const file = path.join(root, "home", ".config", "jig", "jig.json");
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(
            file,
            JSON.stringify({
                git: {
                    ticketKeys: ["ABC"],
                    protected: ["main"],
                    commitMessage: { startsWith: "ticket" },
                    branchName: { formats: ["feature/{ticket}"] },
                },
            }),
        );
        try {
            const refused = (command: string): string => {
                const result = runHook("Bash", { command });
                assert.equal(result.status, 0, result.stderr);
                const out = JSON.parse(result.stdout) as {
                    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
                };
                assert.equal(out.hookSpecificOutput.permissionDecision, "deny", command);
                return out.hookSpecificOutput.permissionDecisionReason;
            };
            assert.match(
                refused('git commit -m "wip"'),
                /^Jig refuses this commit: a commit message starts with a ticket, such as ABC-123/,
            );
            assert.match(
                refused("git checkout -b fix-login"),
                /^Jig refuses this new branch: a branch is feature\/<ticket>/,
            );
            assert.match(refused("git push origin main"), /main is a protected branch/);
            const fine = runHook("Bash", { command: 'git commit -m "ABC-1 Fix login"' });
            assert.equal(fine.status, 0, fine.stderr);
            assert.equal(fine.stdout, "");
        } finally {
            rmSync(file, { force: true });
        }
    });

    interface Message {
        id?: number;
        result?: {
            serverInfo?: { name: string; version: string };
            content?: { text: string }[];
            tools?: { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
        };
    }

    /** Starts the gateway, initializes it, asks its status and its tools, and closes its input. */
    async function gatewayStatus(extra: string[]) {
        const child = spawn(process.execPath, [path.join(dist, "jig-gateway.mjs"), ...extra], {
            cwd: project(),
            env: environment(),
            stdio: ["pipe", "pipe", "pipe"],
        });
        const messages: Message[] = [];
        let errors = "";
        let pending = "";
        const send = (message: Record<string, unknown>) =>
            child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
        child.stderr.on("data", (chunk) => {
            errors += chunk;
        });
        child.stdout.on("data", (chunk) => {
            pending += chunk;
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) {
                const message = JSON.parse(line) as Message;
                messages.push(message);
                if (message.id === 1) {
                    send({ method: "notifications/initialized" });
                    send({ id: 2, method: "tools/call", params: { name: "jig", arguments: { action: "status" } } });
                }
                if (message.id === 2) send({ id: 3, method: "tools/list" });
                if (message.id === 3) child.stdin.end();
            }
        });
        send({
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
        });
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
        const code = await new Promise((done) => child.on("close", done));
        clearTimeout(timer);
        assert.equal(code, 0, errors);
        return {
            server: messages.find((message) => message.id === 1)?.result?.serverInfo,
            status: messages.find((message) => message.id === 2)?.result?.content?.[0]?.text ?? "",
            tools: messages.find((message) => message.id === 3)?.result?.tools ?? [],
        };
    }

    test("the built gateway says how it is used", () => {
        const result = spawnSync(process.execPath, [path.join(dist, "jig-gateway.mjs"), "--help"], {
            cwd: project(),
            env: environment(),
            encoding: "utf8",
            timeout: 20_000,
        });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stderr, /usage: jig-gateway/);
        assert.equal(result.stdout, "");
    });

    test("the built gateway serves MCP over stdio with its own version", async () => {
        const { server, status } = await gatewayStatus(["--agent", "claude-code"]);
        assert.deepEqual(server, { name: "jig-gateway", version: ADAPTER_VERSION });
        assert.match(
            status,
            /Tools: jig, pr, release, git, logs, jira, workflow, review, mongo, api, ci, deploy, runtime\n/,
        );
        assert.match(status, /Startup and upstream notes:\n- none/);
    });

    test("the built gateway has pr, release, logs, jira, workflow, review, mongo, api and the three ops tools built in; those that work on a folder have dir", async () => {
        const { tools } = await gatewayStatus([]);
        assert.deepEqual(
            tools.map((tool) => tool.name),
            [
                "jig",
                "pr",
                "release",
                "git",
                "logs",
                "jira",
                "workflow",
                "review",
                "mongo",
                "api",
                "ci",
                "deploy",
                "runtime",
            ],
        );
        assert.deepEqual(tools.map((tool) => tool.name).sort(), [
            "api",
            "ci",
            "deploy",
            "git",
            "jig",
            "jira",
            "logs",
            "mongo",
            "pr",
            "release",
            "review",
            "runtime",
            "workflow",
        ]);
        const byName = new Map(tools.map((tool) => [tool.name, tool.inputSchema.properties]));
        const jira = byName.get("jira");
        assert.ok(jira?.jql && jira.commented, "the jira schema travels with the bundle");
        assert.equal(jira?.dir, undefined);
        for (const name of ["pr", "release", "git"]) assert.ok(byName.get(name)?.dir, name);
        const logs = byName.get("logs");
        assert.ok(logs?.environment, "the logs schema travels with the bundle");
        assert.equal(logs?.dir, undefined);
        const workflow = byName.get("workflow");
        assert.ok(workflow?.ticket && workflow.dir, "the workflow schema travels with the bundle, with dir");
        const review = byName.get("review");
        assert.ok(review?.scope && review.comment && review.dir, "the review schema travels with the bundle, with dir");
        assert.ok(existsSync(path.join(dist, "review-web", "index.html")), "the review page is beside the gateway");
        const mongo = byName.get("mongo");
        assert.ok(mongo?.environment && mongo.action, "the mongo schema travels with the bundle");
        assert.equal(mongo?.dir, undefined);
        const api = byName.get("api");
        assert.ok(api?.action && api.collection && api.request, "the api schema travels with the bundle");
        assert.equal(api?.dir, undefined);
        for (const name of ["ci", "deploy", "runtime"] as const) {
            const ops = byName.get(name);
            assert.ok(ops?.action && ops.service, `the ${name} schema travels with the bundle`);
            assert.equal(ops?.dir, undefined, name);
        }
    });

    test("the built hook records a finished session's cost on Stop, once, and says nothing", () => {
        const transcript = path.join(root, "home", "claude", "projects", "-work", "bundle.jsonl");
        mkdirSync(path.dirname(transcript), { recursive: true });
        const line = {
            type: "assistant",
            timestamp: "2026-12-11T06:32:45.443Z",
            sessionId: "bundle",
            message: {
                id: "msg_1",
                model: "claude-sonnet-5-5",
                usage: {
                    input_tokens: 1000,
                    output_tokens: 100,
                    cache_read_input_tokens: 5000,
                    cache_creation_input_tokens: 2000,
                },
            },
        };
        writeFileSync(transcript, `${JSON.stringify(line)}\n`);
        const stop = () =>
            spawnSync(process.execPath, [path.join(dist, "jig-hook.mjs")], {
                cwd: project(),
                env: environment(),
                input: JSON.stringify({ hook_event_name: "Stop", session_id: "bundle", transcript_path: transcript }),
                encoding: "utf8",
                timeout: 10_000,
            });
        try {
            for (const result of [stop(), stop()]) {
                assert.equal(result.status, 0, result.stderr);
                assert.equal(result.stdout, "");
                assert.equal(result.stderr, "");
            }
            const turns = readdirSync(path.join(environment().JIG_STATE_DIR, "records"))
                .filter((name) => name === "2026-12-11.jsonl")
                .flatMap((name) =>
                    readFileSync(path.join(environment().JIG_STATE_DIR, "records", name), "utf8")
                        .trim()
                        .split("\n"),
                )
                .map((text) => JSON.parse(text))
                .filter((record) => record.kind === "turn");
            assert.equal(turns.length, 1);
            // 1000 input and 100 output at 2 and 10 dollars, 5000 read at 0.10 and 2000 written at 2.50 per million.
            assert.deepEqual(
                [turns[0].agent, turns[0].model, turns[0].messageId, turns[0].costFrom, turns[0].cost],
                ["claude-code", "claude-sonnet-5-5", "msg_1", "prices", 0.0085],
            );
        } finally {
            rmSync(path.join(environment().JIG_STATE_DIR, "records"), { recursive: true, force: true });
            rmSync(path.join(environment().JIG_STATE_DIR, "usage"), { recursive: true, force: true });
        }
    });

    test("the built hook enforces the workflow holds another process wrote, and lets reads go", () => {
        const holds = path.join(environment().JIG_STATE_DIR, "workflow-holds.json");
        mkdirSync(path.dirname(holds), { recursive: true });
        const hold = {
            ticket: "ACME-1",
            workflow: "feature",
            stage: "build",
            until: "tests-pass-at-head",
            calls: ["write", "edit", "git push"],
            repos: [project()],
        };
        writeFileSync(holds, JSON.stringify({ version: 1, holds: [hold] }));
        try {
            const decision = (result: ReturnType<typeof runHook>) =>
                result.stdout === "" ? "allow" : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
            const written = runHook("Write", { file_path: path.join(project(), "a.ts"), content: "x" });
            assert.equal(decision(written), "deny");
            assert.match(
                written.stdout,
                /held by workflow feature on ACME-1 \(stage build\): write in project waits for tests-pass-at-head/,
            );
            assert.equal(decision(runHook("Bash", { command: "git push origin HEAD" })), "deny");
            assert.equal(decision(runHook("Bash", { command: `cd ${project()} && git status` })), "allow");
            assert.equal(decision(runHook("Read", { file_path: path.join(project(), "a.ts") })), "allow");
        } finally {
            rmSync(holds, { force: true });
        }
    });

    test("the built hook refuses a file tool's write to the registered passkeys and the workbench's answers, and lets reads go", () => {
        const state = environment().JIG_STATE_DIR;
        const decision = (result: ReturnType<typeof runHook>) =>
            result.stdout === "" ? "allow" : JSON.parse(result.stdout).hookSpecificOutput.permissionDecision;
        for (const file of [
            path.join(state, "review", "passkeys.json"),
            path.join(state, "approvals", "answers", "x.json"),
        ]) {
            for (const tool of ["Write", "Edit"]) {
                const written = runHook(tool, { file_path: file, content: "{}" });
                assert.equal(decision(written), "deny", `${tool} ${file}`);
                assert.match(written.stdout, /guarded/);
            }
            assert.equal(decision(runHook("Read", { file_path: file })), "allow", file);
        }
    });

    test("an unset config option never makes the gateway read jig.json from the working folder", async () => {
        // A jig.json that the agent could have written in its project.
        writeFileSync(path.join(project(), "jig.json"), "{}");
        const expected = `no settings file at ${path.join(root, "home", ".config", "jig", "jig.json")}`;
        for (const unset of ["", " ", `\${user_config.jig_config_dir}`]) {
            const { status } = await gatewayStatus(["--config-dir", unset]);
            assert.ok(status.includes(expected), `${JSON.stringify(unset)}: ${status}`);
        }
    });

    test("the bundles run from a copy of the plugin folder, as an install does", () => {
        const copy = path.join(root, "installed");
        cpSync(path.join(root, "plugin"), copy, { recursive: true });
        const result = spawnSync(process.execPath, [path.join(copy, "dist", "jig-gateway.mjs"), "--help"], {
            env: environment(),
            encoding: "utf8",
            timeout: 20_000,
        });
        assert.equal(result.status, 0, result.stderr);
    });
});
