// The hook from end to end: `handleHook` against a real home and project on disk, then the two bundles the plugin
// ships, each run by a fresh Node with no `node_modules` in reach.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { handleHook } from "../src/index.ts";

const NOW = new Date("2026-03-04T05:06:07.000Z");
const folders: string[] = [];
after(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(): string {
    const folder = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-claude-hook-")));
    folders.push(folder);
    return folder;
}

function put(file: string, text: string): void {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
}

/** A home of its own with a project in it. */
function world(jig?: Record<string, unknown> | string) {
    const home = temporary();
    const project = path.join(home, "work", "orders-api");
    mkdirSync(path.join(project, ".git"), { recursive: true });
    const configDir = path.join(home, ".config", "jig");
    if (jig !== undefined) {
        put(path.join(configDir, "jig.json"), typeof jig === "string" ? jig : JSON.stringify(jig));
    }
    const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        JIG_STATE_DIR: path.join(home, "state"),
    };
    const payload = (tool: string, input: Record<string, unknown>, more: Record<string, unknown> = {}) =>
        JSON.stringify({
            hook_event_name: "PreToolUse",
            session_id: "session-1",
            cwd: project,
            tool_name: tool,
            tool_input: input,
            ...more,
        });
    const call = (tool: string, input: Record<string, unknown>, more: Record<string, unknown> = {}) => {
        const result = handleHook(payload(tool, input, more), { env, home, now: () => NOW });
        assert.equal(result.exitCode, 0);
        if (result.stdout === undefined) return { decision: "allow", reason: "" };
        const { hookSpecificOutput: out } = JSON.parse(result.stdout);
        return { decision: String(out.permissionDecision), reason: String(out.permissionDecisionReason) };
    };
    const records = (): Record<string, unknown>[] =>
        readFileSync(path.join(home, "state", "records", "2026-03-04.jsonl"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
    return { home, project, configDir, env, payload, call, records };
}

describe("handleHook before a call", () => {
    test("lets project reads and writes pass in silence, and asks about a write outside", () => {
        const { home, project, call } = world();
        assert.equal(call("Read", { file_path: path.join(project, "a.ts") }).decision, "allow");
        assert.equal(call("Write", { file_path: path.join(project, "a.ts") }).decision, "allow");
        assert.equal(call("Glob", { pattern: "**/*.ts" }).decision, "allow");
        assert.equal(call("Grep", { pattern: "TODO" }).decision, "allow");
        assert.equal(call("Write", { file_path: path.join(home, "elsewhere.txt") }).decision, "ask");
    });

    test("refuses secrets, however a tool reaches them", () => {
        const { home, call } = world();
        for (const [tool, input] of [
            ["Read", { file_path: path.join(home, ".ssh", "id_ed25519") }],
            ["Read", { file_path: path.join(home, ".claude", ".credentials.json") }],
            ["Grep", { pattern: "key", path: home }],
            ["Glob", { pattern: "../../.aws/*" }],
            ["Glob", { pattern: "~/.ssh/*" }],
        ] as const) {
            assert.equal(call(tool, input).decision, "deny", `${tool} ${JSON.stringify(input)}`);
        }
    });

    test("guards what sets what Claude Code runs, and asks for what it loads", () => {
        const { home, project, call, env } = world();
        env.CLAUDE_PLUGIN_ROOT = path.join(project, "vendored-plugin");
        for (const file of [
            path.join(project, ".claude", "settings.json"),
            path.join(project, ".claude", "settings.local.json"),
            path.join(project, ".claude", "hooks", "run.sh"),
            path.join(project, ".mcp.json"),
            path.join(home, "work", ".mcp.json"),
            path.join(home, ".claude", "settings.json"),
            path.join(home, ".claude", "plugins", "x.json"),
            path.join(home, ".claude.json"),
            path.join(project, "vendored-plugin", "dist", "jig-hook.mjs"),
        ]) {
            const answer = call("Edit", { file_path: file });
            assert.equal(answer.decision, "deny", file);
            assert.match(answer.reason, /guarded/, file);
        }
        assert.equal(call("Read", { file_path: path.join(project, ".claude", "settings.json") }).decision, "allow");
        const notebook = { notebook_path: path.join(home, ".claude", "hooks", "n.ipynb") };
        assert.equal(call("NotebookEdit", notebook).decision, "deny");
        for (const name of ["skills", "agents", "commands"]) {
            const answer = call("Write", { file_path: path.join(project, ".claude", name, "x.md") });
            assert.equal(answer.decision, "ask", name);
        }
    });

    test("follows CLAUDE_CONFIG_DIR while still guarding the default ~/.claude profile", () => {
        const { home, project, call, env } = world();
        env.CLAUDE_CONFIG_DIR = path.join(project, "claude-home");
        assert.equal(call("Write", { file_path: path.join(project, "claude-home", "settings.json") }).decision, "deny");
        const login = path.join(project, "claude-home", ".credentials.json");
        assert.equal(call("Read", { file_path: login }).decision, "deny");
        assert.equal(call("Write", { file_path: path.join(home, ".claude", "settings.json") }).decision, "deny");
        assert.equal(call("Read", { file_path: path.join(home, ".claude", ".credentials.json") }).decision, "deny");
    });

    test("guards jig.json and the company file it extends", () => {
        const { home, configDir, call } = world({ extends: "../../company/policy.json" });
        const company = path.join(home, "company", "policy.json");
        put(company, JSON.stringify({ rules: [{ tool: "WebFetch", decision: "deny" }] }));
        for (const file of [path.join(configDir, "jig.json"), company]) {
            assert.equal(call("Write", { file_path: file }).decision, "deny", file);
            assert.equal(call("Read", { file_path: file }).decision, "allow", file);
        }
        assert.equal(call("WebFetch", { url: "https://example.com" }).decision, "deny", "the company's rule holds");
    });

    test("guards the registered passkeys and the workbench's answers from a file tool, and lets them be read", () => {
        const { home, call } = world();
        const state = path.join(home, "state");
        for (const file of [
            path.join(state, "review", "passkeys.json"),
            path.join(state, "approvals", "answers", "x.json"),
        ]) {
            for (const tool of ["Write", "Edit"]) {
                const answer = call(tool, { file_path: file });
                assert.equal(answer.decision, "deny", `${tool} ${file}`);
                assert.match(answer.reason, /guarded/, file);
            }
            assert.equal(call("Read", { file_path: file }).decision, "allow", file);
        }
    });

    test("blocks a forge write in the shell, wherever it is chained, and lets a read pass", () => {
        const { call } = world();
        const merge = call("Bash", { command: "cd repo && gh pr merge 5" });
        assert.equal(merge.decision, "deny");
        assert.match(merge.reason, /gh pr merge/);
        assert.equal(call("Bash", { command: "gh pr view 5" }).decision, "allow");
        assert.equal(call("Monitor", { command: "gh pr merge 5" }).decision, "deny");
    });

    test("asks before a command leaves the sandbox", () => {
        const answer = world().call("Bash", { command: "ls", dangerouslyDisableSandbox: true });
        assert.equal(answer.decision, "ask");
        assert.match(answer.reason, /outside the sandbox/);
    });

    test("asks about a tool it does not know until a rule allows it", () => {
        const asked = world().call("WebFetch", { url: "https://example.com" });
        assert.equal(asked.decision, "ask");
        assert.match(asked.reason, /WebFetch/);
        const allowed = world({ rules: [{ tool: "WebFetch", decision: "allow" }] });
        assert.equal(allowed.call("WebFetch", { url: "https://example.com" }).decision, "allow");
        const { call } = world();
        assert.equal(call("AskUserQuestion", { questions: [] }).decision, "allow");
        assert.equal(call("EnterWorktree", {}).decision, "allow");
    });

    test("leaves REPL and its own gateway alone, but not a server that only borrows the name", () => {
        const { call } = world();
        assert.equal(call("REPL", { code: "1" }).decision, "allow");
        const server = (source: string) => ({ mcp_server: { name: "plugin:jig:gateway", source } });
        assert.equal(call("mcp__plugin_jig_gateway__jig", {}, server("plugin")).decision, "allow");
        assert.equal(call("mcp__plugin_jig_gateway__jig", {}, server("project")).decision, "ask");
        assert.equal(call("mcp__plugin_jig_gateway__jig", {}).decision, "ask");
    });

    test("reads jig.json where the plugin's option says, and ignores a blank or unfilled option", () => {
        const { home, call, env } = world({ rules: [{ tool: "WebFetch", decision: "deny" }] });
        for (const unset of ["", "  ", `\${user_config.jig_config_dir}`]) {
            env.CLAUDE_PLUGIN_OPTION_JIG_CONFIG_DIR = unset;
            assert.equal(call("WebFetch", {}).decision, "deny", JSON.stringify(unset));
        }
        put(path.join(home, "other", "jig.json"), JSON.stringify({ rules: [{ tool: "WebFetch", decision: "allow" }] }));
        for (const chosen of [path.join(home, "other"), "~/other"]) {
            env.CLAUDE_PLUGIN_OPTION_JIG_CONFIG_DIR = chosen;
            assert.equal(call("WebFetch", {}).decision, "allow", chosen);
        }
    });

    test("fails closed on a broken jig.json: only reads go on", () => {
        const { project, call } = world("{ not json");
        assert.equal(call("Read", { file_path: path.join(project, "a.ts") }).decision, "allow");
        for (const [tool, input] of [
            ["Bash", { command: "ls" }],
            ["Write", { file_path: path.join(project, "a.ts") }],
            ["WebFetch", {}],
        ] as const) {
            const answer = call(tool, input);
            assert.equal(answer.decision, "deny", tool);
            assert.match(answer.reason, /configuration has a problem/, tool);
        }
    });

    test("fails closed on input it cannot read", () => {
        const { env, home } = world();
        for (const text of [
            "",
            "not json",
            "{}",
            JSON.stringify({ hook_event_name: "PreToolUse" }),
            JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {} }),
            JSON.stringify({ hook_event_name: "SomethingElse" }),
        ]) {
            const result = handleHook(text, { env, home });
            assert.equal(result.exitCode, 0, text);
            assert.equal(JSON.parse(result.stdout ?? "{}").hookSpecificOutput?.permissionDecision, "deny", text);
        }
    });

    test("writes a record that names Claude Code's tool and the kind of operation, and none of its arguments", () => {
        const { call, records } = world();
        call("Bash", { command: "gh pr merge 5 --body private-words" });
        call("Bash", { command: "ls private-words" });
        const [denied, allowed] = records();
        assert.partialDeepStrictEqual(denied, {
            kind: "decision",
            session: "session-1",
            tool: "Bash",
            opKind: "shell.exec",
            decision: "deny",
            decisionSource: "rule",
            enforcedBy: "hook",
            agent: "claude-code",
            time: NOW.toISOString(),
        });
        assert.match(String(denied?.reason), /gh pr merge/);
        assert.partialDeepStrictEqual(allowed, { decision: "allow", tool: "Bash" });
        assert.ok(!JSON.stringify(records()).includes("private-words"));
    });

    test("decides the same when the record cannot be written", () => {
        const { home, call, env } = world();
        put(path.join(home, "a-file"), "");
        env.JIG_STATE_DIR = path.join(home, "a-file");
        assert.equal(call("Bash", { command: "gh pr merge 5" }).decision, "deny");
        assert.equal(call("Bash", { command: "ls" }).decision, "allow");
    });

    test("keeps CLAUDE_PROJECT_DIR writable when cwd drifts into a subfolder, and ignores a project dir covering home", () => {
        const { home, project, call, env } = world();
        const nested = path.join(project, "src", "repository");
        const siblingFile = path.join(project, "src", "service", "App.java");
        put(path.join(nested, "Repo.java"), "");
        env.CLAUDE_PROJECT_DIR = project;
        assert.equal(call("Write", { file_path: siblingFile }, { cwd: nested }).decision, "allow");
        assert.equal(call("Write", { file_path: path.join(home, "outside.txt") }, { cwd: nested }).decision, "ask");
        // A CLAUDE_PROJECT_DIR that covers HOME must never silently open HOME to writes.
        env.CLAUDE_PROJECT_DIR = home;
        assert.equal(call("Write", { file_path: path.join(home, "outside.txt") }, { cwd: nested }).decision, "ask");
    });
});

describe("handleHook in an agent the daemon started", () => {
    const RUN = "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e";

    test("refuses what would ask, since nobody is at a screen, and says so in the record", () => {
        const { home, project, env, call, records } = world();
        const outside = { file_path: path.join(home, "elsewhere.txt") };
        assert.equal(call("Write", outside).decision, "ask");
        env.JIG_RUN_ID = RUN;
        env.JIG_TICKET = "abc-12";
        assert.equal(call("Write", { file_path: path.join(project, "a.ts") }).decision, "allow");
        const refused = call("Write", outside);
        assert.equal(refused.decision, "deny");
        const last = records().at(-1) ?? {};
        assert.equal(last.decision, "deny");
        assert.equal(last.decisionSource, "floor");
        assert.equal(last.runId, RUN);
        assert.equal(last.ticket, "ABC-12");
    });

    test("a malformed run id changes nothing", () => {
        const { home, env, call } = world();
        env.JIG_RUN_ID = "not-a-run";
        assert.equal(call("Write", { file_path: path.join(home, "elsewhere.txt") }).decision, "ask");
    });
});

describe("handleHook for the other events", () => {
    test("redacts after a call, and says nothing otherwise", () => {
        const { env, home, payload } = world();
        const token = ["gh", "p_", "b2".repeat(18)].join("");
        const after = (stdout: string) =>
            handleHook(
                payload("Bash", { command: "env" }, { hook_event_name: "PostToolUse", tool_response: { stdout } }),
                { env, home },
            );
        const cleaned = JSON.parse(after(`TOKEN=${token}`).stdout ?? "{}");
        assert.equal(cleaned.hookSpecificOutput.updatedToolOutput.stdout, "TOKEN=[redacted]");
        assert.deepEqual(after("ok"), { exitCode: 0 });
        for (const name of ["SessionStart", "PostToolUseFailure"]) {
            assert.deepEqual(handleHook(JSON.stringify({ hook_event_name: name }), { env, home }), { exitCode: 0 });
        }
    });
});
