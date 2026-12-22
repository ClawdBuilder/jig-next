// Foreground outer-sandbox supervisor for `jig run`: resolves trusted host binaries and bundles, starts agent-specific
// host services (Claude hook broker, one-shot MCP gateway, host LLM proxy), invokes `@clawdbuilder/jig-sandbox/session`,
// recovers terminal sanity on interactive crash, and cleans up everything on exit. Loaded lazily from `commands/run.ts`.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPolicyConfig, secretEntry } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig, ProtectedPath, SandboxLlmAuthSetting } from "@clawdbuilder/jig-policy";
import { runOuterSession } from "@clawdbuilder/jig-sandbox/session";
import type { OuterSessionResult } from "@clawdbuilder/jig-sandbox/session";
import type { OuterRunRequest } from "./commands/run.ts";
import { expandHome } from "./context.ts";
import type { CliContext } from "./context.ts";
import { warn } from "./output.ts";
import { resolveEffectiveLlmAuth, resolveRunLlmProxy, stageModelGate, stageModelWarnings } from "./run-llm.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

interface ResolvedEntries {
    readonly nodePath: string;
    readonly gatewayEntry: string;
    readonly mcpBridgePath: string;
    readonly hookOuterPath: string;
    readonly claudeSkillsDir?: string;
}

interface PreparedAgent {
    readonly argv: readonly string[];
    readonly profileDir?: string;
    readonly extraWritableRoots: readonly string[];
    readonly extraProtectedPaths: readonly ProtectedPath[];
    readonly forbiddenRootContains: readonly string[];
    readonly neededReadPaths: readonly string[];
    readonly sandboxEnv: Readonly<Record<string, string>>;
    readonly hookSocket?: string;
    readonly warnings: readonly string[];
    close(): Promise<void>;
}

/** First regular file named `program` on absolute `PATH` entries, or undefined. */
function findOnPath(program: string, rawPath: string | undefined): string | undefined {
    for (const dir of (rawPath ?? "").split(path.delimiter)) {
        if (dir === "" || !path.isAbsolute(dir)) continue;
        const candidate = path.join(dir, program);
        try {
            if (statSync(candidate).isFile()) return candidate;
        } catch {
            // Keep searching.
        }
    }
    return undefined;
}

/** Whether a program path is owned by this user or root and not world-writable. */
function isTrustedBinary(file: string): boolean {
    try {
        const real = realpathSync(file);
        const st = statSync(real);
        if (!st.isFile() || (st.mode & 0o002) !== 0) return false;
        const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
        return uid === undefined || st.uid === uid || st.uid === 0;
    } catch {
        return false;
    }
}

/** Resolves `node` from host `PATH` first so a 0700 test/CI shim works when the toolcache binary is world-writable. */
function resolveTrustedNode(ctx: CliContext): string {
    if (ctx.outerRun?.nodePath !== undefined) return ctx.outerRun.nodePath;
    const fromPath = findOnPath("node", ctx.env.PATH);
    if (fromPath !== undefined && isTrustedBinary(fromPath)) return realpathSync(fromPath);
    return process.execPath;
}

function bundledFile(name: string): string | undefined {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const beside = path.join(dir, name);
    return existsSync(beside) ? beside : undefined;
}

function resolveEntries(ctx: CliContext): ResolvedEntries {
    const nodePath = resolveTrustedNode(ctx);
    const gatewayEntry =
        ctx.gatewayEntry ??
        bundledFile("jig-gateway.mjs") ??
        path.join(REPO_ROOT, "adapters", "claude-code", "src", "gateway-main.ts");
    const mcpBridgePath =
        ctx.outerRun?.mcpBridgePath ??
        bundledFile("jig-mcp-bridge.mjs") ??
        path.join(REPO_ROOT, "packages", "sandbox", "src", "mcp-bridge-main.ts");
    const hookOuterPath =
        ctx.outerRun?.hookOuterPath ??
        bundledFile("jig-hook-outer.mjs") ??
        path.join(REPO_ROOT, "adapters", "claude-code", "src", "hook-outer-main.ts");
    const bundledSkills = bundledFile("claude-code/skills");
    const claudeSkillsDir =
        ctx.outerRun?.claudeSkillsDir ??
        bundledSkills ??
        (existsSync(path.join(REPO_ROOT, "adapters", "claude-code", "skills"))
            ? path.join(REPO_ROOT, "adapters", "claude-code", "skills")
            : undefined);
    return {
        nodePath,
        gatewayEntry,
        mcpBridgePath,
        hookOuterPath,
        ...(claudeSkillsDir === undefined ? {} : { claudeSkillsDir }),
    };
}

async function prepareClaudeAgent(input: {
    ctx: CliContext;
    request: OuterRunRequest;
    sessionRoot: string;
    entries: ResolvedEntries;
    llmAuth: SandboxLlmAuthSetting;
    platform: NodeJS.Platform;
}): Promise<PreparedAgent> {
    const { ctx, request, sessionRoot, entries, llmAuth, platform } = input;
    const { prepareClaudeOuterSession, startClaudeHookBroker } = await import("@clawdbuilder/jig-claude-code/outer");
    const profileFlag =
        request.claudeConfigDirFlag === undefined
            ? undefined
            : path.resolve(ctx.cwd, expandHome(request.claudeConfigDirFlag, ctx.home));
    const prepared = prepareClaudeOuterSession({
        sessionRoot,
        cwd: sessionRoot,
        env: ctx.env,
        home: ctx.home,
        configDir: ctx.configDir,
        stateDir: ctx.stateDir,
        ...(profileFlag === undefined ? {} : { claudeConfigDir: profileFlag }),
        ...(ctx.outerRun?.claudeCommand === undefined ? {} : { claudeCommand: ctx.outerRun.claudeCommand }),
        nodePath: entries.nodePath,
        hookOuterPath: entries.hookOuterPath,
        mcpBridgePath: entries.mcpBridgePath,
        ...(entries.claudeSkillsDir === undefined ? {} : { skillsDir: entries.claudeSkillsDir }),
        llmAuth,
        allowGatewayTools: request.allowGatewayTools,
        userArgs: request.passthrough,
        ...(ctx.outerRun?.managedDir === undefined ? {} : { managedDir: ctx.outerRun.managedDir }),
        platform,
    });
    let broker: Awaited<ReturnType<typeof startClaudeHookBroker>> | undefined;
    try {
        broker = await startClaudeHookBroker({
            sessionRoot,
            env: ctx.env,
            home: ctx.home,
            configDir: ctx.configDir,
            stateDir: ctx.stateDir,
            claudeConfigDir: prepared.profileDir,
            pluginRoot: prepared.outerPluginDir,
            platform,
        });
    } catch (error) {
        prepared.cleanup();
        throw error;
    }
    return {
        argv: [prepared.claudeCommand, ...prepared.args],
        profileDir: prepared.profileDir,
        extraWritableRoots: prepared.extraWritableRoots,
        extraProtectedPaths: prepared.extraProtectedPaths,
        forbiddenRootContains: prepared.forbiddenRootContains,
        neededReadPaths: prepared.neededReadPaths,
        sandboxEnv: prepared.sandboxEnv,
        hookSocket: broker.socketPath,
        warnings: prepared.warnings,
        async close() {
            await broker?.close().catch(() => undefined);
            prepared.cleanup();
        },
    };
}

async function prepareCodexAgent(input: {
    ctx: CliContext;
    request: OuterRunRequest;
    sessionRoot: string;
    entries: ResolvedEntries;
    llmAuth: SandboxLlmAuthSetting;
    platform: NodeJS.Platform;
}): Promise<PreparedAgent> {
    const { ctx, request, sessionRoot, entries, llmAuth, platform } = input;
    const { prepareCodexOuterSession } = await import("@clawdbuilder/jig-codex");
    const homeFlag =
        request.codexHomeFlag === undefined
            ? undefined
            : path.resolve(ctx.cwd, expandHome(request.codexHomeFlag, ctx.home));
    const prepared = prepareCodexOuterSession({
        sessionRoot,
        cwd: sessionRoot,
        env: ctx.env,
        home: ctx.home,
        configDir: ctx.configDir,
        stateDir: ctx.stateDir,
        ...(homeFlag === undefined ? {} : { codexHomeDir: homeFlag }),
        ...(ctx.outerRun?.codexCommand === undefined ? {} : { codexCommand: ctx.outerRun.codexCommand }),
        nodePath: entries.nodePath,
        mcpBridgePath: entries.mcpBridgePath,
        llmAuth,
        userArgs: request.passthrough,
        platform,
    });
    return {
        argv: [prepared.codexCommand, ...prepared.args],
        profileDir: prepared.codexHomeDir,
        extraWritableRoots: prepared.extraWritableRoots,
        extraProtectedPaths: prepared.extraProtectedPaths,
        forbiddenRootContains: prepared.forbiddenRootContains,
        neededReadPaths: prepared.neededReadPaths,
        sandboxEnv: prepared.sandboxEnv,
        warnings: [
            ...prepared.warnings,
            "Note: Codex runs inside Jig's outer OS sandbox with the host MCP gateway and LLM proxy, without Claude-style PreToolUse shell hooks.",
        ],
        async close() {
            prepared.cleanup();
        },
    };
}

function prepareGenericAgent(input: {
    ctx: CliContext;
    request: OuterRunRequest;
    entries: ResolvedEntries;
    platform: NodeJS.Platform;
}): PreparedAgent {
    const { ctx, request, entries, platform } = input;
    const [rawProgram, ...rest] = request.passthrough;
    if (rawProgram === undefined || rawProgram === "") {
        throw new Error("generic requires a program after --");
    }
    const program = path.isAbsolute(rawProgram) ? rawProgram : findOnPath(rawProgram, ctx.env.PATH);
    if (program === undefined) throw new Error(`program "${rawProgram}" was not found on PATH`);
    return {
        argv: [program, ...rest],
        extraWritableRoots: [],
        extraProtectedPaths: [
            secretEntry(path.join(ctx.stateDir, "approvals"), "Jig pending approvals and previews", ctx.home, platform),
        ],
        forbiddenRootContains: [],
        neededReadPaths: [entries.nodePath, entries.mcpBridgePath, program],
        sandboxEnv: { JIG_MCP_BRIDGE: entries.mcpBridgePath },
        warnings: [],
        async close() {},
    };
}

function recoverTerminal(interactive: boolean, result: OuterSessionResult): void {
    if (!interactive || process.stdin.isTTY !== true) return;
    if (result.signal === null && result.code === 0) return;
    const stty = existsSync("/bin/stty") ? "/bin/stty" : existsSync("/usr/bin/stty") ? "/usr/bin/stty" : undefined;
    if (stty !== undefined) spawnSync(stty, ["sane"], { stdio: "inherit", timeout: 2000 });
}

async function runUnsandboxed(
    ctx: CliContext,
    request: OuterRunRequest,
    sessionRoot: string,
    argv: readonly string[],
): Promise<number> {
    warn(ctx.io, "WARNING: sandbox.enabled is false in jig.json — running unsandboxed without OS isolation.");
    const ok = request.yes || (ctx.io.isTty && (await ctx.io.confirm("Run unsandboxed without OS isolation?")));
    if (!ok) {
        warn(ctx.io, "jig: refused to run unsandboxed (pass --yes or confirm at a terminal to override).");
        return 1;
    }
    const [file, ...args] = argv;
    if (file === undefined) return 1;
    const capture = ctx.outerRun?.captureOutput === true;
    const child = spawn(file, args, {
        cwd: sessionRoot,
        env: ctx.env,
        stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    if (capture) {
        child.stdout?.on("data", (chunk: Buffer) => ctx.io.stdout(chunk.toString("utf8")));
        child.stderr?.on("data", (chunk: Buffer) => ctx.io.stderr(chunk.toString("utf8")));
    }
    const outcome = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(
        (resolve) => {
            child.once("error", (error) => resolve({ code: null, signal: null, error }));
            child.once("close", (code, signal) => resolve({ code, signal }));
        },
    );
    if (outcome.error !== undefined) throw outcome.error;
    return outcome.code ?? 1;
}

function loadCheckedConfig(ctx: CliContext): LoadedPolicyConfig {
    const config = loadPolicyConfig({ file: ctx.configFile.file });
    if (config.problems.length > 0) {
        throw new Error(
            `jig.json has configuration problems (${config.problems[0]?.message ?? "invalid"}); run \`jig doctor\``,
        );
    }
    return config;
}

function hostGatewayEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = { ...env };
    delete clean.NODE_OPTIONS;
    return clean;
}

/** Runs one `jig run` session from config check through outer-sandbox cleanup. */
export async function executeOuterRun(ctx: CliContext, request: OuterRunRequest): Promise<number> {
    const config = loadCheckedConfig(ctx);
    const platform = ctx.outerRun?.platform ?? process.platform;
    const sessionRoot =
        request.cwdFlag === undefined ? ctx.cwd : path.resolve(ctx.cwd, expandHome(request.cwdFlag, ctx.home));
    const llmAuth = resolveEffectiveLlmAuth(config, ctx.configFile.file, request.llmAuthFlag);
    const entries = resolveEntries(ctx);
    const interactive = !request.headless && ctx.io.isTty;
    const allowWrite = request.allowWriteFlags.map((raw) => path.resolve(ctx.cwd, expandHome(raw, ctx.home)));

    const prepared =
        request.agent === "claude-code"
            ? await prepareClaudeAgent({ ctx, request, sessionRoot, entries, llmAuth, platform })
            : request.agent === "codex"
              ? await prepareCodexAgent({ ctx, request, sessionRoot, entries, llmAuth, platform })
              : prepareGenericAgent({ ctx, request, entries, platform });
    try {
        for (const warning of prepared.warnings) warn(ctx.io, warning);
        const modelInput = { sessionRoot, stateDir: ctx.stateDir, env: ctx.env };
        if (!config.sandbox.enabled) {
            for (const warning of stageModelWarnings(modelInput)) warn(ctx.io, warning);
            return await runUnsandboxed(ctx, request, sessionRoot, prepared.argv);
        }
        const baseLlmProxy = resolveRunLlmProxy({
            agent: request.agent,
            llmAuth,
            env: ctx.env,
            home: ctx.home,
            ...(prepared.profileDir === undefined ? {} : { profileDir: prepared.profileDir }),
            request,
            allowInsecureLoopback: ctx.outerRun?.allowInsecureLoopback === true,
        });
        const llmProxy =
            baseLlmProxy === undefined ? undefined : { ...baseLlmProxy, modelGate: stageModelGate(modelInput) };
        if (llmProxy === undefined) {
            for (const warning of stageModelWarnings(modelInput)) warn(ctx.io, warning);
        }
        const result = await runOuterSession({
            sessionRoot,
            cwd: sessionRoot,
            home: ctx.home,
            env: ctx.env,
            config,
            configDir: ctx.configDir,
            stateDir: ctx.stateDir,
            agent: request.agent,
            argv: prepared.argv,
            extraWritableRoots: [...prepared.extraWritableRoots, ...allowWrite],
            extraProtectedPaths: prepared.extraProtectedPaths,
            forbiddenRootContains: prepared.forbiddenRootContains,
            neededReadPaths: prepared.neededReadPaths,
            sandboxEnv: prepared.sandboxEnv,
            nodePath: entries.nodePath,
            platform,
            interactive,
            ...(ctx.outerRun?.readTiocsti === undefined ? {} : { readTiocsti: ctx.outerRun.readTiocsti }),
            ...(ctx.outerRun?.probeFn === undefined ? {} : { probeFn: ctx.outerRun.probeFn }),
            ...(prepared.hookSocket === undefined ? {} : { hookSocket: prepared.hookSocket }),
            ...(llmProxy === undefined ? {} : { llmProxy }),
            gatewayCommand: {
                program: entries.nodePath,
                args: [entries.gatewayEntry, "--agent", request.agent, "--config-dir", ctx.configDir],
                env: hostGatewayEnv(ctx.env),
                cwd: sessionRoot,
                stderr: "ignore",
            },
            auditIntervalMs: interactive ? 3000 : 0,
            captureOutput: ctx.outerRun?.captureOutput === true,
        });
        if (ctx.outerRun?.captureOutput === true) {
            if (result.stdout) ctx.io.stdout(result.stdout);
            if (result.stderr) ctx.io.stderr(result.stderr);
        }
        recoverTerminal(interactive, result);
        return result.code ?? 1;
    } finally {
        await prepared.close();
    }
}
