// Judging OpenCode's tool calls before they run, and its permission questions once OpenCode's own rules have answered.
// There is no one to ask here (`hasUI: false`): what would ask is refused. The gateway's own tools ask their questions in
// MCP forms. The configuration is read again for each call, so a change to `jig.json` or a workflow's hold counts at
// once.
import {
    createRedactor,
    decisionRecord,
    evaluateOperation,
    loadPolicyConfig,
    resolveConfigFile,
    stateDir,
    UNKNOWN_CLASS,
    writeRecord,
} from "@clawdbuilder/jig-policy";
import type { PolicyEvalContext, PolicyEvaluation } from "@clawdbuilder/jig-policy";
import type { Decision, Operation } from "@clawdbuilder/jig-protocol";
import { opencodeConfigDir, opencodeDataDir, opencodeProtectedPaths, opencodeStateDir } from "../paths.ts";
import type { PermissionEvaluate } from "./opencode-types.ts";
import { opencodeDeclarations, permissionOperations, translateCall } from "./translate.ts";

export const AGENT = "opencode";
const RULES_HINT = "Run `jig doctor` or add a rule in jig.json";

/** What the plugin was made with. */
export interface GuardSettings {
    env: NodeJS.ProcessEnv;
    home: string;
    now: () => Date;
    /** The folder of `jig.json`, when it was named. */
    configDir?: string;
    /** The plugin's and the gateway's files. */
    ownFiles: readonly string[];
}

/** A call Jig refuses. Its message is what the model reads. */
export class Refusal extends Error {
    override name = "JigRefusal";
}

const redact = (text: string): string => createRedactor().text(text);

/** What the model reads. A decision does not always come with its own reason, and one that would have asked says why it
 *  needs approval and how a rule can allow it, since there is no one to ask here. */
export function reasonFor(evaluation: PolicyEvaluation): string {
    const { operation, classification, finalDecision, finalReason, verdict } = evaluation;
    const wouldAsk = finalDecision === "ask" || verdict.floor === "no-screen";
    if (finalReason !== undefined && !wouldAsk) return finalReason;
    if (!wouldAsk) return `Jig refused this ${operation.rawTool} call`;
    if (classification.source === "unknown") {
        return `Jig refused this ${operation.rawTool} call: it does not know what the tool does, and there is no one to ask here. A rule in jig.json can allow it`;
    }
    const { effect, environment } = classification;
    return `Jig refused this ${operation.rawTool} call: it is a ${effect} in ${environment}, which needs approval, and there is no one to ask here`;
}

/** Everything one judgement needs, read fresh. `sandboxActive` is whether a shell started now runs in the OS sandbox:
 *  the role gate lets a read-only role's shell run only then, since that sandbox mounts the working folder read-only. */
export function contextFor(settings: GuardSettings, cwd: string, sandboxActive = false): PolicyEvalContext {
    const { env, home } = settings;
    const resolved = resolveConfigFile({
        ...(settings.configDir === undefined ? {} : { explicitDir: settings.configDir }),
        env,
    });
    const database = env.OPENCODE_DB;
    return {
        config: loadPolicyConfig({ file: resolved.file }),
        cwd,
        home,
        env,
        configDir: resolved.dir,
        stateDir: stateDir(env),
        extraProtectedPaths: opencodeProtectedPaths({
            configDir: opencodeConfigDir(env, home),
            dataDir: opencodeDataDir(env, home),
            stateDir: opencodeStateDir(env, home),
            cwd,
            home,
            ...(database === undefined ? {} : { database }),
            ownFiles: settings.ownFiles,
        }),
        declarations: opencodeDeclarations(),
        hasUI: false,
        sandboxActive,
        agentName: AGENT,
        rulesHint: RULES_HINT,
    };
}

interface Facts {
    tool: string;
    opKind: Operation["kind"];
    action?: string;
    environment: string;
    effect: "read" | "write";
    decisionSource: PolicyEvaluation["finalSource"];
}

const factsOf = ({ operation, classification, finalSource }: PolicyEvaluation): Facts => ({
    tool: operation.rawTool,
    opKind: operation.kind,
    ...(classification.action === undefined ? {} : { action: classification.action }),
    environment: classification.environment,
    effect: classification.effect,
    decisionSource: finalSource,
});

/** One decision line. A record that cannot be written changes no decision. */
function record(settings: GuardSettings, session: unknown, facts: Facts, decision: Decision, reason?: string): void {
    try {
        const { env, now } = settings;
        const at = now();
        const line = decisionRecord(
            {
                session: typeof session === "string" && session !== "" ? session : "unknown",
                ...facts,
                decision,
                enforcedBy: "hook",
                agent: AGENT,
                ...(reason === undefined ? {} : { reason: redact(reason) }),
            },
            at,
            env,
        );
        writeRecord(line, at, env, stateDir(env));
    } catch {
        // As above.
    }
}

/** Judges one call. Returns when every operation of it is allowed; throws `Refusal` with the reason when one is not.
 *  `sandboxActive` is true only for a shell that will run in the OS sandbox. */
export function guardCall(
    settings: GuardSettings,
    tool: string,
    input: unknown,
    session: unknown,
    cwd: string,
    sandboxActive = false,
): void {
    const translated = translateCall(tool, input, cwd, settings.home);
    if (!translated.ok) {
        const facts: Facts = {
            tool,
            opKind: "tool.call",
            environment: UNKNOWN_CLASS.environment,
            effect: UNKNOWN_CLASS.effect,
            decisionSource: "floor",
        };
        record(settings, session, facts, "deny", translated.reason);
        throw new Refusal(redact(translated.reason));
    }
    const context = contextFor(settings, cwd, sandboxActive);
    const allowed: PolicyEvaluation[] = [];
    for (const operation of translated.operations) {
        const evaluation = evaluateOperation(operation, context);
        if (evaluation.finalDecision !== "allow") {
            // One file of a patch refused refuses all of it.
            const reason = reasonFor(evaluation);
            record(settings, session, factsOf(evaluation), "deny", reason);
            throw new Refusal(redact(reason));
        }
        allowed.push(evaluation);
    }
    for (const evaluation of allowed) record(settings, session, factsOf(evaluation), "allow", evaluation.finalReason);
}

/** Whether a judgement refuses for a protected path, a workflow's hold or a git rule: what a permission question must not pass. */
const protectedOrHeld = (evaluation: PolicyEvaluation): boolean =>
    evaluation.finalDecision !== "allow" &&
    (evaluation.verdict.floor === "protected-path" ||
        evaluation.workflowHold !== undefined ||
        evaluation.gitRule?.decision === "deny");

/**
 * A second look at a permission question, after OpenCode's rules answered it and with the input as OpenCode repaired it.
 * It only tightens: a path that is protected, or a change a workflow holds or a git rule refuses, is denied whatever OpenCode's rules said.
 * OpenCode's own denial stays.
 */
export function tightenPermission(settings: GuardSettings, event: PermissionEvaluate, cwd: string): void {
    if (event.effect === "deny") return;
    const operations = permissionOperations(event.action, event.resources, cwd);
    if (operations.length === 0) return;
    const context = contextFor(settings, cwd);
    for (const operation of operations) {
        const evaluation = evaluateOperation(operation, context);
        if (!protectedOrHeld(evaluation)) continue;
        const reason = redact(reasonFor(evaluation));
        record(settings, event.sessionID, factsOf(evaluation), "deny", reason);
        event.effect = "deny";
        event.message = reason;
        return;
    }
}
