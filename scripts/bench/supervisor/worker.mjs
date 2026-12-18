// Benchmark copy of the detached ACP worker's turn and cancellation loop. The boundary is direct, Node or Rust.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { writeSync } from "node:fs";

const argv = process.argv.slice(2);
const option = (name, fallback = "") => {
    const index = argv.indexOf(name);
    return index >= 0 ? (argv[index + 1] ?? fallback) : fallback;
};
const mode = option("--mode", "direct");
const boundary = option("--boundary");
const peerProgram = option("--peer-program", process.execPath);
const peerScript = option("--peer-script");
const scenario = option("--scenario", "turn");
const gate = option("--gate");
const cancelTimeoutMs = Number(option("--cancel-timeout-ms", "3000"));

let child;
let boundaryClosed = false;
let boundaryError;
let sessionId = "";
let lastText = "";
let nextId = 0;
let promptActive = false;
let promptSettled = false;
let resultWritten = false;
let finishing = false;
let cancelTimer;
const pending = new Map();
let closedResolve;
const closed = new Promise((resolve) => {
    closedResolve = resolve;
});

const out = (event) => writeSync(1, `${JSON.stringify(event)}\n`);

function emitResult(value) {
    if (resultWritten) return;
    resultWritten = true;
    out({ type: "result", session: sessionId, ...value });
}

function markBoundaryClosed() {
    if (boundaryClosed) return;
    boundaryClosed = true;
    const error = new Error("boundary closed");
    for (const waiting of pending.values()) waiting.reject(error);
    pending.clear();
    closedResolve();
}

function send(message) {
    if (boundaryClosed || child === undefined || child.stdin.destroyed) return;
    try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
        // Close or error reject pending requests.
    }
}

function request(method, params) {
    if (boundaryClosed) return Promise.reject(boundaryError ?? new Error("boundary closed"));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ jsonrpc: "2.0", id, method, params });
    });
}

function notify(method, params) {
    send({ jsonrpc: "2.0", method, params });
}

function handleMessage(message) {
    if (message === null || typeof message !== "object") return;
    if (typeof message.method === "string") {
        if (message.id !== undefined) {
            send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "no delegation" } });
            return;
        }
        if (message.method === "session/update") {
            const update = message.params?.update ?? {};
            const value = update.content?.type === "text" ? update.content.text : undefined;
            if (typeof value === "string") lastText = value;
            out({
                type: "progress",
                session: message.params?.sessionId ?? sessionId,
                update: update.sessionUpdate ?? "update",
                ...(typeof value === "string" ? { text: value } : {}),
            });
        }
        return;
    }
    const waiting = typeof message.id === "number" ? pending.get(message.id) : undefined;
    if (waiting === undefined) return;
    pending.delete(message.id);
    if (message.error !== undefined) waiting.reject(new Error(String(message.error.message ?? "RPC error")));
    else waiting.resolve(message.result);
}

function startBoundary() {
    const peerArgs =
        peerProgram === process.execPath ? [peerScript, "--scenario", scenario, ...(gate ? ["--gate", gate] : [])] : [];
    let program;
    let args;
    if (mode === "direct") {
        program = peerProgram;
        args = peerArgs;
    } else if (mode === "node") {
        program = process.execPath;
        args = [boundary, peerProgram, ...peerArgs];
    } else if (mode === "rust") {
        program = boundary;
        args = [peerProgram, ...peerArgs];
    } else {
        throw new Error(`unknown mode ${mode}`);
    }
    try {
        child = spawn(program, args, { detached: true, stdio: ["pipe", "pipe", "inherit"] });
    } catch (error) {
        boundaryError = error;
        markBoundaryClosed();
        return;
    }
    child.stdin.on("error", () => {});
    child.on("error", (error) => {
        boundaryError ??= error;
        markBoundaryClosed();
    });
    child.once("close", markBoundaryClosed);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
        try {
            handleMessage(JSON.parse(line));
        } catch {
            // Ignore malformed scripted output.
        }
    });
    lines.on("close", markBoundaryClosed);
}

function waitClosed(ms) {
    return Promise.race([closed, new Promise((resolve) => setTimeout(resolve, ms))]);
}

function killGroup(signal) {
    if (child?.pid === undefined) return;
    try {
        process.kill(-child.pid, signal);
    } catch {
        // Already gone.
    }
}

async function finish(code) {
    if (finishing) return;
    finishing = true;
    if (cancelTimer !== undefined) clearTimeout(cancelTimer);
    if (child !== undefined) {
        if (!child.stdin.destroyed) {
            try {
                child.stdin.end();
            } catch {
                // Already closed.
            }
        }
        if (!boundaryClosed) {
            await waitClosed(500);
            if (!boundaryClosed) {
                killGroup("SIGTERM");
                await waitClosed(500);
            }
            if (!boundaryClosed) {
                killGroup("SIGKILL");
                await waitClosed(1000);
            }
        }
    }
    process.exit(code);
}

function terminate() {
    if (finishing) return;
    if (!promptActive || promptSettled) {
        void finish(0);
        return;
    }
    notify("session/cancel", { sessionId });
    cancelTimer = setTimeout(() => {
        if (promptSettled) return;
        promptSettled = true;
        emitResult({ ok: false, failure: "cancel-timeout", summary: "ACP cancellation timed out" });
        void finish(0);
    }, cancelTimeoutMs);
}

process.on("SIGTERM", () => void terminate());
process.on("SIGINT", () => void terminate());

async function main() {
    const prompt = await text(process.stdin);
    process.stdin.destroy();
    if (peerProgram === process.execPath && !peerScript) throw new Error("missing --peer-script");
    startBoundary();
    const init = await request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "jig-supervisor-benchmark-worker", version: "1.0.0" },
    });
    if (init === null || typeof init !== "object" || init.protocolVersion !== 1) {
        emitResult({ ok: false, failure: "protocol-version" });
        await finish(1);
        return;
    }
    const created = await request("session/new", { cwd: process.cwd(), mcpServers: [] });
    if (created === null || typeof created !== "object" || typeof created.sessionId !== "string") {
        throw new Error("session/new returned no sessionId");
    }
    sessionId = created.sessionId;
    out({ type: "init", session: sessionId, mode });
    promptActive = true;
    const response = await request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: prompt }],
    });
    promptActive = false;
    promptSettled = true;
    if (cancelTimer !== undefined) clearTimeout(cancelTimer);
    const stopReason = response !== null && typeof response === "object" ? response.stopReason : "unknown";
    if (stopReason === "end_turn") {
        emitResult({ ok: true, stopReason, summary: lastText });
        await finish(0);
    } else if (stopReason === "cancelled") {
        emitResult({ ok: false, failure: "cancelled", stopReason, summary: "ACP turn cancelled" });
        await finish(0);
    } else {
        emitResult({ ok: false, failure: "unexpected-stop-reason", stopReason });
        await finish(1);
    }
}

main().catch(async (error) => {
    promptActive = false;
    promptSettled = true;
    if (!resultWritten) {
        const failure = boundaryError !== undefined ? "spawn-failed" : "peer-eof";
        emitResult({ ok: false, failure, summary: error instanceof Error ? error.message : String(error) });
    }
    await finish(1);
});
