// Jig's launcher for Claude Code: how the daemon starts Claude Code governed on a ticket, reads its output, and checks
// that it started as asked. The daemon knows no agent; it is handed this (`AgentLauncher` of the protocol) by `jig serve`.
//
// The launch is fixed, built from constants: headless (`-p`), JSON lines out, edits allowed and every other question
// answered no (`--permission-prompts none`), only the user's settings read (`--setting-sources user`, so a checkout's
// own `.claude/settings.json` hooks and `.mcp.json` servers never run), a pinned settings layer that keeps Jig's
// plugin, hooks and sandbox on, and Jig's gateway tools allowed (the gateway asks for itself). Nothing a caller sends
// reaches the arguments but the run's own UUID. The prompt goes in on standard input.
//
// Never reached from `hook-main.ts`: the hook stays small and starts no program.
import { homedir } from "node:os";
import { createRedactor } from "@clawdbuilder/jig-policy";
import type { AgentLauncher, LaunchCommand, LaunchSpec, RunEvent } from "@clawdbuilder/jig-protocol";
import { isOlder, MINIMUM_CLAUDE_CODE } from "./doctor.ts";
import { runProgram } from "./install.ts";
import type { ProgramRunner } from "./install.ts";
import { readClaudeLaunchSettings } from "./launch-config.ts";
import type { ClaudeLaunchSettings } from "./launch-config.ts";
import { launchPreflight } from "./launch-preflight.ts";
import type { Prepared } from "./launch-preflight.ts";
import { GATEWAY_ALLOW_RULE } from "./plan.ts";
import { PLUGIN_ID } from "./plugin-install.ts";

export const LAUNCHER_AGENT = "claude-code";

/** The settings layer of every launch. Flags beat the user's, the project's and the local settings, not managed ones. */
export const LAUNCH_PIN = {
    disableAllHooks: false,
    enabledPlugins: { [PLUGIN_ID]: true },
    sandbox: { enabled: true, allowUnsandboxedCommands: false },
} as const;

/** The plugin's gateway as Claude Code names its MCP server, with every character that is not a letter or digit as `_`. */
const GATEWAY_SERVER = "plugin_jig_gateway";
const VERSION = /^\d+\.\d+\.\d+/;
const CODE = /^[a-z_]{1,64}$/;
const MODEL = /^[A-Za-z0-9._:/@[\]-]{1,128}$/;

export interface ClaudeCodeLauncherOptions {
    /** The folder of the `jig.json` the daemon serves. */
    configDir: string;
    stateDir: string;
    home?: string;
    runProgram?: ProgramRunner;
    /** Managed settings' folder; null: none. Default: the platform's. */
    managedDir?: string | null;
    uid?: number;
    /** The `agents.claude-code` section, read again at every start. Default: from `jig.json`. */
    readSettings?: () => { settings: ClaudeLaunchSettings; problems: string[] };
}

/** The fixed arguments: a fresh session with the run's own id, or a resume of the agent's session. */
export function launchArgs(spec: Pick<LaunchSpec, "runId" | "resumeSessionId">): string[] {
    return [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-mode",
        "acceptEdits",
        "--permission-prompts",
        "none",
        "--setting-sources",
        "user",
        "--settings",
        JSON.stringify(LAUNCH_PIN),
        "--allowedTools",
        GATEWAY_ALLOW_RULE,
        "--no-chrome",
        ...(spec.resumeSessionId === undefined ? ["--session-id", spec.runId] : ["--resume", spec.resumeSessionId]),
    ];
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
const text = (value: unknown, most: number): string | undefined =>
    typeof value === "string" ? value.slice(0, most) : undefined;

/** As much of a list of plugins or MCP servers as attestation reads: names and sources, at most 64. */
function entries(value: unknown): { name: string; source: string }[] {
    if (!Array.isArray(value)) return [];
    return value
        .slice(0, 64)
        .filter(isRecord)
        .map((one) => ({ name: text(one.name, 256) ?? "", source: text(one.source, 256) ?? "" }));
}

function initEvent(value: Json): RunEvent {
    const model = text(value.model, 128);
    const detail = {
        cwd: text(value.cwd, 4096),
        permissionMode: text(value.permissionMode, 64),
        sandboxEnabled: value.sandbox_enabled === true,
        plugins: entries(value.plugins),
        mcpServers: entries(value.mcp_servers),
        version: text(value.claude_code_version, 64),
        ...(model !== undefined && MODEL.test(model) ? { model } : {}),
    };
    const sessionId = text(value.session_id, 128);
    return { kind: "init", ...(sessionId === undefined ? {} : { sessionId }), detail };
}

function resultEvent(value: Json): RunEvent {
    const usage = isRecord(value.usage) ? value.usage : {};
    const failure = [value.startup_failure_reason, value.subtype].find(
        (one): one is string => typeof one === "string" && CODE.test(one) && one !== "success",
    );
    const errors = Array.isArray(value.errors) ? value.errors.filter((one) => typeof one === "string") : [];
    const sessionId = text(value.session_id, 128);
    const summary = text(value.result, 64 * 1024);
    const redact = createRedactor();
    return {
        kind: "result",
        ...(sessionId === undefined ? {} : { sessionId }),
        ok: value.subtype === "success" && value.is_error !== true,
        usage: {
            inputTokens: count(usage.input_tokens),
            outputTokens: count(usage.output_tokens),
            cacheReadTokens: count(usage.cache_read_input_tokens),
            cacheWriteTokens: count(usage.cache_creation_input_tokens),
            costUsd: count(value.total_cost_usd),
            turns: count(value.num_turns),
        },
        denials: Array.isArray(value.permission_denials) ? value.permission_denials.length : 0,
        ...(summary === undefined ? {} : { summary: redact.text(summary) }),
        ...(errors.length === 0 ? {} : { errors: errors.slice(0, 20).map((one) => redact.text(one.slice(0, 4096))) }),
        ...(failure === undefined ? {} : { failure }),
    };
}

/** One line of Claude Code's `stream-json` output. Never throws. The summary and errors are redacted here and again
 *  when the daemon writes them to the run's secret summary; they never reach the run's record. */
export function parseClaudeLine(line: string): RunEvent | undefined {
    let value: unknown;
    try {
        value = JSON.parse(line);
    } catch {
        return undefined;
    }
    if (!isRecord(value)) return undefined;
    if (value.type === "system" && value.subtype === "init") return initEvent(value);
    if (value.type === "result") return resultEvent(value);
    return { kind: "other" };
}

/** Whether Claude Code's init line shows the run governed: a short code for the first thing that is not, or undefined. */
export function attestClaudeInit(init: RunEvent, spec: LaunchSpec, command: LaunchCommand): string | undefined {
    const detail = (init.detail ?? {}) as Json;
    if (init.sessionId === undefined || init.sessionId !== command.sessionId) return "session";
    if (detail.cwd !== spec.repo) return "cwd";
    if (detail.permissionMode !== "acceptEdits") return "permission-mode";
    if (detail.sandboxEnabled !== true) return "sandbox";
    const plugins = entries(detail.plugins);
    if (!plugins.some((one) => one.source === PLUGIN_ID)) return "plugin";
    const servers = entries(detail.mcpServers);
    if (servers.some((one) => one.source === "project")) return "project-mcp";
    if (!servers.some((one) => one.name.replace(/[^A-Za-z0-9]/g, "_") === GATEWAY_SERVER)) return "gateway";
    const version = typeof detail.version === "string" ? VERSION.exec(detail.version)?.[0] : undefined;
    if (version === undefined || isOlder(version, MINIMUM_CLAUDE_CODE)) return "version";
    return undefined;
}

export function createClaudeCodeLauncher(options: ClaudeCodeLauncherOptions): AgentLauncher {
    const home = options.home ?? homedir();
    const run = options.runProgram ?? runProgram;
    const readSettings = options.readSettings ?? (() => readClaudeLaunchSettings(options.configDir, home));
    const uid = options.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
    /** What preflight found for each run about to start; taken by `command`. */
    const prepared = new Map<string, { found: Prepared; settings: ClaudeLaunchSettings }>();
    return {
        agent: LAUNCHER_AGENT,
        async preflight(spec, env) {
            prepared.delete(spec.runId);
            const { settings, problems } = readSettings();
            if (problems.length > 0) return problems;
            const checked = await launchPreflight({
                spec,
                env,
                settings,
                jigConfigDir: options.configDir,
                stateDir: options.stateDir,
                home,
                run,
                ...(options.managedDir === undefined ? {} : { managedDir: options.managedDir }),
                ...(uid === undefined ? {} : { uid }),
            });
            if (checked.prepared !== undefined) prepared.set(spec.runId, { found: checked.prepared, settings });
            return checked.problems;
        },
        command(spec) {
            const sessionId = spec.resumeSessionId ?? spec.runId;
            const ready = prepared.get(spec.runId);
            // A run a later daemon watches again is never started again: only its session id is needed.
            if (ready === undefined) return { file: "/", args: [], env: {}, sessionId };
            prepared.delete(spec.runId);
            return {
                file: ready.found.file,
                args: launchArgs(spec),
                env: { ...ready.settings.env, CLAUDE_CONFIG_DIR: ready.found.profile },
                sessionId,
            };
        },
        parseLine: parseClaudeLine,
        attest: attestClaudeInit,
    };
}
