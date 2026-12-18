// Tests for the one-shot host MCP socket and the stdio <-> Unix-socket bridge.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { SESSION_DIR_PREFIX, startMcpSocket, sweepSessionDirs } from "../src/mcp-socket.ts";

const BRIDGE = path.resolve(import.meta.dirname, "../src/mcp-bridge-main.ts");
const temps: string[] = [];
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "jig-mcp-test-"));
    temps.push(dir);
    return dir;
}

interface BridgeRun {
    stdout: string;
    stderr: string;
    code: number | null;
}

function runBridge(args: string[], options: { input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<BridgeRun> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [BRIDGE, ...args], {
            env: { ...process.env, ...(options.env ?? {}) },
            stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ stdout, stderr, code }));
        if (options.input !== undefined) child.stdin.write(options.input);
        child.stdin.end();
    });
}

function onceLine(stream: NodeJS.ReadableStream, timeoutMs = 5000): Promise<string> {
    return new Promise((resolve, reject) => {
        let text = "";
        const timer = setTimeout(() => reject(new Error("timed out waiting for a line")), timeoutMs);
        const onData = (chunk: Buffer) => {
            text += chunk.toString("utf8");
            const end = text.indexOf("\n");
            if (end < 0) return;
            cleanup();
            resolve(text.slice(0, end + 1));
        };
        const cleanup = () => {
            clearTimeout(timer);
            stream.off("data", onData);
        };
        stream.on("data", onData);
    });
}

describe("one-shot MCP socket", () => {
    for (const ignoreTerm of [false, true]) {
        const scenario = ignoreTerm
            ? "forces a stalled gateway to exit"
            : "releases the timer after a quick gateway exit";
        test(`close ${scenario}`, async (t) => {
            const gateway = `
                ${ignoreTerm ? 'process.on("SIGTERM", () => {});' : ""}
                setTimeout(() => process.exit(1), 10000);
                console.log("ready");
            `;
            const mcp = await startMcpSocket({ program: process.execPath, args: ["-e", gateway] });
            const client = net.connect(mcp.socketPath);
            t.after(async () => {
                client.destroy();
                await mcp.close();
            });
            const ready = onceLine(client);
            const { child } = await mcp.accepted;
            assert.ok(child);
            assert.equal(await ready, "ready\n");
            const exit = once(child, "exit");
            // Count live timers instead of relying on a wall-clock threshold under load.
            const timers = () => process.getActiveResourcesInfo().filter((type) => type === "Timeout").length;
            const before = timers();
            await mcp.close();
            const [, signal] = await exit;
            assert.equal(signal, ignoreTerm ? "SIGKILL" : "SIGTERM");
            if (!ignoreTerm) assert.equal(timers(), before);
        });
    }

    test("pipes a bridge to a host gateway child, refuses a second connection, and cleans up", async () => {
        const gatewayScript = `
            process.stdin.setEncoding("utf8");
            let held = "";
            process.stdin.on("data", (chunk) => {
                held += chunk;
                let at;
                while ((at = held.indexOf("\\n")) >= 0) {
                    const line = held.slice(0, at + 1);
                    held = held.slice(at + 1);
                    process.stdout.write(line.replace("ping", "pong"));
                }
            });
        `;
        const mcp = await startMcpSocket({
            program: process.execPath,
            args: ["-e", gatewayScript],
            stderr: "ignore",
        });
        const dirStat = lstatSync(mcp.socketDir);
        assert.equal(dirStat.mode & 0o777, 0o700);
        const sockStat = lstatSync(mcp.socketPath);
        assert.equal(sockStat.mode & 0o777, 0o600);
        assert.ok(mcp.socketPath.length < 104);

        const bridge = spawn(process.execPath, [BRIDGE, "--socket", mcp.socketPath], {
            stdio: ["pipe", "pipe", "pipe"],
        });
        let bridgeStderr = "";
        bridge.stderr.on("data", (chunk: Buffer) => {
            bridgeStderr += chunk.toString("utf8");
        });
        const accepted = await mcp.accepted;
        const response = onceLine(bridge.stdout);
        bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
        assert.equal(await response, `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "pong" })}\n`, bridgeStderr);

        await new Promise<void>((resolve) => {
            const socket = net.connect(mcp.socketPath);
            socket.on("connect", () => {
                socket.destroy();
                resolve();
                assert.fail("second connection should not connect");
            });
            socket.on("error", (error) => {
                const code = (error as NodeJS.ErrnoException).code;
                assert.ok(code === "ECONNREFUSED" || code === "ENOENT", `unexpected second connect error: ${code}`);
                resolve();
            });
        });

        bridge.stdin.end();
        await new Promise<void>((resolve) => bridge.once("close", () => resolve()));
        assert.equal(bridgeStderr, "");
        accepted.socket.destroy();
        await mcp.close();
        assert.equal(existsSync(mcp.socketDir), false);
        await mcp.close();
    });

    test("JIG_MCP_SOCKET works and a refused bridge exits nonzero with nothing on stdout", async () => {
        const dir = tempDir();
        const missing = path.join(dir, "missing.sock");
        const refused = await runBridge([], { env: { JIG_MCP_SOCKET: missing } });
        assert.notEqual(refused.code, 0);
        assert.equal(refused.stdout, "");
        assert.match(refused.stderr, /jig-mcp-bridge:/);

        const mcp = await startMcpSocket({
            onConnection: (socket) => {
                socket.on("data", (chunk: Buffer) => socket.write(chunk));
            },
        });
        const bridge = spawn(process.execPath, [BRIDGE], {
            env: { ...process.env, JIG_MCP_SOCKET: mcp.socketPath },
            stdio: ["pipe", "pipe", "pipe"],
        });
        await mcp.accepted;
        const line = onceLine(bridge.stdout);
        bridge.stdin.write(`${JSON.stringify({ ok: true })}\n`);
        assert.equal(await line, `${JSON.stringify({ ok: true })}\n`);
        bridge.stdin.end();
        await new Promise<void>((resolve) => bridge.once("close", () => resolve()));
        await mcp.close();
    });

    test("mcp bridge rejects missing socket arguments and sweeps stale session dirs", async () => {
        const missing = await runBridge([]);
        assert.equal(missing.code, 2);
        assert.equal(missing.stdout, "");
        assert.match(missing.stderr, /missing socket path/);

        const root = tempDir();
        const stale = path.join(root, `${SESSION_DIR_PREFIX}stale`);
        const fresh = path.join(root, `${SESSION_DIR_PREFIX}fresh`);
        const other = path.join(root, "not-ours");
        for (const dir of [stale, fresh, other]) mkdirSync(dir, { mode: 0o700 });
        writeFileSync(path.join(stale, "x"), "x");
        const past = new Date(Date.now() - 10_000);
        utimesSync(stale, past, past);
        const removed = sweepSessionDirs(root, 1000);
        assert.deepEqual(removed, [stale]);
        assert.equal(existsSync(stale), false);
        assert.equal(existsSync(fresh), true);
        assert.equal(existsSync(other), true);
    });
});
