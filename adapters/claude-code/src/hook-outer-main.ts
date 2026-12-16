// The outer-session hook client: Claude Code runs this inside the sandbox for every hook event. It forwards one
// line-delimited JSON request over the host hook broker's Unix socket and prints the broker's answer. It holds no
// policy engine, no MCP and no runtime: only `node:net` and `node:fs`. If the broker is unavailable it fails closed for
// PreToolUse (and unreadable input), and stays silent for the events that cannot hold a call.
import { writeSync } from "node:fs";
import net from "node:net";

const DEFAULT_SOCKET = "/tmp/.jig-hook.sock";
const MAX_STDIN_BYTES = 512 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 9000;
const NON_GATING_EVENTS = new Set([
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
    "SubagentStop",
    "SessionStart",
    "SessionEnd",
]);
const DENY_JSON = JSON.stringify({
    hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Jig outer hook broker is unavailable, so this call is blocked.",
    },
});

interface HookReply {
    stdout?: string;
    exitCode?: number;
}

function socketPathOf(argv: readonly string[]): string | undefined {
    let chosen: string | undefined;
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg !== "--socket") return undefined;
        const value = argv[index + 1];
        if (value === undefined || value === "") return undefined;
        chosen = value;
        index++;
    }
    if (chosen !== undefined) return chosen;
    const fromEnv = process.env.JIG_HOOK_SOCKET;
    return fromEnv !== undefined && fromEnv !== "" ? fromEnv : DEFAULT_SOCKET;
}

async function readStdin(): Promise<{ text: string; oversized: boolean }> {
    const chunks: Buffer[] = [];
    let total = 0;
    let oversized = false;
    for await (const chunk of process.stdin) {
        const buffer = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
        if (total + buffer.length > MAX_STDIN_BYTES) {
            oversized = true;
            const room = MAX_STDIN_BYTES - total;
            if (room > 0) chunks.push(buffer.subarray(0, room));
            break;
        }
        chunks.push(buffer);
        total += buffer.length;
    }
    return { text: Buffer.concat(chunks).toString("utf8"), oversized };
}

function gatingFailure(stdinText: string): boolean {
    let value: unknown;
    try {
        value = JSON.parse(stdinText);
    } catch {
        return true;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) return true;
    const event = (value as Record<string, unknown>).hook_event_name;
    return !(typeof event === "string" && NON_GATING_EVENTS.has(event));
}

function parseReply(line: string): HookReply {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new TypeError("the hook broker reply is not an object");
    }
    const record = parsed as Record<string, unknown>;
    const reply: HookReply = {};
    if (record.stdout !== undefined) {
        if (typeof record.stdout !== "string") throw new TypeError("the hook broker reply stdout is not a string");
        reply.stdout = record.stdout;
    }
    if (record.exitCode !== undefined) {
        if (typeof record.exitCode !== "number" || !Number.isInteger(record.exitCode)) {
            throw new TypeError("the hook broker reply exitCode is not an integer");
        }
        reply.exitCode = record.exitCode;
    }
    return reply;
}

function askBroker(socketPath: string, payload: string): Promise<HookReply> {
    return new Promise((resolve, reject) => {
        let settled = false;
        let buffer = "";
        let timer: ReturnType<typeof setTimeout> | undefined;
        const socket = net.connect(socketPath);
        const finish = (error?: Error, reply?: HookReply): void => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) clearTimeout(timer);
            socket.destroy();
            if (error !== undefined) reject(error);
            else resolve(reply ?? {});
        };
        timer = setTimeout(() => finish(new Error("the hook broker timed out")), TIMEOUT_MS);
        timer.unref();
        socket.setEncoding("utf8");
        socket.on("connect", () => {
            socket.write(`${JSON.stringify({ payload })}\n`);
        });
        socket.on("data", (chunk: string) => {
            buffer += chunk;
            const newline = buffer.indexOf("\n");
            if (newline < 0) {
                if (Buffer.byteLength(buffer, "utf8") > MAX_RESPONSE_BYTES) finish(new Error("reply is too large"));
                return;
            }
            try {
                finish(undefined, parseReply(buffer.slice(0, newline).replace(/\r$/, "")));
            } catch (error) {
                finish(error instanceof Error ? error : new Error("bad hook broker reply"));
            }
        });
        socket.on("error", (error) => finish(error));
        socket.on("close", () => {
            if (!settled) finish(new Error("the hook broker disconnected"));
        });
    });
}

function emit(text: string): boolean {
    try {
        writeSync(1, text);
        return true;
    } catch {
        return false;
    }
}

async function main(): Promise<void> {
    const socketPath = socketPathOf(process.argv.slice(2));
    const { text, oversized } = await readStdin();
    let reply: HookReply | undefined;
    if (!oversized && socketPath !== undefined) {
        try {
            reply = await askBroker(socketPath, text);
        } catch {
            reply = undefined;
        }
    }
    if (reply === undefined) {
        if (gatingFailure(text)) process.exitCode = emit(`${DENY_JSON}\n`) ? 0 : 2;
        else process.exitCode = 0;
        return;
    }
    if (reply.stdout !== undefined && reply.stdout !== "") {
        const output = reply.stdout.endsWith("\n") ? reply.stdout : `${reply.stdout}\n`;
        if (!emit(output)) {
            process.exitCode = 2;
            return;
        }
    }
    process.exitCode = reply.exitCode ?? 0;
}

main().catch(() => {
    process.exitCode = emit(`${DENY_JSON}\n`) ? 0 : 2;
});
