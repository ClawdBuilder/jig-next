// Codex's config.toml: a dependency-free editor for the one marked block Jig owns, plus a small syntax check. Text in,
// text out. Every user comment, blank line and table outside the markers stays byte for byte as it was.
export const CODEX_MANAGED_BEGIN = "# BEGIN JIG MANAGED";
export const CODEX_MANAGED_END = "# END JIG MANAGED";

export class CodexSettingsError extends Error {
    override name = "CodexSettingsError";
}

export type CodexMcpEntry =
    | { readonly nodePath: string; readonly gatewayPath: string; readonly configDir?: string }
    | { readonly command: string; readonly args: readonly string[] };

export interface CodexConfigMerge {
    readonly changed: boolean;
    readonly text: string;
    readonly createdFile: boolean;
    readonly block: string;
}

export interface CodexConfigInspection {
    readonly managed: boolean;
    readonly unmanaged: boolean;
    readonly markerProblem?: string;
    readonly tomlProblem?: string;
}

interface Line {
    readonly text: string;
    readonly start: number;
    readonly end: number;
    readonly eol: string;
}

function splitLines(text: string): Line[] {
    const lines: Line[] = [];
    let index = 0;
    while (index < text.length) {
        const newline = text.indexOf("\n", index);
        const hasNewline = newline >= 0;
        const end = hasNewline ? newline : text.length;
        const lineEnd = hasNewline && end > index && text[end - 1] === "\r" ? end - 1 : end;
        lines.push({
            text: text.slice(index, lineEnd),
            start: index,
            end: hasNewline ? end + 1 : text.length,
            eol: hasNewline ? text.slice(lineEnd, end + 1) : "",
        });
        index = hasNewline ? end + 1 : text.length;
    }
    return lines;
}

/** Escapes a TOML basic string. */
export function tomlString(value: string): string {
    let out = '"';
    for (const char of value) {
        const code = char.codePointAt(0) ?? 0;
        if (char === '"') out += '\\"';
        else if (char === "\\") out += "\\\\";
        else if (char === "\b") out += "\\b";
        else if (char === "\t") out += "\\t";
        else if (char === "\n") out += "\\n";
        else if (char === "\f") out += "\\f";
        else if (char === "\r") out += "\\r";
        else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, "0")}`;
        else out += char;
    }
    return `${out}"`;
}

export function tomlArray(values: readonly string[]): string {
    return `[${values.map(tomlString).join(", ")}]`;
}

function entryParts(entry: CodexMcpEntry): { command: string; args: string[] } {
    if ("nodePath" in entry) {
        const extra = entry.configDir === undefined || entry.configDir === "" ? [] : ["--config-dir", entry.configDir];
        return { command: entry.nodePath, args: [entry.gatewayPath, "--agent", "codex", ...extra] };
    }
    return { command: entry.command, args: [...entry.args] };
}

/** The managed block as lines joined by `eol`, with no trailing newline. */
export function codexMcpBlock(entry: CodexMcpEntry, eol: string = "\n"): string {
    const { command, args } = entryParts(entry);
    return [
        CODEX_MANAGED_BEGIN,
        "[mcp_servers.jig]",
        `command = ${tomlString(command)}`,
        `args = ${tomlArray(args)}`,
        CODEX_MANAGED_END,
    ].join(eol);
}

export function codexMcpEntry(input: {
    readonly nodePath: string;
    readonly gatewayPath: string;
    readonly configDir?: string;
}): CodexMcpEntry {
    return { ...input };
}

function findManagedBlock(lines: readonly Line[]): { begin: number; end: number } | undefined {
    const begins: number[] = [];
    const ends: number[] = [];
    for (const [index, line] of lines.entries()) {
        const trimmed = line.text.trim();
        if (trimmed === CODEX_MANAGED_BEGIN) begins.push(index);
        if (trimmed === CODEX_MANAGED_END) ends.push(index);
    }
    if (begins.length === 0 && ends.length === 0) return undefined;
    const begin = begins[0];
    const end = ends[0];
    if (begins.length !== 1 || ends.length !== 1 || begin === undefined || end === undefined || end < begin) {
        throw new CodexSettingsError(
            "the Jig managed markers in config.toml are malformed: expected one `# BEGIN JIG MANAGED` and one `# END JIG MANAGED`",
        );
    }
    return { begin, end };
}

const JIG_TABLE = /^\s*\[\[?\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:jig|"jig"|'jig')(?:\s*\.|\s*\])/;
const MCP_TABLE = /^\s*\[\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\]\s*(?:#.*)?$/;
const DOTTED_JIG = /^\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:jig|"jig"|'jig')\s*=/;
const BARE_JIG = /^\s*(?:jig|"jig"|'jig')\s*=/;
const ANY_TABLE = /^\s*\[/;

function hasUnmanagedJigTable(lines: readonly Line[], block: { begin: number; end: number } | undefined): boolean {
    let insideMcpServers = false;
    for (const [index, line] of lines.entries()) {
        if (block !== undefined && index >= block.begin && index <= block.end) continue;
        if (JIG_TABLE.test(line.text)) return true;
        if (DOTTED_JIG.test(line.text)) return true;
        if (ANY_TABLE.test(line.text)) insideMcpServers = MCP_TABLE.test(line.text);
        else if (insideMcpServers && BARE_JIG.test(line.text)) return true;
    }
    return false;
}

/** Adds or replaces Jig's marked `[mcp_servers.jig]` block. Throws `CodexSettingsError` rather than overwrite a user's
 *  `[mcp_servers.jig]` or repair malformed markers. */
export function mergeCodexConfig(existingText: string | undefined, entry: CodexMcpEntry): CodexConfigMerge {
    const text = existingText ?? "";
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = splitLines(text);
    const block = findManagedBlock(lines);
    if (hasUnmanagedJigTable(lines, block)) {
        throw new CodexSettingsError(
            "config.toml already defines [mcp_servers.jig] outside Jig's managed block; remove or rename it, then run setup again",
        );
    }
    const body = codexMcpBlock(entry, eol);
    if (block !== undefined) {
        const first = lines[block.begin];
        const last = lines[block.end];
        if (first === undefined || last === undefined) throw new CodexSettingsError("config.toml has no managed block");
        const old = text.slice(first.start, last.end);
        const replacement = last.eol === "" ? body : `${body}${last.eol}`;
        if (old === replacement) return { changed: false, text, createdFile: false, block: body };
        return {
            changed: true,
            text: `${text.slice(0, first.start)}${replacement}${text.slice(last.end)}`,
            createdFile: false,
            block: body,
        };
    }
    let merged: string;
    if (text === "") merged = `${body}${eol}`;
    else if (text.endsWith("\n")) merged = `${text}${body}${eol}`;
    else merged = `${text}${eol}${body}${eol}`;
    return { changed: true, text: merged, createdFile: existingText === undefined, block: body };
}

/** Removes only Jig's marked block. Undefined when nothing is left, so setup can remove the file it made. */
export function unmergeCodexConfig(existingText: string): string | undefined {
    const lines = splitLines(existingText);
    const block = findManagedBlock(lines);
    if (block === undefined) return existingText;
    const first = lines[block.begin];
    const last = lines[block.end];
    if (first === undefined || last === undefined) return existingText;
    const without = `${existingText.slice(0, first.start)}${existingText.slice(last.end)}`;
    return without.trim() === "" ? undefined : without;
}

function closeBasic(raw: string, start: number): { end: number } | string {
    let index = start + 1;
    while (index < raw.length) {
        if (raw[index] === "\\") {
            index += 2;
            continue;
        }
        if (raw[index] === '"') return { end: index + 1 };
        index++;
    }
    return "unterminated string";
}

function closeLiteral(raw: string, start: number): { end: number } | string {
    const end = raw.indexOf("'", start + 1);
    return end < 0 ? "unterminated literal string" : { end: end + 1 };
}

function tripleClose(raw: string, start: number, delim: string, escapes: boolean): number {
    let index = start;
    while (index < raw.length) {
        if (escapes && raw[index] === "\\") {
            index += 2;
            continue;
        }
        if (raw.startsWith(delim, index)) return index + 3;
        index++;
    }
    return -1;
}

interface ScanState {
    multiline: "" | '"""' | "'''";
    depth: number;
    buffer: string;
    line: number;
}

function validateTomlStatement(statement: string): string | undefined {
    if (statement.startsWith("[")) {
        const array = statement.startsWith("[[");
        const width = array ? 2 : 1;
        if (!statement.endsWith(array ? "]]" : "]")) return "malformed table header";
        const inner = statement.slice(width, statement.length - width).trim();
        return inner === "" ? "empty table header" : undefined;
    }
    const equals = statement.indexOf("=");
    if (equals < 0) return "expected key = value or a [table] header";
    const key = statement.slice(0, equals).trim();
    const value = statement.slice(equals + 1).trim();
    if (key === "") return "missing key before =";
    if (value === "") return "missing value after =";
    if (!/^[A-Za-z0-9_\-."' \t]+$/.test(key)) return "invalid key";
    return undefined;
}

function finishStatement(state: ScanState): string | undefined {
    const statement = state.buffer.trim();
    state.buffer = "";
    return statement === "" ? undefined : validateTomlStatement(statement);
}

function scanTripleLine(raw: string, state: ScanState): { next: number } | string | undefined {
    const delim = state.multiline;
    const close = tripleClose(raw, 0, delim, delim === '"""');
    if (close < 0) {
        state.buffer += `${raw}\n`;
        return undefined;
    }
    state.buffer += raw.slice(0, close);
    state.multiline = "";
    return { next: close };
}

type Scanned = { next: number } | { opened: true };

function scanStringAt(raw: string, index: number, state: ScanState): Scanned | string {
    const basic = raw[index] === '"';
    const delim = basic ? '"""' : "'''";
    if (raw.startsWith(delim, index)) {
        const close = tripleClose(raw, index + 3, delim, basic);
        if (close < 0) {
            state.buffer += `${raw.slice(index)}\n`;
            state.multiline = delim;
            return { opened: true };
        }
        state.buffer += raw.slice(index, close);
        return { next: close };
    }
    const closed = basic ? closeBasic(raw, index) : closeLiteral(raw, index);
    if (typeof closed === "string") return closed;
    state.buffer += raw.slice(index, closed.end);
    return { next: closed.end };
}

function scanLine(raw: string, state: ScanState): string | undefined {
    let index = 0;
    if (state.multiline !== "") {
        const resumed = scanTripleLine(raw, state);
        if (resumed === undefined) return undefined;
        if (typeof resumed === "string") return resumed;
        index = resumed.next;
    }
    while (index < raw.length) {
        const char = raw[index] ?? "";
        if (char === "#") break;
        if (char === '"' || char === "'") {
            const scanned = scanStringAt(raw, index, state);
            if (typeof scanned === "string") return scanned;
            if ("opened" in scanned) return undefined;
            index = scanned.next;
            continue;
        }
        if (char === "[" || char === "{") state.depth++;
        else if (char === "]" || char === "}") {
            state.depth--;
            if (state.depth < 0) return `line ${state.line}: unexpected ${char}`;
        }
        state.buffer += char;
        index++;
    }
    if (state.depth === 0) return finishStatement(state);
    state.buffer += "\n";
    return undefined;
}

/** A small TOML syntax check: undefined when the text looks whole, else a short reason without quoting content. */
export function validateCodexToml(text: string): string | undefined {
    const state: ScanState = { multiline: "", depth: 0, buffer: "", line: 1 };
    for (const raw of text.split(/\r?\n/)) {
        const problem = scanLine(raw, state);
        if (problem !== undefined) return problem.startsWith("line ") ? problem : `line ${state.line}: ${problem}`;
        state.line++;
    }
    if (state.multiline !== "") return `line ${state.line}: unterminated multiline string`;
    if (state.depth !== 0) return `line ${state.line}: unclosed bracket or inline table`;
    return finishStatement(state);
}

/** Reads what the doctor needs without changing anything. */
export function inspectCodexConfig(text: string): CodexConfigInspection {
    const tomlProblem = validateCodexToml(text);
    if (tomlProblem !== undefined) return { managed: false, unmanaged: false, tomlProblem };
    const lines = splitLines(text);
    try {
        const block = findManagedBlock(lines);
        const unmanaged = hasUnmanagedJigTable(lines, block);
        if (block === undefined) return { managed: false, unmanaged };
        const first = lines[block.begin];
        const last = lines[block.end];
        const inside = first === undefined || last === undefined ? "" : text.slice(first.start, last.end);
        const managed = /\[\s*mcp_servers\s*\.\s*jig\s*\]/.test(inside);
        return { managed, unmanaged };
    } catch (error) {
        return {
            managed: false,
            unmanaged: false,
            markerProblem: error instanceof Error ? error.message : String(error),
        };
    }
}
