// Linux bubblewrap (`bwrap`) argument builder implementing the layered mount recipe, mandatory PID/IPC/UTS/mount
// namespaces, `/run` tmpfs socket isolation, WSL interop isolation, ancestor binds (blocking `.git` rename bypass),
// `--json-status-fd` setup-failure detection, and a zero-`socat` pure-Node in-sandbox TCP->Unix bridge for `filtered`.
import { existsSync } from "node:fs";
import type { SandboxNetworkSetting } from "@clawdbuilder/jig-policy";
import { validateExtraBinds } from "./extra-binds.ts";
import { effectiveNetworkMode } from "./mode.ts";
import { canonicalPath, isInsideOrEqual } from "./paths.ts";
import { IN_SANDBOX_HOOK_SOCK, IN_SANDBOX_LLM_SOCK, IN_SANDBOX_MCP_SOCK } from "./types.ts";
import type { SandboxRules, ScrubbedEnv } from "./types.ts";

export interface LinuxWrapOptions {
    rules: SandboxRules;
    scrubbed: ScrubbedEnv;
    /** Effective network mode (`ask` is treated as `off` in Phase 1). */
    mode: SandboxNetworkSetting;
    /** Command string passed directly via argv (never shell-re-quoted). */
    command?: string;
    /** Inner shell inside the sandbox (e.g. `/bin/bash` or `/bin/sh`). */
    innerShell?: string;
    /** Program and arguments to run directly instead of `innerShell -c command`. */
    argv?: readonly string[];
    /** Working directory for the command (`--chdir`). */
    cwd: string;
    /** Whether `bwrap >= 0.8` supports `--disable-userns`. */
    supportsDisableUserns: boolean;
    /** File descriptor for `--json-status-fd` (e.g. `3`). Omit when spawning without an extra pipe. */
    jsonStatusFd?: number;
    /** Use bubblewrap `--new-session` (default true; interactive outer sessions may turn it off after the TIOCSTI gate). */
    newSession?: boolean;
    /** Host Unix socket path of the filtered network proxy (required when `mode === "filtered"`). */
    proxySocket?: string;
    /** Host Unix socket path of the one-shot MCP gateway, mounted read-only at `/tmp/.jig-mcp.sock`. */
    mcpSocket?: string;
    /** Host Unix socket path of the LLM auth proxy, mounted read-only at `/tmp/.jig-llm.sock` and relayed to localhost. */
    llmSocket?: string;
    /** Sandbox env template whose `__JIG_LLM_BASE_URL__` placeholder is replaced by the in-sandbox relay URL. */
    llmEnvTemplate?: Readonly<Record<string, string>>;
    /** Host Unix socket path of the hook broker, mounted read-only at `/tmp/.jig-hook.sock`. */
    hookSocket?: string;
    /** Extra writable binds (such as an agent profile), validated against the sandbox floor. */
    extraWritable?: readonly string[];
    /** Extra read-only binds inside writable roots. */
    extraReadOnly?: readonly string[];
    /** Host Node binary path used inside the sandbox to run the TCP->Unix bridge in `filtered`/LLM proxy modes. */
    nodePath?: string;
}

const IN_SANDBOX_PROXY_SOCK = "/tmp/.jig-proxy.sock";

/**
 * Pure-Node in-sandbox TCP->Unix relay (zero `socat` dependency). Listens on `127.0.0.1:0` inside the isolated network
 * namespace (zero port collisions), forwards connections to the read-only bound host Unix sockets (filtered proxy and/or
 * LLM auth proxy), spawns the inner shell with proxy env vars and/or LLM base URL placeholder replacement, and exits
 * with the child's status. Uses `process.getBuiltinModule` (Node 22.3+) so this file contains zero static `node:net`
 * import statements.
 */
const IN_SANDBOX_BRIDGE_SCRIPT = `const net = process.getBuiltinModule("node:net");
const { spawn } = process.getBuiltinModule("node:child_process");
const argv = process.argv.slice(1);
let proxySock = null;
let llmSock = null;
let llmEnv = {};
let mode;
let rest;
if (argv[0] === "jig-bridge") {
  const cfg = JSON.parse(argv[1] || "{}");
  proxySock = typeof cfg.proxy === "string" && cfg.proxy ? cfg.proxy : null;
  llmSock = typeof cfg.llm === "string" && cfg.llm ? cfg.llm : null;
  llmEnv = cfg.llmEnv && typeof cfg.llmEnv === "object" ? cfg.llmEnv : {};
  mode = argv[2];
  rest = argv.slice(3);
} else {
  proxySock = argv[0];
  mode = argv[1];
  rest = argv.slice(2);
}
const target = mode === 'argv' ? rest : [rest[0], '-c', rest[1]];
const relay = (sockPath) => new Promise((resolve, reject) => {
  const server = net.createServer((client) => {
    const upstream = net.connect(sockPath);
    client.pipe(upstream);
    upstream.pipe(client);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  });
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server));
});
const report = (err) => { process.stderr.write('jig-sandbox bridge: ' + (err && err.message ? err.message : String(err)) + '\\n'); process.exit(127); };
(async () => {
  const servers = [];
  let proxyUrl;
  let llmBase;
  try {
    if (proxySock) {
      const server = await relay(proxySock);
      servers.push(server);
      proxyUrl = 'http://127.0.0.1:' + server.address().port;
    }
    if (llmSock) {
      const server = await relay(llmSock);
      servers.push(server);
      llmBase = 'http://127.0.0.1:' + server.address().port;
    }
  } catch (err) {
    report(err);
    return;
  }
  const env = { ...process.env };
  if (proxyUrl) {
    env.HTTP_PROXY = proxyUrl; env.HTTPS_PROXY = proxyUrl; env.http_proxy = proxyUrl; env.https_proxy = proxyUrl;
    env.NO_PROXY = ''; env.no_proxy = ''; env.NODE_USE_ENV_PROXY = '1';
    delete env.ALL_PROXY; delete env.all_proxy;
  }
  if (llmBase) {
    for (const key of Object.keys(llmEnv)) env[key] = String(llmEnv[key]).replaceAll('__JIG_LLM_BASE_URL__', llmBase);
    for (const key of Object.keys(env)) {
      if (typeof env[key] === 'string' && env[key].includes('__JIG_LLM_BASE_URL__')) {
        env[key] = env[key].replaceAll('__JIG_LLM_BASE_URL__', llmBase);
      }
    }
  }
  const child = spawn(target[0], target.slice(1), { stdio: 'inherit', env });
  const closeServers = () => { for (const server of servers) { try { server.close(); } catch {} } };
  const forward = (sig) => { try { child.kill(sig); } catch {} };
  process.on('SIGTERM', () => forward('SIGTERM'));
  process.on('SIGINT', () => forward('SIGINT'));
  child.on('exit', (code, signal) => {
    closeServers();
    if (signal) process.kill(process.pid, signal);
    process.exit(code ?? 1);
  });
  child.on('error', (err) => {
    process.stderr.write('jig-sandbox bridge: ' + err.message + '\\n');
    closeServers();
    process.exit(127);
  });
})();`;

export { effectiveNetworkMode };

function appendOpenModeResolv(args: string[]): void {
    for (const file of ["/run/systemd/resolve/stub-resolv.conf", "/run/systemd/resolve/resolv.conf"]) {
        if (existsSync(file)) args.push("--ro-bind", file, file);
    }
}

function appendWslMounts(args: string[]): void {
    if (existsSync("/mnt/wsl")) args.push("--tmpfs", "/mnt/wsl");
    if (existsSync("/mnt/wslg")) args.push("--tmpfs", "/mnt/wslg");
}

function appendSecretMounts(args: string[], rules: SandboxRules): void {
    // Directories: empty read-only tmpfs.
    for (const dir of rules.secretDirs) {
        args.push("--tmpfs", dir, "--remount-ro", dir);
    }
    // Files: bind `/dev/null` with MS_NODEV (causes EACCES on both read and write — NEVER `--dev-bind`).
    for (const file of rules.secretFiles) {
        if (rules.secretDirs.some((dir) => isInsideOrEqual(file, dir))) continue;
        args.push("--ro-bind", "/dev/null", file);
    }
}

/** Builds the complete `bwrap` argv array (excluding the `bwrap` program name itself). */
function validateLinuxOptions(options: LinuxWrapOptions): void {
    if (options.argv === undefined && (options.innerShell === undefined || options.command === undefined)) {
        throw new Error("buildLinuxBwrapArgs needs argv or innerShell and command");
    }
    if (options.argv !== undefined && options.argv.length === 0) {
        throw new Error("buildLinuxBwrapArgs needs at least one argv element");
    }
    validateExtraBinds({
        rules: options.rules,
        ...(options.extraWritable === undefined ? {} : { extraWritable: options.extraWritable }),
        ...(options.extraReadOnly === undefined ? {} : { extraReadOnly: options.extraReadOnly }),
    });
    for (const [key, value] of Object.entries(options.llmEnvTemplate ?? {})) {
        if (key === "" || key.includes("\0") || value.includes("\0")) {
            throw new Error("buildLinuxBwrapArgs llmEnvTemplate has an invalid entry");
        }
    }
}

function appendIpcSockets(args: string[], options: LinuxWrapOptions, useBridge: boolean, useLlmBridge: boolean): void {
    if (useBridge && options.proxySocket !== undefined) {
        args.push("--ro-bind", options.proxySocket, IN_SANDBOX_PROXY_SOCK);
    }
    if (options.mcpSocket !== undefined && options.mcpSocket !== "") {
        args.push("--ro-bind", options.mcpSocket, IN_SANDBOX_MCP_SOCK);
    }
    if (useLlmBridge && options.llmSocket !== undefined) {
        args.push("--ro-bind", options.llmSocket, IN_SANDBOX_LLM_SOCK);
    }
    if (options.hookSocket !== undefined && options.hookSocket !== "") {
        args.push("--ro-bind", options.hookSocket, IN_SANDBOX_HOOK_SOCK);
    }
}

function appendSandboxEnv(args: string[], scrubbed: ScrubbedEnv): void {
    for (const name of scrubbed.unsetNames) {
        args.push("--unsetenv", name);
    }
    for (const [key, value] of Object.entries(scrubbed.env)) {
        if (key === "PATH" || key === "HOME") continue;
        if (
            key === "TMPDIR" ||
            key === "TMP" ||
            key === "TEMP" ||
            key === "XDG_CACHE_HOME" ||
            key.startsWith("npm_config_") ||
            key === "GOCACHE" ||
            key === "PIP_CACHE_DIR" ||
            key === "YARN_CACHE_FOLDER" ||
            key.startsWith("GIT_")
        ) {
            args.push("--setenv", key, value);
        }
    }
}

function appendCommandExecution(
    args: string[],
    options: LinuxWrapOptions,
    useBridge: boolean,
    useLlmBridge: boolean,
): void {
    const finalArgv = options.argv ?? [options.innerShell as string, "-c", options.command as string];
    const bridgeArgs =
        options.argv === undefined
            ? ["shell", options.innerShell as string, options.command as string]
            : ["argv", ...finalArgv];
    if (useBridge && !useLlmBridge) {
        const node = options.nodePath ?? process.execPath;
        args.push("--", node, "-e", IN_SANDBOX_BRIDGE_SCRIPT, IN_SANDBOX_PROXY_SOCK, ...bridgeArgs);
    } else if (useBridge || useLlmBridge) {
        const node = options.nodePath ?? process.execPath;
        const config = JSON.stringify({
            ...(useBridge ? { proxy: IN_SANDBOX_PROXY_SOCK } : {}),
            ...(useLlmBridge ? { llm: IN_SANDBOX_LLM_SOCK, llmEnv: options.llmEnvTemplate ?? {} } : {}),
        });
        args.push("--", node, "-e", IN_SANDBOX_BRIDGE_SCRIPT, "jig-bridge", config, ...bridgeArgs);
    } else {
        args.push("--", ...finalArgv);
    }
}

export function buildLinuxBwrapArgs(options: LinuxWrapOptions): string[] {
    const { rules, scrubbed, supportsDisableUserns } = options;
    validateLinuxOptions(options);
    const mode = effectiveNetworkMode(options.mode);
    const args: string[] = [
        "--unshare-user",
        ...(supportsDisableUserns ? ["--disable-userns"] : []),
        "--cap-drop",
        "ALL",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-uts",
        ...(mode === "open" ? [] : ["--unshare-net"]),
        "--die-with-parent",
        ...(options.newSession === false ? [] : ["--new-session"]),
    ];
    if (options.jsonStatusFd !== undefined) {
        args.push("--json-status-fd", String(options.jsonStatusFd));
    }

    // 1. Read-only root + virtual filesystems + isolated `/run` (closes D-Bus, systemd-resolved, WSL interop, docker).
    args.push("--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/run");
    if (mode === "open") appendOpenModeResolv(args);
    if (rules.wsl) appendWslMounts(args);

    // 2. Per-session persistent private `/tmp`, then re-bind needed read-only paths that live under host `/tmp`.
    args.push("--bind", rules.sessionTmp, "/tmp");
    for (const needed of rules.rebindReadOnlyUnderTmp) {
        args.push("--ro-bind", needed, needed);
    }

    // 3. Validated writable roots (shallowest first).
    for (const root of rules.writableRoots) {
        args.push("--bind", root, root);
    }
    for (const root of options.extraWritable ?? []) {
        args.push("--bind", root, root);
    }

    // 4. Ancestor directory binds between writable roots and existing guarded paths (defeats `mv .git` bypass).
    for (const ancestor of rules.ancestorBinds) {
        args.push("--bind", ancestor, ancestor);
    }

    // 5. Extra read-only binds and existing guarded paths (read-only). Never non-existent paths (avoids host stubs).
    for (const readOnly of options.extraReadOnly ?? []) {
        args.push("--ro-bind", readOnly, readOnly);
    }
    for (const guarded of rules.existingGuarded) {
        args.push("--ro-bind", guarded, guarded);
    }

    // 6. Secrets ALWAYS LAST so hidden paths override everything.
    appendSecretMounts(args, rules);

    // 7. Host IPC Unix sockets (`--ro-bind` permits UNIX-CONNECT while blocking rm/replace), always after secrets.
    const useBridge = mode === "filtered" && options.proxySocket !== undefined && options.proxySocket !== "";
    const useLlmBridge = options.llmSocket !== undefined && options.llmSocket !== "";
    appendIpcSockets(args, options, useBridge, useLlmBridge);

    // 8. Environment: explicitly unset scrubbed vars and set clean values.
    appendSandboxEnv(args, scrubbed);

    const realCwd = canonicalPath(options.cwd);
    args.push("--chdir", existsSync(realCwd) ? realCwd : "/");

    // 9. Command execution via argv (zero shell re-quoting!).
    appendCommandExecution(args, options, useBridge, useLlmBridge);
    return args;
}

/**
 * Whether bwrap failed while it set the sandbox up, so the command never ran. bwrap writes `child-pid` right after it
 * clones, before any mount, and `exit-code` only once the command it ran has exited: a status with no `exit-code` from
 * a bwrap that exited on its own (no signal) is a setup failure, such as a bind source that is not there.
 */
export function bwrapSetupFailed(raw: string, signal: NodeJS.Signals | null): boolean {
    return signal === null && parseBwrapJsonStatus(raw).exitCode === undefined;
}

/** Parses `--json-status-fd` output: the pid bwrap cloned, and the exit code of the command once it has exited. */
export function parseBwrapJsonStatus(raw: string): { childPid?: number; exitCode?: number } {
    let childPid: number | undefined;
    let exitCode: number | undefined;
    for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "") continue;
        try {
            const parsed = JSON.parse(trimmed) as { "child-pid"?: unknown; "exit-code"?: unknown };
            if (typeof parsed["child-pid"] === "number") childPid = parsed["child-pid"];
            if (typeof parsed["exit-code"] === "number") exitCode = parsed["exit-code"];
        } catch {
            // Ignore partial line.
        }
    }
    return {
        ...(childPid === undefined ? {} : { childPid }),
        ...(exitCode === undefined ? {} : { exitCode }),
    };
}
