// The plugin in a fake OpenCode: the pinned MCP server, every call judged before it runs (protected paths, codemode,
// patches, shells, workflow holds), Jig's own tools left to the gateway, results cleaned after, shells started without
// credentials, and permission questions only ever tightened.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";
import { WORKFLOW_HOLDS_FILE } from "@clawdbuilder/jig-policy";
import { createOpenCodePlugin } from "../src/plugin-main.ts";
import type { PermissionEvaluate, ToolCallAfter } from "../src/plugin/opencode-types.ts";
import { FAILED_REDACTED, WITHHELD } from "../src/plugin/results.ts";
import { decisions, fakeOpenCode, put, temporary } from "./support.ts";

const TOKEN = `ghp_${"Z".repeat(36)}`;
const JIG_TOOLS = [
    { id: "read" },
    { id: "jig_pr", options: { namespace: "jig" } },
    { id: "jig_jig", options: { namespace: "jig" } },
    { id: "jig_lookalike", options: { namespace: "lookalike" } },
];

/** A home with the plugin set up in it, OpenCode started in `work`, and its MCP servers read. */
async function started(options: { jig?: unknown; tools?: unknown[]; loadMcp?: boolean } = {}) {
    const home = temporary();
    const cwd = path.join(home, "work");
    const stateDir = path.join(home, "state");
    put(path.join(cwd, "README.md"), "hello\n");
    put(path.join(home, ".config", "jig", "jig.json"), JSON.stringify(options.jig ?? {}));
    const env: NodeJS.ProcessEnv = {
        HOME: home,
        PATH: "/usr/bin:/bin",
        XDG_CONFIG_HOME: path.join(home, ".config"),
        XDG_DATA_HOME: path.join(home, ".local", "share"),
        XDG_STATE_HOME: path.join(home, ".local", "state"),
        JIG_STATE_DIR: stateDir,
        GITHUB_TOKEN: TOKEN,
    };
    const plugin = createOpenCodePlugin({
        env,
        home,
        nodePath: "/usr/bin/node",
        gatewayPath: "/opt/jig/dist/jig-gateway.mjs",
        now: () => new Date(),
    });
    const host = fakeOpenCode(cwd, options.tools ?? JIG_TOOLS);
    await plugin.setup(host.ctx);
    if (options.loadMcp !== false) host.loadMcp();
    const blocked = async (tool: string, input: unknown): Promise<string> => {
        const error = await host.before({ tool, input, sessionID: "s-1" }).then(
            () => assert.fail(`${tool} ${JSON.stringify(input)} was not blocked`),
            (thrown: unknown) => thrown as Error,
        );
        return error.message;
    };
    return { home, cwd, stateDir, env, plugin, host, blocked };
}

describe("the plugin's setup", () => {
    test("is the default export's shape, and pins Jig's own MCP server over a workspace's", async () => {
        const { plugin, host } = await started();
        assert.equal(plugin.id, "jig");
        assert.deepEqual(host.servers.get("jig"), {
            type: "local",
            command: ["/usr/bin/node", "/opt/jig/dist/jig-gateway.mjs", "--agent", "opencode", "--no-look-approval"],
            codemode: false,
        });
        assert.deepEqual([...host.hooks.keys()].sort(), [
            "create.before",
            "evaluate",
            "execute.after",
            "execute.before",
        ]);
    });
});

describe("execute.before", () => {
    test("allows a read in the workspace, and records it as the hook's for opencode", async () => {
        const { host, stateDir } = await started();
        await host.before({ tool: "read", input: { path: "README.md" }, sessionID: "s-1" });
        await host.before({ tool: "grep", input: { pattern: "x" }, sessionID: "s-1" });
        await host.before({ tool: "edit", input: { path: "README.md", oldString: "a", newString: "b" } });
        const lines = decisions(stateDir);
        assert.deepEqual(
            lines.map((line) => [line.tool, line.decision, line.enforcedBy, line.agent]),
            [
                ["read", "allow", "hook", "opencode"],
                ["grep", "allow", "hook", "opencode"],
                ["edit", "allow", "hook", "opencode"],
            ],
        );
        assert.equal(lines[0]?.session, "s-1");
    });

    test("blocks the default protected paths and OpenCode's own logins, settings and plugins", async () => {
        const { home, cwd, blocked, stateDir } = await started();
        const share = path.join(home, ".local", "share", "opencode");
        for (const [tool, input] of [
            ["read", { path: path.join(home, ".aws", "credentials") }],
            ["read", { path: path.join(share, "auth.json") }],
            ["read", { path: path.join(share, "opencode.db") }],
            ["read", { path: path.join(home, ".local", "state", "opencode", "service.json") }],
            ["write", { path: path.join(home, ".config", "opencode", "opencode.json"), content: "{}" }],
            ["edit", { path: path.join(home, ".config", "opencode", "plugins", "x.js") }],
            ["write", { path: path.join(cwd, "opencode.json"), content: "{}" }],
            ["write", { path: path.join(cwd, ".opencode", "plugins", "x.js"), content: "" }],
            ["write", { path: path.join(home, ".config", "jig", "jig.json"), content: "{}" }],
            ["write", { path: "/opt/jig/dist/jig-gateway.mjs", content: "" }],
            ["glob", { pattern: "~/.ssh/*" }],
        ] as const) {
            assert.ok((await blocked(tool, input)).length > 0, `${tool} ${JSON.stringify(input)}`);
        }
        const lines = decisions(stateDir);
        assert.ok(lines.length >= 11);
        assert.ok(lines.every((line) => line.decision === "deny" && line.enforcedBy === "hook"));
    });

    test("refuses OpenCode's codemode `execute`, and tools it does not know, unless jig.json allows them", async () => {
        const { blocked } = await started();
        assert.match(await blocked("execute", { code: "await fetch('http://127.0.0.1:1')" }), /jig\.json/);
        assert.match(await blocked("webfetch", { url: "https://example.com" }), /does not know|approval/);
        const allowing = await started({ jig: { rules: [{ tool: "execute", decision: "allow" }] } });
        await allowing.host.before({ tool: "execute", input: { code: "1" } });
    });

    test("judges every file of a patch, and refuses one it cannot read", async () => {
        const { home, host, blocked } = await started();
        const patch = (...lines: string[]) => ({
            patchText: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n"),
        });
        await host.before({ tool: "patch", input: patch("*** Add File: notes.md", "+hi") });
        const sneaky = patch(
            "*** Update File: README.md",
            "@@",
            "-hello",
            "+bye",
            `*** Add File: ${path.join(home, ".ssh", "authorized_keys")}`,
            "+ssh-ed25519 AAAA",
        );
        assert.ok((await blocked("patch", sneaky)).length > 0);
        const moved = patch("*** Update File: README.md", `*** Move to: ${path.join(home, ".bashrc")}`);
        assert.ok((await blocked("patch", moved)).length > 0);
        assert.match(await blocked("patch", { patchText: "*** Add File: x\n+y" }), /cannot read this patch/);
        assert.match(await blocked("patch", patch("*** Copy File: x")), /header Jig does not know/);
        assert.match(await blocked("patch", {}), /not text/);
    });

    test("judges a shell command in its workdir, and a workflow's hold, read again for every call", async () => {
        const { cwd, host, stateDir, blocked } = await started();
        await host.before({ tool: "shell", input: { command: "ls", workdir: "." } });
        assert.ok((await blocked("shell", {})).length > 0);
        put(path.join(cwd, "repo", ".git", "HEAD"), "ref: refs/heads/main\n");
        const repo = path.join(cwd, "repo");
        await host.before({ tool: "write", input: { path: path.join(repo, "a.ts"), content: "" } });
        const holds = {
            version: 1,
            holds: [
                {
                    ticket: "ACME-1",
                    workflow: "feature",
                    stage: "build",
                    until: "plan-approved",
                    calls: ["write", "edit", "git push"],
                    repos: [repo],
                },
            ],
        };
        put(path.join(stateDir, WORKFLOW_HOLDS_FILE), JSON.stringify(holds));
        assert.match(await blocked("write", { path: path.join(repo, "a.ts"), content: "" }), /ACME-1|hold|plan/i);
    });

    test("leaves the pinned server's own tools to the gateway, and judges a look-alike", async () => {
        const { host, stateDir, blocked } = await started();
        await host.before({ tool: "jig_pr", input: { action: "merge" } });
        await host.before({ tool: "jig_jig", input: { action: "status" } });
        assert.equal(decisions(stateDir).length, 0, "the gateway records its own calls");
        assert.ok((await blocked("jig_lookalike", { action: "merge" })).length > 0);
        assert.ok((await blocked("jig_unlisted", {})).length > 0, "a name alone proves nothing");
    });

    test("trusts no tool as Jig's before its server is pinned, or when the tool list cannot be read", async () => {
        const early = await started({ loadMcp: false });
        assert.ok((await early.blocked("jig_pr", { action: "merge" })).length > 0);
        const broken = await started();
        broken.host.setList(async () => {
            throw new Error("no list");
        });
        assert.ok((await broken.blocked("jig_pr", { action: "merge" })).length > 0);
        broken.host.setList(async () => "not a list");
        assert.ok((await broken.blocked("jig_jig", {})).length > 0);
    });

    test("blocks a call it cannot read, without saying a secret", async () => {
        const { blocked } = await started();
        assert.match(await blocked(undefined as unknown as string, {}), /could not judge this call/);
        assert.match(await blocked("read", "not an object"), /not an object/);
        assert.match(await blocked("read", {}), /names no path/);
    });
});

describe("execute.after", () => {
    test("takes secrets out of content, output and metadata in place", async () => {
        const { host } = await started();
        const call: ToolCallAfter = {
            tool: "shell",
            status: "completed",
            result: {
                content: [
                    { type: "text", text: `TOKEN=${TOKEN}` },
                    { type: "image", data: "AAAA" },
                ],
                output: { stdout: `ok ${TOKEN}`, lines: [TOKEN] },
                metadata: { exit: 0, env: { GITHUB_TOKEN: TOKEN } },
            },
        };
        await host.after(call);
        const text = JSON.stringify(call.result);
        assert.ok(!text.includes(TOKEN), text);
        assert.match(text, /\[redacted\]/);
        assert.deepEqual((call.result?.content as unknown[] | undefined)?.[1], { type: "image", data: "AAAA" });
    });

    test("leaves the gateway's own tools as they are", async () => {
        const { host } = await started();
        const call: ToolCallAfter = { tool: "jig_pr", status: "completed", result: { output: TOKEN } };
        await host.after(call);
        assert.equal(call.result?.output, TOKEN);
    });

    test("replaces a failure that holds a secret, and a result it cannot check, with a fixed message", async () => {
        const { host } = await started();
        const failed: ToolCallAfter = { tool: "shell", status: "error", error: { message: `denied for ${TOKEN}` } };
        await assert.rejects(host.after(failed), { message: FAILED_REDACTED });
        await host.after({ tool: "shell", status: "error", error: { message: "exit 1" } });
        const loop: Record<string, unknown> = {};
        loop.self = loop;
        const odd: ToolCallAfter = { tool: "read", status: "completed", result: { metadata: loop } };
        await assert.rejects(host.after(odd), { message: WITHHELD });
        await assert.rejects(host.after({ tool: 7 } as unknown as ToolCallAfter), { message: WITHHELD });
    });

    test("knows the values of the credential variables OpenCode was started with", async () => {
        const { host } = await started();
        const plain = "Z".repeat(36);
        const call: ToolCallAfter = { tool: "shell", status: "completed", result: { output: `ghp_${plain}` } };
        await host.after(call);
        assert.equal(call.result?.output, "[redacted]");
    });
});

describe("create.before", () => {
    test("starts a shell without ambient credentials or OpenCode's passwords", async () => {
        const { host } = await started();
        const shell = {
            command: "env",
            env: {
                PATH: "/usr/bin",
                AWS_SECRET_ACCESS_KEY: "s",
                aws_session_token: "s",
                OPENCODE_SERVER_PASSWORD: "p",
                OPENCODE_PASSWORD: "p",
                GITHUB_TOKEN: "t",
                BUILD_TOKEN: "kept",
            },
        };
        await host.shell(shell);
        assert.deepEqual(shell.env, { PATH: "/usr/bin", BUILD_TOKEN: "kept" });
    });
});

describe("permission.evaluate", () => {
    const question = (action: string, resources: string[], effect: PermissionEvaluate["effect"] = "allow") => ({
        action,
        resources,
        effect,
    });

    test("denies a protected path or a held change whatever OpenCode's rules said, and never loosens", async () => {
        const { home, host } = await started();
        const secret: PermissionEvaluate = question("read", [path.join(home, ".ssh", "id_ed25519")]);
        await host.evaluate(secret);
        assert.equal(secret.effect, "deny");
        assert.match(secret.message ?? "", /ssh|protect|secret/i);
        const folder: PermissionEvaluate = question("external_directory", [`${path.join(home, ".aws")}/*`], "ask");
        await host.evaluate(folder);
        assert.equal(folder.effect, "deny");
        const plain: PermissionEvaluate = question("edit", ["README.md"]);
        await host.evaluate(plain);
        assert.equal(plain.effect, "allow");
        const asked: PermissionEvaluate = question("shell", ["git status"], "ask");
        await host.evaluate(asked);
        assert.equal(asked.effect, "ask", "a question OpenCode asks stays a question");
        const denied: PermissionEvaluate = question("read", ["README.md"], "deny");
        await host.evaluate(denied);
        assert.equal(denied.effect, "deny");
        const other: PermissionEvaluate = question("webfetch", ["https://example.com"]);
        await host.evaluate(other);
        assert.equal(other.effect, "allow");
    });
});
