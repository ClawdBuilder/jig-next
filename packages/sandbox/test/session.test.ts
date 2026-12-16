// End-to-end outer session tests (Linux bwrap and macOS Seatbelt). With JIG_REQUIRE_SANDBOX=1 a machine with no
// working OS sandbox fails instead of skipping.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { probeSandbox } from "../src/index.ts";
import { runOuterSession } from "../src/session.ts";

const REQUIRE_SANDBOX = process.env.JIG_REQUIRE_SANDBOX === "1";
const probe = await probeSandbox();
const SKIP_REASON = probe.ok
    ? false
    : REQUIRE_SANDBOX
      ? false
      : `OS sandbox unavailable (${probe.reason ?? "unsupported"})`;
const temps: string[] = [];
const BRIDGE = path.resolve(import.meta.dirname, "../src/mcp-bridge-main.ts");
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setupEnv(jig: unknown = {}) {
    const tempBase = existsSync("/tmp") ? "/tmp" : tmpdir();
    const root = realpathSync(mkdtempSync(path.join(tempBase, "jig-session-test-")));
    temps.push(root);
    const home = path.join(root, "home");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const workspace = path.join(home, "dev", "acme");
    const repo = path.join(workspace, "orders-api");
    const tools = path.join(home, "tools");
    const attestDir = path.join(home, "attest");
    for (const dir of [home, configDir, stateDir, workspace, tools, attestDir]) mkdirSync(dir, { recursive: true });
    const cfgPath = path.join(configDir, "jig.json");
    writeFileSync(cfgPath, JSON.stringify(jig, null, 2));
    const config = loadPolicyConfig({ file: cfgPath });
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        JIG_STATE_DIR: stateDir,
        HOST_SECRET: "host-env-secret-value",
        AWS_SECRET_ACCESS_KEY: "aws-secret-value",
        SSH_AUTH_SOCK: "/run/user/1000/ssh-agent.sock",
        DOCKER_HOST: "unix:///var/run/docker.sock",
        TESTCONTAINERS_RYUK_DISABLED: "true",
    };
    return { root, home, configDir, stateDir, workspace, repo, tools, attestDir, cfgPath, config, env };
}

/** Puts a 0700 `node` wrapper outside writable roots so world-writable CI toolcaches do not fail binary trust checks. */
function installNodeShim(dir: string): string {
    const target = path.join(dir, "node");
    const quoted = `'${process.execPath.replaceAll("'", "'\\''")}'`;
    writeFileSync(target, `#!/bin/sh\nexec ${quoted} "$@"\n`, { mode: 0o700 });
    chmodSync(target, 0o700);
    return realpathSync(target);
}

function initGitRepo(dir: string): void {
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(path.join(dir, "README.md"), "hello\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

const AGENT_SCRIPT = `
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";

const [resultFile, bridgeFile, markerPath, stateDir, dockerSock, secretFile] = process.argv.slice(2);
const log = (line) => appendFileSync(resultFile, line + "\\n");
const attempt = (label, fn) => {
    try { fn(); log(label + "=OK"); } catch (error) { log(label + "=ERR_" + (error.code ?? error.name)); }
};
const connectOutcome = (socketPath) => new Promise((resolve) => {
    const socket = net.connect(socketPath);
    socket.on("connect", () => { socket.destroy(); resolve("CONNECTED"); });
    socket.on("error", (error) => resolve("ERR_" + error.code));
});

log("ENV_HOST_SECRET=" + JSON.stringify(process.env.HOST_SECRET ?? null));
log("ENV_AWS=" + JSON.stringify(process.env.AWS_SECRET_ACCESS_KEY ?? null));
log("ENV_SSH=" + JSON.stringify(process.env.SSH_AUTH_SOCK ?? null));
log("ENV_DOCKER=" + JSON.stringify(process.env.DOCKER_HOST ?? null));
log("ENV_TESTCONTAINERS=" + JSON.stringify(process.env.TESTCONTAINERS_RYUK_DISABLED ?? null));
log("PATH=" + (process.env.PATH ?? ""));
log("OUTER=" + (process.env.JIG_OUTER_SANDBOX ?? ""));

writeFileSync("agent-wrote.txt", "ok");
attempt("ENVRC_WRITE", () => writeFileSync(".envrc", "runtime\\n"));
try {
    mkdirSync("worktrees/ABC-123", { recursive: true });
    execFileSync("git", ["-C", "orders-api", "worktree", "add", "-q", "../worktrees/ABC-123/wt", "-b", "feat/session"], { stdio: "ignore" });
    writeFileSync("worktrees/ABC-123/wt/agent.txt", "ok");
    execFileSync("git", ["-C", "worktrees/ABC-123/wt", "add", "agent.txt"], { stdio: "ignore" });
    execFileSync("git", ["-C", "worktrees/ABC-123/wt", "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "outer-ok"], { stdio: "ignore" });
    log("GIT=OK");
} catch (error) {
    log("GIT=ERR_" + String(error.message ?? error));
}
attempt("MAIN_CONFIG", () => writeFileSync(path.join("orders-api", ".git", "config"), "evil"));
attempt("MAIN_HOOK", () => writeFileSync(path.join("orders-api", ".git", "hooks", "pre-commit"), "evil"));
attempt("SECRET_READ", () => readFileSync(secretFile));
attempt("DAEMON_READ", () => readFileSync(path.join(stateDir, "daemon", "token")));
attempt("MARKER_WRITE", () => writeFileSync(markerPath, "evil"));
log("DOCKER=" + (await connectOutcome(dockerSock)));

const bridge = spawn(process.execPath, [bridgeFile, "--socket", process.env.JIG_MCP_SOCKET ?? "/tmp/.jig-mcp.sock"], { stdio: ["pipe", "pipe", "pipe"] });
let bridgeOut = "";
let bridgeErr = "";
bridge.stdout.on("data", (chunk) => { bridgeOut += chunk.toString("utf8"); });
bridge.stderr.on("data", (chunk) => { bridgeErr += chunk.toString("utf8"); });
bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\\n");
const started = Date.now();
while (!bridgeOut.includes("pong") && Date.now() - started < 5000) await new Promise((resolve) => setTimeout(resolve, 50));
log("MCP_REPLY=" + bridgeOut.trim());
if (bridgeErr.trim() !== "") log("MCP_ERR=" + bridgeErr.trim().replaceAll("\\n", " | "));
log("MCP_SECOND=" + (await connectOutcome(process.env.JIG_MCP_SOCKET ?? "/tmp/.jig-mcp.sock")));
bridge.stdin.end();
await new Promise((resolve) => setTimeout(resolve, 1200));
bridge.kill("SIGKILL");
`;

const GATEWAY_SCRIPT = `
process.stdin.setEncoding("utf8");
let held = "";
process.stdin.on("data", (chunk) => {
    held += chunk;
    let at;
    while ((at = held.indexOf("\\n")) >= 0) {
        const line = held.slice(0, at);
        held = held.slice(at + 1);
        let request;
        try { request = JSON.parse(line); } catch { continue; }
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: "pong:" + (process.env.HOST_SECRET ?? "none") }) + "\\n");
    }
});
`;

describe("outer session supervisor", { skip: SKIP_REASON }, () => {
    test("probe is ok when JIG_REQUIRE_SANDBOX=1", () => {
        assert.equal(probe.ok, true, `${probe.reason ?? ""} ${probe.fix ?? ""}`);
    });

    test("runs a fake agent through MCP, git worktree add/commit, guards, marker and cleanup", async () => {
        const f = setupEnv();
        initGitRepo(f.repo);
        const secretFile = path.join(f.home, ".aws", "credentials");
        mkdirSync(path.dirname(secretFile), { recursive: true });
        writeFileSync(secretFile, "SECRET_AWS_BODY\n");
        mkdirSync(path.join(f.home, ".docker", "run"), { recursive: true });
        const dockerSock = path.join(f.home, ".docker", "run", "docker.sock");
        const dockerServer = net.createServer((socket) => socket.end());
        await new Promise<void>((resolve, reject) => {
            dockerServer.once("error", reject);
            dockerServer.listen(dockerSock, () => resolve());
        });
        dockerServer.unref();
        try {
            mkdirSync(path.join(f.stateDir, "daemon"), { recursive: true });
            writeFileSync(path.join(f.stateDir, "daemon", "token"), "STATE_SECRET\n");
            const nodeShim = installNodeShim(f.tools);
            const agentScript = path.join(f.tools, "agent.mjs");
            writeFileSync(agentScript, AGENT_SCRIPT);
            const markerFile = path.join(f.attestDir, "session.json");
            const mainConfigBefore = readFileSync(path.join(f.repo, ".git", "config"), "utf8");
            mkdirSync(path.join(f.workspace, ".vscode"), { recursive: true });
            const victim = path.join(f.root, "victim.txt");
            writeFileSync(victim, "keep\n");
            const plantedSymlink = path.join(f.workspace, ".vscode", "tasks.json");
            symlinkSync(victim, plantedSymlink);
            f.env.PATH = [f.workspace, "relative-bin", process.env.PATH ?? "/usr/bin:/bin"].join(path.delimiter);

            const running = runOuterSession({
                sessionRoot: f.workspace,
                cwd: f.workspace,
                home: f.home,
                env: f.env,
                config: f.config,
                configDir: f.configDir,
                stateDir: f.stateDir,
                agent: "generic",
                argv: [
                    nodeShim,
                    agentScript,
                    path.join(f.workspace, "agent-result.txt"),
                    BRIDGE,
                    markerFile,
                    f.stateDir,
                    dockerSock,
                    secretFile,
                ],
                nodePath: nodeShim,
                neededReadPaths: [f.stateDir],
                gatewayCommand: {
                    program: process.execPath,
                    args: ["-e", GATEWAY_SCRIPT],
                    env: { ...f.env, HOST_SECRET: "gateway-only-secret" },
                    cwd: f.workspace,
                    stderr: "ignore",
                },
                markerFile,
                captureOutput: true,
            });
            let settled = false;
            void running.then(
                () => {
                    settled = true;
                },
                () => {
                    settled = true;
                },
            );

            let markerSeen = false;
            let markerMode = 0;
            let markerBody = "";
            for (let i = 0; i < 80 && !markerSeen && !settled; i++) {
                if (existsSync(markerFile)) {
                    markerSeen = true;
                    markerMode = statSync(markerFile).mode & 0o777;
                    markerBody = readFileSync(markerFile, "utf8");
                    break;
                }
                await sleep(50);
            }
            const result = await running;
            assert.equal(result.code, 0, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
            assert.equal(result.backend, probe.backend);
            assert.equal(markerSeen, true, "attestation marker was not written while the session ran");
            assert.equal(markerMode, 0o600);
            const marker = JSON.parse(markerBody) as { version: number; backend: string; agent: string; pid: number };
            assert.equal(marker.version, 1);
            assert.equal(marker.backend, probe.backend);
            assert.equal(marker.agent, "generic");
            assert.ok(marker.pid > 0);
            assert.equal(existsSync(markerFile), false, "attestation marker is removed on exit");
            assert.equal(existsSync(path.join(f.workspace, ".envrc")), false);
            assert.equal(existsSync(plantedSymlink), false);
            assert.ok(result.audit.removed.some((entry) => entry.originalPath === plantedSymlink));
            assert.equal(readFileSync(victim, "utf8"), "keep\n");

            const lines = readFileSync(path.join(f.workspace, "agent-result.txt"), "utf8").trim().split("\n");
            const value = (prefix: string): string =>
                lines.find((line) => line.startsWith(`${prefix}=`))?.slice(prefix.length + 1) ?? "";
            if (process.platform === "linux") {
                assert.equal(value("ENVRC_WRITE"), "OK");
                assert.ok(result.audit.removed.some((entry) => entry.originalPath.endsWith(".envrc")));
            } else {
                assert.match(value("ENVRC_WRITE"), /^ERR_/);
            }
            assert.equal(value("ENV_HOST_SECRET"), "null");
            assert.equal(value("ENV_AWS"), "null");
            assert.equal(value("ENV_SSH"), "null");
            assert.equal(value("ENV_DOCKER"), "null");
            assert.equal(value("ENV_TESTCONTAINERS"), "null");
            assert.equal(value("OUTER"), "1");
            assert.ok(
                !value("PATH")
                    .split(path.delimiter)
                    .some((entry) => entry.startsWith(f.workspace)),
                value("PATH"),
            );
            assert.ok(!value("PATH").split(path.delimiter).includes("relative-bin"), value("PATH"));
            assert.equal(value("GIT"), "OK");
            assert.match(value("MAIN_CONFIG"), /^ERR_/);
            assert.match(value("MAIN_HOOK"), /^ERR_/);
            assert.match(value("SECRET_READ"), /^ERR_/);
            assert.match(value("DAEMON_READ"), /^ERR_/);
            assert.match(value("MARKER_WRITE"), /^ERR_/);
            assert.match(value("DOCKER"), /^ERR_/);
            assert.equal(
                value("MCP_REPLY"),
                JSON.stringify({ jsonrpc: "2.0", id: 1, result: "pong:gateway-only-secret" }),
                value("MCP_ERR"),
            );
            const second = value("MCP_SECOND");
            assert.ok(
                second === "ERR_ECONNREFUSED" || second === "ERR_ENOENT",
                `expected refused second MCP connection, got ${second}`,
            );
            if (process.platform === "linux") assert.equal(second, "ERR_ECONNREFUSED");
            assert.equal(readFileSync(path.join(f.repo, ".git", "config"), "utf8"), mainConfigBefore);
            assert.equal(existsSync(path.join(f.workspace, "agent-wrote.txt")), true);
            assert.equal(existsSync(path.join(f.workspace, "worktrees", "ABC-123", "wt", "agent.txt")), true);
            assert.ok(!result.audit.removed.some((entry) => entry.originalPath.endsWith(path.join("wt", ".git"))));
        } finally {
            await new Promise<void>((resolve) => dockerServer.close(() => resolve()));
        }
    });

    test("fail-closed probe failure and bwrap setup failure throw without running the command", async () => {
        const f = setupEnv();
        const nodeShim = installNodeShim(f.tools);
        await assert.rejects(
            () =>
                runOuterSession({
                    sessionRoot: f.workspace,
                    home: f.home,
                    env: f.env,
                    config: f.config,
                    configDir: f.configDir,
                    stateDir: f.stateDir,
                    agent: "generic",
                    argv: [nodeShim, "-e", "process.exit(0)"],
                    nodePath: nodeShim,
                    probeFn: async () => ({ ok: false, backend: "none", reason: "no sandbox here" }),
                }),
            /OS sandbox refused/,
        );
        await assert.rejects(
            () =>
                runOuterSession({
                    sessionRoot: f.workspace,
                    home: f.home,
                    env: f.env,
                    config: f.config,
                    configDir: f.configDir,
                    stateDir: f.stateDir,
                    agent: "generic",
                    argv: [nodeShim, "-e", "process.exit(0)"],
                    nodePath: nodeShim,
                    platform: "linux",
                    probeFn: async () => ({ ok: true, backend: "bwrap", program: "/bin/false" }),
                }),
            /OS sandbox failed to start/,
        );
    });

    test("interactive TIOCSTI gate refuses legacy_tiocsti 1 or unreadable", async () => {
        const f = setupEnv();
        const nodeShim = installNodeShim(f.tools);
        const fakeProbe = async () => ({ ok: true, backend: "bwrap" as const, program: "/bin/true" });
        for (const value of ["1", undefined]) {
            await assert.rejects(
                () =>
                    runOuterSession({
                        sessionRoot: f.workspace,
                        home: f.home,
                        env: f.env,
                        config: f.config,
                        configDir: f.configDir,
                        stateDir: f.stateDir,
                        agent: "generic",
                        argv: [nodeShim, "-e", "process.exit(0)"],
                        nodePath: nodeShim,
                        platform: "linux",
                        interactive: true,
                        readTiocsti: () => value,
                        probeFn: fakeProbe,
                    }),
                /legacy_tiocsti/,
                String(value),
            );
        }
    });

    test("host LLM proxy works in network-off bwrap mode while direct egress and real credentials stay hidden", {
        skip: process.platform !== "linux" ? "Linux bwrap test" : false,
    }, async () => {
        const f = setupEnv();
        const nodeShim = installNodeShim(f.tools);
        const agentScript = path.join(f.tools, "llm-agent.mjs");
        writeFileSync(
            agentScript,
            `
import { appendFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";

const [resultFile, upstreamPortText] = process.argv.slice(2);
const upstreamPort = Number(upstreamPortText);
const log = (line) => appendFileSync(resultFile, line + "\\n");
const base = process.env.ANTHROPIC_BASE_URL ?? "";
const dummy = process.env.ANTHROPIC_API_KEY ?? "";
log("BASE=" + base);
log("HAS_DUMMY=" + (dummy !== ""));
log("REAL_IN_ENV=" + Object.values(process.env).some((value) => typeof value === "string" && value.includes("real-host-llm-key")));
const url = new URL(base);
const req = http.request(
    {
        host: url.hostname,
        port: Number(url.port),
        path: "/v1/messages",
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": dummy },
    },
    (res) => {
        let body = "";
        res.on("data", (chunk) => { body += chunk.toString("utf8"); });
        res.on("end", async () => {
            log("LLM_STATUS=" + res.statusCode);
            log("LLM_BODY=" + body.replaceAll("\\n", "\\\\n"));
            const direct = await new Promise((resolve) => {
                const socket = net.connect(upstreamPort, "127.0.0.1");
                socket.on("connect", () => { socket.destroy(); resolve("CONNECTED"); });
                socket.on("error", (error) => resolve("ERR_" + (error.code ?? error.name)));
            });
            log("DIRECT=" + direct);
        });
    },
);
req.on("error", (error) => { log("LLM_ERR=" + (error.code ?? error.message)); process.exit(3); });
req.end(JSON.stringify({ model: "claude-test", messages: [] }));
`,
        );
        let seen: { path?: string; headers?: http.IncomingHttpHeaders; body?: string } | undefined;
        const upstream = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => {
                seen = { path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
                res.writeHead(200, { "content-type": "text/event-stream" });
                res.write("data: one\n\n");
                res.end("data: two\n\n");
            });
        });
        await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
        upstream.unref();
        const upstreamPort = (upstream.address() as net.AddressInfo).port;
        try {
            const resultFile = path.join(f.workspace, "llm-result.txt");
            const result = await runOuterSession({
                sessionRoot: f.workspace,
                cwd: f.workspace,
                home: f.home,
                env: f.env,
                config: f.config,
                configDir: f.configDir,
                stateDir: f.stateDir,
                agent: "generic",
                argv: [nodeShim, agentScript, resultFile, String(upstreamPort)],
                nodePath: nodeShim,
                llmProxy: {
                    provider: "anthropic",
                    credential: "real-host-llm-key",
                    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
                    allowInsecureLoopback: true,
                },
                captureOutput: true,
            });
            assert.equal(result.code, 0, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
            assert.equal(result.mode, "off");
            assert.ok(seen !== undefined, "upstream LLM was not called");
            assert.equal(seen?.path, "/v1/messages");
            assert.equal(seen?.headers?.["x-api-key"], "real-host-llm-key");
            assert.equal(JSON.parse(seen?.body ?? "{}").model, "claude-test");
            const lines = readFileSync(resultFile, "utf8").trim().split("\n");
            const value = (prefix: string): string =>
                lines.find((line) => line.startsWith(`${prefix}=`))?.slice(prefix.length + 1) ?? "";
            assert.match(value("BASE"), /^http:\/\/127\.0\.0\.1:\d+$/, value("BASE"));
            assert.equal(value("HAS_DUMMY"), "true");
            assert.equal(value("REAL_IN_ENV"), "false");
            assert.equal(value("LLM_STATUS"), "200");
            assert.equal(value("LLM_BODY"), "data: one\\n\\ndata: two\\n\\n");
            assert.match(value("DIRECT"), /^ERR_/, value("DIRECT"));
        } finally {
            await new Promise<void>((resolve) => upstream.close(() => resolve()));
        }
    });

    test("periodic workspace audit quarantines an absent .envrc created mid-session before exit", {
        skip: process.platform !== "linux" ? "Linux bwrap test" : false,
    }, async () => {
        const f = setupEnv();
        const nodeShim = installNodeShim(f.tools);
        const agentScript = path.join(f.tools, "periodic-agent.mjs");
        writeFileSync(
            agentScript,
            `
import { existsSync, writeFileSync } from "node:fs";
writeFileSync(".envrc", "runtime\\n");
await new Promise((resolve) => setTimeout(resolve, 600));
process.stdout.write("ENVRC_EXISTS=" + existsSync(".envrc") + "\\n");
`,
        );
        const result = await runOuterSession({
            sessionRoot: f.workspace,
            cwd: f.workspace,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            agent: "generic",
            argv: [nodeShim, agentScript],
            nodePath: nodeShim,
            auditIntervalMs: 100,
            captureOutput: true,
        });
        assert.equal(result.code, 0, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
        assert.match(result.stdout ?? "", /ENVRC_EXISTS=false/);
        assert.equal(existsSync(path.join(f.workspace, ".envrc")), false);
        assert.ok(
            result.audit.removed.some((entry) => entry.originalPath === path.join(f.workspace, ".envrc")),
            JSON.stringify(result.audit.removed),
        );
    });
});
