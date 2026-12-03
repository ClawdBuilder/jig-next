// OpenCode's tool calls in Jig's terms: an `Operation` for each thing a call does, and how OpenCode's own tools are
// classified. A path is judged as OpenCode opens it: relative to the session's folder, `~` being the home folder.
import { isAbsolute, join, resolve } from "node:path";
import type { CallClass, Effect, Operation, ToolDeclaration } from "@clawdbuilder/jig-protocol";
import { extractPatchPaths } from "./patch.ts";

export type Translated = { ok: true; operations: Operation[] } | { ok: false; reason: string };

type Fields = Readonly<Record<string, unknown>>;

const textOf = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

const GLOB_CHARACTERS = /[*?[{]/;

/**
 * The folder a `glob` really searches. A pattern may lead out of the folder it starts in (`../x/*`, `~/x/*` or an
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

/** The folder a shell command runs in: its `workdir`, relative to the session's folder, else the session's folder. */
export function resolveWorkdir(workdir: unknown, cwd: string, home: string): string {
    const named = textOf(workdir);
    if (named === undefined) return cwd;
    if (named === "~") return home;
    if (named.startsWith("~/")) return join(home, named.slice(2));
    return resolve(cwd, named);
}

const one = (operation: Operation): Translated => ({ ok: true, operations: [operation] });

function fileCall(kind: "file.read" | "file.write", tool: string, input: Fields, cwd: string): Translated {
    const path = textOf(input.path);
    if (path === undefined) return { ok: false, reason: `Jig cannot judge this ${tool} call: it names no path` };
    return one({ kind, rawTool: tool, path, cwd });
}

/** One of OpenCode's tool calls as operations: one for most tools, one for each file of a patch. A call that cannot be
 *  read is not translated, and is refused. `rawTool` is always OpenCode's own name. */
export function translateCall(tool: string, input: unknown, cwd: string, home: string): Translated {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return { ok: false, reason: `Jig cannot judge this ${tool} call: its input is not an object` };
    }
    const fields = input as Fields;
    switch (tool) {
        case "read":
            return fileCall("file.read", tool, fields, cwd);
        case "write":
        case "edit":
            return fileCall("file.write", tool, fields, cwd);
        case "patch": {
            const found = extractPatchPaths(fields.patchText);
            if (!found.ok) return found;
            const operations = found.paths.map((path): Operation => ({ kind: "file.write", rawTool: tool, path, cwd }));
            return { ok: true, operations };
        }
        case "glob": {
            const path = globFolder(textOf(fields.path), textOf(fields.pattern), cwd);
            return one({ kind: "file.search", rawTool: tool, path, cwd });
        }
        case "grep":
            return one({ kind: "file.search", rawTool: tool, path: textOf(fields.path) ?? cwd, cwd });
        case "shell": {
            if (typeof fields.command !== "string") {
                return { ok: false, reason: "Jig cannot judge this shell call: it has no command" };
            }
            // OpenCode has no OS sandbox: every command runs as the person.
            const workdir = resolveWorkdir(fields.workdir, cwd, home);
            return one({
                kind: "shell.exec",
                rawTool: tool,
                command: fields.command,
                unsandboxed: false,
                cwd: workdir,
            });
        }
    }
    return one({ kind: "tool.call", rawTool: tool, input: fields, cwd });
}

/** OpenCode's own tools that change nothing outside the session. What a subagent starts comes back here on its own. */
const LOCAL_READS = [
    "question",
    "skill",
    "subagent",
    "opencode_session_rename",
    "opencode_session_move",
    "opencode_worktree_list",
    "opencode_models",
    "opencode_list_mcp_resources",
    "opencode_read_mcp_resource",
];
/** These make and remove git worktrees. */
const LOCAL_WRITES = ["opencode_worktree_create", "opencode_worktree_remove"];

/**
 * How OpenCode's own tools are classified. Every other one stays unknown, which with no one to ask is a refusal unless
 * `jig.json` says otherwise: `webfetch`, `websearch`, `browser_*`, an MCP server's tools, and `execute`, OpenCode's
 * codemode, whose script can reach this machine's loopback without any hook seeing it.
 */
export function opencodeDeclarations(): ReadonlyMap<string, ToolDeclaration> {
    const declare = (tool: string, effect: Effect): [string, ToolDeclaration] => {
        const answer: CallClass = { environment: "local", effect };
        return [tool, { tool, plugin: "opencode", classify: () => answer }];
    };
    return new Map([
        ...LOCAL_READS.map((tool) => declare(tool, "read")),
        ...LOCAL_WRITES.map((tool) => declare(tool, "write")),
    ]);
}

/** Permission actions that are about files, and what kind of file operation each one is. */
const FILE_ACTIONS: Readonly<Record<string, "file.read" | "file.write" | "file.search">> = {
    read: "file.read",
    edit: "file.write",
    write: "file.write",
    patch: "file.write",
    glob: "file.search",
    grep: "file.search",
    list: "file.search",
    external_directory: "file.search",
};

/** What a permission question is about, as operations: a file operation for each path of a file action, and a command
 *  for each one of `shell`. Other actions give none: `execute.before` judged their calls whole. */
export function permissionOperations(action: unknown, resources: unknown, cwd: string): Operation[] {
    if (typeof action !== "string" || !Array.isArray(resources)) return [];
    const named = resources.filter((resource): resource is string => typeof resource === "string" && resource !== "");
    const kind = FILE_ACTIONS[action];
    if (kind !== undefined) {
        // A folder is asked about as `<folder>/*`.
        return named.map(
            (path): Operation => ({ kind, rawTool: action, path: path.replace(/\/\*+$/, "") || "/", cwd }),
        );
    }
    if (action === "shell" || action === "bash") {
        return named.map(
            (command): Operation => ({ kind: "shell.exec", rawTool: "shell", command, unsandboxed: false, cwd }),
        );
    }
    return [];
}
