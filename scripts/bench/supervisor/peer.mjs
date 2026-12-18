// Disposable scripted ACP stdio peer: no real agent, model, filesystem, sandbox or network.
import { randomUUID } from "node:crypto";
import { existsSync, writeSync } from "node:fs";
import readline from "node:readline";

const argv = process.argv.slice(2);
const option = (name, fallback = "") => {
    const index = argv.indexOf(name);
    return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
};
const scenario = option("--scenario", "turn");
const gate = option("--gate");

let active;
let gateTimer;
if (scenario === "ignore-cancel") setInterval(() => {}, 1000);

const send = (message) => writeSync(1, `${JSON.stringify(message)}\n`);
const respond = (id, result) => send({ jsonrpc: "2.0", id, result });
const update = (sessionId, text) =>
    send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
    });

function finishPrompt(id, stopReason) {
    active = undefined;
    if (gateTimer !== undefined) clearInterval(gateTimer);
    gateTimer = undefined;
    respond(id, { stopReason });
}

function handlePrompt(id, params) {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    active = { id, sessionId };
    update(sessionId, "bench-progress");
    if (scenario === "peer-eof") {
        setTimeout(() => process.exit(1), 25);
        return;
    }
    if (scenario === "cancel" || scenario === "ignore-cancel") return;
    const complete = () => {
        if (active === undefined || active.id !== id) return;
        update(sessionId, "bench-final");
        finishPrompt(id, "end_turn");
    };
    if (gate === "" || existsSync(gate)) {
        setTimeout(complete, 10);
        return;
    }
    gateTimer = setInterval(() => {
        if (active !== undefined && existsSync(gate)) complete();
    }, 10);
}

function handleCancel() {
    if (active === undefined || scenario === "ignore-cancel") return;
    finishPrompt(active.id, "cancelled");
    setTimeout(() => process.exit(0), 20);
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
    let message;
    try {
        message = JSON.parse(line);
    } catch {
        return;
    }
    if (message === null || typeof message !== "object" || typeof message.method !== "string") return;
    const params = message.params ?? {};
    if (message.method === "session/cancel") {
        handleCancel();
        return;
    }
    if (message.id === undefined) return;
    if (message.method === "initialize") {
        respond(message.id, {
            protocolVersion: 1,
            agentCapabilities: { loadSession: false },
            authMethods: [],
            agentInfo: { name: "scripted-supervisor-benchmark-peer", version: "1.0.0" },
        });
    } else if (message.method === "session/new") {
        respond(message.id, { sessionId: randomUUID() });
    } else if (message.method === "session/prompt") {
        handlePrompt(message.id, params);
    } else {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not available" } });
    }
});
input.on("close", () => {
    if (scenario !== "ignore-cancel") process.exit(0);
});
