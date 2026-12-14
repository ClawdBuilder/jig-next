// The parts of OpenCode's v2 plugin API that Jig uses, written out as plain types: nothing from OpenCode is imported, and
// nothing here exists at run time. Every value OpenCode hands over is read as if it could be anything: a field that is
// not what these say makes the plugin refuse, never pass.

/** What OpenCode's permission check decides. */
export type PermissionEffect = "allow" | "ask" | "deny";

/** A tool as `ctx.tool.list()` gives it. An MCP server's tools carry the server's name as their namespace. */
export interface OpenCodeToolInfo {
    readonly id?: unknown;
    readonly options?: { readonly namespace?: unknown } | null;
}

/** A call, as `execute.before` gets it. Throwing blocks the call. */
export interface ToolCallBefore {
    /** The tool's id, such as `read`, `shell` or `jig_pr`. */
    readonly tool: unknown;
    readonly input?: unknown;
    readonly sessionID?: unknown;
    readonly callID?: unknown;
}

/** One part of what a tool gives back. */
export interface ToolResultPart {
    type?: unknown;
    text?: unknown;
    [key: string]: unknown;
}

/** What a tool gave back. The plugin changes it in place. */
export interface ToolResult {
    content?: unknown;
    output?: unknown;
    metadata?: unknown;
    [key: string]: unknown;
}

/** A call, as `execute.after` gets it. Throwing replaces what the model reads with the error's message. */
export interface ToolCallAfter extends ToolCallBefore {
    readonly status?: unknown;
    result?: ToolResult | null;
    readonly error?: { readonly message?: unknown } | null;
}

/** One permission question, as `permission.hook("evaluate")` gets it, after OpenCode's own rules. */
export interface PermissionEvaluate {
    /** What is asked about, such as `read`, `edit` or `shell`. */
    readonly action?: unknown;
    /** The paths or commands it is about, after OpenCode repaired the input. */
    readonly resources?: unknown;
    effect: PermissionEffect;
    message?: string;
    readonly sessionID?: unknown;
}

/** A shell about to start, as `shell.hook("create.before")` gets it (OpenCode 2.0.27: `{command, cwd, timeout, shell,
 *  env}`). OpenCode spawns `shell` with `["-c", command]` for a POSIX shell, so changing `shell` changes the program
 *  that runs the command while `command`, which its permission rules judge, stays as it was. */
export interface ShellCreateBefore {
    command?: unknown;
    cwd?: unknown;
    timeout?: unknown;
    shell?: unknown;
    env?: Record<string, string | undefined> | null;
}

/** What `mcp.transform` hands over: OpenCode's MCP servers, after every settings file was read. */
export interface McpEditor {
    set(name: string, config: unknown): void;
}

export interface OpenCodeToolApi {
    hook(name: "execute.before", handler: (call: ToolCallBefore) => unknown): unknown;
    hook(name: "execute.after", handler: (call: ToolCallAfter) => unknown): unknown;
    list(): unknown;
}

/**
 * One event of OpenCode's v2 event stream, as `ctx.event.subscribe()` gives it: `type`, and the fields of the event in
 * `data`. A model step that ended is `session.step.ended`, with `data.assistantMessageID`, `data.cost` (dollars) and
 * `data.tokens` (`input`, `output`, `reasoning`, `cache: { read, write }`); the `session.step.started` before it names the
 * `model` (`{ id, providerID, variant }`). A title, a compaction or a generation outside a step is `session.usage.recorded`,
 * with `cost` and `tokens` and no model. The first events of OpenCode 1.x put these fields in `properties`, so both are read.
 */
export interface OpenCodeEvent {
    readonly type?: unknown;
    readonly data?: unknown;
    readonly properties?: unknown;
}

export interface OpenCodeEventApi {
    /** Every event of the server, until `signal` aborts. It ends when OpenCode shuts down. */
    subscribe(options?: { readonly signal?: AbortSignal }): AsyncIterable<OpenCodeEvent>;
}

export interface OpenCodePluginContext {
    /** Where the session works. */
    readonly location?: { readonly directory?: unknown } | null;
    /** The event stream. A version of OpenCode without it is only not counted. */
    readonly event?: OpenCodeEventApi;
    readonly tool: OpenCodeToolApi;
    readonly permission: { hook(name: "evaluate", handler: (event: PermissionEvaluate) => unknown): unknown };
    readonly shell: { hook(name: "create.before", handler: (shell: ShellCreateBefore) => unknown): unknown };
    readonly mcp: { transform(change: (editor: McpEditor) => unknown): unknown };
}

/** What `setup` may give back: OpenCode calls it when the plugin is unloaded. */
export type Cleanup = () => void | Promise<void>;

/** What a plugin file's default export is. `setup` may give back a `Cleanup`, or nothing. */
export interface OpenCodePlugin {
    readonly id: string;
    setup(ctx: OpenCodePluginContext): Cleanup | undefined | Promise<Cleanup | undefined>;
}
