// Tests for `jig run`: argument parsing, passthrough after `--`, OAuth refusal and extended llmAuth floor,
// sandbox.enabled:false confirmation gate, and real Linux bwrap end-to-end runs for generic, claude-code and codex.
import assert from "node:assert/strict";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import http from "node:http";
import type net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { probeSandbox } from "@clawdbuilder/jig-sandbox";
import { parseCliArgs } from "../src/args.ts";
import { runCli } from "../src/index.ts";

const REQUIRE_SANDBOX = process.env.JIG_REQUIRE_SANDBOX === "1";
const probe = await probeSandbox();
const SKIP_LINUX_SANDBOX =
    process.platform !== "linux"
        ? "Linux bwrap end-to-end test"
        : !probe.ok
          ? REQUIRE_SANDBOX
              ? false
              : `OS sandbox unavailable (${probe.reason ?? "unsupported"})`
          : false;

const temps: string[] = [];
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(jig: Record<string, unknown> = {}) {
    const tempBase = existsSync("/tmp") ? "/tmp" : tmpdir();
    const root = realpathSync(mkdtempSync(path.join(tempBase, "jig-run-test-")));
    temps.push(root);
    const bin = path.join(root, "bin");
    const home = path.join(root, "home");
    const work = path.join(home, "dev", "acme");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const claudeDir = path.join(home, ".claude");
    const codexDir = path.join(home, ".codex");
    for (const dir of [bin, home, work, configDir, stateDir, claudeDir, codexDir]) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const nodeShim = path.join(bin, "node");
    writeFileSync(nodeShim, `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o700 });
    chmodSync(nodeShim, 0o700);
    writeFileSync(path.join(configDir, "jig.json"), `${JSON.stringify(jig, null, 2)}\n`);
    writeFileSync(path.join(claudeDir, "settings.json"), "{}\n");
    const env: NodeJS.ProcessEnv = {
        PATH: [bin, "/usr/bin", "/bin"].join(path.delimiter),
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        JIG_STATE_DIR: stateDir,
        CLAUDE_CONFIG_DIR: claudeDir,
        CODEX_HOME: codexDir,
        HOST_SECRET: "host-only-secret-value",
    };
    return { root, bin, home, work, configDir, stateDir, claudeDir, codexDir, nodeShim, env };
}

function captureIo(options: { isTty?: boolean; confirm?: () => Promise<boolean> } = {}) {
    let stdout = "";
    let stderr = "";
    return {
        io: {
            stdout: (text: string) => {
                stdout += text;
            },
            stderr: (text: string) => {
                stderr += text;
            },
            isTty: options.isTty ?? false,
            confirm: options.confirm ?? (async () => false),
        },
        get stdout() {
            return stdout;
        },
        get stderr() {
            return stderr;
        },
    };
}

function makeFakeAgent(file: string, scriptDir: string, body: string): string {
    const script = path.join(scriptDir, `${path.basename(file)}.cjs`);
    writeFileSync(script, body);
    writeFileSync(
        file,
        `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' "$@"\n`,
        { mode: 0o700 },
    );
    chmodSync(file, 0o700);
    return file;
}

describe("jig run argument parsing and policy gates", () => {
    test("parses run flags and preserves arbitrary agent flags after --", () => {
        const parsed = parseCliArgs([
            "run",
            "claude-code",
            "--headless",
            "--llm-auth",
            "proxy",
            "--",
            "--resume",
            "sess-1",
            "--unknown-agent-flag",
        ]);
        assert.equal(parsed.command, "run");
        assert.deepEqual(parsed.positionals, ["claude-code"]);
        assert.deepEqual(parsed.passthrough, ["--resume", "sess-1", "--unknown-agent-flag"]);
    });

    test("prints help and refuses invalid usage cleanly with exit 2", async () => {
        const f = fixture();
        const help = captureIo();
        assert.equal(await runCli(["run", "--help"], { env: f.env, cwd: f.work, io: help.io }), 0);
        assert.match(help.stdout, /Usage: jig-v2 run <claude-code\|codex\|generic>/);

        for (const argv of [
            ["run"],
            ["run", "unknown-agent"],
            ["run", "generic"],
            ["run", "codex", "--claude-config-dir", "/tmp/x"],
            ["run", "claude-code", "--codex-home", "/tmp/x"],
            ["run", "generic", "--llm-auth", "bogus", "--", "/bin/true"],
        ]) {
            const cap = captureIo();
            const code = await runCli(argv, { env: f.env, cwd: f.work, io: cap.io });
            assert.equal(code, 2, `${argv.join(" ")}: ${cap.stderr}`);
        }
    });

    test("refuses OAuth-only Claude profile in proxy mode and enforces extended llmAuth floor", async () => {
        const f = fixture();
        const fakeClaude = makeFakeAgent(path.join(f.bin, "claude"), f.home, "process.exit(0);");
        writeFileSync(path.join(f.claudeDir, ".credentials.json"), '{"oauth":"token"}\n');

        const refused = captureIo();
        const code1 = await runCli(["run", "claude-code", "--headless"], {
            env: f.env,
            cwd: f.work,
            io: refused.io,
            outerRun: {
                claudeCommand: fakeClaude,
                nodePath: f.nodeShim,
                managedDir: null,
                probeFn: async () => ({ ok: true, backend: "bwrap", program: "/bin/true" }),
            },
        });
        assert.equal(code1, 1);
        assert.match(refused.stderr, /OAuth \(\.credentials\.json\)/);

        // Company extended file pins llmAuth: "proxy": --llm-auth scoped-credential must be refused.
        const companyFile = path.join(f.root, "company.json");
        writeFileSync(companyFile, JSON.stringify({ sandbox: { llmAuth: "proxy" } }));
        writeFileSync(path.join(f.configDir, "jig.json"), JSON.stringify({ extends: companyFile }));

        const floorRefused = captureIo();
        const code2 = await runCli(["run", "claude-code", "--headless", "--llm-auth", "scoped-credential"], {
            env: f.env,
            cwd: f.work,
            io: floorRefused.io,
            outerRun: { claudeCommand: fakeClaude, nodePath: f.nodeShim, managedDir: null },
        });
        assert.equal(code2, 1);
        assert.match(floorRefused.stderr, /cannot loosen sandbox\.llmAuth "proxy"/);
    });

    test("sandbox.enabled: false warns loudly and refuses without confirmation or --yes", async () => {
        const f = fixture({ sandbox: { enabled: false } });
        const script = path.join(f.home, "echo.mjs");
        writeFileSync(script, 'process.stdout.write("UNSANDBOXED_RAN\\n");\n');

        const declined = captureIo({ isTty: false });
        const code1 = await runCli(["run", "generic", "--headless", "--", f.nodeShim, script], {
            env: f.env,
            cwd: f.work,
            io: declined.io,
            outerRun: { nodePath: f.nodeShim, captureOutput: true },
        });
        assert.equal(code1, 1);
        assert.match(declined.stderr, /WARNING: sandbox\.enabled is false/);
        assert.doesNotMatch(declined.stdout, /UNSANDBOXED_RAN/);

        const confirmed = captureIo({ isTty: false });
        const code2 = await runCli(["run", "generic", "--headless", "--yes", "--", f.nodeShim, script], {
            env: f.env,
            cwd: f.work,
            io: confirmed.io,
            outerRun: { nodePath: f.nodeShim, captureOutput: true },
        });
        assert.equal(code2, 0, confirmed.stderr);
        assert.match(confirmed.stderr, /WARNING: sandbox\.enabled is false/);
        assert.match(confirmed.stdout, /UNSANDBOXED_RAN/);
    });

    test("warns when stage model limits apply without the model proxy, and when the holds file cannot be read", async () => {
        const f = fixture({ sandbox: { enabled: false } });
        const holds = path.join(f.stateDir, "workflow-holds.json");
        writeFileSync(
            holds,
            JSON.stringify({
                version: 1,
                holds: [],
                models: [
                    {
                        ticket: "PROJ-1",
                        workflow: "feature",
                        stage: "build",
                        allowed: ["claude-sonnet-*"],
                        repos: [f.work],
                    },
                ],
            }),
        );
        const cap = captureIo();
        const code = await runCli(
            ["run", "generic", "--headless", "--yes", "--", f.nodeShim, "-e", "process.exit(0)"],
            {
                env: { ...f.env, JIG_TICKET: "PROJ-1" },
                cwd: f.work,
                io: cap.io,
                outerRun: { nodePath: f.nodeShim, captureOutput: true },
            },
        );
        assert.equal(code, 0, cap.stderr);
        assert.match(
            cap.stderr,
            /stage build of PROJ-1 names its models, but this session does not use Jig's model proxy, so they are not enforced/,
        );

        writeFileSync(holds, "{ broken");
        const broken = captureIo();
        const codeBroken = await runCli(
            ["run", "generic", "--headless", "--yes", "--", f.nodeShim, "-e", "process.exit(0)"],
            {
                env: { ...f.env, JIG_TICKET: "PROJ-1" },
                cwd: f.work,
                io: broken.io,
                outerRun: { nodePath: f.nodeShim, captureOutput: true },
            },
        );
        assert.equal(codeBroken, 0, broken.stderr);
        assert.match(broken.stderr, /Jig could not check which models this stage allows:/);
        assert.match(broken.stderr, /delete the holds file/);
    });
});

describe("jig run real Linux bubblewrap end-to-end", { skip: SKIP_LINUX_SANDBOX }, () => {
    test("runs generic, claude-code (with hook broker + LLM proxy) and codex inside bwrap", async () => {
        const f = fixture();
        const awsSecret = path.join(f.home, ".aws", "credentials");
        mkdirSync(path.dirname(awsSecret), { recursive: true });
        writeFileSync(awsSecret, "SECRET_AWS\n");
        mkdirSync(path.join(f.stateDir, "daemon"), { recursive: true });
        writeFileSync(path.join(f.stateDir, "daemon", "token"), "DAEMON_SECRET\n");
        writeFileSync(path.join(f.codexDir, "auth.json"), '{"token":"codex-oauth-secret"}\n');

        // Fake upstream LLM server on host loopback.
        const seenHeaders: Array<{ path: string; headers: http.IncomingHttpHeaders }> = [];
        const upstream = http.createServer((req, res) => {
            req.resume();
            req.on("end", () => {
                seenHeaders.push({ path: req.url ?? "", headers: req.headers });
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: true }));
            });
        });
        await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
        upstream.unref();
        const upstreamPort = (upstream.address() as net.AddressInfo).port;

        try {
            // 1. Generic outer run: verifies one-shot MCP bridge, 2nd connect refusal, secret/state hiding.
            const genericScript = path.join(f.home, "generic-agent.mjs");
            writeFileSync(
                genericScript,
                `
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";

const [awsFile, daemonFile] = process.argv.slice(2);
const checkRead = (p) => { try { readFileSync(p); return "READ_OK"; } catch (e) { return "ERR_" + e.code; } };
process.stdout.write("AWS=" + checkRead(awsFile) + "\\n");
process.stdout.write("DAEMON=" + checkRead(daemonFile) + "\\n");
process.stdout.write("HOST_SECRET=" + String(process.env.HOST_SECRET ?? "null") + "\\n");

const bridge = spawn(process.execPath, [process.env.JIG_MCP_BRIDGE, "--socket", process.env.JIG_MCP_SOCKET], {
    stdio: ["pipe", "pipe", "pipe"],
});
let out = "";
bridge.stdout.on("data", (c) => { out += c.toString("utf8"); });
bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) + "\\n");
const t0 = Date.now();
while (!out.includes('"id":1') && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 50));
process.stdout.write("MCP_INIT=" + (out.includes('"id":1') ? "OK" : "FAIL") + "\\n");
const second = await new Promise((resolve) => {
    const s = net.connect(process.env.JIG_MCP_SOCKET);
    s.on("connect", () => { s.destroy(); resolve("CONNECTED"); });
    s.on("error", (e) => resolve("ERR_" + e.code));
});
process.stdout.write("MCP_SECOND=" + second + "\\n");
bridge.stdin.end();
await new Promise((r) => bridge.once("close", r));
`,
            );
            const genCap = captureIo();
            const genCode = await runCli(
                [
                    "run",
                    "generic",
                    "--headless",
                    "--",
                    f.nodeShim,
                    genericScript,
                    awsSecret,
                    path.join(f.stateDir, "daemon", "token"),
                ],
                {
                    env: f.env,
                    cwd: f.work,
                    io: genCap.io,
                    outerRun: { nodePath: f.nodeShim, captureOutput: true },
                },
            );
            assert.equal(genCode, 0, `${genCap.stdout}\n${genCap.stderr}`);
            assert.match(genCap.stdout, /AWS=ERR_/);
            assert.match(genCap.stdout, /DAEMON=ERR_/);
            assert.match(genCap.stdout, /HOST_SECRET=null/);
            assert.match(genCap.stdout, /MCP_INIT=OK/);
            assert.match(genCap.stdout, /MCP_SECOND=ERR_ECONNREFUSED/);

            // 2. Claude Code outer run: verifies --plugin-dir overlay, sandbox.enabled:false pin, host hook broker + LLM proxy.
            const fakeClaude = makeFakeAgent(
                path.join(f.bin, "claude"),
                f.home,
                `
const fs = require("node:fs");
const http = require("node:http");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const pluginIdx = args.indexOf("--plugin-dir");
const settingsIdx = args.indexOf("--settings");
const pluginDir = args[pluginIdx + 1];
const settings = JSON.parse(args[settingsIdx + 1]);
const hooks = JSON.parse(fs.readFileSync(pluginDir + "/hooks/hooks.json", "utf8"));
const hookCmd = hooks.hooks.PreToolUse[0].hooks[0];
const denied = spawnSync(hookCmd.command, hookCmd.args, {
    input: JSON.stringify({
        hook_event_name: "PreToolUse",
        session_id: "outer-claude-1",
        cwd: process.cwd(),
        tool_name: "Read",
        tool_input: { file_path: process.env.HOME + "/.aws/credentials" },
    }),
    encoding: "utf8",
    timeout: 10000,
});
process.stdout.write("SANDBOX_OFF=" + String(settings.sandbox && settings.sandbox.enabled === false) + "\\n");
process.stdout.write("HOOK_OUT=" + denied.stdout.trim() + "\\n");
const url = new URL(process.env.ANTHROPIC_BASE_URL);
const req = http.request({
    host: url.hostname,
    port: Number(url.port),
    path: "/v1/messages",
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY },
}, (res) => {
    res.resume();
    res.on("end", () => {
        process.stdout.write("LLM_STATUS=" + res.statusCode + "\\n");
        process.stdout.write("REAL_LEAK=" + String(process.env.ANTHROPIC_API_KEY === "real-anthropic-key") + "\\n");
    });
});
req.end(JSON.stringify({ model: "claude-test", messages: [] }));
`,
            );
            const claudeCap = captureIo();
            const claudeCode = await runCli(
                ["run", "claude-code", "--headless", "--llm-upstream", `http://127.0.0.1:${upstreamPort}`],
                {
                    env: { ...f.env, ANTHROPIC_API_KEY: "real-anthropic-key" },
                    cwd: f.work,
                    io: claudeCap.io,
                    outerRun: {
                        claudeCommand: fakeClaude,
                        nodePath: f.nodeShim,
                        managedDir: null,
                        allowInsecureLoopback: true,
                        captureOutput: true,
                    },
                },
            );
            assert.equal(claudeCode, 0, `${claudeCap.stdout}\n${claudeCap.stderr}`);
            assert.match(claudeCap.stdout, /SANDBOX_OFF=true/);
            assert.match(claudeCap.stdout, /"permissionDecision":"deny"/);
            assert.match(claudeCap.stdout, /LLM_STATUS=200/);
            assert.match(claudeCap.stdout, /REAL_LEAK=false/);
            assert.equal(seenHeaders.at(-1)?.headers["x-api-key"], "real-anthropic-key");
            const recordFiles = readdirSync(path.join(f.stateDir, "records"));
            assert.ok(recordFiles.length > 0, "host hook broker wrote decision record on host");

            // 3. Codex outer run: verifies danger-full-access + MCP bridge override + hidden auth.json + OpenAI LLM proxy.
            const fakeCodex = makeFakeAgent(
                path.join(f.bin, "codex"),
                f.home,
                `
const fs = require("node:fs");
const http = require("node:http");
const args = process.argv.slice(2).join(" ");
let authRead = "READ_OK";
try { fs.readFileSync(process.env.CODEX_HOME + "/auth.json"); } catch (e) { authRead = "ERR_" + e.code; }
process.stdout.write("CODEX_ARGS=" + args + "\\n");
process.stdout.write("AUTH_READ=" + authRead + "\\n");
const url = new URL(process.env.OPENAI_BASE_URL + "/responses");
const req = http.request({
    host: url.hostname,
    port: Number(url.port),
    path: url.pathname,
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + process.env.OPENAI_API_KEY },
}, (res) => {
    res.resume();
    res.on("end", () => {
        process.stdout.write("CODEX_LLM=" + res.statusCode + "\\n");
    });
});
req.end(JSON.stringify({ model: "gpt-test", input: "hi" }));
`,
            );
            const codexCap = captureIo();
            const codexCode = await runCli(
                ["run", "codex", "--headless", "--llm-upstream", `http://127.0.0.1:${upstreamPort}`],
                {
                    env: { ...f.env, OPENAI_API_KEY: "real-openai-key" },
                    cwd: f.work,
                    io: codexCap.io,
                    outerRun: {
                        codexCommand: fakeCodex,
                        nodePath: f.nodeShim,
                        allowInsecureLoopback: true,
                        captureOutput: true,
                    },
                },
            );
            assert.equal(codexCode, 0, `${codexCap.stdout}\n${codexCap.stderr}`);
            assert.match(codexCap.stdout, /sandbox_mode="danger-full-access"/);
            assert.match(codexCap.stdout, /mcp_servers\.jig\.command=/);
            assert.match(codexCap.stdout, /AUTH_READ=ERR_/);
            assert.match(codexCap.stdout, /CODEX_LLM=200/);
            assert.equal(seenHeaders.at(-1)?.headers.authorization, "Bearer real-openai-key");
        } finally {
            await new Promise<void>((resolve) => upstream.close(() => resolve()));
        }
    });

    test("enforces the stage's models through the proxy and follows a change to the stage's file between requests", async () => {
        const f = fixture();
        const holds = path.join(f.stateDir, "workflow-holds.json");
        writeFileSync(
            holds,
            JSON.stringify({
                version: 1,
                holds: [],
                models: [
                    {
                        ticket: "PROJ-1",
                        workflow: "feature",
                        stage: "build",
                        allowed: ["claude-sonnet-*"],
                        repos: [f.work],
                    },
                ],
            }),
        );
        const upstreamBodies: string[] = [];
        const upstreamHeaders: http.IncomingHttpHeaders[] = [];
        const upstream = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => {
                upstreamBodies.push(Buffer.concat(chunks).toString("utf8"));
                upstreamHeaders.push(req.headers);
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: true }));
            });
        });
        await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
        upstream.unref();
        const upstreamPort = (upstream.address() as net.AddressInfo).port;

        const agentScript = path.join(f.work, "stage-models-agent.mjs");
        writeFileSync(
            agentScript,
            `
import { existsSync, writeFileSync } from "node:fs";
import http from "node:http";

const [resultFile, markerFile, goFile] = process.argv.slice(2);
const base = new URL(process.env.ANTHROPIC_BASE_URL);
const send = (payload) =>
    new Promise((resolve, reject) => {
        const body = JSON.stringify(payload);
        const req = http.request(
            {
                host: base.hostname,
                port: Number(base.port),
                path: "/v1/messages",
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    "x-api-key": process.env.ANTHROPIC_API_KEY,
                    "content-length": Buffer.byteLength(body),
                },
            },
            (res) => {
                let text = "";
                res.on("data", (chunk) => { text += chunk.toString("utf8"); });
                res.on("end", () => resolve({ status: res.statusCode, body: text }));
            },
        );
        req.on("error", reject);
        req.end(body);
    });
const first = await send({ model: "claude-opus-5-5", messages: [] });
const fallback = await send({ model: "claude-sonnet-5-5", models: ["claude-opus-5-5"], messages: [] });
writeFileSync(markerFile, "first done");
for (let i = 0; i < 400 && !existsSync(goFile); i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
}
if (!existsSync(goFile)) process.exit(2);
const second = await send({ model: "claude-opus-5-5", messages: [] });
writeFileSync(resultFile, JSON.stringify({ first, fallback, second }));
`,
        );
        const resultFile = path.join(f.work, "stage-models-result.json");
        const markerFile = path.join(f.work, "stage-models-first.done");
        const goFile = path.join(f.work, "stage-models-go");
        try {
            const cap = captureIo();
            const running = runCli(
                [
                    "run",
                    "generic",
                    "--headless",
                    "--llm-auth",
                    "proxy",
                    "--provider",
                    "anthropic",
                    "--llm-upstream",
                    `http://127.0.0.1:${upstreamPort}`,
                    "--",
                    f.nodeShim,
                    agentScript,
                    resultFile,
                    markerFile,
                    goFile,
                ],
                {
                    env: { ...f.env, ANTHROPIC_API_KEY: "real-anthropic-key", JIG_TICKET: "PROJ-1" },
                    cwd: f.work,
                    io: cap.io,
                    outerRun: { nodePath: f.nodeShim, captureOutput: true, allowInsecureLoopback: true },
                },
            );
            const deadline = Date.now() + 20_000;
            while (!existsSync(markerFile) && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
            assert.ok(existsSync(markerFile), `first request did not finish\n${cap.stdout}\n${cap.stderr}`);
            writeFileSync(
                holds,
                JSON.stringify({
                    version: 1,
                    holds: [],
                    models: [
                        {
                            ticket: "PROJ-1",
                            workflow: "feature",
                            stage: "review",
                            allowed: ["claude-opus-*"],
                            repos: [f.work],
                        },
                    ],
                }),
            );
            writeFileSync(goFile, "go");
            const code = await running;
            assert.equal(code, 0, `${cap.stdout}\n${cap.stderr}`);
            const result = JSON.parse(readFileSync(resultFile, "utf8")) as {
                first: { status: number; body: string };
                fallback: { status: number; body: string };
                second: { status: number; body: string };
            };
            assert.equal(result.first.status, 400);
            assert.match(
                result.first.body,
                /Jig: stage build of PROJ-1 \(workflow feature\) allows the models claude-sonnet-\*,/,
            );
            assert.match(result.first.body, /asked for claude-opus-5-5\. Choose an allowed model and try again\./);
            assert.equal(result.fallback.status, 400);
            assert.match(result.fallback.body, /asked for claude-opus-5-5\. Choose an allowed model and try again\./);
            assert.equal(result.second.status, 200);
            assert.equal(upstreamBodies.length, 1, "only the allowed request reached upstream");
            assert.equal(JSON.parse(upstreamBodies[0] ?? "{}").model, "claude-opus-5-5");
            assert.equal(upstreamHeaders[0]?.["x-api-key"], "real-anthropic-key");
        } finally {
            await new Promise<void>((resolve) => upstream.close(() => resolve()));
        }
    });
});
