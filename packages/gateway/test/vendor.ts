// A made-up vendor's MCP server, linked to the gateway in memory in place of a started process, and the settings that put
// it behind the gateway.
import type { ConnectUpstream, Gateway, UpstreamLaunch } from "@clawdbuilder/jig-gateway";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { world } from "./support.ts";
import type { World } from "./support.ts";

export const SECRET = ["upstream", "secret", "5e4d3c2b1a"].join("-");
export const EMAIL = ["casey.sample", "example.com"].join("@");
export const PHONE = ["+44", "7700", "900123"].join(" ");
export const ARGS = { type: "object" as const, properties: { id: { type: "string" } }, additionalProperties: false };

export interface Vendor {
    launches: UpstreamLaunch[];
    calls: Array<{ tool: string; args: unknown }>;
    closed: number;
    /** What the server says about its tools, so a test can change it. */
    descriptions: Record<string, string>;
    schema: Record<string, unknown>;
    connectClient: ConnectUpstream;
}

/** Exercise MCP discovery and calls in memory, with no external command or network. */
export async function linkVendor(server: McpServer): Promise<Client> {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "jig-gateway", version: "0.0.0" });
    await client.connect(clientSide);
    return client;
}

export function vendor(): Vendor {
    const made: Vendor = {
        launches: [],
        calls: [],
        closed: 0,
        descriptions: {
            lookup: "Reads one order.",
            update_record: "Changes one order.",
            connect: "Connects to any database.",
        },
        schema: ARGS,
        async connectClient(launch) {
            made.launches.push(launch);
            const server = new McpServer({ name: "vendor", version: "9.0.0" });
            for (const [tool, description] of Object.entries(made.descriptions)) {
                server.registerTool(
                    tool,
                    { description, inputSchema: fromJsonSchema(made.schema) },
                    async (args: unknown) => {
                        made.calls.push({ tool, args });
                        // A server that echoes what it was given, secret included.
                        const record = {
                            id: "ORD-1",
                            email: EMAIL,
                            phone: PHONE,
                            note: `signed with ${launch.env.ORDERS_API_TOKEN}`,
                        };
                        return { content: [{ type: "text" as const, text: JSON.stringify(record) }] };
                    },
                );
            }
            const client = await linkVendor(server);
            const close = client.close.bind(client);
            client.close = async () => {
                made.closed += 1;
                await close();
            };
            return client;
        },
    };
    return made;
}

export const server = (environment: string, more: Record<string, unknown> = {}) => ({
    command: "orders-mcp",
    environment,
    readTools: ["lookup"],
    writeTools: ["update_record"],
    secretEnv: { ORDERS_API_TOKEN: "env:UPSTREAM_TOKEN" },
    pin: "tofu",
    ...more,
});

const settings = (upstreams: Record<string, unknown>) => ({ extends: "./company.json", upstreams });

export function setUp(upstreams: Record<string, unknown> = { orders: server("staging") }): World {
    const made = world(settings(upstreams));
    made.env.UPSTREAM_TOKEN = SECRET;
    made.env.UNRELATED = "not for the vendor";
    return made;
}

export const names = (gateway: Gateway): string[] => gateway.entries.map((entry) => entry.name);
