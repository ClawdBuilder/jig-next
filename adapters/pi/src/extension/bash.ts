// Jig's `bash` for Pi: it takes the place of Pi's built-in shell, with the same name, parameters and result shape, and
// runs every command inside jig-sandbox. When the person switched the sandbox off (`sandbox.enabled: false`), it runs
// the command directly, with secrets taken out of its environment, and says so. When the sandbox should be on and is not,
// it refuses every command with the steps that fix it. It is never one of the runtime's tools: `tool_call` judges each
// command first, and `tool_result` cleans what comes back, as for Pi's own tools.
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectSecretReferences, isSecretEnvVar } from "@clawdbuilder/jig-policy";
import { defaultInnerShell, stripTerminalCodes } from "@clawdbuilder/jig-sandbox";
import { errorMessage, oneLine } from "@clawdbuilder/jig-runtime";
import type { PiContext, PiExtensionApi, PiToolResult } from "./pi-types.ts";
import type { Session } from "./session.ts";

export const BASH_TOOL = "bash";
/** Pi's own limits for what the model reads of a command's output: its end, at most this many lines or bytes. */
export const MAX_LINES = 2000;
export const MAX_BYTES = 50 * 1024;
const NOT_ACTIVE = "Jig is not active for this session yet.";
/** The longest a command may take, when the model asks for a timeout: two hours, as `sandbox.run` allows. */
const MAX_TIMEOUT_SECONDS = 2 * 60 * 60;

export const BASH_DESCRIPTION =
    "Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last " +
    `${MAX_LINES} lines or ${MAX_BYTES / 1024}KB (whichever is hit first). If truncated, full output is saved to a file ` +
    "that the read tool can open. Optionally provide a timeout in seconds. Jig runs it inside an OS sandbox: the working " +
    "folder and /tmp are writable, the rest of the machine is read-only, credentials are hidden, and the network is " +
    "closed unless jig.json opens it.";

export const BASH_PARAMETERS = {
    type: "object",
    properties: {
        command: { type: "string", description: "Bash command to execute" },
        timeout: { type: "number", description: "Timeout in seconds (optional, no default timeout)" },
    },
    required: ["command"],
    additionalProperties: false,
} as const;

/** What a `codemode` script reads of a call: the same fields as Pi's built-in bash. */
export const BASH_OUTPUT_SCHEMA = {
    type: "object",
    properties: {
        output: { type: "string", description: "The end of what the command printed, both streams together" },
        truncated: { type: "boolean", description: "True when output is only the end of what was printed" },
        full_output_path: { type: "string", description: "A file with all of the output, when it was truncated" },
        full_output_error: { type: "string", description: "Why the full output could not be saved" },
        exit_code: { type: ["number", "null"], description: "The exit code, or null when the command was stopped" },
        wall_time_seconds: { type: "number", description: "How long the command ran" },
    },
    required: ["output", "truncated", "exit_code", "wall_time_seconds"],
} as const;

export const BASH_SNIPPET = "Execute bash commands (ls, grep, find, etc.)";
export const BASH_GUIDELINES = [
    "Use bash for file operations like ls, rg, find; prefer the read, edit and write tools for reading and changing files.",
    "Commands run inside Jig's OS sandbox: write only inside the working folder or /tmp, and expect no network unless jig.json opens it.",
    "When a write fails with 'Read-only file system' or 'Device or resource busy', the sandbox locked that path on purpose: do not work around it, ask the person.",
];

/** How Pi's built-in bash says what it cut. */
export interface TailTruncation {
    content: string;
    truncated: boolean;
    truncatedBy: "lines" | "bytes" | null;
    totalLines: number;
    totalBytes: number;
    outputLines: number;
    outputBytes: number;
    lastLinePartial: boolean;
    firstLineExceedsLimit: boolean;
    maxLines: number;
    maxBytes: number;
}

/** The end of `text`: at most `maxLines` lines and `maxBytes` bytes, never half a line unless one line is too long. */
export function truncateTail(text: string, maxLines = MAX_LINES, maxBytes = MAX_BYTES): TailTruncation {
    const totalBytes = Buffer.byteLength(text, "utf8");
    const lines = text.split("\n");
    const totalLines = lines.length;
    const base = { totalLines, totalBytes, maxLines, maxBytes, lastLinePartial: false };
    if (totalLines <= maxLines && totalBytes <= maxBytes) {
        return {
            ...base,
            content: text,
            truncated: false,
            truncatedBy: null,
            outputLines: totalLines,
            outputBytes: totalBytes,
            firstLineExceedsLimit: false,
        };
    }
    const kept: string[] = [];
    let bytes = 0;
    let truncatedBy: "lines" | "bytes" = "lines";
    for (let index = lines.length - 1; index >= 0 && kept.length < maxLines; index--) {
        const line = lines[index] as string;
        const size = Buffer.byteLength(line, "utf8") + (kept.length > 0 ? 1 : 0);
        if (bytes + size > maxBytes) {
            truncatedBy = "bytes";
            if (kept.length === 0) {
                // One line longer than the limit: keep its end.
                const buf = Buffer.from(line, "utf8");
                let start = buf.length - maxBytes;
                while (start < buf.length && ((buf[start] as number) & 0xc0) === 0x80) start++;
                const end = buf.subarray(start).toString("utf8");
                return {
                    ...base,
                    content: end,
                    truncated: true,
                    truncatedBy,
                    outputLines: 1,
                    outputBytes: Buffer.byteLength(end, "utf8"),
                    lastLinePartial: true,
                    firstLineExceedsLimit: true,
                };
            }
            break;
        }
        kept.unshift(line);
        bytes += size;
    }
    const content = kept.join("\n");
    return {
        ...base,
        content,
        truncated: true,
        truncatedBy,
        outputLines: kept.length,
        outputBytes: Buffer.byteLength(content, "utf8"),
        firstLineExceedsLimit: false,
    };
}

/** What the model is told when the sandbox should run its commands and cannot. */
export function sandboxRefusal(why: string | undefined): string {
    return [
        `Jig refused this command: the OS sandbox is not active (${why ?? "it did not start"}).`,
        "Ask the person to fix it, and do not try to run the command another way. The fixes:",
        "- Linux: install bubblewrap (`sudo apt install bubblewrap`); on Ubuntu 24.04 and newer, add an AppArmor profile that lets /usr/bin/bwrap use unprivileged user namespaces;",
        "- macOS: /usr/bin/sandbox-exec must be there;",
        '- or, to run bash without an OS sandbox, set "sandbox": { "enabled": false } in jig.json, then /reload.',
    ].join("\n");
}

/** Pi's environment for a command the person chose to run without a sandbox: secrets out, nothing else changed. */
export function unsandboxedEnv(session: Session): Record<string, string> {
    const { config, redactor } = session.runtime;
    const references = new Set(collectSecretReferences([config.sections, config.sectionDefaults]).variables);
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(session.env)) {
        if (value === undefined) continue;
        if (isSecretEnvVar(name) || references.has(name)) {
            if (value.length >= 8) redactor.register(value);
            continue;
        }
        out[name] = value;
    }
    return out;
}

interface Ran {
    code: number | null;
    fullOutput: string;
    timedOut: boolean;
    wallTimeSeconds: number;
    hint?: string;
}

/** Runs a command directly with the person's shell (the sandbox is switched off). Cleans its output as it comes. */
function runUnsandboxed(
    session: Session,
    command: string,
    cwd: string,
    timeoutMs: number | undefined,
    signal: AbortSignal,
    onData: (chunk: string) => void,
): Promise<Ran> {
    const started = Date.now();
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new Error("command cancelled before start"));
            return;
        }
        const child = spawn(defaultInnerShell(), ["-c", command], {
            cwd,
            env: unsandboxedEnv(session),
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        let timedOut = false;
        const take = (raw: Buffer): void => {
            const clean = session.runtime.redactor.text(stripTerminalCodes(raw.toString("utf8")));
            output += clean;
            onData(clean);
        };
        child.stdout?.on("data", take);
        child.stderr?.on("data", take);
        const kill = (): void => {
            if (child.pid === undefined) return;
            try {
                process.kill(-child.pid, "SIGKILL");
            } catch {
                // Gone already.
            }
        };
        const timer =
            timeoutMs === undefined
                ? undefined
                : setTimeout(() => {
                      timedOut = true;
                      kill();
                  }, timeoutMs);
        signal.addEventListener("abort", kill, { once: true });
        child.once("error", (error) => {
            if (timer !== undefined) clearTimeout(timer);
            signal.removeEventListener("abort", kill);
            reject(error);
        });
        child.once("close", (code, sig) => {
            if (timer !== undefined) clearTimeout(timer);
            signal.removeEventListener("abort", kill);
            if (signal.aborted && !timedOut) {
                reject(new Error("command cancelled"));
                return;
            }
            resolve({
                code: timedOut || sig !== null ? null : code,
                fullOutput: output,
                timedOut,
                wallTimeSeconds: (Date.now() - started) / 1000,
            });
        });
    });
}

const SAFE_NAME = /[^A-Za-z0-9._-]/g;

/** Saves the whole (already redacted) output where Pi's `read` can open it and the sandbox cannot change it. */
export function spillOutput(stateDir: string, sessionId: string, callId: string, text: string): string {
    const folder = join(stateDir, "spills", sessionId.replace(SAFE_NAME, "_") || "session");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    const file = join(folder, `${callId.replace(SAFE_NAME, "_") || "call"}.log`);
    writeFileSync(file, text, { mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
}

function timeoutOf(raw: unknown): number | undefined | "invalid" {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0 || raw > MAX_TIMEOUT_SECONDS) return "invalid";
    return Math.ceil(raw * 1000);
}

const refused = (text: string): PiToolResult => ({ content: [{ type: "text", text }], details: {}, isError: true });

/** One command, run and shaped the way Pi's built-in bash answers. */
export async function runBash(
    session: Session,
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: ((partial: PiToolResult) => void) | undefined,
    ctx: PiContext | undefined,
): Promise<PiToolResult> {
    const command = params.command;
    if (typeof command !== "string" || command.trim() === "")
        return refused("bash: command must be a non-empty string");
    if (command.includes("\0")) return refused("bash: the command holds a NUL character");
    const timeoutMs = timeoutOf(params.timeout);
    if (timeoutMs === "invalid") {
        return refused(`bash: timeout must be a number of seconds from 1 to ${MAX_TIMEOUT_SECONDS}`);
    }
    const sandbox = session.sandbox;
    if (session.sandboxEnabled && sandbox?.active !== true) return refused(sandboxRefusal(sandbox?.note));
    const cwd = (ctx ?? session.ctx).cwd || session.ctx.cwd;
    const stop = AbortSignal.any([session.abort.signal, ...(signal === undefined ? [] : [signal])]);
    let shown = "";
    const onData = (chunk: string): void => {
        if (onUpdate === undefined) return;
        shown = truncateTail(shown + chunk).content;
        try {
            onUpdate({ content: [{ type: "text", text: shown }], details: {} });
        } catch {
            // Progress is a courtesy.
        }
    };
    let ran: Ran;
    try {
        ran =
            sandbox?.active === true
                ? await sandbox.exec(command, {
                      cwd,
                      signal: stop,
                      onData,
                      shell: defaultInnerShell(),
                      ...(timeoutMs === undefined ? {} : { timeoutMs }),
                  })
                : await runUnsandboxed(session, command, cwd, timeoutMs, stop, onData);
    } catch (error) {
        const why = session.runtime.redactor.text(errorMessage(error));
        return refused(stop.aborted ? "Command aborted" : `Jig could not run this command: ${oneLine(why)}`);
    }
    return shape(session, toolCallId, ran);
}

function shape(session: Session, toolCallId: string, ran: Ran): PiToolResult {
    const full = session.runtime.redactor.text(ran.fullOutput);
    const truncation = truncateTail(full);
    let fullOutputPath: string | undefined;
    let fullOutputError: string | undefined;
    if (truncation.truncated) {
        try {
            fullOutputPath = spillOutput(session.runtime.stateDir, session.runtime.sessionId, toolCallId, full);
        } catch (error) {
            fullOutputError = oneLine(session.runtime.redactor.text(errorMessage(error)));
        }
    }
    let text = truncation.content === "" ? "(no output)" : truncation.content;
    if (truncation.truncated) {
        const first = truncation.totalLines - truncation.outputLines + 1;
        const where = fullOutputPath === undefined ? `could not be saved: ${fullOutputError}` : fullOutputPath;
        text += `\n\n[Showing lines ${first}-${truncation.totalLines} of ${truncation.totalLines}. Full output: ${where}]`;
    }
    if (ran.hint !== undefined) text += `\n\n[jig] ${ran.hint}`;
    if (!session.sandboxEnabled) text += "\n\n[jig: bash not sandboxed]";
    const failed = ran.timedOut || ran.code !== 0;
    if (ran.timedOut) text += "\n\nCommand timed out";
    else if (ran.code === null) text += "\n\nCommand was stopped";
    else if (ran.code !== 0) text += `\n\nCommand exited with code ${ran.code}`;
    return {
        content: [{ type: "text", text }],
        details: {
            ...(truncation.truncated ? { truncation } : {}),
            ...(fullOutputPath === undefined ? {} : { fullOutputPath }),
        },
        structuredContent: {
            output: truncation.content,
            truncated: truncation.truncated,
            ...(fullOutputPath === undefined ? {} : { full_output_path: fullOutputPath }),
            ...(fullOutputError === undefined ? {} : { full_output_error: fullOutputError }),
            exit_code: ran.timedOut ? null : ran.code,
            wall_time_seconds: Math.round(ran.wallTimeSeconds * 1000) / 1000,
        },
        ...(failed ? { isError: true } : {}),
    };
}

/** Registers Jig's `bash` in place of Pi's. A call without a session is refused. */
export function registerJigBash(pi: PiExtensionApi, current: () => Session | undefined): void {
    pi.registerTool({
        name: BASH_TOOL,
        label: "bash",
        description: BASH_DESCRIPTION,
        promptSnippet: BASH_SNIPPET,
        promptGuidelines: [...BASH_GUIDELINES],
        parameters: BASH_PARAMETERS as unknown as Record<string, unknown>,
        outputSchema: BASH_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
            const session = current();
            if (session === undefined) return refused(NOT_ACTIVE);
            try {
                return await runBash(session, toolCallId, params ?? {}, signal, onUpdate, ctx);
            } catch (error) {
                return refused(`Jig could not run this command: ${oneLine(errorMessage(error))}`);
            }
        },
    });
}
