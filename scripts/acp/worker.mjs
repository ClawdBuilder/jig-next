// Test-only detached owner. The daemon has files, the sandbox supervisor has pipes, and the browser owns neither.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";

const [program, port, root, previous] = process.argv.slice(2);
const prompt = await text(process.stdin);
const cwd = process.cwd();
const clientCapabilities = { fs: { readTextFile: false, writeTextFile: false }, terminal: false };
// The isolated OpenCode profile pins the bridge with codemode disabled.
const mcpServers = [];
// The daemon signals the entire run group. Keep the supervisor alive long enough to deliver session/cancel.
const child = spawn(process.execPath, [path.join(import.meta.dirname, "sandbox.mjs"), program, port, root], {
    detached: true,
    stdio: ["pipe", "pipe", "inherit"],
});
const closed = once(child, "close");
const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
let next = 0;
let session = previous;
let replay = "";
let active = false;
const out = (event) => writeSync(1, `${JSON.stringify({ session, ...event })}\n`);
const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
child.stdin.on("error", () => child.kill());
process.on("SIGTERM", () => {
    if (!active) {
        child.kill();
        return;
    }
    send({ method: "session/cancel", params: { sessionId: session } });
    // Give an unresponsive peer less time than the daemon's stop grace period.
    setTimeout(() => child.kill(), 3000).unref();
});

async function request(method, params) {
    const id = ++next;
    send({ id, method, params });
    for (;;) {
        const line = await lines.next();
        if (line.done) throw new Error(`peer closed during ${method}`);
        const msg = JSON.parse(line.value);
        if (msg.method === "session/update" && msg.params.sessionId === session) {
            const update = msg.params.update;
            if (method === "session/load" && update.sessionUpdate === "agent_message_chunk") {
                replay += update.content?.text ?? "";
            }
            if (active) out({ type: "progress", update: update.sessionUpdate, text: update.content?.text });
        } else if (msg.method && msg.id !== undefined) {
            send({ id: msg.id, error: { code: -32601, message: "no delegation" } });
        } else if (msg.id === id && !msg.method) {
            if (msg.error) throw new Error(`${method} failed: ${msg.error.message}`);
            return msg.result;
        }
    }
}

let result;
try {
    const init = await request("initialize", { protocolVersion: 1, clientCapabilities });
    assert.equal(init.protocolVersion, 1);
    if (previous) {
        assert.equal(init.agentCapabilities?.loadSession, true, "session/load unsupported");
        await request("session/load", { sessionId: previous, cwd, mcpServers });
    } else {
        session = (await request("session/new", { cwd, mcpServers })).sessionId;
        assert.match(session, /^[A-Za-z0-9._:-]{1,128}$/);
    }
    const marker = JSON.parse(readFileSync(path.join(root, "marker"), "utf8"));
    assert.equal(marker.backend, "bwrap");
    assert.equal(marker.sessionRoot, cwd);
    assert.equal(marker.agent, "opencode");
    out({ type: "init", cwd, governed: true, clientCapabilities, replayedAssistant: replay.includes("after restart") });
    // The bridge is connected asynchronously. Each new supervisor has to complete its own discovery.
    const discovery = path.join(root, "state", `discovery-${child.pid}`);
    const deadline = Date.now() + 15000;
    while (!existsSync(discovery)) {
        if (child.exitCode !== null || child.signalCode || Date.now() >= deadline) {
            throw new Error("OpenCode did not request the gateway tool list");
        }
        await sleep(150);
    }
    active = true;
    result = await request("session/prompt", { sessionId: session, prompt: [{ type: "text", text: prompt }] });
    active = false;
} finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 3000);
    const [code] = await closed;
    clearTimeout(timer);
    if (result) assert.equal(code, 0, "sandbox supervisor failed");
}
out({ type: "result", ok: result.stopReason === "end_turn", stopReason: result.stopReason });
