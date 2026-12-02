// Pi's tool calls in Jig's terms. Pi's file tools resolve a path the way `resolveToCwd` in Pi's `tools/path-utils` does,
// and this file does the same, so the path judged is the path Pi opens: odd spaces become plain ones, a leading `@` goes,
// `~` is the home folder, and a `file://` address is a path.
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Operation } from "@clawdbuilder/jig-protocol";

/** Pi's own tools that work on files or run a shell. Their arguments are judged field by field. */
export const PI_FILE_AND_SHELL_TOOLS: ReadonlySet<string> = new Set([
    "read",
    "write",
    "edit",
    "grep",
    "find",
    "ls",
    "bash",
    "powershell",
]);

const UNICODE_SPACES = /[\u{A0}\u{2000}-\u{200A}\u{202F}\u{205F}\u{3000}]/gu;

const textOf = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** A path as Pi's file tools resolve it, made absolute against `cwd`. */
export function piPath(raw: string, cwd: string, home: string): string {
    let path = raw.replace(UNICODE_SPACES, " ");
    if (path.startsWith("@")) path = path.slice(1);
    if (path === "~") path = home;
    else if (path.startsWith("~/")) path = join(home, path.slice(2));
    else if (/^file:\/\//.test(path)) {
        try {
            path = fileURLToPath(path);
        } catch {
            // Pi fails on it too; it is judged as written.
        }
    }
    return isAbsolute(path) ? resolve(path) : resolve(cwd, path);
}

const GLOB_CHARACTERS = /[*?[{]/;

/**
 * The folder a `find` really searches. A pattern may lead out of the folder it starts in (`../x/*`, `~/x/*` or an
 * absolute one), so the part of it before the first wildcard is added. The same as `globFolder` in the Claude Code
 * adapter, which an adapter may not import: change both together.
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

/** One of Pi's tool calls as an operation. `rawTool` is always Pi's own name for the tool. */
export function translatePiCall(
    toolName: string,
    input: Readonly<Record<string, unknown>>,
    cwd: string,
    home: string,
): Operation {
    const at = (field: string): string | undefined => {
        const raw = textOf(input[field]);
        return raw === undefined ? undefined : piPath(raw, cwd, home);
    };
    switch (toolName) {
        case "read": {
            const path = at("path");
            return { kind: "file.read", rawTool: toolName, ...(path === undefined ? {} : { path }), cwd };
        }
        case "write":
        case "edit": {
            const path = at("path");
            return { kind: "file.write", rawTool: toolName, ...(path === undefined ? {} : { path }), cwd };
        }
        case "grep":
        case "ls":
            return { kind: "file.search", rawTool: toolName, path: at("path") ?? cwd, cwd };
        case "find": {
            const path = globFolder(at("path"), textOf(input.pattern), cwd);
            return { kind: "file.search", rawTool: toolName, path, cwd };
        }
        case "bash":
        case "powershell":
            // "Outside" is a call that asks to leave a sandbox. Pi's shell has no such switch.
            if (typeof input.command === "string") {
                return { kind: "shell.exec", rawTool: toolName, command: input.command, unsandboxed: false, cwd };
            }
            break;
    }
    return { kind: "tool.call", rawTool: toolName, input, cwd };
}

/** Freezes a value and everything in it, so that no later handler can change what was judged. */
export function deepFreeze<T>(value: T, seen: Set<object> = new Set()): T {
    if (typeof value !== "object" || value === null || seen.has(value)) return value;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze((value as Record<PropertyKey, unknown>)[key], seen);
    return Object.freeze(value);
}

/** A short line that says what a call does, for the person's question. It is redacted before it is shown. */
export function describeOperation(op: Operation): string {
    const cut = (text: string, max = 400): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
    switch (op.kind) {
        case "shell.exec":
            return `${op.rawTool}: ${cut(op.command)}`;
        case "tool.call": {
            let shown: string;
            try {
                shown = JSON.stringify(op.input) ?? "";
            } catch {
                shown = "(arguments that cannot be shown)";
            }
            return `${op.rawTool} ${cut(shown)}`;
        }
        default:
            return `${op.rawTool} ${op.path ?? op.cwd ?? ""}`;
    }
}
