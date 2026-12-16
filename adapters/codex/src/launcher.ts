// Jig's headless launcher for Codex (`codex exec --json`). The daemon knows no agent; it is handed this AgentLauncher.
// Preflight checks the trusted program, CODEX_HOME, config.toml and the OS sandbox. Lines are parsed and redacted here.
import { homedir } from "node:os";
import path from "node:path";
import { configFile, createRedactor, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { AgentLauncher, LaunchCommand, LaunchSpec, RunEvent, RunUsage } from "@clawdbuilder/jig-protocol";
import { probeSandbox } from "@clawdbuilder/jig-sandbox/pure";
import type { ProbeOptions, SandboxProbe } from "@clawdbuilder/jig-sandbox/pure";
import { readTextIfAny } from "./files.ts";
import { codexHomeDir } from "./paths.ts";
import { CODEX_CONFIG_FILE } from "./setup.ts";
import { validateCodexToml } from "./toml.ts";
import { canonical, resolveTrustedProgram, trustedDirectory } from "./trust.ts";

export const CODEX_LAUNCHER_AGENT = "codex";
export const LAUNCHER_AGENT = CODEX_LAUNCHER_AGENT;

export type CodexSandboxProber = (options: ProbeOptions) => Promise<SandboxProbe>;

export interface CodexLauncherOptions {
    /** The folder of the `jig.json` the daemon serves, when known. */
    readonly configDir?: string;
    readonly stateDir?: string;
    readonly home?: string;
    readonly codexCommand?: string;
    readonly codexPath?: string;
    readonly command?: string;
    /** Default: `CODEX_HOME` or ~/.codex of the environment and home. */
    readonly codexHomeDir?: string;
    readonly codexHome?: string;
    /** Checks the OS sandbox; default jig-sandbox's probe. A test gives its own. */
    readonly probeSandbox?: CodexSandboxProber;
    readonly uid?: number;
    readonly platform?: NodeJS.Platform;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const text = (value: unknown, most: number): string | undefined =>
    typeof value === "string" ? value.slice(0, most) : undefined;
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const SESSION_KEYS = ["thread_id", "threadId", "session_id", "sessionId"] as const;
const MODEL = /^[A-Za-z0-9._:/@[\]-]{1,128}$/;
const FAILURE_CODE = /^[a-z_][a-z0-9_]{0,63}$/;

function sessionIdOf(value: Json): string | undefined {
    for (const key of SESSION_KEYS) {
        const found = text(value[key], 128);
        if (found !== undefined && found !== "") return found;
    }
    return undefined;
}

function initEvent(value: Json): RunEvent {
    const cwd = text(value.cwd, 4096);
    const model = text(value.model, 128);
    const detail: Json = {
        ...(cwd === undefined ? {} : { cwd }),
        ...(model !== undefined && MODEL.test(model) ? { model } : {}),
    };
    const sessionId = sessionIdOf(value);
    return { kind: "init", ...(sessionId === undefined ? {} : { sessionId }), detail };
}

function usageOf(value: Json): RunUsage {
    const usage = isRecord(value.usage) ? value.usage : {};
    const completed = value.type === "turn.completed";
    return {
        inputTokens: count(usage.input_tokens ?? usage.inputTokens),
        outputTokens: count(usage.output_tokens ?? usage.outputTokens),
        cacheReadTokens: count(usage.cached_input_tokens ?? usage.cache_read_input_tokens ?? usage.cacheReadTokens),
        cacheWriteTokens: count(
            usage.cache_creation_input_tokens ?? usage.cache_write_input_tokens ?? usage.cacheWriteTokens,
        ),
        costUsd: count(value.cost_usd ?? value.total_cost_usd ?? usage.cost_usd ?? usage.costUsd),
        turns: count(value.num_turns ?? usage.turns ?? (completed ? 1 : 0)),
    };
}

function errorsOf(value: Json): string[] {
    const found: string[] = [];
    if (Array.isArray(value.errors)) {
        for (const item of value.errors) if (typeof item === "string") found.push(item);
    }
    if (typeof value.error === "string") found.push(value.error);
    if (isRecord(value.error) && typeof value.error.message === "string") found.push(value.error.message);
    if (typeof value.message === "string") found.push(value.message);
    return [...new Set(found)];
}

function summaryOf(value: Json): string | undefined {
    for (const key of ["summary", "result", "text", "message"]) {
        const found = text(value[key], 64 * 1024);
        if (found !== undefined) return found;
    }
    return undefined;
}

function failureOf(value: Json): string | undefined {
    const candidates = [value.failure, value.code, isRecord(value.error) ? value.error.code : undefined];
    for (const candidate of candidates) {
        if (typeof candidate === "string" && FAILURE_CODE.test(candidate)) return candidate;
    }
    return undefined;
}

function resultEvent(value: Json, ok: boolean): RunEvent {
    const sessionId = sessionIdOf(value);
    const summary = summaryOf(value);
    const errors = errorsOf(value);
    const failure = failureOf(value);
    const redact = createRedactor();
    return {
        kind: "result",
        ...(sessionId === undefined ? {} : { sessionId }),
        ok,
        usage: usageOf(value),
        ...(summary === undefined ? {} : { summary: redact.text(summary) }),
        ...(errors.length === 0 ? {} : { errors: errors.slice(0, 20).map((one) => redact.text(one.slice(0, 4096))) }),
        ...(failure === undefined ? {} : { failure }),
    };
}

/** One line of Codex's `--json` output. Never throws. Summary and errors are redacted here. */
export function parseCodexLine(line: string): RunEvent | undefined {
    try {
        const value: unknown = JSON.parse(line);
        if (!isRecord(value)) return { kind: "other" };
        if (value.type === "thread.started") return initEvent(value);
        if (value.type === "turn.completed") return resultEvent(value, true);
        if (value.type === "turn.failed" || value.type === "error") return resultEvent(value, false);
        return { kind: "other" };
    } catch {
        return undefined;
    }
}

/** Whether Codex's start line shows the run governed: a short code for the first problem, or undefined. */
export function attestCodexInit(init: RunEvent, spec: LaunchSpec, command: LaunchCommand): string | undefined {
    const detail = (init.detail ?? {}) as Json;
    if (init.kind !== "init" || init.sessionId === undefined || init.sessionId === "") return "session";
    if (spec.resumeSessionId !== undefined && init.sessionId !== spec.resumeSessionId) return "session";
    if (command.sessionId !== undefined && init.sessionId !== command.sessionId) return "session";
    if (detail.cwd !== undefined && detail.cwd !== spec.repo) return "cwd";
    return undefined;
}

/** The fixed headless arguments: JSON lines out, the workspace as cwd, and resume when asked. */
export function launchCodexArgs(spec: Pick<LaunchSpec, "repo" | "resumeSessionId">): string[] {
    return [
        "exec",
        "--json",
        "--cd",
        spec.repo,
        ...(spec.resumeSessionId === undefined ? [] : ["resume", spec.resumeSessionId]),
    ];
}

function codexHomeOf(
    spec: LaunchSpec,
    options: CodexLauncherOptions,
    env: Readonly<Record<string, string>>,
    home: string,
): string {
    const profile = spec.profile;
    const named = [
        profile.codexHome,
        profile.codexHomeDir,
        profile.codexConfigDir,
        profile.codex_home,
        profile.configDir,
        profile.CODEX_HOME,
    ].find((one) => typeof one === "string" && one !== "");
    if (named !== undefined) return named;
    return options.codexHomeDir ?? options.codexHome ?? codexHomeDir({ ...env, HOME: env.HOME ?? home }, home);
}

function configProblems(codexHome: string): string[] {
    const file = path.join(codexHome, CODEX_CONFIG_FILE);
    const content = readTextIfAny(file);
    if (content === undefined) return [];
    const problem = validateCodexToml(content);
    return problem === undefined ? [] : [`${file} is not valid TOML: ${problem}`];
}

function jigSandbox(options: CodexLauncherOptions): {
    programs?: { bwrap?: string; sandboxExec?: string };
    enabled: boolean;
} {
    if (options.configDir === undefined) return { enabled: true };
    const jig = loadPolicyConfig({ file: configFile(options.configDir) });
    return { programs: jig.sandbox.programs, enabled: jig.sandbox.enabled };
}

async function probeProblems(
    options: CodexLauncherOptions,
    env: Readonly<Record<string, string>>,
    home: string,
    probe: CodexSandboxProber,
): Promise<string[]> {
    const jig = jigSandbox(options);
    if (!jig.enabled) return ["sandbox.enabled is false in jig.json: a headless Codex run needs the OS sandbox"];
    const result = await probe({
        env: { ...env },
        home,
        ...(jig.programs === undefined ? {} : { programs: jig.programs }),
    });
    if (result.ok) return [];
    const reason = result.reason ?? "the sandbox probe failed";
    const fix = result.fix === undefined ? "" : ` (${result.fix})`;
    return [`OS sandbox is not available: ${reason}${fix}`];
}

/** Creates the headless Codex launcher. */
export function createCodexLauncher(options: CodexLauncherOptions = {}): AgentLauncher {
    const probe = options.probeSandbox ?? probeSandbox;
    const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
    const prepared = new Map<string, { file: string; codexHome: string }>();
    return {
        agent: CODEX_LAUNCHER_AGENT,
        async preflight(spec, env) {
            prepared.delete(spec.runId);
            const home = options.home ?? (env.HOME || homedir());
            const trust = { uid, sessionRootReal: canonical(spec.repo) };
            const problems: string[] = [];
            const program = resolveTrustedProgram(
                "codex",
                options.codexCommand ?? options.codexPath ?? options.command,
                { ...env },
                "codex",
                trust,
            );
            if (program.file === undefined) problems.push(program.problem ?? "codex was not found");
            let codexHome: string | undefined;
            try {
                codexHome = trustedDirectory(codexHomeOf(spec, options, env, home), "the Codex home", trust).real;
            } catch (error) {
                problems.push(messageOf(error));
            }
            if (codexHome !== undefined) problems.push(...configProblems(codexHome));
            problems.push(...(await probeProblems(options, env, home, probe)));
            if (problems.length > 0 || program.file === undefined || codexHome === undefined) return problems;
            prepared.set(spec.runId, { file: program.file, codexHome });
            return [];
        },
        command(spec): LaunchCommand {
            const sessionId = spec.resumeSessionId;
            const ready = prepared.get(spec.runId);
            // A run a later daemon watches again is never started again: only its session id is needed.
            if (ready === undefined) {
                const none: Record<string, string> = {};
                return {
                    file: "/",
                    args: [],
                    env: none,
                    ...(sessionId === undefined ? {} : { sessionId }),
                };
            }
            prepared.delete(spec.runId);
            return {
                file: ready.file,
                args: launchCodexArgs(spec),
                env: { CODEX_HOME: ready.codexHome },
                ...(sessionId === undefined ? {} : { sessionId }),
            };
        },
        parseLine: parseCodexLine,
        attest: attestCodexInit,
    };
}
