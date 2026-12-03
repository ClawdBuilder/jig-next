// `tool_call`: every call of a tool that is not Jig's own, judged by the policy engine before it runs. Pi's file tools
// and shell are judged by path and command; any other tool, an MCP server's or another extension's, by its name and
// arguments. A call that cannot be judged is blocked.
import {
    createRedactor,
    decisionRecord,
    evaluateOperation,
    isOutside,
    sessionKey,
    writeRecord,
} from "@clawdbuilder/jig-policy";
import type { PolicyEvaluation, ToolInfo } from "@clawdbuilder/jig-policy";
import type { Decision } from "@clawdbuilder/jig-protocol";
import { piAgentDir, piProtectedPaths } from "../paths.ts";
import type { PiContext, PiExtensionApi, PiToolCallEvent, PiToolCallEventResult } from "./pi-types.ts";
import { isBuiltin, isFromFile, ownsTool, PI_AGENT, toolIndex } from "./session.ts";
import type { ExtensionSettings, Session } from "./session.ts";
import { deepFreeze, describeOperation, PI_FILE_AND_SHELL_TOOLS, translatePiCall } from "./translate.ts";
import { ALLOW_ONCE, ALLOW_SESSION, canAsk, choose, cut, DENY } from "./ui.ts";

const RULES_HINT = "`jig doctor`";
const NOT_ACTIVE =
    "Jig is not active in this session, so it blocks this call. Run /reload, or ask the person to run `jig doctor`.";
const DECLINED = "The person declined this call. Do not retry it or work around it.";
const DISMISSED = "Nobody answered Jig's question about this call, so it did not run.";
/** Said in `jig status` when the `bash` Pi runs is not Jig's. */
export const BASH_REPLACED =
    "another extension replaced Jig's bash: its commands run outside the OS sandbox, so Jig judges them as unsandboxed";

export interface HookDeps {
    pi: PiExtensionApi;
    settings: ExtensionSettings;
    current(): Session | undefined;
}

/** What the person or the model reads. A decision does not always come with its own reason. */
export function reasonFor({ operation, classification, finalDecision, finalReason }: PolicyEvaluation): string {
    if (finalReason !== undefined) return finalReason;
    if (finalDecision === "deny") return `Jig refused this ${operation.rawTool} call`;
    if (classification.source === "unknown") {
        return `Jig asks: it does not know what ${operation.rawTool} does. A rule in jig.json can allow it`;
    }
    const { effect, environment } = classification;
    return `Jig asks before this ${operation.rawTool} call: it is a ${effect} in ${environment}`;
}

/** Whether "Allow for this session" would be remembered: not for a call that asks every time, a protected path, a
 *  command run outside a sandbox, or a question a gate raised. */
function sessionAllowable({ operation, classification, verdict, finalSource }: PolicyEvaluation): boolean {
    if (finalSource === "gate" || classification.always === "ask") return false;
    if (verdict.floor === "always-ask" || verdict.floor === "protected-path") return false;
    const action = classification.action;
    return !isOutside({ tool: operation.rawTool, opKind: operation.kind, ...(action === undefined ? {} : { action }) });
}

function keyOf({ operation, classification }: PolicyEvaluation): string {
    const command = operation.kind === "shell.exec" ? operation.command : undefined;
    return sessionKey({
        tool: operation.rawTool,
        opKind: operation.kind,
        ...(classification.action === undefined ? {} : { action: classification.action }),
        environment: classification.environment,
        ...(command === undefined ? {} : { command }),
    });
}

/** Never a secret, and masked where the environment's results are. One line. */
function cleanFor(session: Session, evaluation: PolicyEvaluation, text: string): string {
    const { runtime } = session;
    const redacted = runtime.redactor.text(text);
    return runtime.config.environments.masks(evaluation.classification.environment)
        ? runtime.masker.text(redacted)
        : redacted;
}

/** One decision line. A record that cannot be written changes no decision. */
function record(
    deps: HookDeps,
    session: Session,
    evaluation: PolicyEvaluation,
    decision: Decision,
    reason: string | undefined,
): void {
    try {
        const { env, now } = deps.settings;
        const { operation, classification } = evaluation;
        const at = now();
        const line = decisionRecord(
            {
                session: session.runtime.sessionId,
                tool: operation.rawTool,
                opKind: operation.kind,
                ...(classification.action === undefined ? {} : { action: classification.action }),
                ...(classification.plugin === undefined ? {} : { plugin: classification.plugin }),
                environment: classification.environment,
                environmentKind: session.runtime.config.environments.kindOf(classification.environment),
                effect: classification.effect,
                decision,
                decisionSource: evaluation.finalSource,
                enforcedBy: "pi",
                agent: PI_AGENT,
                ...(reason === undefined ? {} : { reason: cleanFor(session, evaluation, reason) }),
            },
            at,
            env,
        );
        writeRecord(line, at, env, session.runtime.stateDir);
    } catch {
        // As above.
    }
}

/** Whether the `bash` Pi will run is Jig's own, which runs in the OS sandbox. */
export function isJigBash(deps: HookDeps, tools: ToolIndex): boolean {
    return isFromFile(tools.get("bash")?.sourceInfo, deps.settings.selfSource);
}

/**
 * What the judge is told about the sandbox for one call. A shell command is sandboxed only when it is Jig's `bash` and
 * the sandbox is active; a read-only role's sandbox mounts the working folder read-only, so the role gate may let that
 * `bash` run. A `bash` from elsewhere, while the sandbox should be on, is a command that leaves it.
 */
function sandboxFacts(deps: HookDeps, session: Session, event: PiToolCallEvent, tools: ToolIndex) {
    if (event.toolName !== "bash") return { sandboxActive: false, unsandboxed: false };
    const ours = isJigBash(deps, tools);
    if (!ours && session.sandboxEnabled) session.noteOnce(BASH_REPLACED);
    return { sandboxActive: ours && session.sandbox?.active === true, unsandboxed: !ours && session.sandboxEnabled };
}

function evaluate(deps: HookDeps, session: Session, event: PiToolCallEvent, ctx: PiContext, tools: ToolIndex) {
    const { env, home } = deps.settings;
    const cwd = ctx.cwd || session.ctx.cwd;
    const { runtime } = session;
    const facts = sandboxFacts(deps, session, event, tools);
    const operation = translatePiCall(event.toolName, event.input, cwd, home);
    if (operation.kind === "shell.exec" && facts.unsandboxed) operation.unsandboxed = true;
    const toolInfo = (name: string): ToolInfo | undefined => {
        const info = tools.get(name);
        if (info === undefined) return undefined;
        return {
            ...(typeof info.sourceInfo?.source === "string" ? { source: info.sourceInfo.source } : {}),
            ...(info.annotations === undefined ? {} : { annotations: { ...info.annotations } }),
        };
    };
    return evaluateOperation(operation, {
        // One configuration: the files and what the connectors added, their protected paths among it.
        config: runtime.config,
        cwd,
        home,
        env,
        configDir: runtime.configFile.dir,
        stateDir: runtime.stateDir,
        extraProtectedPaths: piProtectedPaths({ piDir: piAgentDir(env, home), home }),
        toolInfo,
        sessionAllows: session.sessionAllows,
        hasUI: canAsk(ctx),
        sandboxActive: facts.sandboxActive,
        agentName: PI_AGENT,
        rulesHint: RULES_HINT,
    });
}

type ToolIndex = ReturnType<typeof toolIndex>;

/** Lets the call run: what was judged can no longer change, for Pi's own tools, whose code was read for this, and for
 *  Jig's `bash`. */
function allow(
    deps: HookDeps,
    session: Session,
    event: PiToolCallEvent,
    evaluation: PolicyEvaluation,
    tools: ToolIndex,
): undefined {
    if (session.runtime.config.environments.masks(evaluation.classification.environment)) {
        session.rememberMasked(event.toolCallId);
    }
    const info = tools.get(event.toolName);
    if (
        PI_FILE_AND_SHELL_TOOLS.has(event.toolName) &&
        (isBuiltin(info, event.toolName) || isFromFile(info?.sourceInfo, deps.settings.selfSource))
    ) {
        deepFreeze(event.input);
    }
    return undefined;
}

async function ask(
    deps: HookDeps,
    session: Session,
    event: PiToolCallEvent,
    ctx: PiContext,
    evaluation: PolicyEvaluation,
    tools: ToolIndex,
): Promise<PiToolCallEventResult | undefined> {
    const offerSession = sessionAllowable(evaluation);
    const choices = [ALLOW_ONCE, ...(offerSession ? [ALLOW_SESSION] : []), DENY];
    const what = `${reasonFor(evaluation)}\n\n${describeOperation(evaluation.operation)}`;
    const title = cut(cleanFor(session, evaluation, what));
    const signal = AbortSignal.any([session.abort.signal, ...(ctx.signal === undefined ? [] : [ctx.signal])]);
    const timeout = deps.settings.approvalTimeoutMs;
    const picked = await session.lock(() => choose(ctx.ui, title, choices, signal, timeout));
    if (picked === ALLOW_ONCE || picked === ALLOW_SESSION) {
        if (picked === ALLOW_SESSION) session.sessionAllows.add(keyOf(evaluation));
        const said = picked === ALLOW_SESSION ? "allowed for this session by the person" : "allowed once by the person";
        record(deps, session, evaluation, "ask", said);
        return allow(deps, session, event, evaluation, tools);
    }
    record(deps, session, evaluation, "deny", picked === DENY ? "declined by the person" : "dismissed");
    return { block: true, reason: picked === DENY ? DECLINED : DISMISSED };
}

export function createToolCallHandler(deps: HookDeps) {
    return async (event: PiToolCallEvent, ctx: PiContext): Promise<PiToolCallEventResult | undefined> => {
        const session = deps.current();
        if (session === undefined) return { block: true, reason: NOT_ACTIVE };
        try {
            session.checkConfig();
            const tools = toolIndex(deps.pi);
            const info = tools.get(event.toolName);
            // Jig's own tools are judged, asked about and recorded by the runtime when they run.
            if (ownsTool(session, deps.settings, info, event.toolName)) return undefined;
            // One of Jig's tools that this session left out (`review` without a sandbox) is refused with the reason.
            const missing = session.unavailable.get(event.toolName);
            if (missing !== undefined && isFromFile(info?.sourceInfo, deps.settings.selfSource)) {
                return { block: true, reason: `Jig left ${event.toolName} out of this session: ${missing}.` };
            }
            // `codemode` runs a script that can reach nothing but tools, and each of those calls comes here on its own.
            if (event.toolName === "codemode" && info?.sourceInfo?.path.startsWith("builtin:") === true)
                return undefined;
            const evaluation = evaluate(deps, session, event, ctx, tools);
            const { finalDecision } = evaluation;
            if (finalDecision === "allow") {
                record(deps, session, evaluation, "allow", evaluation.finalReason);
                return allow(deps, session, event, evaluation, tools);
            }
            if (finalDecision === "ask" && canAsk(ctx)) return await ask(deps, session, event, ctx, evaluation, tools);
            const reason = cleanFor(
                session,
                evaluation,
                finalDecision === "ask"
                    ? "this call needs approval and there is no screen to ask on"
                    : reasonFor(evaluation),
            );
            record(deps, session, evaluation, "deny", reason);
            return { block: true, reason };
        } catch (error) {
            const why = createRedactor().text(error instanceof Error ? error.message : String(error));
            return { block: true, reason: `Jig could not judge this call, so it is blocked: ${why}` };
        }
    };
}
