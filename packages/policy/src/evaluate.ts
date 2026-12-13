// One call, judged from nothing but its arguments: what a hook or a gateway uses, with no session to keep. It puts the
// parts together in the order that matters: protected paths, classification, the decision with the shipped shell rules,
// the role's policy, the workflow holds in force, and failing closed on a broken configuration. Each part after the
// decision can only make it stricter. It keeps nothing between calls and writes nothing; `records.ts` writes what a caller
// wants kept.
import type {
    CallOriginName,
    Decision,
    DecisionSource,
    GateCall,
    GateVerdict,
    Operation,
    ToolDeclaration,
} from "@clawdbuilder/jig-protocol";
import { classifyOperation, UNKNOWN_CLASS } from "./classify.ts";
import type { Classification, ToolInfo } from "./classify.ts";
import { decide } from "./decide.ts";
import type { DecidedCall, Verdict } from "./decide.ts";
import { describeProblem } from "./environments.ts";
import type { LoadedPolicyConfig } from "./extends.ts";
import { checkGitRules, gitSectionOf } from "./git-enforce.ts";
import { flavour } from "./path-forms.ts";
import { stateDir } from "./paths.ts";
import { defaultProtectedPaths } from "./protected-defaults.ts";
import { checkOperationPath, coversHome, expandProtected, mergeProtected, writableFolders } from "./protected-paths.ts";
import type { ProtectedPath } from "./protected-paths.ts";
import { roleGate } from "./role-gate.ts";
import { readRolePolicy } from "./role-policy.ts";
import { SHIPPED_RULES } from "./shipped-rules.ts";
import type { ShippedRule } from "./shipped-rules.ts";
import { errorMessage } from "./values.ts";
import { checkWorkflowHolds, readWorkflowHolds, workflowFolders, workflowTicketsDir } from "./workflow-holds.ts";

/** Everything one judgement needs. What is left out takes the stricter choice. */
export interface PolicyEvalContext {
    config: LoadedPolicyConfig;
    /** The session's working folder: where relative paths start, and the folder file writes need not ask about. */
    cwd: string;
    home: string;
    /** Default: this process's environment. The role policy and the state folder are read from it. */
    env?: NodeJS.ProcessEnv;
    configDir?: string;
    stateDir?: string;
    /** What only this agent has to protect, such as its logins and settings. */
    extraProtectedPaths?: readonly ProtectedPath[];
    /** Extra folders the agent may write to without asking (such as the session's project root when `cwd` drifted). */
    extraWritableDirs?: readonly string[];
    declarations?: ReadonlyMap<string, ToolDeclaration>;
    toolInfo?: (name: string) => ToolInfo | undefined;
    /** Default: `SHIPPED_RULES`. */
    shippedRules?: readonly ShippedRule[];
    sessionAllows?: ReadonlySet<string>;
    /** Whether a person can be asked. Default false: a call that would ask is denied. */
    hasUI?: boolean;
    /** Whether a sandbox runs this agent's shell, which lets a read-only role use it. Default false. */
    sandboxActive?: boolean;
    /** Default true: while the configuration has a problem, only reads go on. */
    failClosedOnConfigProblems?: boolean;
    agentName?: string;
    /** See `DecideInput.rulesHint`. */
    rulesHint?: string;
    /** Who made the call. The host that runs it says; nothing in the operation does. Default: the agent. */
    origin?: CallOriginName;
}

export interface PolicyEvaluation {
    operation: Operation;
    classification: Classification;
    /** What the rules and the floor decided, before the role policy and the configuration check. */
    verdict: Verdict;
    roleVerdict?: GateVerdict;
    /** Set when a workflow's hold denied the call. */
    workflowHold?: GateVerdict;
    /** Set when the `git` section's rules (a commit message, a branch name, a protected branch) refused or asked about the call. */
    gitRule?: GateVerdict;
    finalDecision: Decision;
    finalSource: DecisionSource;
    finalReason?: string;
}

const STRICTNESS: Readonly<Record<Decision, number>> = { allow: 0, ask: 1, deny: 2 };

/** Every `file:` secret reference among a configuration's sections, expanded for protection. */
function referencedSecretFiles(config: LoadedPolicyConfig, home: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const visit = (value: unknown): void => {
        if (typeof value === "object" && value !== null) {
            for (const item of Object.values(value)) visit(item);
            return;
        }
        if (typeof value !== "string" || !value.startsWith("file:")) return;
        const rest = value.slice("file:".length);
        // `file://...` is a URL, not a secret file reference.
        if (rest === "" || rest.startsWith("//")) return;
        const absolute = expandProtected(rest, home);
        if (absolute !== undefined && !seen.has(absolute)) {
            seen.add(absolute);
            out.push(absolute);
        }
    };
    visit(config.sectionDefaults);
    visit(config.sections);
    return out;
}

/** The defaults for the session's folder and the call's own, and what the configuration adds. */
function protectedFor(op: Operation, ctx: PolicyEvalContext, env: NodeJS.ProcessEnv): ProtectedPath[] {
    const { config, home } = ctx;
    const folders = new Set([ctx.cwd]);
    if (op.cwd !== undefined && op.cwd !== "") {
        folders.add(expandProtected(op.cwd, home) ?? flavour(undefined).resolve(ctx.cwd, op.cwd));
    }
    const secretFiles = referencedSecretFiles(config, home);
    const configDir = ctx.configDir ?? flavour(undefined).dirname(config.configFile);
    const sections = [config.sectionDefaults.workflow, config.sections.workflow];
    const workflows = workflowFolders(sections, configDir, home);
    const defaults = [...folders].flatMap((cwd) =>
        defaultProtectedPaths({
            home,
            cwd,
            env,
            stateDir: ctx.stateDir ?? stateDir(env),
            ...(ctx.configDir === undefined ? {} : { configDir: ctx.configDir }),
            ...(ctx.agentName === undefined ? {} : { agentName: ctx.agentName }),
            pass: config.secrets.pass,
            ...(secretFiles.length === 0 ? {} : { secretFiles }),
            // Every file the policy came from, and the one it would come from, even before it exists, and the folders of
            // the workflow files, whose holds an edit would change.
            extraPaths: [config.configFile, ...config.files, ...workflows, ...(ctx.extraProtectedPaths ?? [])],
        }),
    );
    const configured = (["personal", "company"] as const).flatMap((source) =>
        (["secret", "guarded"] as const).flatMap((kind) =>
            config.protectedPaths[source][kind].flatMap((text): ProtectedPath[] => {
                const absolute = expandProtected(text, home);
                return absolute === undefined ? [] : [{ path: absolute, shown: text, kind, source }];
            }),
        ),
    );
    return mergeProtected(defaults, configured);
}

function commandOf(op: Operation): string | undefined {
    if (op.kind === "shell.exec") return op.command;
    if (op.kind !== "tool.call") return undefined;
    return typeof op.input.command === "string" ? op.input.command : undefined;
}

function inputOf(op: Operation): Readonly<Record<string, unknown>> {
    if (op.kind === "tool.call") return op.input;
    return op.kind === "shell.exec" ? { command: op.command } : { path: op.path };
}

function roleFor(
    op: Operation,
    call: DecidedCall,
    decision: "allow" | "ask",
    ctx: PolicyEvalContext,
    env: NodeJS.ProcessEnv,
): GateVerdict | undefined {
    const gate = roleGate(readRolePolicy(env), () => ctx.sandboxActive === true);
    const seen: GateCall & { opKind: Operation["kind"] } = {
        toolCallId: "",
        tool: call.tool,
        opKind: op.kind,
        ...(call.action === undefined ? {} : { action: call.action }),
        environment: call.environment,
        environmentKind: call.environmentKind,
        effect: call.effect,
        decision,
        input: inputOf(op),
        cwd: op.cwd ?? ctx.cwd,
        paths: [],
    };
    // The role gate answers at once.
    return gate?.check(seen, new AbortController().signal) as GateVerdict | undefined;
}

interface Final {
    decision: Decision;
    source: DecisionSource;
    reason: string | undefined;
}

/** Folders `file.write` may write to without asking: `cwd`, safe caller project roots, ticket notes/plans and bound workflow repos. */
function writableFor(ctx: PolicyEvalContext, env: NodeJS.ProcessEnv): string[] {
    const pathApi = flavour(undefined);
    const { config, home } = ctx;
    const folders = new Set<string>([ctx.cwd]);
    const addSafe = (candidate: string | undefined): void => {
        if (candidate === undefined || candidate === "" || !pathApi.isAbsolute(candidate)) return;
        const resolved = pathApi.resolve(candidate);
        if (home !== "" && coversHome(resolved, home)) return;
        folders.add(resolved);
    };
    for (const dir of ctx.extraWritableDirs ?? []) addSafe(dir);
    const configDir = ctx.configDir ?? pathApi.dirname(config.configFile);
    addSafe(workflowTicketsDir([config.sectionDefaults.workflow, config.sections.workflow], configDir, home, env));
    const effectiveState = ctx.stateDir ?? stateDir(env);
    if (effectiveState !== "") {
        try {
            const active = readWorkflowHolds(effectiveState);
            for (const hold of active?.holds ?? []) {
                for (const repo of hold.repos) addSafe(repo);
            }
        } catch {
            // Corrupt holds files are caught and fail-closed in checkWorkflowHolds.
        }
    }
    return [...folders];
}

/** `final`, made as strict as a later stage's verdict (a stage can only make it stricter). An ask with no screen is a refusal. */
function stricter(final: Final, stage: GateVerdict, hasUI: boolean): Final {
    if (STRICTNESS[stage.decision] <= STRICTNESS[final.decision]) return final;
    if (stage.decision === "ask" && !hasUI) {
        return {
            decision: "deny",
            source: "floor",
            reason: `this call needs approval and there is no screen to ask on: ${stage.reason}`,
        };
    }
    return { decision: stage.decision, source: "gate", reason: stage.reason };
}

function judge(op: Operation, ctx: PolicyEvalContext): PolicyEvaluation {
    const env = ctx.env ?? process.env;
    const { config } = ctx;
    const classification = classifyOperation(op, {
        declarations: ctx.declarations ?? new Map(),
        classifyRules: config.classify,
        toolInfo: ctx.toolInfo ?? (() => undefined),
        cwd: op.cwd ?? ctx.cwd,
    });
    const refusal = op.kind.startsWith("file.")
        ? checkOperationPath(op, {
              entries: protectedFor(op, ctx, env),
              cwd: ctx.cwd,
              home: ctx.home,
              canWrite: writableFolders(writableFor(ctx, env)),
              ...(ctx.agentName === undefined ? {} : { agentName: ctx.agentName }),
          })
        : undefined;
    const command = commandOf(op);
    const call: DecidedCall = {
        tool: op.rawTool,
        opKind: op.kind,
        ...(classification.action === undefined ? {} : { action: classification.action }),
        environment: classification.environment,
        environmentKind: config.environments.kindOf(classification.environment),
        effect: classification.effect,
        ...(classification.atLeast === undefined ? {} : { atLeast: classification.atLeast }),
        ...(classification.always === undefined ? {} : { always: classification.always }),
        ...(classification.approval === undefined ? {} : { approval: classification.approval }),
        ...(command === undefined ? {} : { command }),
        ...(ctx.origin === undefined ? {} : { origin: ctx.origin }),
        unknown: classification.source === "unknown",
    };
    const hasUI = ctx.hasUI === true;
    const verdict = decide({
        call,
        rules: config.rules,
        sessionAllows: ctx.sessionAllows ?? new Set(),
        hasUI,
        protectedRefusal: refusal?.ask === true ? undefined : refusal?.reason,
        protectedAsk: refusal?.ask === true ? refusal.reason : undefined,
        shippedRules: ctx.shippedRules ?? SHIPPED_RULES,
        rulesHint: ctx.rulesHint,
    });

    const asked = verdict.floor === "protected-path" ? refusal?.reason : verdict.shippedHit?.rule.pointer;
    let final: Final = {
        decision: verdict.decision,
        source: verdict.source,
        reason: verdict.reason ?? (verdict.decision === "ask" ? asked : undefined),
    };

    const role = verdict.decision === "deny" ? undefined : roleFor(op, call, verdict.decision, ctx, env);
    if (role !== undefined) final = stricter(final, role, hasUI);

    // A workflow's hold, which another process may have put in force, as the workflow connector's gate would.
    const hold =
        final.decision === "deny"
            ? undefined
            : checkWorkflowHolds(op, {
                  stateDir: ctx.stateDir ?? stateDir(env),
                  cwd: ctx.cwd,
                  home: ctx.home,
                  effect: classification.effect,
                  ...(classification.action === undefined ? {} : { action: classification.action }),
              });
    if (hold !== undefined) final = { decision: "deny", source: "gate", reason: hold.reason };

    // The git rules of the `git` section: the shell command's commit messages, new branch names and protected branches.
    const gitRule =
        final.decision === "deny"
            ? undefined
            : checkGitRules(op, { section: gitSectionOf(config), cwd: ctx.cwd, home: ctx.home });
    if (gitRule !== undefined) final = stricter(final, gitRule, hasUI);

    const problem = config.problems[0];
    const reads = classification.effect === "read" && op.kind !== "shell.exec" && op.kind !== "file.write";
    // A protected path's own refusal says more than the configuration's problem does.
    const protectedDenial = refusal !== undefined && refusal.ask !== true;
    if (ctx.failClosedOnConfigProblems !== false && problem !== undefined && !reads && !protectedDenial) {
        final = {
            decision: "deny",
            source: "floor",
            reason: `Jig's configuration has a problem, so only reads go on until it is fixed: ${describeProblem(problem)}. Ask the person to run \`jig doctor\`.`,
        };
    }

    return {
        operation: op,
        classification,
        verdict,
        ...(role === undefined ? {} : { roleVerdict: role }),
        ...(hold === undefined ? {} : { workflowHold: hold }),
        ...(gitRule === undefined ? {} : { gitRule }),
        finalDecision: final.decision,
        finalSource: final.source,
        ...(final.reason === undefined ? {} : { finalReason: final.reason }),
    };
}

/** Judges one operation. Never throws: a call that cannot be judged is denied. */
export function evaluateOperation(op: Operation, ctx: PolicyEvalContext): PolicyEvaluation {
    try {
        return judge(op, ctx);
    } catch (error) {
        const reason = `Jig could not judge this call, so it is blocked: ${errorMessage(error)}`;
        return {
            operation: op,
            classification: { ...UNKNOWN_CLASS, source: "unknown" },
            verdict: { decision: "deny", source: "floor", reason },
            finalDecision: "deny",
            finalSource: "floor",
            finalReason: reason,
        };
    }
}
