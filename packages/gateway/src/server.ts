// The gateway as an MCP server. A handler gives either a result or an `input_required` form; for a client of a 2025
// protocol revision the SDK itself sends the form as an elicitation request and calls the handler again with the answer.
import { printable } from "@clawdbuilder/jig-runtime";
import type { ExecuteResult } from "@clawdbuilder/jig-runtime";
import {
    CLIENT_CAPABILITIES_META_KEY,
    CLIENT_INFO_META_KEY,
    fromJsonSchema,
    McpServer,
} from "@modelcontextprotocol/server";
import type {
    CallToolResult,
    ClientCapabilities,
    Implementation,
    InputRequiredResult,
    JsonSchemaType,
    McpRequestContext,
    ServerContext,
} from "@modelcontextprotocol/server";
import { DEFAULT_APPROVAL_TTL_MS } from "./approval-state.ts";
import type { CallOrigin } from "./calls.ts";
import type { Gateway } from "./gateway.ts";

/** Whether the client can show a form. A bare `elicitation: {}` means forms; naming only `url` does not. */
function showsForms(capabilities: ClientCapabilities | undefined): boolean {
    const elicitation = capabilities?.elicitation;
    return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
}

/**
 * Where a call comes from. On the 2026-07-28 revision the client says who it is and what it can do on every request, in
 * the request's envelope, and the server's accessors stay empty over stdio. On the 2025 revisions it said so once, when
 * the connection started.
 */
function originOf(server: McpServer, modern: boolean, ctx: ServerContext): CallOrigin {
    const envelope = modern ? (ctx.mcpReq.envelope as Record<string, unknown> | undefined) : undefined;
    const capabilities = modern
        ? (envelope?.[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined)
        : server.server.getClientCapabilities();
    const client = modern
        ? (envelope?.[CLIENT_INFO_META_KEY] as Implementation | undefined)
        : server.server.getClientVersion();
    const state = ctx.mcpReq.requestState<unknown>();
    const token = ctx.mcpReq._meta?.progressToken;
    let sent = 0;
    const progress = (message: string): void => {
        if (token === undefined) return;
        const params = { progressToken: token, progress: ++sent, message };
        // A line that cannot be sent does not fail the call.
        void ctx.mcpReq.notify({ method: "notifications/progress", params }).catch(() => undefined);
    };
    return {
        canElicit: showsForms(capabilities),
        signal: ctx.mcpReq.signal,
        ...(typeof state === "string" ? { requestState: state } : {}),
        ...(ctx.mcpReq.inputResponses === undefined ? {} : { inputResponses: ctx.mcpReq.inputResponses }),
        ...(typeof client?.name === "string" ? { agent: printable(client.name) } : {}),
        ...(token === undefined ? {} : { progress }),
    };
}

/**
 * Tool results return text `content` only, never `structuredContent`: Jig tools do not declare an MCP `outputSchema`
 * and `result.data` is compact sidecar metadata (e.g. `{ action: "get" }`), whereas MCP clients such as Claude Code
 * hand `structuredContent` to the model in place of `content` when present.
 */
function toolResult(result: ExecuteResult): CallToolResult {
    return {
        content: [{ type: "text", text: result.text }],
        isError: result.isError,
    };
}

/** A factory for the SDK's serving entries, which say which era of the protocol a connection speaks. */
export function createMcpServerFactory(gateway: Gateway, version: string) {
    return (context?: McpRequestContext): McpServer => {
        const server = new McpServer(
            { name: "jig-gateway", version },
            {
                capabilities: { tools: {} },
                instructions: gateway.instructions,
                // A person reads the form: the 2025 shim waits as long as the question is held.
                inputRequired: { roundTimeoutMs: DEFAULT_APPROVAL_TTL_MS },
            },
        );
        for (const entry of gateway.entries) {
            server.registerTool(
                entry.name,
                {
                    title: entry.title,
                    description: entry.description,
                    inputSchema: fromJsonSchema(entry.inputSchema as JsonSchemaType),
                },
                async (args: unknown, ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> => {
                    const origin = originOf(server, context?.era === "modern", ctx);
                    const answer = await gateway.call(entry.name, args, origin);
                    return answer.kind === "input-required" ? answer.spec : toolResult(answer.result);
                },
            );
        }
        return server;
    };
}
