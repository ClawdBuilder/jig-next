// A local scripted ACP v1 peer over newline-delimited JSON-RPC on stdio. It knows no real agent: it validates the
// client's initialize capabilities (no filesystem or terminal delegation), answers session/new or session/load, sends
// session/update progress, waits on the scenario's gate before the terminal result, and answers session/cancel. Every
// protocol event goes to the fixture's private peer.log and each accepted prompt to effects.log.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

function arg(name, fallback = "") {
    const index = process.argv.indexOf(name);
    return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

const sessionArg = arg("--session");
const scenario = arg("--scenario", "turn");
const dir = arg("--dir");
const go = arg("--go");
const runId = arg("--run");
const logFile = path.join(dir, "peer.log");
const effectsFile = path.join(dir, "effects.log");
const sessionFile = path.join(dir, "session.json");
mkdirSync(dir, { recursive: true, mode: 0o700 });

let session;
let activePrompt;
let waitTimer;
let exiting = false;

function log(event, extra = {}) {
    appendFileSync(logFile, `${JSON.stringify({ event, runId, pid: process.pid, ...extra })}\n`, { mode: 0o600 });
}

function send(message) {
    writeSync(1, `${JSON.stringify(message)}\n`);
}

function respond(id, result) {
    send({ jsonrpc: "2.0", id, result });
}

function respondError(id, code, message) {
    send({ jsonrpc: "2.0", id, error: { code, message } });
}

function notify(method, params) {
    send({ jsonrpc: "2.0", method, params });
}

function sendUpdate(sessionId, text) {
    notify("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    });
    log("progress", { sessionId, text });
}

function exitNow(code) {
    if (exiting) return;
    exiting = true;
    if (waitTimer !== undefined) clearInterval(waitTimer);
    process.exit(code);
}

function finishPrompt(sessionId, id, stopReason) {
    if (activePrompt === undefined || activePrompt.id !== id) return;
    activePrompt = undefined;
    if (waitTimer !== undefined) {
        clearInterval(waitTimer);
        waitTimer = undefined;
    }
    log("prompt-result", { sessionId, stopReason });
    respond(id, { stopReason });
}

function handleInitialize(id, params) {
    const capabilities = params.clientCapabilities ?? {};
    const delegation =
        capabilities?.terminal === true ||
        capabilities?.fs?.readTextFile === true ||
        capabilities?.fs?.writeTextFile === true;
    log("initialize", {
        protocolVersion: params.protocolVersion,
        clientCapabilities: capabilities,
        clientInfo: params.clientInfo,
        delegation,
        responseProtocolVersion: scenario === "wrong-protocol" ? 2 : 1,
        offersLoadSession: scenario !== "unsupported-load",
    });
    if (params.protocolVersion !== 1) {
        respondError(id, -32602, "protocolVersion must be 1");
        return;
    }
    if (delegation) {
        respondError(id, -32001, "the client must not delegate filesystem or terminal access");
        return;
    }
    respond(id, {
        protocolVersion: scenario === "wrong-protocol" ? 2 : 1,
        agentCapabilities: {
            loadSession: scenario !== "unsupported-load",
            promptCapabilities: { image: false, audio: false, embeddedContext: false },
        },
        authMethods: [],
        agentInfo: { name: "scripted-acp-peer", version: "1.0.0" },
    });
}

function handleNew(id, params) {
    const cwd = typeof params.cwd === "string" ? params.cwd : "";
    if (cwd === "") {
        respondError(id, -32602, "cwd is required");
        return;
    }
    const sessionId = randomUUID();
    session = { sessionId, cwd };
    writeFileSync(sessionFile, JSON.stringify(session), { mode: 0o600 });
    log("session-new", { sessionId, cwd, mcpServers: params.mcpServers });
    respond(id, { sessionId });
}

function handleLoad(id, params) {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const cwd = typeof params.cwd === "string" ? params.cwd : "";
    log("session-load", { sessionId, cwd, supported: scenario !== "unsupported-load" });
    if (scenario === "unsupported-load") {
        respondError(id, -32601, "session/load is not supported");
        return;
    }
    let saved;
    try {
        saved = JSON.parse(readFileSync(sessionFile, "utf8"));
    } catch {
        saved = undefined;
    }
    if (saved === undefined || saved === null || saved.sessionId !== sessionId) {
        respondError(id, -32002, "unknown session");
        return;
    }
    if (saved.cwd !== cwd) {
        log("wrong-checkout", { sessionId, expected: saved.cwd, got: cwd });
        respondError(id, -32002, "wrong checkout for session");
        return;
    }
    session = { sessionId, cwd };
    respond(id, {});
}

function handlePrompt(id, params) {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    if (session === undefined || session.sessionId !== sessionId) {
        respondError(id, -32002, "unknown session");
        return;
    }
    const parts = Array.isArray(params.prompt) ? params.prompt : [];
    const text = parts
        .map((part) =>
            part !== null && typeof part === "object" && part.type === "text" ? String(part.text ?? "") : "",
        )
        .join("");
    log("prompt", { sessionId, text, parts: parts.length });
    appendFileSync(effectsFile, `${JSON.stringify({ runId, sessionId, text })}\n`, { mode: 0o600 });
    activePrompt = { id, sessionId };
    sendUpdate(sessionId, "acp-progress-before");
    if (scenario === "peer-eof") {
        log("peer-eof");
        activePrompt = undefined;
        setTimeout(() => exitNow(1), 25);
        return;
    }
    if (scenario === "cancel") {
        return;
    }
    const complete = () => {
        if (activePrompt === undefined || activePrompt.id !== id) return;
        sendUpdate(sessionId, "acp-progress-after");
        sendUpdate(sessionId, "acp-final-private");
        finishPrompt(sessionId, id, "end_turn");
    };
    if (go === "" || existsSync(go)) {
        setTimeout(complete, 20);
    } else {
        waitTimer = setInterval(() => {
            if (existsSync(go)) complete();
        }, 20);
    }
}

function handleCancel(params) {
    const sessionId = typeof params?.sessionId === "string" ? params.sessionId : "";
    log("session-cancel", { sessionId });
    if (activePrompt !== undefined && activePrompt.sessionId === sessionId) {
        const id = activePrompt.id;
        finishPrompt(sessionId, id, "cancelled");
        setTimeout(() => exitNow(0), 30);
    } else {
        log("cancel-idle", { sessionId });
    }
}

function handleLine(line) {
    let message;
    try {
        message = JSON.parse(line);
    } catch {
        log("invalid-message");
        return;
    }
    if (message === null || typeof message !== "object") return;
    if (typeof message.method !== "string") return;
    const id = message.id;
    const params = message.params ?? {};
    if (id === undefined) {
        if (message.method === "session/cancel") handleCancel(params);
        else log("notification", { method: message.method });
        return;
    }
    if (message.method === "initialize") handleInitialize(id, params);
    else if (message.method === "session/new") handleNew(id, params);
    else if (message.method === "session/load") handleLoad(id, params);
    else if (message.method === "session/prompt") handlePrompt(id, params);
    else {
        log("unknown-request", { method: message.method });
        respondError(id, -32601, `unknown method ${message.method}`);
    }
}

function onSignal(signal) {
    log("signal", { signal });
    if (activePrompt === undefined) exitNow(0);
}

process.on("SIGTERM", () => onSignal("SIGTERM"));
process.on("SIGINT", () => onSignal("SIGINT"));

log("start", { scenario, session: sessionArg, go });
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", handleLine);
input.on("close", () => {
    log("stdin-close");
    exitNow(0);
});
