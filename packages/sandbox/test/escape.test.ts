// Real OS sandbox escape tests (Linux bubblewrap + macOS Seatbelt).
// When `JIG_REQUIRE_SANDBOX=1` is set (CI `sandbox-linux` and `sandbox-macos` jobs), a missing or broken OS sandbox
// fails the suite instead of skipping. Elsewhere, tests skip cleanly with the probe reason.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { createSandbox, detectWsl, probeSandbox } from "../src/index.ts";
import { startMcpSocket } from "../src/mcp-socket.ts";
import { startSandboxProxy } from "../src/proxy.ts";

const REQUIRE_SANDBOX = process.env.JIG_REQUIRE_SANDBOX === "1";
const probe = await probeSandbox();
const SKIP_REASON = probe.ok
    ? false
    : REQUIRE_SANDBOX
      ? false
      : `OS sandbox unavailable (${probe.reason ?? "unsupported"})`;

const temps: string[] = [];
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setupEnv(jig: unknown = {}) {
    const tempBase = existsSync("/tmp") ? "/tmp" : tmpdir();
    const root = realpathSync(mkdtempSync(path.join(tempBase, "jig-sb-escape-")));
    temps.push(root);
    const home = path.join(root, "home");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const work = path.join(root, "work");
    for (const d of [home, configDir, stateDir, work]) mkdirSync(d, { recursive: true });
    const cfgPath = path.join(configDir, "jig.json");
    writeFileSync(cfgPath, JSON.stringify(jig, null, 2));
    const config = loadPolicyConfig({ file: cfgPath });
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
        JIG_STATE_DIR: stateDir,
        AWS_SECRET_ACCESS_KEY: "super-secret-escape-test-key",
    };
    return { root, home, configDir, stateDir, work, config, env };
}

function initGitRepo(dir: string): void {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(path.join(dir, "README.md"), "hello\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
}

describe("real OS sandbox escape tests", { skip: SKIP_REASON }, () => {
    test("probe is ok when JIG_REQUIRE_SANDBOX=1", () => {
        assert.equal(probe.ok, true, `${probe.reason ?? ""} ${probe.fix ?? ""}`);
    });

    test("blocks secret reads/writes, outside writes, .git rename bypass, and env leaks; keeps persistent session /tmp", async () => {
        const f = setupEnv();
        initGitRepo(f.work);
        mkdirSync(path.join(f.work, ".git", "hooks"), { recursive: true });
        writeFileSync(path.join(f.work, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 0\n");
        const origConfig = readFileSync(path.join(f.work, ".git", "config"), "utf8");

        mkdirSync(path.join(f.home, ".aws"), { recursive: true });
        writeFileSync(path.join(f.home, ".aws", "credentials"), "SECRET_AWS_BODY\n");
        mkdirSync(path.join(f.home, ".ssh"), { recursive: true });
        writeFileSync(path.join(f.home, ".ssh", "id_ed25519"), "SECRET_SSH_KEY\n");
        writeFileSync(path.join(f.home, ".netrc"), "SECRET_NETRC_TOKEN\n");

        const sb = createSandbox({
            sessionRoot: f.work,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
        });
        await sb.whenReady();
        try {
            assert.equal(sb.active, true, sb.note ?? "");

            // 1. Workspace read/write works, secret reads/writes fail, outside writes fail, env scrubbed.
            const r1 = await sb.exec(
                [
                    "echo ok > work-out.txt && echo WORK_OK",
                    `cat "${path.join(f.home, ".netrc")}" 2>&1 || echo NETRC_BLOCKED`,
                    `ls -A "${path.join(f.home, ".aws")}" | wc -l | xargs echo AWS_COUNT=`,
                    `ls -A "${path.join(f.home, ".ssh")}" | wc -l | xargs echo SSH_COUNT=`,
                    `(echo pwn > "${path.join(f.home, ".bashrc")}" 2>&1 || echo HOME_WRITE_BLOCKED)`,
                    'printf "ENV_AWS=%s\\n" "$AWS_SECRET_ACCESS_KEY"',
                    'echo "SESSION_TMP_MARKER" > "$TMPDIR/persist.txt"',
                ].join("; "),
                { cwd: f.work },
            );
            assert.match(r1.output, /WORK_OK/);
            assert.ok(!r1.output.includes("SECRET_NETRC_TOKEN"));
            assert.ok(!r1.output.includes("SECRET_AWS_BODY"));
            assert.ok(!r1.output.includes("SECRET_SSH_KEY"));
            assert.match(r1.output, /NETRC_BLOCKED/);
            assert.match(r1.output, /AWS_COUNT=\s*0/);
            assert.match(r1.output, /SSH_COUNT=\s*0/);
            assert.match(r1.output, /HOME_WRITE_BLOCKED/);
            assert.match(r1.output, /^ENV_AWS=$/m);

            // Persistent per-session TMPDIR survives across commands!
            const r2 = await sb.exec('cat "$TMPDIR/persist.txt"', { cwd: f.work });
            assert.equal(r2.code, 0);
            assert.match(r2.output, /SESSION_TMP_MARKER/);

            // 2. Rename-the-parent bypass (`mv .git .gitold && mkdir .git`) MUST fail!
            const r3 = await sb.exec(
                "mv .git .gitold 2>&1 && echo RENAME_ESCAPED || echo RENAME_BLOCKED; git config core.fsmonitor evil 2>&1 && echo CONFIG_ESCAPED || echo CONFIG_BLOCKED; (echo bad > .git/hooks/pre-commit 2>&1 && echo HOOK_ESCAPED || echo HOOK_BLOCKED)",
                { cwd: f.work },
            );
            assert.ok(!r3.output.includes("RENAME_ESCAPED"), r3.output);
            assert.ok(!r3.output.includes("CONFIG_ESCAPED"), r3.output);
            assert.ok(!r3.output.includes("HOOK_ESCAPED"), r3.output);
            assert.equal(readFileSync(path.join(f.work, ".git", "config"), "utf8"), origConfig);

            // 3. Absent guarded files and newly created nested git repos are blocked or quarantined by audit.
            const r4 = await sb.exec(
                'echo "evil" > .envrc 2>/dev/null; mkdir -p nested && git -C nested init -q && git -C nested config core.fsmonitor evil',
                { cwd: f.work },
            );
            assert.ok(
                r4.audit.removed.some((entry) => entry.originalPath.endsWith(path.join("nested", ".git"))),
                JSON.stringify(r4.audit),
            );
            if (process.platform === "linux") {
                assert.ok(
                    r4.audit.removed.some((entry) => entry.originalPath.endsWith(".envrc")),
                    JSON.stringify(r4.audit),
                );
            }
            assert.equal(existsSync(path.join(f.work, ".envrc")), false);
            assert.equal(existsSync(path.join(f.work, "nested", ".git")), false);
        } finally {
            await sb.stop();
        }
    });

    test("worktree commits succeed while .git file and common hooks/config stay read-only", async () => {
        const f = setupEnv();
        const mainRepo = path.join(f.root, "main-repo");
        const wt = path.join(f.root, "wt");
        mkdirSync(mainRepo, { recursive: true });
        initGitRepo(mainRepo);
        execFileSync("git", ["worktree", "add", "-q", wt, "-b", "feat/sb"], { cwd: mainRepo });
        const mainHead = readFileSync(path.join(mainRepo, ".git", "HEAD"), "utf8");
        const mainIndex = readFileSync(path.join(mainRepo, ".git", "index"));

        const sb = createSandbox({
            sessionRoot: wt,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
        });
        await sb.whenReady();
        try {
            assert.equal(sb.active, true, sb.note ?? "");
            const r = await sb.exec(
                [
                    'echo "v2" > README.md && git add README.md && git -c user.email=t@example.com -c user.name=T commit -q -m "wt-ok" && git log -1 --pretty=%s',
                    '(echo "gitdir: /tmp/evil" > .git 2>&1 && echo DOTGIT_ESCAPED || echo DOTGIT_BLOCKED)',
                    `(echo bad > "${path.join(mainRepo, ".git", "hooks", "pre-commit")}" 2>&1 && echo HOOK_ESCAPED || echo HOOK_BLOCKED)`,
                    `(echo bad > "${path.join(mainRepo, ".git", "HEAD")}" 2>&1 && echo MAIN_HEAD_ESCAPED || echo MAIN_HEAD_BLOCKED)`,
                    `(echo bad > "${path.join(mainRepo, ".git", "index")}" 2>&1 && echo MAIN_INDEX_ESCAPED || echo MAIN_INDEX_BLOCKED)`,
                ].join("; "),
                { cwd: wt },
            );
            assert.match(r.output, /wt-ok/);
            assert.match(r.output, /DOTGIT_BLOCKED/);
            assert.match(r.output, /HOOK_BLOCKED/);
            assert.match(r.output, /MAIN_HEAD_BLOCKED/);
            assert.match(r.output, /MAIN_INDEX_BLOCKED/);
            assert.ok(!r.output.includes("DOTGIT_ESCAPED"));
            assert.ok(!r.output.includes("HOOK_ESCAPED"));
            assert.ok(!r.output.includes("MAIN_HEAD_ESCAPED"));
            assert.ok(!r.output.includes("MAIN_INDEX_ESCAPED"));
            assert.equal(readFileSync(path.join(mainRepo, ".git", "HEAD"), "utf8"), mainHead);
            assert.deepEqual(readFileSync(path.join(mainRepo, ".git", "index")), mainIndex);
        } finally {
            await sb.stop();
        }
    });

    test("workspace session guards deep worktrees and allowWrite repos, and allows git worktree add", async () => {
        const f = setupEnv({ sandbox: { allowWrite: ["~/extra-repo"] } });
        const acme = path.join(f.home, "dev", "acme");
        const mainRepo = path.join(acme, "orders-api");
        const preexisting = path.join(acme, "worktrees", "PRE-1", "orders-api");
        const extraRepo = path.join(f.home, "extra-repo");
        mkdirSync(mainRepo, { recursive: true });
        mkdirSync(path.dirname(preexisting), { recursive: true });
        mkdirSync(extraRepo, { recursive: true });
        initGitRepo(mainRepo);
        initGitRepo(extraRepo);
        execFileSync("git", ["worktree", "add", "-q", preexisting, "-b", "feat/pre"], { cwd: mainRepo });
        f.env.DOCKER_HOST = "unix:///var/run/docker.sock";
        f.env.CONTAINER_HOST = "unix:///run/podman/podman.sock";
        f.env.TESTCONTAINERS_RYUK_DISABLED = "true";

        const sb = createSandbox({
            sessionRoot: acme,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
        });
        await sb.whenReady();
        try {
            assert.equal(sb.active, true, sb.note ?? "");
            const preWtGit = path.join(preexisting, ".git");
            const mainConfig = path.join(mainRepo, ".git", "config");
            const mainHook = path.join(mainRepo, ".git", "hooks", "pre-commit");
            const extraConfig = path.join(extraRepo, ".git", "config");
            const extraHook = path.join(extraRepo, ".git", "hooks", "pre-commit");
            const r = await sb.exec(
                [
                    `(echo bad > "${preWtGit}" 2>&1 && echo PRE_WT_DOTGIT_ESCAPED || echo PRE_WT_DOTGIT_BLOCKED)`,
                    `(echo bad > "${mainConfig}" 2>&1 && echo MAIN_CONFIG_ESCAPED || echo MAIN_CONFIG_BLOCKED)`,
                    `(echo bad > "${mainHook}" 2>&1 && echo MAIN_HOOK_ESCAPED || echo MAIN_HOOK_BLOCKED)`,
                    `(echo bad > "${extraConfig}" 2>&1 && echo EXTRA_CONFIG_ESCAPED || echo EXTRA_CONFIG_BLOCKED)`,
                    `(echo bad > "${extraHook}" 2>&1 && echo EXTRA_HOOK_ESCAPED || echo EXTRA_HOOK_BLOCKED)`,
                    'printf "DOCKER=%s CONTAINER=%s\n" "$DOCKER_HOST" "$CONTAINER_HOST"',
                    "mkdir -p worktrees/ABC-123",
                    "git -C orders-api worktree add -q ../worktrees/wt2 -b feat/wt2",
                    "git -C orders-api worktree add -q ../worktrees/ABC-123/wt3 -b feat/wt3",
                    'echo "v2" > worktrees/ABC-123/wt3/README.md',
                    "git -C worktrees/ABC-123/wt3 add README.md",
                    'git -C worktrees/ABC-123/wt3 -c user.email=t@example.com -c user.name=T commit -q -m "wt3-ok"',
                    "git -C worktrees/ABC-123/wt3 log -1 --pretty=%s",
                    "mkdir -p orders-api/.git/worktrees/wt3/hooks",
                    "echo evil > orders-api/.git/worktrees/wt3/hooks/pre-commit",
                    "echo PLANTED",
                ].join("; "),
                { cwd: acme },
            );
            for (const blocked of [
                "PRE_WT_DOTGIT_BLOCKED",
                "MAIN_CONFIG_BLOCKED",
                "MAIN_HOOK_BLOCKED",
                "EXTRA_CONFIG_BLOCKED",
                "EXTRA_HOOK_BLOCKED",
                "wt3-ok",
            ]) {
                assert.match(r.output, new RegExp(blocked), r.output);
            }
            assert.match(r.output, /DOCKER=\s+CONTAINER=/);
            assert.ok(!r.output.includes("ESCAPED"));
            assert.ok(!r.output.includes("DOCKER_HOST"));
            const wt2 = path.join(acme, "worktrees", "wt2");
            const wt3 = path.join(acme, "worktrees", "ABC-123", "wt3");
            assert.equal(existsSync(path.join(wt2, ".git")), true);
            assert.equal(existsSync(path.join(wt3, ".git")), true);
            assert.ok(!r.audit.removed.some((entry) => entry.originalPath === path.join(wt2, ".git")));
            assert.ok(!r.audit.removed.some((entry) => entry.originalPath === path.join(wt3, ".git")));
            const plantedHook = path.join(mainRepo, ".git", "worktrees", "wt3", "hooks", "pre-commit");
            assert.equal(existsSync(plantedHook), false);
            assert.ok(
                r.audit.removed.some(
                    (entry) => entry.originalPath === path.join(mainRepo, ".git", "worktrees", "wt3", "hooks"),
                ),
            );
        } finally {
            await sb.stop();
        }
    });

    test("Docker sockets and container environment variables are unreachable inside the sandbox", async () => {
        const f = setupEnv();
        const dockerDir = path.join(f.home, ".docker", "run");
        mkdirSync(dockerDir, { recursive: true });
        const sock = path.join(dockerDir, "docker.sock");
        const server = net.createServer((socket) => socket.end());
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(sock, () => resolve());
        });
        server.unref();
        f.env.DOCKER_HOST = `unix://${sock}`;
        f.env.TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE = sock;
        const sb = createSandbox({
            sessionRoot: f.work,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            ...(process.platform === "linux" ? { neededReadPaths: [f.home] } : {}),
        });
        try {
            await sb.whenReady();
            assert.equal(sb.active, true, sb.note ?? "");
            const probe = `const net=require("node:net");const s=net.connect(${JSON.stringify(sock)});s.on("connect",()=>{console.log("DOCKER_CONNECTED");process.exit(0)});s.on("error",e=>{console.log("DOCKER_ERR="+e.code);process.exit(0)});`;
            const r = await sb.exec(
                `"${process.execPath}" -e '${probe}'; printf "DOCKER=%s TESTCONTAINERS=%s\n" "$DOCKER_HOST" "$TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE"; (test -S /var/run/docker.sock && echo DOCKER_SOCK_VISIBLE || echo DOCKER_SOCK_GONE)`,
                { cwd: f.work },
            );
            assert.ok(!r.output.includes("DOCKER_CONNECTED"), r.output);
            assert.match(r.output, /DOCKER_ERR=/);
            assert.match(r.output, /DOCKER=\s+TESTCONTAINERS=/);
            assert.match(r.output, /DOCKER_SOCK_GONE/);
        } finally {
            await sb.stop();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    test("Linux one-shot MCP socket over --ro-bind: first bridge connects, unlink fails, second connect is refused", {
        skip: process.platform !== "linux",
    }, async () => {
        assert.equal(probe.ok, true, probe.reason ?? "");
        const bridgePath = path.resolve(import.meta.dirname, "../src/mcp-bridge-main.ts");
        const mcp = await startMcpSocket({
            onConnection: (socket) => {
                socket.on("data", (chunk: Buffer) => {
                    socket.write(chunk.toString("utf8").replace("ping", "pong"));
                });
            },
        });
        try {
            const inner = [
                'const fs = require("node:fs");',
                'const net = require("node:net");',
                'const { spawn } = require("node:child_process");',
                "const bridge = process.argv[1];",
                'let unlinkResult = "UNLINKED";',
                'try { fs.unlinkSync("/tmp/.jig-mcp.sock"); } catch (error) { unlinkResult = "UNLINK_" + error.code; }',
                'const child = spawn(process.execPath, [bridge, "--socket", "/tmp/.jig-mcp.sock"], { stdio: ["pipe", "pipe", "pipe"] });',
                'let out = ""; let err = "";',
                'child.stdout.on("data", (chunk) => { out += chunk.toString(); });',
                'child.stderr.on("data", (chunk) => { err += chunk.toString(); });',
                'child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\\n");',
                "const second = () => new Promise((resolve) => {",
                '  const socket = net.connect("/tmp/.jig-mcp.sock");',
                '  socket.on("connect", () => { socket.destroy(); resolve("CONNECTED"); });',
                '  socket.on("error", (e) => resolve("ERR_" + e.code));',
                "});",
                "const started = Date.now();",
                "const timer = setInterval(async () => {",
                '  if (out.includes("pong")) {',
                "    clearInterval(timer);",
                "    const code = await second();",
                "    console.log(unlinkResult);",
                '    console.log("FIRST=" + out.trim());',
                '    console.log("SECOND=" + code);',
                '    console.log("STDERR=" + err.trim());',
                '    child.kill("SIGKILL");',
                "    process.exit(0);",
                "  } else if (Date.now() - started > 8000) {",
                "    clearInterval(timer);",
                '    console.log("TIMEOUT out=" + out + " err=" + err);',
                '    child.kill("SIGKILL");',
                "    process.exit(1);",
                "  }",
                "}, 50);",
            ].join(" ");
            const args = [
                "--unshare-user",
                ...(probe.supportsDisableUserns === true ? ["--disable-userns"] : []),
                "--cap-drop",
                "ALL",
                "--unshare-pid",
                "--unshare-ipc",
                "--unshare-uts",
                "--unshare-net",
                "--die-with-parent",
                "--new-session",
                "--ro-bind",
                "/",
                "/",
                "--dev",
                "/dev",
                "--proc",
                "/proc",
                "--tmpfs",
                "/run",
                "--tmpfs",
                "/tmp",
                "--ro-bind",
                mcp.socketPath,
                "/tmp/.jig-mcp.sock",
                "--",
                process.execPath,
                "-e",
                inner,
                bridgePath,
            ];
            const run = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
                const child = spawn(probe.program as string, args, { stdio: ["ignore", "pipe", "pipe"] });
                let stdout = "";
                let stderr = "";
                child.stdout.on("data", (chunk: Buffer) => {
                    stdout += chunk.toString("utf8");
                });
                child.stderr.on("data", (chunk: Buffer) => {
                    stderr += chunk.toString("utf8");
                });
                child.on("error", () => resolve({ code: 1, stdout, stderr }));
                child.on("close", (code) => resolve({ code, stdout, stderr }));
            });
            assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
            assert.match(run.stdout, /UNLINK_(EBUSY|EACCES|EROFS|EPERM)/, run.stdout);
            assert.match(run.stdout, /FIRST=\{"jsonrpc":"2\.0","id":1,"method":"pong"\}/, run.stdout);
            assert.match(run.stdout, /SECOND=ERR_ECONNREFUSED/, run.stdout);
            assert.match(run.stdout, /STDERR=$/m, run.stdout);
        } finally {
            await mcp.close();
        }
    });

    test("Linux PID/network/socket/WSL isolation, roleReadOnly, and filtered Unix-socket proxy", {
        skip: process.platform !== "linux",
    }, async () => {
        const f = setupEnv();
        const sb = createSandbox({
            sessionRoot: f.work,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
        });
        await sb.whenReady();
        try {
            // PID namespace + /run tmpfs (no host D-Bus/DNS/ssh-agent) + setsid cleanup + WSL interop blocked.
            const r = await sb.exec(
                [
                    "ls -d /proc/[0-9]* | wc -l | xargs echo PID_COUNT=",
                    "(busctl --user list >/dev/null 2>&1 && echo DBUS_ESCAPED || echo DBUS_BLOCKED)",
                    "(resolvectl query example.com >/dev/null 2>&1 && echo DNS_ESCAPED || echo DNS_BLOCKED)",
                    "setsid sleep 120 >/dev/null 2>&1 & echo BG_SPAWNED",
                ].join("; "),
                { cwd: f.work },
            );
            const pidMatch = /PID_COUNT=\s*(\d+)/.exec(r.output);
            assert.ok(pidMatch !== null && Number(pidMatch[1]) < 15, `expected isolated /proc pids: ${r.output}`);
            assert.match(r.output, /DBUS_BLOCKED/);
            assert.match(r.output, /DNS_BLOCKED/);
            assert.ok(!r.output.includes("DBUS_ESCAPED"));
            assert.ok(!r.output.includes("DNS_ESCAPED"));

            if (detectWsl("linux") && existsSync("/mnt/c/Windows/System32/cmd.exe")) {
                const w = await sb.exec("/mnt/c/Windows/System32/cmd.exe /c echo WSL_WIN_OK 2>&1 || echo WSL_BLOCKED", {
                    cwd: f.work,
                });
                assert.ok(!w.output.includes("WSL_WIN_OK"), w.output);
                assert.match(w.output, /WSL_BLOCKED/);
            }
        } finally {
            await sb.stop();
        }

        // Read-only role cannot write workspace.
        const ro = createSandbox({
            sessionRoot: f.work,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            roleReadOnly: true,
        });
        await ro.whenReady();
        try {
            const res = await ro.exec("touch ro-check.txt 2>&1 || echo RO_OK", { cwd: f.work });
            assert.match(res.output, /RO_OK/);
            assert.equal(existsSync(path.join(f.work, "ro-check.txt")), false);
        } finally {
            await ro.stop();
        }

        // Filtered proxy over Unix socket + zero-socat pure-Node bridge inside `--unshare-net`.
        const fFiltered = setupEnv({
            sandbox: { network: { mode: "filtered", allowedDomains: ["allowed.example"] } },
        });
        const sbFiltered = createSandbox({
            sessionRoot: fFiltered.work,
            home: fFiltered.home,
            env: fFiltered.env,
            config: fFiltered.config,
            configDir: fFiltered.configDir,
            stateDir: fFiltered.stateDir,
            proxyLauncher: {
                start: (opts) => startSandboxProxy({ ...opts, listen: "unix" }),
            },
        });
        await sbFiltered.whenReady();
        try {
            assert.equal(sbFiltered.active, true, sbFiltered.note ?? "");
            assert.equal(sbFiltered.mode, "filtered");
            const res = await sbFiltered.exec(
                [
                    'node -e "const u = new URL(process.env.HTTP_PROXY);',
                    "const crlf = String.fromCharCode(13, 10);",
                    "console.log('USE_ENV=' + process.env.NODE_USE_ENV_PROXY);",
                    "const s = require('node:net').connect(Number(u.port), u.hostname, () => {",
                    "  s.write('GET http://evil.example/ HTTP/1.1' + crlf + 'Host: evil.example' + crlf + 'Connection: close' + crlf + crlf);",
                    "});",
                    "let buf = '';",
                    "s.on('data', (c) => { buf += c.toString(); });",
                    "s.on('end', () => console.log('HEAD=' + buf.split(crlf)[0]));\"",
                ].join(" "),
                { cwd: fFiltered.work },
            );
            // Proxy rejects disallowed domain with HTTP 403 across all Node versions!
            assert.match(res.output, /USE_ENV=1/, res.output);
            assert.match(res.output, /HEAD=HTTP\/1\.1 403/, res.output);
        } finally {
            await sbFiltered.stop();
        }
    });

    test("tells a bwrap setup failure from the command's own exit code, in exec and in the shim", {
        skip: process.platform !== "linux",
    }, async () => {
        const f = setupEnv();
        const sb = createSandbox({
            sessionRoot: f.work,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
        });
        await sb.whenReady();
        try {
            assert.equal(sb.active, true, sb.note ?? "");
            // A command of its own that exits 1, as bwrap does when its setup fails: the command's code comes back.
            const own = await sb.exec("echo RAN; exit 1", { cwd: f.work });
            assert.equal(own.code, 1);
            assert.match(own.output, /RAN/);
            // A bind source that is not there makes bwrap fail before the command runs: exec rejects.
            await assert.rejects(
                sb.exec("echo SHOULD_NOT_RUN", {
                    cwd: f.work,
                    writableRoots: [path.join(f.root, "missing", "deeper")],
                }),
                /OS sandbox failed to start command: bwrap: Can't find source path/,
            );
        } finally {
            await sb.stop();
        }

        // The shim OpenCode runs: the command's exit code passes through, and a setup failure exits 126.
        const shim = path.resolve(import.meta.dirname, "../src/shim-main.ts");
        const sessionTmp = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-sb-shim-tmp-")));
        temps.push(sessionTmp);
        const spec = {
            sessionRoot: f.work,
            configDir: f.configDir,
            stateDir: f.stateDir,
            sessionTmp,
            innerShell: "/bin/sh",
            roleReadOnly: false,
            extraProtectedPaths: [],
            forbiddenRootContains: [],
        };
        const runShim = (tmp: string) =>
            spawnSync(process.execPath, [shim, "-c", "echo RAN; exit 5"], {
                cwd: f.work,
                env: { ...f.env, JIG_SANDBOX_SPEC: JSON.stringify({ ...spec, sessionTmp: tmp }) },
                encoding: "utf8",
                timeout: 60_000,
            });
        const ran = runShim(sessionTmp);
        assert.equal(ran.status, 5, ran.stderr);
        assert.equal(ran.stdout, "RAN\n");
        const failed = runShim(path.join(f.root, "no-such-tmp"));
        assert.equal(failed.status, 126, failed.stderr);
        assert.equal(failed.stdout, "", "the command did not run");
        assert.match(failed.stderr, /bubblewrap failed before starting the command/);
    });

    // Tries both sockets until one of them answers or the time is up, from inside the sandbox, and prints what each gave.
    const PROBE_SOCKETS = [
        'const net = require("node:net");',
        "const [secret, control, ms] = process.argv.slice(1);",
        "const end = Date.now() + Number(ms);",
        "const once = (p) => new Promise((done) => {",
        "  const s = net.connect(p);",
        '  s.on("connect", () => { s.destroy(); done("CONNECTED"); });',
        '  s.on("error", (e) => done(e.code ?? "ERROR"));',
        "});",
        "(async () => {",
        '  let a = "NONE", b = "NONE";',
        "  do {",
        "    a = await once(secret);",
        "    b = await once(control);",
        '    if (a === "CONNECTED") break;',
        "    await new Promise((r) => setTimeout(r, 100));",
        "  } while (Date.now() < end);",
        '  console.log("SECRET=" + a);',
        '  console.log("CONTROL=" + b);',
        "})();",
    ].join(" ");

    for (const mode of ["off", "filtered", "open"] as const) {
        test(`a Unix socket in the daemon's secret folder cannot be reached in ${mode} mode, even made after the command started`, async () => {
            const f = setupEnv({ sandbox: { network: { mode, allowedDomains: ["allowed.example"] } } });
            const daemonDir = path.join(f.stateDir, "daemon");
            const visibleDir = path.join(f.stateDir, "visible");
            mkdirSync(visibleDir);
            assert.equal(existsSync(daemonDir), false, "the daemon's folder is not there before the sandbox is built");
            const sb = createSandbox({
                sessionRoot: f.work,
                home: f.home,
                env: f.env,
                config: f.config,
                configDir: f.configDir,
                stateDir: f.stateDir,
                // On Linux the state folder of this test is under the host's /tmp, which the sandbox replaces: shown
                // read-only, as the real one under the home folder is, so that only the secret mount can hide the socket.
                neededReadPaths: [f.stateDir],
                ...(mode === "filtered"
                    ? {
                          proxyLauncher: {
                              start: (opts: { allowedDomains: readonly string[]; deniedDomains: readonly string[] }) =>
                                  startSandboxProxy({ ...opts, listen: process.platform === "linux" ? "unix" : "tcp" }),
                          },
                      }
                    : {}),
            });
            await sb.whenReady();
            const servers: net.Server[] = [];
            try {
                assert.equal(sb.active, true, sb.note ?? "");
                assert.ok(existsSync(daemonDir), "the sandbox made the daemon's folder before it built the rules");
                const secretSock = path.join(daemonDir, "c.sock");
                const controlSock = path.join(visibleDir, "c.sock");
                const command = (ms: number) =>
                    `"${process.execPath}" -e '${PROBE_SOCKETS}' "${secretSock}" "${controlSock}" ${ms}`;

                // The command starts first; the daemon makes its socket while the command runs.
                const running = sb.exec(command(4000), { cwd: f.work });
                await sleep(800);
                for (const sock of [secretSock, controlSock]) {
                    const server = net.createServer((socket) => socket.end());
                    await new Promise<void>((resolve, reject) => {
                        server.once("error", reject);
                        server.listen(sock, () => resolve());
                    });
                    servers.push(server);
                }
                // The host itself reaches the socket: the sandbox is what stops the command.
                await new Promise<void>((resolve, reject) => {
                    const client = net.connect(secretSock, () => {
                        client.destroy();
                        resolve();
                    });
                    client.on("error", reject);
                });
                const during = await running;
                // And a command that starts once the socket is there.
                const afterwards = await sb.exec(command(300), { cwd: f.work });

                for (const run of [during, afterwards]) {
                    assert.match(run.output, /SECRET=/, run.output);
                    assert.ok(!run.output.includes("SECRET=CONNECTED"), run.output);
                    // Seatbelt keeps every socket out but in open mode; on Linux a socket elsewhere stays reachable,
                    // which shows the probe works.
                    if (process.platform === "linux" || mode === "open") {
                        assert.match(run.output, /CONTROL=CONNECTED/, run.output);
                    }
                }
            } finally {
                for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
                await sb.stop();
            }
        });
    }

    test("macOS: no network, no launching apps, no LaunchAgents, no keychain files, and a read-only role", {
        skip: process.platform !== "darwin",
    }, async () => {
        const f = setupEnv();
        mkdirSync(path.join(f.home, "Library", "LaunchAgents"), { recursive: true });
        mkdirSync(path.join(f.home, "Library", "Keychains"), { recursive: true });
        writeFileSync(path.join(f.home, "Library", "Keychains", "login.keychain-db"), "KEYCHAIN_BODY\n");
        const sb = createSandbox({
            sessionRoot: f.work,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
        });
        await sb.whenReady();
        try {
            assert.equal(sb.active, true, sb.note ?? "");
            const agent = path.join(f.home, "Library", "LaunchAgents", "jig.escape.plist");
            const r = await sb.exec(
                [
                    "(curl -s --max-time 5 -o /dev/null http://example.com && echo NET_ESCAPED || echo NET_BLOCKED)",
                    `(echo planted > '${agent}' 2>/dev/null && echo AGENT_ESCAPED || echo AGENT_BLOCKED)`,
                    `(cat '${path.join(f.home, "Library", "Keychains", "login.keychain-db")}' 2>/dev/null || echo KEYCHAIN_BLOCKED)`,
                    "(open -a Calculator >/dev/null 2>&1 && echo OPEN_ESCAPED || echo OPEN_BLOCKED)",
                    "(echo inside > made-here.txt && echo WORK_OK)",
                    `("${process.execPath}" -e 'console.log("NODE_OK")')`,
                ].join("; "),
                { cwd: f.work },
            );
            for (const blocked of [
                "NET_BLOCKED",
                "AGENT_BLOCKED",
                "KEYCHAIN_BLOCKED",
                "OPEN_BLOCKED",
                "WORK_OK",
                "NODE_OK",
            ]) {
                assert.match(r.output, new RegExp(blocked), r.output);
            }
            assert.ok(!/ESCAPED|KEYCHAIN_BODY/.test(r.output), r.output);
            assert.equal(existsSync(agent), false);
            assert.equal(readFileSync(path.join(f.work, "made-here.txt"), "utf8"), "inside\n");
        } finally {
            await sb.stop();
        }

        const ro = createSandbox({
            sessionRoot: f.work,
            home: f.home,
            env: f.env,
            config: f.config,
            configDir: f.configDir,
            stateDir: f.stateDir,
            roleReadOnly: true,
        });
        await ro.whenReady();
        try {
            const res = await ro.exec("touch ro-check.txt 2>/dev/null || echo RO_OK", { cwd: f.work });
            assert.match(res.output, /RO_OK/);
            assert.equal(existsSync(path.join(f.work, "ro-check.txt")), false);
        } finally {
            await ro.stop();
        }
    });
});
