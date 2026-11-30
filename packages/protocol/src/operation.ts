// What an agent is about to do, in terms no agent owns: an adapter turns its own tool call into one of these.

/** One operation. `rawTool` is the agent's own name for the tool; `cwd` is the working folder of the call. */
export type Operation =
    | { kind: "file.read"; rawTool: string; path?: string; cwd?: string }
    | { kind: "file.write"; rawTool: string; path?: string; cwd?: string }
    | { kind: "file.search"; rawTool: string; path?: string; cwd?: string }
    | { kind: "shell.exec"; rawTool: string; command: string; unsandboxed?: boolean; cwd?: string }
    | { kind: "tool.call"; rawTool: string; input: Readonly<Record<string, unknown>>; cwd?: string };

export type OperationKind = Operation["kind"];
