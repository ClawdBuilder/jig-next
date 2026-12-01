// Claude Code's payloads in Jig's terms: each tool's operation, what the hook leaves alone, and what it takes out of a
// result.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { classifyOperation, createRedactor } from "@clawdbuilder/jig-policy";
import {
    askOutput,
    claudeDeclarations,
    cleanPostToolOutput,
    denyOutput,
    globFolder,
    isOutOfScope,
    parsePayload,
    replacementOutput,
    toolEventOf,
    translateOperation,
} from "../src/index.ts";
import type { ToolEvent } from "../src/index.ts";

const CWD = "/work/orders-api";
const event = (name: string, input: Record<string, unknown> = {}, more: Partial<ToolEvent> = {}): ToolEvent => ({
    name,
    input,
    cwd: CWD,
    ...more,
});
const translated = (name: string, input: Record<string, unknown>) => translateOperation(event(name, input));
// Built from parts, so that no line of this file looks like a secret.
const TOKEN = ["gh", "p_", "a1".repeat(18)].join("");

describe("parsePayload and toolEventOf", () => {
    const payload = (more: Record<string, unknown>) =>
        parsePayload(JSON.stringify({ hook_event_name: "PreToolUse", ...more }));

    test("refuses what is not a payload, without quoting it", () => {
        for (const text of ["", "{", "[]", "null", "7", '"x"', "{}", '{"hook_event_name":""}']) {
            assert.throws(() => parsePayload(text), TypeError, text);
        }
        assert.throws(
            () => parsePayload(`{"token": "${TOKEN}"`),
            (error: Error) => !error.message.includes(TOKEN),
        );
    });

    test("reads a tool event, the server of an MCP tool and the result", () => {
        const read = toolEventOf(
            payload({
                tool_name: "mcp__docs__search",
                tool_input: { q: "x" },
                cwd: CWD,
                tool_response: "found",
                mcp_server: { name: "docs", source: "user" },
            }),
        );
        assert.deepEqual(read, {
            name: "mcp__docs__search",
            input: { q: "x" },
            cwd: CWD,
            response: "found",
            mcpServer: { name: "docs", source: "user" },
        });
    });

    test("refuses a tool event with no name, no input or no absolute working folder", () => {
        const whole = { tool_name: "Read", tool_input: {}, cwd: CWD };
        for (const broken of [
            { ...whole, tool_name: 3 },
            { ...whole, tool_input: "x" },
            { ...whole, tool_input: undefined },
            { ...whole, cwd: undefined },
            { ...whole, cwd: "relative/folder" },
        ]) {
            assert.throws(() => toolEventOf(payload(broken)), TypeError, JSON.stringify(broken));
        }
    });
});

describe("translateOperation", () => {
    test("file tools keep Claude Code's name and the path they name", () => {
        const file = "/work/orders-api/a.ts";
        assert.deepEqual(translated("Read", { file_path: file }), {
            kind: "file.read",
            rawTool: "Read",
            path: file,
            cwd: CWD,
        });
        for (const name of ["Write", "Edit"]) {
            assert.deepEqual(translated(name, { file_path: file }), {
                kind: "file.write",
                rawTool: name,
                path: file,
                cwd: CWD,
            });
        }
        assert.deepEqual(translated("NotebookEdit", { notebook_path: "/n.ipynb" }), {
            kind: "file.write",
            rawTool: "NotebookEdit",
            path: "/n.ipynb",
            cwd: CWD,
        });
        assert.deepEqual(translated("Read", {}), { kind: "file.read", rawTool: "Read", cwd: CWD });
    });

    test("searches name the folder they search", () => {
        assert.deepEqual(translated("Grep", { pattern: "TODO" }), {
            kind: "file.search",
            rawTool: "Grep",
            path: CWD,
            cwd: CWD,
        });
        assert.equal((translated("Grep", { pattern: "x", path: "/srv" }) as { path: string }).path, "/srv");
        assert.deepEqual(translated("Glob", { pattern: "src/**/*.ts" }), {
            kind: "file.search",
            rawTool: "Glob",
            path: `${CWD}/src`,
            cwd: CWD,
        });
    });

    test("globFolder follows a pattern out of its folder", () => {
        const cases: [string | undefined, string | undefined, string][] = [
            [undefined, undefined, CWD],
            [undefined, "**/*.ts", CWD],
            ["/srv", "*.md", "/srv"],
            ["/srv/", "docs/*.md", "/srv/docs"],
            [undefined, "../../.ssh/*", `${CWD}/../../.ssh`],
            ["/srv", "/home/dev/.aws/*", "/home/dev/.aws"],
            [undefined, "/**/id_rsa", "/"],
            [undefined, "~/.ssh/*", "~/.ssh"],
            [undefined, "~", "~"],
            [undefined, "config/app.json", `${CWD}/config/app.json`],
            [undefined, "src/{a,b}/*.ts", `${CWD}/src`],
        ];
        for (const [folder, pattern, expected] of cases) {
            assert.equal(globFolder(folder, pattern, CWD), expected, `${folder} + ${pattern}`);
        }
    });

    test("Bash and Monitor are the shell, and say when they leave the sandbox", () => {
        for (const name of ["Bash", "Monitor"]) {
            assert.deepEqual(translated(name, { command: "ls" }), {
                kind: "shell.exec",
                rawTool: name,
                command: "ls",
                unsandboxed: false,
                cwd: CWD,
            });
        }
        const out = translated("Bash", { command: "ls", dangerouslyDisableSandbox: true });
        assert.equal((out as { unsandboxed: boolean }).unsandboxed, true);
        assert.equal(translated("Monitor", { ws: { url: "wss://example.com" } }).kind, "tool.call");
    });

    test("every other tool is a tool call under its own name, never a Pi tool's", () => {
        for (const name of ["WebFetch", "PowerShell", "mcp__docs__search", "AskUserQuestion", "SomethingNew"]) {
            assert.deepEqual(translated(name, { a: 1 }), {
                kind: "tool.call",
                rawTool: name,
                input: { a: 1 },
                cwd: CWD,
            });
        }
    });

    test("declares Claude Code's own tools and leaves the rest unknown", () => {
        const declarations = claudeDeclarations();
        const classed = (name: string) => classifyOperation(translated(name, {}), { declarations });
        const reads =
            "AskUserQuestion ToolSearch TodoWrite EnterPlanMode ExitPlanMode Skill TaskStop SendMessage".split(" ");
        reads.push("Agent", "Workflow", "ListAgents", "ReportFindings", "ScheduleWakeup", "Poll", "SubagentHandback");
        assert.equal(reads.length, 15);
        for (const name of reads) {
            assert.deepEqual([classed(name).environment, classed(name).effect], ["local", "read"], name);
        }
        for (const name of ["EnterWorktree", "ExitWorktree"]) {
            assert.deepEqual([classed(name).environment, classed(name).effect], ["local", "write"], name);
        }
        assert.equal(declarations.size, 17);
        for (const name of ["WebFetch", "WebSearch", "mcp__docs__search"]) {
            assert.equal(classed(name).source, "unknown", name);
        }
    });
});

describe("isOutOfScope", () => {
    const own = { name: "plugin:jig:gateway", source: "plugin" };
    test("only REPL and this plugin's gateway, as Claude Code names its source", () => {
        assert.equal(isOutOfScope(event("REPL")), true);
        assert.equal(isOutOfScope(event("mcp__plugin_jig_gateway__jig", {}, { mcpServer: own })), true);
        for (const mcpServer of [
            undefined,
            { ...own, source: "user" },
            { ...own, source: "project" },
            { name: "plugin:other:gateway", source: "plugin" },
        ]) {
            const call = event("mcp__plugin_jig_gateway__jig", {}, mcpServer === undefined ? {} : { mcpServer });
            assert.equal(isOutOfScope(call), false, JSON.stringify(mcpServer));
        }
        assert.equal(isOutOfScope(event("Bash")), false);
    });
});

describe("hook output", () => {
    test("deny, ask and replacement are Claude Code's shapes", () => {
        for (const [output, decision] of [
            [denyOutput("why"), "deny"],
            [askOutput("why"), "ask"],
        ] as const) {
            assert.deepEqual(JSON.parse(output), {
                hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: decision,
                    permissionDecisionReason: "why",
                },
            });
        }
        assert.deepEqual(JSON.parse(replacementOutput({ a: 1 })), {
            hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: { a: 1 } },
        });
    });
});

describe("cleanPostToolOutput", () => {
    const clean = (name: string, response: unknown, more: Partial<ToolEvent> = {}) => {
        const output = cleanPostToolOutput(event(name, {}, { response, ...more }), createRedactor());
        return output === undefined ? undefined : JSON.parse(output).hookSpecificOutput.updatedToolOutput;
    };
    const bash = (stdout: string, stderr = "") => ({ stdout, stderr, interrupted: false, isImage: false });

    test("redacts Bash's stdout and stderr and keeps the shape", () => {
        assert.deepEqual(
            clean("Bash", bash(`token ${TOKEN}`, `bad ${TOKEN}`)),
            bash("token [redacted]", "bad [redacted]"),
        );
        assert.equal(clean("Bash", bash("nothing to hide")), undefined);
    });

    test("leaves an image's bytes, other built-in tools and a missing result alone", () => {
        assert.equal(clean("Bash", { ...bash(TOKEN), isImage: true }), undefined);
        assert.equal(clean("Read", { content: TOKEN }), undefined);
        assert.equal(clean("Bash", undefined), undefined);
    });

    test("redacts an MCP tool's text, blocks and structured content", () => {
        assert.equal(clean("mcp__docs__get", `a ${TOKEN}`), "a [redacted]");
        const image = { type: "image", data: TOKEN, mimeType: "image/png" };
        assert.deepEqual(clean("mcp__docs__get", [{ type: "text", text: TOKEN }, image]), [
            { type: "text", text: "[redacted]" },
            image,
        ]);
        assert.deepEqual(clean("mcp__docs__get", { content: [image], structuredContent: { key: TOKEN } }), {
            content: [image],
            structuredContent: { key: "[redacted]" },
        });
        assert.equal(clean("mcp__docs__get", [{ type: "text", text: "plain" }]), undefined);
    });

    test("leaves this plugin's gateway to the gateway", () => {
        const mcpServer = { name: "plugin:jig:gateway", source: "plugin" };
        assert.equal(clean("mcp__plugin_jig_gateway__jig", TOKEN, { mcpServer }), undefined);
    });

    test("withholds a result it cannot check", () => {
        let deep: unknown = TOKEN;
        for (let level = 0; level < 200; level++) deep = [{ inner: deep }];
        assert.match(String(clean("mcp__docs__get", deep)), /withheld/);
    });
});
