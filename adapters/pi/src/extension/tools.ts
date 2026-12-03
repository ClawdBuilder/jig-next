// Jig's own tools in Pi: `jig` and the built-in connectors' tools, registered when the extension loads, with the same
// plain JSON Schema the gateway lists. A call runs through the session's runtime, which judges, asks, runs, cleans and
// records it, so `tool_call` and `tool_result` leave these calls alone. `execute` never throws.
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { describeTool, STATUS_OUTCOMES } from "@clawdbuilder/jig-gateway";
import { createRedactor } from "@clawdbuilder/jig-policy";
import type { ConnectorModule, ErrorKind, JsonSchema } from "@clawdbuilder/jig-protocol";
import { errorMessage, isObject, oneLine, printable } from "@clawdbuilder/jig-runtime";
import type { ExecuteRequest, ExecuteResult } from "@clawdbuilder/jig-runtime";
import type { PiContext, PiExtensionApi, PiToolResult } from "./pi-types.ts";
import { EMPTY_STATUS, PI_AGENT, piJigTool } from "./session.ts";
import type { Session } from "./session.ts";
import { canAsk } from "./ui.ts";

export const NOT_ACTIVE = "Jig is not active for this session yet.";

/** One tool as Pi lists it. */
export interface ToolEntry {
    name: string;
    label: string;
    description: string;
    promptSnippet?: string | undefined;
    promptGuidelines?: string[] | undefined;
    parameters: JsonSchema;
    /** Whether `dir` in the arguments is the call's working folder. */
    usesFolder: boolean;
    sequential: boolean;
}

/** Jig's tools for Pi: the status tool first, then each connector's. A tool whose schema cannot be listed is left out. */
export function toolCatalog(connectors: readonly ConnectorModule[]): ToolEntry[] {
    const groups: Array<[string, ConnectorModule["tools"]]> = [
        ["jig", [piJigTool(EMPTY_STATUS)]],
        ...connectors.map((connector): [string, ConnectorModule["tools"]] => [connector.name, connector.tools]),
    ];
    const seen = new Set<string>();
    const entries: ToolEntry[] = [];
    for (const [connector, tools] of groups) {
        for (const tool of tools) {
            if (seen.has(tool.tool)) continue;
            try {
                const listed = describeTool(tool, connector);
                entries.push({
                    name: listed.name,
                    label: listed.title,
                    description: listed.description,
                    promptSnippet: tool.promptSnippet,
                    promptGuidelines: tool.promptGuidelines,
                    parameters: listed.inputSchema,
                    usesFolder: listed.usesFolder,
                    sequential: tool.sequential === true,
                });
                seen.add(tool.tool);
            } catch {
                // Its connector's `session_start` registration says what is wrong, in `jig status`.
            }
        }
    }
    return entries;
}

const refused = (text: string): PiToolResult => ({ content: [{ type: "text", text }], details: {}, isError: true });

function isFolder(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

interface Framed {
    input: Record<string, unknown>;
    cwd: string;
    refusal?: { errorKind: ErrorKind; reason: string };
}

/** The call as it will be judged: `dir`, for a tool that works on a folder, is its working folder, as in the gateway. */
function frame(entry: ToolEntry, params: unknown, cwd: string): Framed {
    let input = (params ?? {}) as Record<string, unknown>;
    if (!isObject(input) || !entry.usesFolder || !Object.hasOwn(input, "dir")) return { input, cwd };
    const { dir, ...rest } = input;
    input = rest;
    if (typeof dir !== "string" || /[\x00-\x1f]/.test(dir) || !isAbsolute(dir) || !isFolder(dir)) {
        const reason = "dir must be the absolute path of a folder that exists";
        return { input, cwd, refusal: { errorKind: "invalid", reason } };
    }
    return { input, cwd: resolve(dir) };
}

/** The outcome for `jig status`: no arguments and no output, as the gateway keeps it. */
function noteOutcome(session: Session, request: ExecuteRequest, result: ExecuteResult, now: () => Date): void {
    if (request.tool === "jig") return;
    const { runtime } = session;
    const shown = (text: string): string => printable(runtime.redactor.text(text));
    let action: string | undefined;
    let environment: string | undefined;
    try {
        const seen = runtime.tools.get(request.tool)?.classify(request.input, request.cwd);
        action = seen?.action;
        environment = seen?.environment;
    } catch {
        // A call the tool cannot classify is shown without them.
    }
    const why = result.outcome === "blocked" ? runtime.masker.text(result.text) : undefined;
    session.outcomes.push({
        time: now().toISOString(),
        tool: shown(request.tool),
        ...(action === undefined ? {} : { action: shown(String(action)) }),
        ...(environment === undefined ? {} : { environment: shown(String(environment)) }),
        decision: result.decision,
        outcome: result.outcome,
        ...(result.errorKind === undefined ? {} : { errorKind: result.errorKind }),
        ...(why === undefined ? {} : { note: oneLine(why) }),
    });
    if (session.outcomes.length > STATUS_OUTCOMES) session.outcomes.shift();
}

async function run(
    session: Session,
    entry: ToolEntry,
    toolCallId: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: ((partial: PiToolResult) => void) | undefined,
    ctx: PiContext | undefined,
    now: () => Date,
): Promise<PiToolResult> {
    session.checkConfig();
    const missing = session.unavailable.get(entry.name);
    if (missing !== undefined) return refused(`Jig left ${entry.name} out of this session: ${missing}.`);
    const where = ctx ?? session.ctx;
    const framed = frame(entry, params, where.cwd || session.ctx.cwd);
    const progress = (text: string): void => {
        try {
            onUpdate?.({ content: [{ type: "text", text }], details: {} });
        } catch {
            // Progress is a courtesy.
        }
    };
    const request: ExecuteRequest = {
        // Pi's own id, so the record and Pi's transcript name the same call.
        callId: typeof toolCallId === "string" && toolCallId !== "" ? toolCallId : randomUUID(),
        tool: entry.name,
        input: framed.input,
        cwd: framed.cwd,
        signal: AbortSignal.any([session.abort.signal, ...(signal === undefined ? [] : [signal])]),
        enforcedBy: "pi",
        agent: PI_AGENT,
        hasUI: canAsk(where),
        ...(onUpdate === undefined ? {} : { progress }),
        ...(framed.refusal === undefined ? {} : { refusal: framed.refusal }),
    };
    const result = await session.runtime.executeCall(request);
    try {
        noteOutcome(session, request, result, now);
    } catch {
        // The status loses a line; the call has its record.
    }
    return {
        content: [{ type: "text", text: result.text }],
        details: result.data ?? {},
        ...(result.isError ? { isError: true } : {}),
    };
}

/** Registers every tool now, before any session: a call that comes without a session is refused. */
export function registerJigTools(
    pi: PiExtensionApi,
    entries: readonly ToolEntry[],
    current: () => Session | undefined,
    now: () => Date,
): void {
    for (const entry of entries) {
        pi.registerTool({
            name: entry.name,
            label: entry.label,
            description: entry.description,
            ...(entry.promptSnippet === undefined ? {} : { promptSnippet: entry.promptSnippet }),
            ...(entry.promptGuidelines === undefined ? {} : { promptGuidelines: [...entry.promptGuidelines] }),
            parameters: entry.parameters,
            ...(entry.sequential ? { executionMode: "sequential" as const } : {}),
            async execute(toolCallId, params, signal, onUpdate, ctx) {
                const session = current();
                if (session === undefined) return refused(NOT_ACTIVE);
                try {
                    return await run(session, entry, toolCallId, params, signal, onUpdate, ctx, now);
                } catch (error) {
                    let why: string;
                    try {
                        why = session.runtime.redactor.text(errorMessage(error));
                    } catch {
                        why = createRedactor().text(errorMessage(error));
                    }
                    return refused(`Jig could not run this call: ${oneLine(why)}`);
                }
            },
        });
    }
}
