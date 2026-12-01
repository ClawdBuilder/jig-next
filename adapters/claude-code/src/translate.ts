// Claude Code's hook payloads in Jig's terms: reading one, turning a tool call into an `Operation`, saying how Claude
// Code's own tools are classified, and writing the JSON a hook answers with. It runs inside the hook, so it reaches
// neither the network nor a child process.
import { isAbsolute } from "node:path";
import type { Redactor } from "@clawdbuilder/jig-policy";
import type { CallClass, Effect, Operation, ToolDeclaration } from "@clawdbuilder/jig-protocol";

type Fields = Readonly<Record<string, unknown>>;

/** A hook payload: one JSON object that says which event it is for. */
export type HookPayload = Fields & { readonly hook_event_name: string };

/** The part of a tool event Jig reads. */
export interface ToolEvent {
    /** Claude Code's name for the tool, such as `Bash` or `mcp__github__create_issue`. */
    name: string;
    input: Fields;
    /** The session's working folder. */
    cwd: string;
    /** What the tool gave back: after the call only. */
    response?: unknown;
    /** For an MCP tool: the server, and where its definition came from. */
    mcpServer?: { name: string; source: string };
}

/** The tool's name for Claude Code's own server entry of this plugin. */
const OWN_SERVER = "plugin:jig:gateway";

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** Reads a payload. Throws for anything that is not one; the message never quotes the text. */
export function parsePayload(text: string): HookPayload {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new TypeError("the hook input is not valid JSON");
    }
    if (!isRecord(value) || textOf(value.hook_event_name) === undefined) {
        throw new TypeError("the hook input is not a hook payload: it names no event");
    }
    return value as HookPayload;
}

function serverOf(value: unknown): ToolEvent["mcpServer"] {
    if (!isRecord(value)) return undefined;
    const { name, source } = value;
    return typeof name === "string" && typeof source === "string" ? { name, source } : undefined;
}

/** The tool call of a tool event's payload. Throws when the payload does not hold one whole. */
export function toolEventOf(payload: HookPayload): ToolEvent {
    const name = textOf(payload.tool_name);
    const cwd = textOf(payload.cwd);
    const input = payload.tool_input;
    if (name === undefined) throw new TypeError("the hook input names no tool");
    if (!isRecord(input)) throw new TypeError("the hook input has no tool input");
    if (cwd === undefined || !isAbsolute(cwd)) throw new TypeError("the hook input has no working folder");
    const mcpServer = serverOf(payload.mcp_server);
    return {
        name,
        input,
        cwd,
        ...(payload.tool_response === undefined ? {} : { response: payload.tool_response }),
        ...(mcpServer === undefined ? {} : { mcpServer }),
    };
}

/**
 * Calls the hook leaves to someone else. `REPL` runs other tools, and each of those fires the hook itself. The tools of
 * this plugin's own gateway are judged by the gateway, which asks its own questions. A server is trusted as that gateway
 * only when Claude Code says a plugin defined it: a tool's name alone proves nothing.
 */
export function isOutOfScope(event: Pick<ToolEvent, "name" | "mcpServer">): boolean {
    if (event.name === "REPL") return true;
    return event.mcpServer?.name === OWN_SERVER && event.mcpServer.source === "plugin";
}

const GLOB_CHARACTERS = /[*?[{]/;

/**
 * The folder a `Glob` really searches. A pattern may lead out of the folder it starts in (`../x/*`, `~/x/*` or an
 * absolute one), so the part of it before the first wildcard is added. Nothing is collapsed: the policy engine reads
 * `..` itself, links followed.
 */
export function globFolder(path: string | undefined, pattern: string | undefined, cwd: string): string {
    const base = path ?? cwd;
    if (pattern === undefined) return base;
    const parts = pattern.split("/");
    const wild = parts.findIndex((part) => GLOB_CHARACTERS.test(part));
    const prefix = (wild < 0 ? parts : parts.slice(0, wild)).join("/");
    if (isAbsolute(pattern)) return prefix === "" ? "/" : prefix;
    if (prefix === "") return base;
    if (prefix === "~" || prefix.startsWith("~/")) return prefix;
    return `${base.replace(/\/+$/, "")}/${prefix}`;
}

type FileKind = "file.read" | "file.write";

function fileOperation(kind: FileKind, event: ToolEvent, field: string): Operation {
    const path = textOf(event.input[field]);
    return { kind, rawTool: event.name, ...(path === undefined ? {} : { path }), cwd: event.cwd };
}

/** One of Claude Code's tool calls as an operation. `rawTool` is always Claude Code's own name. */
export function translateOperation(event: ToolEvent): Operation {
    const { name, input, cwd } = event;
    switch (name) {
        case "Read":
            return fileOperation("file.read", event, "file_path");
        case "Write":
        case "Edit":
            return fileOperation("file.write", event, "file_path");
        case "NotebookEdit":
            return fileOperation("file.write", event, "notebook_path");
        case "Glob": {
            const path = globFolder(textOf(input.path), textOf(input.pattern), cwd);
            return { kind: "file.search", rawTool: name, path, cwd };
        }
        case "Grep":
            return { kind: "file.search", rawTool: name, path: textOf(input.path) ?? cwd, cwd };
        case "Bash":
        case "Monitor": {
            // A Monitor that watches a socket has no command, so it is a tool call like any other.
            if (typeof input.command !== "string") break;
            const unsandboxed = input.dangerouslyDisableSandbox === true;
            return { kind: "shell.exec", rawTool: name, command: input.command, unsandboxed, cwd };
        }
    }
    return { kind: "tool.call", rawTool: name, input, cwd };
}

/** Claude Code's own tools that change nothing outside the session. What they start fires the hook itself. */
const LOCAL_READS = [
    "AskUserQuestion",
    "ToolSearch",
    "TodoWrite",
    "EnterPlanMode",
    "ExitPlanMode",
    "Skill",
    "TaskStop",
    "SendMessage",
    "Agent",
    "Workflow",
    "ListAgents",
    "ReportFindings",
    "ScheduleWakeup",
    "Poll",
    "SubagentHandback",
];
/** These make and remove git worktrees. */
const LOCAL_WRITES = ["EnterWorktree", "ExitWorktree"];

/** How Claude Code's own tools are classified. Every other one, such as `WebFetch` or an MCP tool, stays unknown and
 *  asks unless `jig.json` says otherwise. */
export function claudeDeclarations(): ReadonlyMap<string, ToolDeclaration> {
    const declare = (tool: string, effect: Effect): [string, ToolDeclaration] => {
        const answer: CallClass = { environment: "local", effect };
        return [tool, { tool, plugin: "claude-code", classify: () => answer }];
    };
    return new Map([
        ...LOCAL_READS.map((tool) => declare(tool, "read")),
        ...LOCAL_WRITES.map((tool) => declare(tool, "write")),
    ]);
}

function preToolOutput(permissionDecision: "deny" | "ask", reason: string): string {
    return JSON.stringify({
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason: reason },
    });
}

export function denyOutput(reason: string): string {
    return preToolOutput("deny", reason);
}

export function askOutput(reason: string): string {
    return preToolOutput("ask", reason);
}

/** Replaces what the model reads of a tool's result. For a built-in tool the value must keep the tool's shape. */
export function replacementOutput(value: unknown): string {
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: value } });
}

const WITHHELD = "[Jig withheld this output: it could not be checked for secrets]";

function cleanBash(response: unknown, redactor: Redactor): unknown {
    if (!isRecord(response) || response.isImage === true) return response;
    const out: Record<string, unknown> = { ...response };
    for (const field of ["stdout", "stderr"]) {
        const text = out[field];
        if (typeof text === "string") out[field] = redactor.text(text);
    }
    return out;
}

/** A content block. The bytes of an image or a sound are left alone: changing them would only break them. */
function cleanBlock(block: unknown, redactor: Redactor): unknown {
    if (isRecord(block) && (block.type === "image" || block.type === "audio")) return block;
    return redactor.value(block);
}

function cleanContent(response: unknown, redactor: Redactor): unknown {
    if (Array.isArray(response)) return response.map((block) => cleanBlock(block, redactor));
    if (!isRecord(response) || !Array.isArray(response.content)) return redactor.value(response);
    const { content, ...rest } = response;
    return { ...redactor.value(rest), content: content.map((block) => cleanBlock(block, redactor)) };
}

/**
 * The hook's answer after a call, when a secret has to come out of what the model reads: `Bash`'s output, and what an
 * MCP tool returned. Undefined when nothing changed. A result that cannot be checked is replaced as a whole.
 */
export function cleanPostToolOutput(event: ToolEvent, redactor: Redactor): string | undefined {
    const bash = event.name === "Bash";
    const external = event.name.startsWith("mcp__") && !isOutOfScope(event);
    if ((!bash && !external) || event.response === undefined) return undefined;
    try {
        const cleaned = bash ? cleanBash(event.response, redactor) : cleanContent(event.response, redactor);
        return JSON.stringify(cleaned) === JSON.stringify(event.response) ? undefined : replacementOutput(cleaned);
    } catch {
        return replacementOutput(
            bash ? { stdout: WITHHELD, stderr: "", interrupted: false, isImage: false } : WITHHELD,
        );
    }
}
