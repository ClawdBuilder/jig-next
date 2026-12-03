// The part of Pi's extension API that Jig uses, written out as plain structural types so that nothing imports Pi. Each
// shape follows Pi 1.7.0 (`dist/core/extensions/types.d.ts`); only the fields Jig reads or writes are here. Pi passes more,
// and these types let it.

/** How Pi runs: `tui` is the interactive terminal; `rpc`, `json` and `print` have no person at a screen Jig may ask. */
export type PiMode = "tui" | "rpc" | "json" | "print";

export interface PiTextContent {
    type: "text";
    text: string;
}

export interface PiImageContent {
    type: "image";
    data: string;
    mimeType: string;
}

export type PiContent = PiTextContent | PiImageContent;

/** `AgentToolResult`: what a tool's `execute` gives back, and what `onUpdate` takes. */
export interface PiToolResult {
    content: PiContent[];
    details: unknown;
    structuredContent?: unknown;
    isError?: boolean;
}

/** `ExtensionUIDialogOptions`. */
export interface PiDialogOptions {
    signal?: AbortSignal;
    timeout?: number;
    blockedKind?: string;
}

/** `ExtensionUIContext`, the part Jig uses. */
export interface PiUi {
    select(title: string, options: string[], opts?: PiDialogOptions): Promise<string | undefined>;
    notify(message: string, type?: "info" | "warning" | "error"): void;
    setStatus(key: string, text: string | undefined): void;
}

/** `ReadonlySessionManager`, the part Jig uses. */
export interface PiSessionManager {
    getSessionId(): string;
}

/** `ExtensionContext`. */
export interface PiContext {
    ui: PiUi;
    mode: PiMode;
    hasUI: boolean;
    cwd: string;
    sessionManager: PiSessionManager;
    signal?: AbortSignal | undefined;
}

/** `SourceInfo`: where a tool came from. An extension's tools carry the extension's path; Pi's own say `builtin:<name>`. */
export interface PiSourceInfo {
    path: string;
    source: string;
    scope?: string;
    origin?: string;
    baseDir?: string;
}

/** `ToolAnnotations`: MCP-style hints from the tool's author, not verified. */
export interface PiToolAnnotations {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
}

/** `ToolInfo`, as `getAllTools()` lists it. */
export interface PiToolInfo {
    name: string;
    description?: string;
    annotations?: PiToolAnnotations;
    sourceInfo: PiSourceInfo;
}

/** `ToolDefinition` with a plain JSON Schema for its parameters. Only Jig's `bash` declares `outputSchema`, as Pi's
 *  built-in bash does, so that a `codemode` script gets its `structuredContent`. */
export interface PiToolDefinition {
    name: string;
    label: string;
    description: string;
    promptSnippet?: string;
    promptGuidelines?: string[];
    parameters: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
    executionMode?: "sequential" | "parallel";
    execute(
        toolCallId: string,
        params: Record<string, unknown>,
        signal: AbortSignal | undefined,
        onUpdate: ((partial: PiToolResult) => void) | undefined,
        ctx: PiContext | undefined,
    ): Promise<PiToolResult>;
}

export interface PiSessionStartEvent {
    type: "session_start";
    reason: "startup" | "reload" | "new" | "resume" | "fork";
}

export interface PiSessionShutdownEvent {
    type: "session_shutdown";
    reason: "quit" | "reload" | "new" | "resume" | "fork";
}

/** `ToolCallEvent`. `input` is the validated arguments the tool will run with: a handler may change them in place. */
export interface PiToolCallEvent {
    type: "tool_call";
    toolName: string;
    toolCallId: string;
    /** Set when another tool, such as a `codemode` script, made this call. */
    parentToolCallId?: string;
    input: Record<string, unknown>;
}

export interface PiToolCallEventResult {
    block?: boolean;
    reason?: string;
}

export interface PiToolResultEvent {
    type: "tool_result";
    toolName: string;
    toolCallId: string;
    parentToolCallId?: string;
    input: Record<string, unknown>;
    content: PiContent[];
    details: unknown;
    structuredContent?: unknown;
    isError: boolean;
}

/** Fields left out stay as they are. Replacing `content` without `structuredContent` drops the structured content. */
export interface PiToolResultEventResult {
    content?: PiContent[];
    details?: unknown;
    structuredContent?: unknown;
    isError?: boolean;
}

/** `TurnEndEvent`. `message` is an `AgentMessage`: an assistant message carries `model` and `usage`. */
export interface PiTurnEndEvent {
    type: "turn_end";
    turnIndex: number;
    message: unknown;
}

export type PiHandler<E, R = undefined> = (event: E, ctx: PiContext) => Promise<R | undefined> | R | undefined;

/** `ExtensionAPI`, the part Jig uses. */
export interface PiExtensionApi {
    on(event: "session_start", handler: PiHandler<PiSessionStartEvent>): unknown;
    on(event: "session_shutdown", handler: PiHandler<PiSessionShutdownEvent>): unknown;
    on(event: "tool_call", handler: PiHandler<PiToolCallEvent, PiToolCallEventResult>): unknown;
    on(event: "tool_result", handler: PiHandler<PiToolResultEvent, PiToolResultEventResult>): unknown;
    on(event: "turn_end", handler: PiHandler<PiTurnEndEvent>): unknown;
    registerTool(tool: PiToolDefinition): void;
    getAllTools(): PiToolInfo[];
}
