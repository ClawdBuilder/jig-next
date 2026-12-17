// A local MCP peer with an extra tool that the test never enables.
import { createInterface } from "node:readline";

for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const respond = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
    if (method === "initialize") {
        respond({
            protocolVersion: params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "orders", version: "1" },
        });
    } else if (method === "tools/list") {
        const type = process.argv[2] === "changed" ? "integer" : "string";
        respond({
            tools: [
                { name: "lookup", inputSchema: { type: "object", properties: { id: { type } } } },
                { name: "update_record", inputSchema: { type: "object" } },
                { name: "connect", inputSchema: { type: "object" } },
            ],
        });
    } else {
        throw new Error(`Unexpected request ${method}`);
    }
}
