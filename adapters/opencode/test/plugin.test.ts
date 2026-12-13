// The plugin in a fake OpenCode: the pinned MCP server, every call judged before it runs (protected paths, codemode,
// patches, shells, workflow holds), Jig's own tools left to the gateway, results cleaned after, shells started without
// credentials, and permission questions only ever tightened.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { after, describe, test } from "node:test";
import { WORKFLOW_HOLDS_FILE } from "@clawdbuilder/jig-policy";
import type { SandboxProbe } from "@clawdbuilder/jig-sandbox/pure";
import { shimText } from "../src/loader.ts";
import { createOpenCodePlugin } from "../src/plugin-main.ts";
import type { PermissionEvaluate, ToolCallAfter } from "../src/plugin/opencode-types.ts";
import { FAILED_REDACTED, WITHHELD } from "../src/plugin/results.ts";
import { decisions, fakeOpenCode, put, temporary, WORKING_SANDBOX } from "./support.ts";

const TOKEN = `ghp_${"Z".repeat(36)}`;
const JIG_TOOLS = [
    { id: "read" },
    { id: "jig_pr", options: { namespace: "jig" } },
    { id: "jig_jig", options: { namespace: "jig" } },
    { id: "jig_lookalike", options: { namespace: "lookalike" } },
];

interface Start {
    jig?: unknown;
    tools?: unknown[];
    loadMcp?: boolean;
    /** What the sandbox probe says. Default: that it does not start, which no test outside `create.before` reaches. */
    probe?: () => Promise<SandboxProbe>;
    /** Whether setup wrote `jig-sh`. */
    shim?: boolean;
    moreEnv?: NodeJS.ProcessEnv;
}

/** A home with the plugin set up in it, OpenCode started in `work`, and its MCP servers read. */
async function started(options: Start = {}) {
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
        ...options.moreEnv,
    };
    const shimPath = path.join(home, ".config", "opencode", "jig-sh");
    if (options.shim === true) {
        put(shimPath, shimText({ nodePath: "/usr/bin/node", shimBundlePath: "/opt/jig/dist/jig-sandbox-shim.mjs" }));
    }
    let probes = 0;
    const probe = options.probe ?? (async () => ({ ok: false, backend: "bwrap", reason: "not in this test" }) as const);
    const plugin = createOpenCodePlugin({
        env,
        home,
        nodePath: "/usr/bin/node",
        gatewayPath: "/opt/jig/dist/jig-gateway.mjs",
        now: () => new Date(),
        probeSandbox: () => {
            probes += 1;
            return probe();
        },
    });
    const host = fakeOpenCode(cwd, options.tools ?? JIG_TOOLS);
    const cleanup = await plugin.setup(host.ctx);
    after(async () => {
        if (typeof cleanup === "function") await cleanup();
    });
    if (options.loadMcp !== false) host.loadMcp();
    const blocked = async (tool: string, input: unknown): Promise<string> => {
        const error = await host.before({ tool, input, sessionID: "s-1" }).then(
            () => assert.fail(`${tool} ${JSON.stringify(input)} was not blocked`),
            (thrown: unknown) => thrown as Error,
        );
        return error.message;
    };
    return { home, cwd, stateDir, env, plugin, host, blocked, shimPath, probes: () => probes, cleanup };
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
    const shellOf = (cwd: string, more: Record<string, unknown> = {}) => ({
        command: "ls -la && cat README.md",
        cwd,
        timeout: 120_000,
        shell: "/bin/bash",
        env: {
            PATH: "/usr/bin",
            HOME: "/home/someone",
            AWS_SECRET_ACCESS_KEY: "s",
            aws_session_token: "s",
            OPENCODE_SERVER_PASSWORD: "p",
            OPENCODE_PASSWORD: "p",
            GITHUB_TOKEN: "t",
            BUILD_TOKEN: "kept",
        } as Record<string, string | undefined>,
        ...more,
    });

    test("with the sandbox switched off, starts the shell as it was, without ambient credentials or OpenCode's passwords", async () => {
        const { host, cwd, probes } = await started({ jig: { sandbox: { enabled: false } }, shim: true });
        const shell = shellOf(cwd);
        await host.shell(shell);
        assert.deepEqual(shell.env, { PATH: "/usr/bin", HOME: "/home/someone", BUILD_TOKEN: "kept" });
        assert.equal(shell.shell, "/bin/bash");
        assert.equal(probes(), 0);
    });

    test("hands the shell to jig-sh with its spec, leaving the command OpenCode judges as it was", async () => {
        const { host, cwd, shimPath, probes, cleanup, stateDir } = await started({
            probe: async () => WORKING_SANDBOX,
            shim: true,
        });
        const shell = shellOf(cwd);
        await host.shell(shell);
        assert.equal(shell.command, "ls -la && cat README.md");
        assert.equal(shell.shell, shimPath);
        assert.equal(shell.env.AWS_SECRET_ACCESS_KEY, undefined);
        assert.equal(shell.env.BUILD_TOKEN, "kept");
        const spec = JSON.parse(shell.env.JIG_SANDBOX_SPEC ?? "{}");
        assert.equal(spec.sessionRoot, cwd);
        assert.equal(spec.innerShell, "/bin/bash");
        assert.equal(spec.stateDir, stateDir);
        assert.equal(spec.roleReadOnly, false);
        assert.equal(spec.proxySocket, undefined, "network off needs no proxy");
        assert.ok(existsSync(spec.sessionTmp), "a private /tmp for the session");
        assert.ok(
            spec.extraProtectedPaths.some((entry: { path: string }) => entry.path === path.join(cwd, ".opencode")),
        );
        const again = shellOf(cwd, { shell: undefined });
        await host.shell(again);
        assert.equal(JSON.parse(again.env.JIG_SANDBOX_SPEC ?? "{}").innerShell, "/bin/sh");
        assert.equal(JSON.parse(again.env.JIG_SANDBOX_SPEC ?? "{}").sessionTmp, spec.sessionTmp);
        assert.equal(probes(), 1, "a sandbox that works is probed once");
        await (cleanup as () => Promise<void>)();
        assert.equal(existsSync(spec.sessionTmp), false, "unloading the plugin removes the session's /tmp");
    });

    test("refuses a shell when the sandbox does not start, saying how to fix it, and probes again next time", async () => {
        const { host, cwd, probes } = await started({
            probe: async () => ({ ok: false, backend: "bwrap", reason: "bwrap is not installed", fix: "Install it." }),
            shim: true,
        });
        const shell = shellOf(cwd);
        await assert.rejects(host.shell(shell), /OS sandbox is not active \(bwrap is not installed\)\. Install it\./);
        assert.equal(shell.shell, "/bin/bash");
        assert.equal(shell.env.JIG_SANDBOX_SPEC, undefined);
        await assert.rejects(host.shell(shellOf(cwd)));
        assert.equal(probes(), 2);
    });

    test("refuses a shell with no jig-sh, a Windows shell, jig-sh itself, a remote workspace, and broken settings", async () => {
        const none = await started({ probe: async () => WORKING_SANDBOX });
        await assert.rejects(none.host.shell(shellOf(none.cwd)), /jig-sh, the sandbox shell, is not set up/);
        const { host, cwd, shimPath } = await started({ probe: async () => WORKING_SANDBOX, shim: true });
        await assert.rejects(host.shell(shellOf(cwd, { shell: "C:\\Windows\\pwsh.exe" })), /pwsh is not a POSIX shell/);
        await assert.rejects(host.shell(shellOf(cwd, { shell: "/usr/bin/nu" })), /does not know the shell nu/);
        await assert.rejects(host.shell(shellOf(cwd, { shell: shimPath })), /already Jig's sandbox shell/);
        await assert.rejects(host.shell(shellOf(cwd, { env: { TERM: "xterm" } })), /remote workspace/);
        const broken = await started({ jig: { sandbox: { enabled: "yes" } }, shim: true });
        await assert.rejects(broken.host.shell(shellOf(broken.cwd)), /configuration problems/);
    });

    test("tells the role gate a shell is read-only only when it will run in the sandbox", async () => {
        const policy = JSON.stringify({ v: 1, role: "reviewer", writes: false, actions: {}, ask: {} });
        const bare = await started({ moreEnv: { JIG_ROLE_POLICY: policy }, probe: async () => WORKING_SANDBOX });
        assert.match(await bare.blocked("shell", { command: "touch x" }), /read-only only inside jig-sandbox/);
        const boxed = await started({
            moreEnv: { JIG_ROLE_POLICY: policy },
            probe: async () => WORKING_SANDBOX,
            shim: true,
        });
        await boxed.host.before({ tool: "shell", input: { command: "touch x" }, sessionID: "s-1" });
        const shell = shellOf(boxed.cwd);
        await boxed.host.shell(shell);
        assert.equal(JSON.parse(shell.env.JIG_SANDBOX_SPEC ?? "{}").roleReadOnly, true);
    });
});

describe("the git rules of jig.json", () => {
    const git = { ticketKeys: ["ABC"], protected: ["main"], commitMessage: { startsWith: "ticket" } };

    test("refuse a commit message that breaks the rule, and a push to a protected branch, before the shell runs", async () => {
        const { host, blocked } = await started({ jig: { git } });
        assert.match(
            await blocked("shell", { command: 'git commit -m "wip"' }),
            /^Jig refuses this commit: a commit message starts with a ticket/,
        );
        assert.match(await blocked("shell", { command: "git push origin main" }), /main is a protected branch/);
        await host.before({ tool: "shell", input: { command: 'git commit -m "ABC-1 Fix login"' }, sessionID: "s-1" });
        const none = await started();
        await none.host.before({ tool: "shell", input: { command: 'git commit -m "wip"' }, sessionID: "s-1" });
    });

    test("deny a permission question that OpenCode's own rules allowed, and never loosen one", async () => {
        const { host } = await started({ jig: { git } });
        const allowed: PermissionEvaluate = { action: "shell", resources: ['git commit -m "wip"'], effect: "allow" };
        await host.evaluate(allowed);
        assert.equal(allowed.effect, "deny");
        assert.match(allowed.message ?? "", /Jig refuses this commit/);
        const fine: PermissionEvaluate = {
            action: "shell",
            resources: ['git commit -m "ABC-1 Fix login"'],
            effect: "allow",
        };
        await host.evaluate(fine);
        assert.equal(fine.effect, "allow");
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
