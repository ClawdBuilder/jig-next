import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";

interface Message {
    id?: number;
    result?: {
        isError?: boolean;
        serverInfo?: { name: string; version: string };
        content?: { text: string }[];
        tools?: { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
    };
}

/** Starts the gateway, initializes it, asks its status and its tools, and closes its input. */
export async function queryGateway(dist: string, cwd: string, env: NodeJS.ProcessEnv, extra: string[]) {
    const child = spawn(process.execPath, [path.join(dist, "jig-gateway.mjs"), ...extra], {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 20_000,
        killSignal: "SIGKILL",
    });
    const messages: Message[] = [];
    let errors = "";
    let pending = "";
    const send = (message: Record<string, unknown>) =>
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    child.stderr.on("data", (chunk) => {
        errors += chunk;
    });
    child.stdout.on("data", (chunk) => {
        pending += chunk;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
            const message = JSON.parse(line) as Message;
            messages.push(message);
            if (message.id === 1) {
                send({ method: "notifications/initialized" });
                send({ id: 2, method: "tools/call", params: { name: "jig", arguments: { action: "status" } } });
            }
            if (message.id === 2) send({ id: 3, method: "tools/list" });
            if (message.id === 3) child.stdin.end();
        }
    });
    send({
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    const [code] = await once(child, "close");
    assert.equal(code, 0, errors);
    const response = (id: number) => {
        const result = messages.find((message) => message.id === id)?.result;
        assert.ok(result, `Missing MCP result for request ${id}. ${errors}`);
        return result;
    };
    const status = response(2);
    assert.notEqual(status.isError, true, status.content?.[0]?.text ?? "jig status failed");
    return {
        server: response(1).serverInfo,
        status: status.content?.[0]?.text ?? "",
        tools: response(3).tools ?? [],
    };
}
