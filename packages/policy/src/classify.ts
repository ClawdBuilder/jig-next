// Classification: where a call acts (its environment) and whether it reads or writes (its effect).
//
// The sources are checked in this order, and the first answer wins:
//   1. the tool's own declaration, for tools that declare themselves;
//   2. a classification rule in configuration (personal rules first, then the company's);
//   3. the defaults built in for the usual file, shell and question tools;
//   4. the tool's annotations (MCP-style hints);
//   5. the unknown default: a write outside the machine, which asks.
import type {
    ApprovalKind,
    CallClass,
    ClassifyRule,
    Effect,
    EnvironmentName,
    Operation,
    ToolDeclaration,
} from "@clawdbuilder/jig-protocol";
import { canonicalAction } from "./action-names.ts";
import { errorMessage } from "./values.ts";

/** Which source gave the answer. */
export type ClassSource = "declaration" | "rule" | "builtin" | "hint" | "unknown";

export interface Classification {
    action?: string;
    environment: EnvironmentName;
    effect: Effect;
    atLeast?: "ask" | "deny";
    always?: "ask";
    approval?: ApprovalKind;
    source: ClassSource;
    /** The plugin that declared the tool, when one did. */
    plugin?: string;
}

/** Hints about what a tool does, with the meaning of MCP tool annotations. They come from the tool's author and are not
 *  verified. */
export interface ToolAnnotations {
    /** The tool does not modify its environment. */
    readOnlyHint?: boolean;
    /** The tool may delete or overwrite data, rather than only add to it. Meaningful when not read-only. */
    destructiveHint?: boolean;
    /** Repeating a call with the same arguments has no further effect. Meaningful when not read-only. */
    idempotentHint?: boolean;
    /** The tool reaches an open world of external entities, such as the web, rather than a closed domain. */
    openWorldHint?: boolean;
}

/** What the agent itself says about a tool: where it comes from, and its hints. */
export interface ToolInfo {
    source?: string;
    annotations?: ToolAnnotations;
}

/** What classification needs to know about the running session. */
export interface ClassifyDeps {
    declarations: ReadonlyMap<string, ToolDeclaration>;
    /** Personal rules first, then the company's. */
    classifyRules: readonly ClassifyRule[];
    /** The tool as its agent lists it, for its annotations. */
    toolInfo(name: string): ToolInfo | undefined;
    /** The working folder of the call, handed to a declaration's `classify`. Missing: not handed. */
    cwd?: string;
}

/** A tool said its input is invalid by throwing a `TypeError`: the call is blocked with the tool's message. */
export class InvalidInputError extends Error {}

const LOCAL_READ: CallClass = { environment: "local", effect: "read" };
const LOCAL_WRITE: CallClass = { environment: "local", effect: "write" };

/** The usual built-in tools. `bash` is a write even for a plain `ls`, because a shell string can do anything; a sandbox
 *  is what protects it. The question tools are reads so that asking the person a question never asks first. */
export const BUILT_IN_TOOLS: Readonly<Record<string, CallClass>> = {
    read: LOCAL_READ,
    ls: LOCAL_READ,
    find: LOCAL_READ,
    grep: LOCAL_READ,
    write: LOCAL_WRITE,
    edit: LOCAL_WRITE,
    bash: LOCAL_WRITE,
    powershell: LOCAL_WRITE,
    ask_user_question: LOCAL_READ,
    ask_questions: LOCAL_READ,
    tool_search: LOCAL_READ,
};

/** The default for a tool nothing else classifies: it may write outside the machine, so it asks. */
export const UNKNOWN_CLASS: CallClass = { environment: "external", effect: "write" };

/** Matches a tool name against a rule's `tool`, where `*` stands for any run of characters. */
export function matchesName(pattern: string, name: string): boolean {
    if (!pattern.includes("*")) return pattern === name;
    const source = pattern
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${source}$`).test(name);
}

export function classify(tool: string, input: Readonly<Record<string, unknown>>, deps: ClassifyDeps): Classification {
    const declaration = deps.declarations.get(tool);
    if (declaration !== undefined) {
        // The tool speaks for itself. If it cannot classify this input it says so, and the call is unknown: a
        // person's rule or a hint must not guess for a tool that declared itself.
        let answer: ReturnType<typeof declaration.classify>;
        try {
            answer = deps.cwd === undefined ? declaration.classify(input) : declaration.classify(input, deps.cwd);
        } catch (error) {
            // A TypeError is the tool saying the input is invalid; anything else is a fault in the tool.
            if (error instanceof TypeError) throw new InvalidInputError(errorMessage(error));
            throw error;
        }
        if (answer === undefined && declaration.extendsDefaults !== true) {
            return { ...UNKNOWN_CLASS, source: "unknown", plugin: declaration.plugin };
        }
        if (answer !== undefined) {
            if (!isValidClass(answer)) throw new Error(`the declaration of ${tool} returned an invalid classification`);
            return { ...answer, source: "declaration", plugin: declaration.plugin };
        }
        // A declaration that extends the defaults left this call to them.
    }

    for (const rule of deps.classifyRules) {
        if (classifyRuleMatches(rule, tool, input)) return fromRule(rule, tool);
    }

    const builtIn = Object.hasOwn(BUILT_IN_TOOLS, tool) ? BUILT_IN_TOOLS[tool] : undefined;
    if (builtIn !== undefined) return { ...builtIn, source: "builtin" };

    const effect = effectFromHints(deps.toolInfo(tool)?.annotations);
    // A tool that is classified only by its hints acts outside the machine as far as Jig can tell.
    if (effect !== undefined) return { environment: "external", effect, source: "hint" };

    return { ...UNKNOWN_CLASS, source: "unknown" };
}

function fromRule(rule: ClassifyRule, tool: string): Classification {
    return {
        environment: rule.environment,
        effect: rule.effect,
        ...(rule.action === undefined ? {} : { action: canonicalAction(tool, rule.action) }),
        source: "rule",
    };
}

/** A declaration is code from another package: check what it returns before the rules rely on it. */
function isValidClass(answer: CallClass): boolean {
    return (
        typeof answer.environment === "string" &&
        answer.environment !== "" &&
        (answer.effect === "read" || answer.effect === "write") &&
        (answer.action === undefined || typeof answer.action === "string") &&
        (answer.approval === undefined || ["dialog", "review", "form"].includes(answer.approval)) &&
        (answer.atLeast === undefined || answer.atLeast === "ask" || answer.atLeast === "deny") &&
        (answer.always === undefined || answer.always === "ask")
    );
}

function classifyRuleMatches(rule: ClassifyRule, tool: string, input: Readonly<Record<string, unknown>>): boolean {
    if (!matchesName(rule.tool, tool)) return false;
    // Tools with several operations take an `action` parameter by convention; a rule can name one of them.
    if (rule.action !== undefined && input.action !== canonicalAction(tool, rule.action)) return false;
    const seen = input[rule.param];
    if (typeof seen !== "string" && typeof seen !== "number" && typeof seen !== "boolean") return false;
    const value = String(seen);
    if (rule.value !== undefined) return value === rule.value;
    return rule.pattern !== undefined && new RegExp(rule.pattern).test(value);
}

/**
 * A file or shell operation: local, and a read or a write by its kind. A configured classification rule for the tool
 * (`bash` also names a shell command) may move it to another environment. It may not turn a write into a read.
 */
function classifyBuiltInOperation(
    op: Exclude<Operation, { kind: "tool.call" }>,
    rules: readonly ClassifyRule[],
): Classification {
    const shell = op.kind === "shell.exec";
    const base = op.kind === "file.read" || op.kind === "file.search" ? LOCAL_READ : LOCAL_WRITE;
    const input = shell ? { command: op.command } : { path: op.path };
    const names = shell ? [...new Set([op.rawTool, "bash"])] : [op.rawTool];
    let found: Classification = { ...base, source: "builtin" };
    for (const rule of rules) {
        // A rule that would loosen is passed over, so it cannot hide a stricter rule after it.
        if (rule.effect === "read" && base.effect === "write") continue;
        const name = names.find((candidate) => classifyRuleMatches(rule, candidate, input));
        if (name === undefined) continue;
        found = fromRule(rule, name);
        break;
    }
    // Outside the sandbox is its own action, whatever a rule said: the floor depends on it.
    return shell && op.unsandboxed === true ? { ...found, action: "outside", atLeast: "ask" } : found;
}

export function classifyOperation(op: Operation, deps: Partial<ClassifyDeps> = {}): Classification {
    if (op.kind !== "tool.call") return classifyBuiltInOperation(op, deps.classifyRules ?? []);
    const cwd = op.cwd ?? deps.cwd;
    return classify(op.rawTool, op.input, {
        declarations: deps.declarations ?? new Map(),
        classifyRules: deps.classifyRules ?? [],
        toolInfo: deps.toolInfo ?? (() => undefined),
        ...(cwd === undefined ? {} : { cwd }),
    });
}

/**
 * What a tool's annotations say about its effect. `readOnlyHint` means a read. Otherwise the MCP defaults apply to a hint
 * that is absent (a tool may be destructive, and may reach an open world), and either one means a write. A tool that says
 * it is neither read-only, destructive nor open-world says nothing useful, so it stays unknown.
 */
export function effectFromHints(hints: ToolAnnotations | undefined): Effect | undefined {
    if (hints === undefined) return undefined;
    if (hints.readOnlyHint === true) return "read";
    const destructive = hints.destructiveHint ?? true;
    const openWorld = hints.openWorldHint ?? true;
    return destructive || openWorld ? "write" : undefined;
}
