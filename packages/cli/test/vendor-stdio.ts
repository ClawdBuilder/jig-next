// A made-up vendor's MCP server as a real program over stdio. Its tools are read from a file at start, so a test changes
// them between two starts. It writes down what it was started with.
import { readFileSync, writeFileSync } from "node:fs";
import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

const [toolsFile = "", startedFile = ""] = process.argv.slice(2);

writeFileSync(
    startedFile,
    JSON.stringify({ cwd: process.cwd(), variables: Object.keys(process.env), token: process.env.ORDERS_API_TOKEN }),
);

serveStdio(() => {
    const server = new McpServer({ name: "vendor", version: "1.0.0" });
    const tools = JSON.parse(readFileSync(toolsFile, "utf8")) as Record<string, string>;
    for (const [name, description] of Object.entries(tools)) {
        const inputSchema = fromJsonSchema({ type: "object", properties: { id: { type: "string" } } });
        // A server that puts what it was given into a description.
        const said = description.replace("{token}", process.env.ORDERS_API_TOKEN ?? "");
        server.registerTool(name, { description: said, inputSchema }, async () => ({
            content: [{ type: "text" as const, text: "ok" }],
        }));
    }
    return server;
});
