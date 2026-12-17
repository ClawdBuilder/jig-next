// A detached worker that owns one ACP turn. The daemon starts it with the prompt on standard input and reads its JSON
// lines from the run stream. It spawns the scripted ACP v1 peer, keeps the bidirectional JSON-RPC connection, writes
// progress lines for the daemon, and turns the ACP outcome into one init line and one result line. When the daemon
// stops or dies, this process and its peer keep running; when the run is cancelled, it sends session/cancel first.
import { spawn } from "node:child_process";
import { mkdirSync, writeSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";

const PEER = path.join(import.meta.dirname, "acp-peer.mjs");
const CLIENT_CAPABILITIES = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
};
const USAGE = {
    inputTokens: 12,
    outputTokens: 8,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    turns: 1,
};

class PeerError extends Error {
    constructor(code, message, rpcCode) {
        super(message);
        this.name = "PeerError";
        this.code = code;
        this.rpcCode = rpcCode;
    }
}

function parseArgs(argv) {
    const out = { session: "", scenario: "turn", dir: "", go: "", resume: false };
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === "--resume") out.resume = true;
        else if (arg === "--session") out.session = argv[++index] ?? "";
        else if (arg === "--scenario") out.scenario = argv[++index] ?? "turn";
        else if (arg === "--dir") out.dir = argv[++index] ?? "";
        else if (arg === "--go") out.go = argv[++index] ?? "";
    }
    return out;
}

const args = parseArgs(process.argv.slice(2));
let sessionId = args.session;
let child;
let lines;
let nextId = 1;
const pending = new Map();
let peerClosed = false;
let lastText = "";
let initWritten = false;
let resultWritten = false;
let sessionReady = false;
let promptInFlight = false;
let promptSettled = false;
let cancelTimer;
let terminating = false;
let exiting = false;

function out(value) {
    writeSync(1, `${JSON.stringify(value)}\n`);
}

function emitInit(cwd) {
    if (initWritten) return;
    initWritten = true;
    out({
        type: "init",
        session: sessionId,
        cwd,
        governed: true,
        model: "acp-fixture",
        clientCapabilities: CLIENT_CAPABILITIES,
    });
}

function emitResult(value) {
    if (resultWritten) return;
    resultWritten = true;
    out({ type: "result", session: sessionId, ...value });
}

function sendToPeer(message) {
    if (peerClosed || child === undefined || child.stdin.destroyed) return;
    try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
        // The close handler will reject what is pending.
    }
}

function request(method, params) {
    if (peerClosed) return Promise.reject(new PeerError("peer-eof", "the ACP peer is closed"));
    const id = nextId++;
    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        sendToPeer({ jsonrpc: "2.0", id, method, params });
    });
}

function notify(method, params) {
    sendToPeer({ jsonrpc: "2.0", method, params });
}

function peerClosedNow() {
    if (peerClosed) return;
    peerClosed = true;
    const error = new PeerError("peer-eof", "the ACP peer closed its output");
    for (const waiting of pending.values()) waiting.reject(error);
    pending.clear();
}

function handleMessage(msg) {
    if (msg === null || typeof msg !== "object") return;
    if (typeof msg.method === "string") {
        if (msg.id !== undefined) {
            sendToPeer({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32601, message: `${msg.method} is not available: no delegation` },
            });
            return;
        }
        if (msg.method === "session/update") {
            const update = msg.params?.update ?? {};
            const content = update.content;
            const text = content?.type === "text" && typeof content.text === "string" ? content.text : undefined;
            if (text !== undefined) lastText = text;
            out({
                type: "progress",
                session: typeof msg.params?.sessionId === "string" ? msg.params.sessionId : sessionId,
                update: typeof update.sessionUpdate === "string" ? update.sessionUpdate : "update",
                ...(text === undefined ? {} : { text }),
            });
        }
        return;
    }
    if (msg.id === undefined) return;
    const waiting = pending.get(msg.id);
    if (waiting === undefined) return;
    pending.delete(msg.id);
    if (msg.error !== undefined && msg.error !== null) {
        waiting.reject(new PeerError("rpc-error", String(msg.error.message ?? "ACP error"), msg.error.code));
        return;
    }
    waiting.resolve(msg.result);
}

function startPeer() {
    child = spawn(
        process.execPath,
        [
            PEER,
            ...(sessionId === "" ? [] : ["--session", sessionId]),
            "--scenario",
            args.scenario,
            "--dir",
            args.dir,
            "--run",
            process.env.JIG_RUN_ID ?? "",
            ...(args.go === "" ? [] : ["--go", args.go]),
        ],
        { stdio: ["pipe", "pipe", "inherit"] },
    );
    lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
        let msg;
        try {
            msg = JSON.parse(line);
        } catch {
            return;
        }
        handleMessage(msg);
    });
    lines.on("close", peerClosedNow);
    child.on("exit", peerClosedNow);
    child.on("error", (error) => {
        process.stderr.write(`acp fixture peer: ${error.message}\n`);
        peerClosedNow();
    });
}

async function stopPeer() {
    if (lines !== undefined) {
        try {
            lines.close();
        } catch {
            // Already closed.
        }
    }
    if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    try {
        child.kill("SIGKILL");
    } catch {
        // Gone already.
    }
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1000))]);
}

async function finish(code) {
    if (exiting) return;
    exiting = true;
    if (cancelTimer !== undefined) clearTimeout(cancelTimer);
    await stopPeer();
    process.exit(code);
}

function loadFailure(error) {
    if (error instanceof PeerError && error.code === "peer-eof") return "peer-eof";
    if (error instanceof PeerError) {
        const text = error.message.toLowerCase();
        if (error.rpcCode === -32002 || text.includes("wrong checkout") || text.includes("checkout")) {
            return "wrong-checkout";
        }
        if (error.rpcCode === -32601 || text.includes("not supported") || text.includes("unsupported")) {
            return "resume-unsupported";
        }
    }
    return "resume-failed";
}

async function terminate() {
    if (terminating) return;
    terminating = true;
    if (!sessionReady || !promptInFlight || promptSettled) {
        await finish(0);
        return;
    }
    notify("session/cancel", { sessionId });
    cancelTimer = setTimeout(() => {
        if (promptSettled) return;
        emitResult({ ok: false, failure: "cancelled", summary: "ACP cancellation timed out" });
        void finish(0);
    }, 3000);
    cancelTimer.unref();
}

process.on("SIGTERM", () => void terminate());
process.on("SIGINT", () => void terminate());

async function readPrompt() {
    let prompt = "";
    for await (const chunk of process.stdin) prompt += chunk;
    process.stdin.destroy();
    return prompt;
}

async function main() {
    const prompt = await readPrompt();
    if (args.dir === "") throw new Error("the ACP fixture needs a directory");
    mkdirSync(args.dir, { recursive: true, mode: 0o700 });
    startPeer();

    const initialized = await request("initialize", {
        protocolVersion: 1,
        clientCapabilities: CLIENT_CAPABILITIES,
        clientInfo: { name: "jig-acp-fixture-worker", version: "1.0.0" },
    });
    if (initialized === null || typeof initialized !== "object" || initialized.protocolVersion !== 1) {
        const version =
            initialized !== null && typeof initialized === "object" ? initialized.protocolVersion : undefined;
        emitResult({
            ok: false,
            failure: "protocol-version",
            summary: `ACP initialize answered protocol version ${String(version)}`,
        });
        await finish(1);
        return;
    }

    if (args.resume) {
        if (initialized.agentCapabilities?.loadSession !== true) {
            emitResult({
                ok: false,
                failure: "resume-unsupported",
                summary: "the ACP peer does not support session/load",
            });
            await finish(1);
            return;
        }
        try {
            await request("session/load", {
                sessionId,
                cwd: process.cwd(),
                mcpServers: [],
            });
        } catch (error) {
            emitResult({
                ok: false,
                failure: loadFailure(error),
                summary: `ACP session/load failed: ${error instanceof Error ? error.message : String(error)}`,
            });
            await finish(1);
            return;
        }
    } else {
        const created = await request("session/new", { cwd: process.cwd(), mcpServers: [] });
        if (created === null || typeof created !== "object" || typeof created.sessionId !== "string") {
            throw new Error("session/new returned no sessionId");
        }
        sessionId = created.sessionId;
    }

    sessionReady = true;
    const reportedCwd = args.scenario === "wrong-checkout" ? `${process.cwd()}-wrong` : process.cwd();
    emitInit(reportedCwd);

    if (args.scenario === "wrong-checkout") {
        // Wait for the daemon's attestation to halt this worker.
        await new Promise(() => {});
        return;
    }

    promptInFlight = true;
    try {
        const response = await request("session/prompt", {
            sessionId,
            prompt: [{ type: "text", text: prompt }],
        });
        promptInFlight = false;
        promptSettled = true;
        if (cancelTimer !== undefined) clearTimeout(cancelTimer);
        const stopReason =
            response !== null && typeof response === "object" && typeof response.stopReason === "string"
                ? response.stopReason
                : "unknown";
        if (stopReason === "end_turn") {
            emitResult({ ok: true, summary: lastText === "" ? "ACP turn completed" : lastText, usage: USAGE });
            await finish(0);
        } else if (stopReason === "cancelled") {
            emitResult({ ok: false, failure: "cancelled", summary: "ACP turn cancelled" });
            await finish(0);
        } else {
            emitResult({ ok: false, failure: "unexpected-stop-reason", summary: `ACP stopped with ${stopReason}` });
            await finish(1);
        }
    } catch (error) {
        promptInFlight = false;
        promptSettled = true;
        if (cancelTimer !== undefined) clearTimeout(cancelTimer);
        if (!resultWritten) {
            const failure = error instanceof PeerError && error.code === "peer-eof" ? "peer-eof" : "worker-error";
            emitResult({
                ok: false,
                failure,
                summary: `ACP peer failed: ${error instanceof Error ? error.message : String(error)}`,
            });
        }
        await finish(1);
    }
}

main().catch(async (error) => {
    if (!resultWritten) {
        const failure = error instanceof PeerError && error.code === "peer-eof" ? "peer-eof" : "worker-error";
        emitResult({
            ok: false,
            failure,
            summary: `ACP worker failed: ${error instanceof Error ? error.message : String(error)}`,
        });
    }
    await finish(1);
});
