// One hook event, from the text on standard input to what to answer. Claude Code starts a process for every event, so
// this keeps nothing between events and loads only the policy engine: no runtime, no MCP and no network. Anything that
// stops a call from being judged blocks it.
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
    createRedactor,
    decisionRecord,
    evaluateOperation,
    loadPolicyConfig,
    resolveConfigFile,
    runIdOf,
    secretEntry,
    stateDir,
    writeRecord,
} from "@clawdbuilder/jig-policy";
import type { PolicyEvaluation } from "@clawdbuilder/jig-policy";
import { claudeCodeProtectedPaths, claudeConfigDir, folderOption } from "./protected.ts";
import {
    askOutput,
    claudeDeclarations,
    cleanPostToolOutput,
    denyOutput,
    isOutOfScope,
    parsePayload,
    toolEventOf,
    translateOperation,
} from "./translate.ts";
import type { HookPayload, ToolEvent } from "./translate.ts";
import { recordUsage, USAGE_EVENTS } from "./usage-hook.ts";

export interface HookOptions {
    /** Default: this process's environment. */
    env?: NodeJS.ProcessEnv;
    home?: string;
    now?: () => Date;
    /** Outer OS sandbox mode: Claude's loadable paths are read-only guarded, and approvals stay secret. */
    outerSandbox?: boolean;
}

export interface HookResult {
    /** The JSON to print. Missing: nothing to say, so Claude Code goes on as it would without the hook. */
    stdout?: string;
    exitCode: number;
}

const SILENT: HookResult = { exitCode: 0 };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The answer when a call cannot be judged. */
export function blocked(error: unknown): HookResult {
    const why = createRedactor().text(messageOf(error));
    return { stdout: denyOutput(`Jig could not judge this call, so it is blocked: ${why}`), exitCode: 0 };
}

/** What the person or the model reads. A decision does not always come with its own reason. */
function reasonFor({ operation, classification, finalDecision, finalReason }: PolicyEvaluation): string {
    if (finalReason !== undefined) return finalReason;
    if (finalDecision === "deny") return `Jig refused this ${operation.rawTool} call`;
    if (operation.kind === "shell.exec" && operation.unsandboxed === true) {
        return "Jig asks: this command runs outside the sandbox";
    }
    if (classification.source === "unknown") {
        return `Jig asks: it does not know what ${operation.rawTool} does. A rule in jig.json can allow it`;
    }
    const { effect, environment } = classification;
    return `Jig asks before this ${operation.rawTool} call: it is a ${effect} in ${environment}`;
}

function judge(payload: HookPayload, event: ToolEvent, options: Required<HookOptions>): HookResult {
    const { env, home, now } = options;
    const explicitDir = folderOption(env.CLAUDE_PLUGIN_OPTION_JIG_CONFIG_DIR, home);
    const resolved = resolveConfigFile({ ...(explicitDir === undefined ? {} : { explicitDir }), env });
    const state = stateDir(env);
    const pluginRoot = env.CLAUDE_PLUGIN_ROOT;
    const projectDir = folderOption(env.CLAUDE_PROJECT_DIR, home);
    const extraWritableDirs = projectDir !== undefined && isAbsolute(projectDir) ? [projectDir] : undefined;
    const protectedPaths = claudeCodeProtectedPaths({
        configDir: claudeConfigDir(env, home),
        ...(pluginRoot === undefined ? {} : { pluginRoot }),
        cwd: event.cwd,
        home,
        outerSandbox: options.outerSandbox,
    });
    if (options.outerSandbox) {
        protectedPaths.push(secretEntry(join(state, "approvals"), "Jig pending approvals and previews", home));
    }
    const evaluation = evaluateOperation(translateOperation(event), {
        config: loadPolicyConfig({ file: resolved.file }),
        cwd: event.cwd,
        home,
        env,
        configDir: resolved.dir,
        stateDir: state,
        ...(extraWritableDirs === undefined ? {} : { extraWritableDirs }),
        extraProtectedPaths: protectedPaths,
        declarations: claudeDeclarations(),
        // An agent the daemon started (`JIG_RUN_ID` set) has nobody at a screen: Claude Code is told to deny every
        // prompt there, so an ask is decided as a deny here, and the record says so. A forged id only makes a session
        // stricter.
        hasUI: runIdOf(env) === undefined,
        agentName: "Claude Code",
        rulesHint: "jig doctor",
    });
    const { operation, classification, finalDecision } = evaluation;
    const reason = finalDecision === "allow" ? evaluation.finalReason : reasonFor(evaluation);
    try {
        const at = now();
        const record = decisionRecord(
            {
                session: typeof payload.session_id === "string" ? payload.session_id : "unknown",
                tool: operation.rawTool,
                opKind: operation.kind,
                ...(classification.action === undefined ? {} : { action: classification.action }),
                environment: classification.environment,
                effect: classification.effect,
                decision: finalDecision,
                decisionSource: evaluation.finalSource,
                enforcedBy: "hook",
                agent: "claude-code",
                ...(reason === undefined ? {} : { reason: createRedactor().text(reason) }),
            },
            at,
            env,
        );
        writeRecord(record, at, env, state);
    } catch {
        // A record that cannot be written changes no decision.
    }
    if (finalDecision === "allow") return SILENT;
    const answer = finalDecision === "ask" ? askOutput : denyOutput;
    return { stdout: answer(reasonFor(evaluation)), exitCode: 0 };
}

export function handleHook(stdinText: string, options: HookOptions = {}): HookResult {
    try {
        const payload = parsePayload(stdinText);
        if (USAGE_EVENTS.has(payload.hook_event_name)) {
            // These events only count what a session cost. They never answer, so they cannot refuse or hold anything up.
            recordUsage(payload, {
                env: options.env ?? process.env,
                home: options.home ?? homedir(),
                now: options.now ?? (() => new Date()),
            });
            return SILENT;
        }
        switch (payload.hook_event_name) {
            case "SessionStart":
            case "PostToolUseFailure":
                return SILENT;
            case "PostToolUse": {
                const stdout = cleanPostToolOutput(toolEventOf(payload), createRedactor());
                return stdout === undefined ? SILENT : { stdout, exitCode: 0 };
            }
            case "PreToolUse": {
                const event = toolEventOf(payload);
                if (isOutOfScope(event)) return SILENT;
                return judge(payload, event, {
                    env: options.env ?? process.env,
                    home: options.home ?? homedir(),
                    now: options.now ?? (() => new Date()),
                    outerSandbox: options.outerSandbox === true,
                });
            }
            default:
                throw new TypeError("the hook input names an event this hook does not handle");
        }
    } catch (error) {
        return blocked(error);
    }
}
