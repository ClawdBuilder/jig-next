// Jig's OS sandbox for OpenCode's shells, from inside the policy-only plugin. `create.before` leaves the command alone,
// so OpenCode's own scanner, its permission rules and Jig's `tightenPermission` judge the real command; it swaps the
// shell for `jig-sh`, the shim setup writes, and hands the shim what it needs in `JIG_SANDBOX_SPEC`. The shim runs the
// command under bwrap or sandbox-exec and audits the workspace after it ends, background shells too.
//
// This file may reach only the pure part of jig-sandbox (`@clawdbuilder/jig-sandbox/pure`): probing, path rules, the
// guard audit and the network mode. The filtered-network proxy runs as a separate Node process
// (`dist/jig-sandbox-proxy.mjs`), so the plugin bundle holds no HTTP, socket or DNS code (`check-opencode.mjs`).
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { loadPolicyConfig, readRolePolicy, resolveConfigFile, stateDir } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import {
    auditWorkspaceGuards,
    canonicalPath,
    computeSandboxRules,
    effectiveNetworkMode,
    probeSandbox,
    SHIM_SPEC_ENV,
} from "@clawdbuilder/jig-sandbox/pure";
import type { ProbeOptions, SandboxProbe, SandboxShimSpec } from "@clawdbuilder/jig-sandbox/pure";
import { opencodeConfigDir, opencodeDataDir, opencodeProtectedPaths, opencodeStateDir } from "../paths.ts";
import { Refusal } from "./guard.ts";
import type { ShellCreateBefore } from "./opencode-types.ts";

/** POSIX shells the shim can run a command in with `-c`. */
const POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "fish"]);
const WINDOWS_SHELLS = new Set(["cmd", "pwsh", "powershell"]);
const PROXY_START_MS = 10_000;

export interface ShellSandboxOptions {
    env: NodeJS.ProcessEnv;
    home: string;
    /** The folder of `jig.json`, when it was named. */
    configDir?: string;
    /** The Node program that runs the proxy. */
    nodePath: string;
    /** `jig-sh`, the shell setup writes beside OpenCode's settings. */
    shimPath?: string;
    /** `jig-sandbox-proxy.mjs`, for `network.mode: "filtered"`. */
    proxyPath?: string;
    ownFiles: readonly string[];
    /** Checks whether the OS sandbox works. Default: jig-sandbox's probe. A test gives its own. */
    probe?: (options: ProbeOptions) => Promise<SandboxProbe>;
}

interface Proxy {
    key: string;
    child: ChildProcess;
    socket?: string;
    port?: number;
}

/** The setting that makes the sandbox run commands, read fresh for each shell so a change counts at once. */
function readConfig(options: ShellSandboxOptions): { config: LoadedPolicyConfig; configDir: string } {
    const resolved = resolveConfigFile({
        ...(options.configDir === undefined ? {} : { explicitDir: options.configDir }),
        env: options.env,
    });
    return { config: loadPolicyConfig({ file: resolved.file }), configDir: resolved.dir };
}

/** Whether this child's role may not write: its sandbox then mounts the working folder read-only. A role policy that
 *  cannot be read counts as one that may not write. */
function roleIsReadOnly(env: NodeJS.ProcessEnv): boolean {
    const reading = readRolePolicy(env);
    return reading.kind === "unreadable" || (reading.kind === "policy" && !reading.policy.writes);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Starts the filtered-network proxy as its own Node process and reads where it listens. */
function startProxy(options: ShellSandboxOptions, config: LoadedPolicyConfig, key: string): Promise<Proxy> {
    const proxyPath = options.proxyPath;
    if (proxyPath === undefined || !existsSync(proxyPath)) {
        return Promise.reject(new Error("the filtered network proxy (jig-sandbox-proxy.mjs) is not there"));
    }
    const { allowedDomains, deniedDomains } = config.sandbox.network;
    const child = spawn(options.nodePath, [proxyPath], {
        env: {
            PATH: options.env.PATH ?? "",
            JIG_SANDBOX_PROXY_CONFIG: JSON.stringify({ allowedDomains, deniedDomains }),
        },
        stdio: ["pipe", "pipe", "pipe"],
    });
    return new Promise((resolve, reject) => {
        let out = "";
        let err = "";
        const fail = (why: string): void => {
            clearTimeout(timer);
            child.kill("SIGKILL");
            reject(new Error(`the filtered network proxy did not start: ${why}`));
        };
        const timer = setTimeout(() => fail("it did not answer in time"), PROXY_START_MS);
        child.stderr?.on("data", (chunk: Buffer) => {
            err += chunk.toString("utf8");
        });
        child.once("error", (error) => fail(error.message));
        child.once("exit", (code) => fail(`it exited (${code ?? "signal"}): ${err.trim().split("\n")[0] ?? ""}`));
        child.stdout?.on("data", (chunk: Buffer) => {
            out += chunk.toString("utf8");
            const end = out.indexOf("\n");
            if (end < 0) return;
            clearTimeout(timer);
            child.removeAllListeners("exit");
            try {
                const said = JSON.parse(out.slice(0, end)) as { socket?: unknown; port?: unknown };
                resolve({
                    key,
                    child,
                    ...(typeof said.socket === "string" ? { socket: said.socket } : {}),
                    ...(typeof said.port === "number" ? { port: said.port } : {}),
                });
            } catch {
                fail("it said something that is not JSON");
            }
        });
    });
}

/** Refuses a shell with what to do about it. */
function refuse(why: string, fix?: string): never {
    throw new Refusal(`Jig refused this shell: ${why}.${fix === undefined ? "" : ` ${fix}`}`);
}

/** The shell's environment, which the spec goes into. A shell with neither PATH nor HOME is a remote workspace's, where
 *  this machine's sandbox cannot reach. */
function localShellEnv(shell: ShellCreateBefore): Record<string, string | undefined> {
    const env = shell.env;
    if (!isRecord(env)) return refuse("OpenCode gave the shell no environment");
    if (env.PATH === undefined && env.HOME === undefined) {
        refuse(
            "this looks like a remote workspace (no PATH and no HOME), where Jig's OS sandbox cannot run",
            'Work in a local folder, or set "sandbox": { "enabled": false } in jig.json.',
        );
    }
    return env as Record<string, string | undefined>;
}

/** The POSIX shell the shim runs the command in: OpenCode's choice, or `/bin/sh`. */
function innerShell(shell: ShellCreateBefore, shimPath: string): string {
    const inner = typeof shell.shell === "string" && shell.shell !== "" ? shell.shell : "/bin/sh";
    // A Windows path names its folders with backslashes, which a POSIX basename does not split.
    const name = (inner.split(/[\\/]/).pop() ?? inner).toLowerCase().replace(/\.exe$/, "");
    const fix = "Set OpenCode's shell to bash.";
    if (inner === shimPath || name === "jig-sh") refuse("the shell is already Jig's sandbox shell");
    if (WINDOWS_SHELLS.has(name)) refuse(`${name} is not a POSIX shell, and Jig's sandbox runs commands with one`, fix);
    if (!POSIX_SHELLS.has(name)) refuse(`Jig's sandbox does not know the shell ${name}`, fix);
    return inner;
}

/** What the sandbox keeps from the command beyond the defaults: OpenCode's own files, and the folders a session root
 *  must not contain. */
function guardedFor(options: ShellSandboxOptions, sessionRoot: string) {
    const { env, home } = options;
    const dirs = {
        configDir: opencodeConfigDir(env, home),
        dataDir: opencodeDataDir(env, home),
        stateDir: opencodeStateDir(env, home),
    };
    const extraProtectedPaths = opencodeProtectedPaths({
        ...dirs,
        cwd: sessionRoot,
        home,
        ...(env.OPENCODE_DB === undefined ? {} : { database: env.OPENCODE_DB }),
        ownFiles: options.ownFiles,
    });
    return { extraProtectedPaths, forbiddenRootContains: Object.values(dirs) };
}

export interface ShellSandbox {
    /** Whether a shell started now would run in the OS sandbox: what the role gate is told for a shell command. */
    activeForShell(): Promise<boolean>;
    /** Points one shell at `jig-sh`, or refuses it. Leaves `shell.command` as it is. */
    wrap(shell: ShellCreateBefore, sessionRoot: string): Promise<void>;
    /** Stops the proxy and removes the session's private /tmp. */
    cleanup(): Promise<void>;
}

export function createShellSandbox(options: ShellSandboxOptions): ShellSandbox {
    const probe = options.probe ?? probeSandbox;
    let probing: Promise<SandboxProbe> | undefined;
    let sessionTmp: string | undefined;
    let proxy: Promise<Proxy> | undefined;

    /** Probed once per setup while it works; a failure is probed again next time, so a fix counts. */
    const probed = async (config: LoadedPolicyConfig): Promise<SandboxProbe> => {
        probing ??= probe({ env: options.env, home: options.home, programs: config.sandbox.programs });
        const result = await probing;
        if (!result.ok) probing = undefined;
        return result;
    };

    const shimReady = (): boolean => options.shimPath !== undefined && existsSync(options.shimPath);

    const tmpFolder = (): string => {
        if (sessionTmp !== undefined && existsSync(sessionTmp)) return sessionTmp;
        const uid = typeof process.getuid === "function" ? process.getuid() : 0;
        const base = process.platform === "linux" ? "/tmp" : tmpdir();
        const dir = join(base, `jig-oc-${uid}-${randomBytes(6).toString("hex")}`);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        sessionTmp = canonicalPath(dir);
        return sessionTmp;
    };

    const proxyFor = async (config: LoadedPolicyConfig): Promise<Proxy> => {
        const { allowedDomains, deniedDomains } = config.sandbox.network;
        const key = JSON.stringify([allowedDomains, deniedDomains]);
        const running = await proxy?.catch(() => undefined);
        if (running !== undefined && running.key === key && running.child.exitCode === null) return running;
        running?.child.kill("SIGTERM");
        proxy = startProxy(options, config, key);
        try {
            return await proxy;
        } catch (error) {
            proxy = undefined;
            return refuse(error instanceof Error ? error.message : String(error));
        }
    };

    return {
        async activeForShell() {
            const { config } = readConfig(options);
            if (!config.sandbox.enabled || config.problems.length > 0 || !shimReady()) return false;
            return (await probed(config)).ok;
        },

        async wrap(shell, sessionRoot) {
            const { config, configDir } = readConfig(options);
            if (config.problems.length > 0) refuse("jig.json has configuration problems", "Run `jig doctor`.");
            if (!config.sandbox.enabled) return;
            const shellEnv = localShellEnv(shell);
            const result = await probed(config);
            if (!result.ok) refuse(`the OS sandbox is not active (${result.reason ?? "it did not start"})`, result.fix);
            const shimPath = options.shimPath;
            if (shimPath === undefined || !shimReady()) {
                refuse("jig-sh, the sandbox shell, is not set up", "Run `jig setup opencode`.");
            }
            const inner = innerShell(shell, shimPath);
            const { extraProtectedPaths, forbiddenRootContains } = guardedFor(options, sessionRoot);
            const roleReadOnly = roleIsReadOnly(options.env);
            const state = stateDir(options.env);
            const tmp = tmpFolder();
            const cwd = typeof shell.cwd === "string" && isAbsolute(shell.cwd) ? shell.cwd : sessionRoot;
            const nodePath = isAbsolute(options.nodePath) ? options.nodePath : undefined;
            // Stateless sweep before the command: what a killed shell planted is quarantined first.
            const rules = computeSandboxRules({
                sessionRoot,
                cwd,
                home: options.home,
                env: options.env,
                config,
                configDir,
                stateDir: state,
                sessionTmp: tmp,
                extraProtectedPaths,
                forbiddenRootContains,
                roleReadOnly,
                ...(nodePath === undefined ? {} : { neededReadPaths: [nodePath] }),
            });
            if (rules.rootProblems.length > 0) {
                refuse(
                    `the session folder cannot be sandboxed: ${rules.rootProblems.join("; ")}`,
                    "Start OpenCode in a project folder.",
                );
            }
            auditWorkspaceGuards(rules, state);
            const proxied =
                effectiveNetworkMode(config.sandbox.network.mode) === "filtered" ? await proxyFor(config) : undefined;
            const spec: SandboxShimSpec = {
                sessionRoot,
                configDir,
                stateDir: state,
                sessionTmp: tmp,
                innerShell: inner,
                ...(proxied?.socket === undefined ? {} : { proxySocket: proxied.socket }),
                ...(proxied?.port === undefined ? {} : { proxyPort: proxied.port }),
                ...(nodePath === undefined ? {} : { nodePath }),
                roleReadOnly,
                extraProtectedPaths,
                forbiddenRootContains,
            };
            shell.shell = shimPath;
            shellEnv[SHIM_SPEC_ENV] = JSON.stringify(spec);
        },

        async cleanup() {
            const running = await proxy?.catch(() => undefined);
            proxy = undefined;
            running?.child.kill("SIGTERM");
            if (sessionTmp !== undefined) rmSync(sessionTmp, { recursive: true, force: true });
            sessionTmp = undefined;
        },
    };
}
