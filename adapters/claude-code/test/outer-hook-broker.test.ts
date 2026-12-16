// The host hook broker and the outer hook client end to end: live broker, spawned `jig-hook-outer` child, host-side
// records/usage, forged payload rejection, bounds/rate limits, and fail-closed behavior without the broker.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { startClaudeHookBroker } from "../src/outer.ts";
import type { RunningClaudeHookBroker } from "../src/outer.ts";

const HOOK_OUTER = path.resolve(import.meta.dirname, "../src/hook-outer-main.ts");
const NOW = new Date("2026-12-14T00:00:00.000Z");
const temps: string[] = [];
after(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
    const base = existsSync("/tmp") ? "/tmp" : tmpdir();
    const dir = realpathSync(mkdtempSync(path.join(base, prefix)));
    temps.push(dir);
    return dir;
}

function put(file: string, text: string): void {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
}

interface World {
    root: string;
    home: string;
    sessionRoot: string;
    configDir: string;
    stateDir: string;
    claudeDir: string;
    env: NodeJS.ProcessEnv;
}

function world(): World {
    const root = tempDir("jig-broker-");
    const home = path.join(root, "home");
    const sessionRoot = path.join(root, "work", "orders-api");
    const configDir = path.join(home, ".config", "jig");
    const stateDir = path.join(root, "state");
    const claudeDir = path.join(home, ".claude");
    for (const dir of [home, sessionRoot, configDir, stateDir, claudeDir, path.join(claudeDir, "projects")]) {
        mkdirSync(dir, { recursive: true });
    }
    put(path.join(configDir, "jig.json"), "{}\n");
    put(path.join(sessionRoot, "README.md"), "hello\n");
    return {
        root,
        home,
        sessionRoot,
        configDir,
        stateDir,
        claudeDir,
        env: {
            PATH: process.env.PATH,
            HOME: home,
            XDG_CONFIG_HOME: path.join(home, ".config"),
            JIG_STATE_DIR: stateDir,
            CLAUDE_CONFIG_DIR: claudeDir,
        },
    };
}

async function brokerFor(
    w: World,
    extra: { rateLimit?: { max?: number; burst?: number; windowMs?: number } } = {},
): Promise<RunningClaudeHookBroker> {
    return startClaudeHookBroker({
        sessionRoot: w.sessionRoot,
        env: w.env,
        home: w.home,
        stateDir: w.stateDir,
        configDir: w.configDir,
        claudeConfigDir: w.claudeDir,
        tempRoot: "/tmp",
        now: () => NOW,
        ...extra,
    });
}

function runOuter(
    socketPath: string,
    payload: unknown,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [HOOK_OUTER, "--socket", socketPath], {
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
        child.on("close", (status) => resolve({ status, stdout, stderr }));
        child.stdin.end(typeof payload === "string" ? payload : JSON.stringify(payload));
    });
}

function askRaw(socketPath: string, line: string): Promise<string> {
    return new Promise((resolve, reject) => {
        let buffer = "";
        let settled = false;
        const socket = net.connect(socketPath);
        const timer = setTimeout(() => {
            socket.destroy();
            reject(new Error("raw broker request timed out"));
        }, 10_000);
        const done = (text: string): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(text);
        };
        socket.setEncoding("utf8");
        socket.on("connect", () => {
            socket.write(line);
        });
        socket.on("data", (chunk: string) => {
            buffer += chunk;
            const newline = buffer.indexOf("\n");
            if (newline >= 0) done(buffer.slice(0, newline).replace(/\r$/, ""));
        });
        socket.on("error", (error) => {
            if (settled) return;
            const newline = buffer.indexOf("\n");
            if (newline >= 0) done(buffer.slice(0, newline).replace(/\r$/, ""));
            else reject(error);
        });
        socket.on("close", () => {
            if (!settled && buffer.includes("\n")) done(buffer.split("\n")[0] ?? "");
        });
    });
}

function recordLines(w: World): Record<string, unknown>[] {
    const dir = path.join(w.stateDir, "records");
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
        .filter((name) => name.endsWith(".jsonl"))
        .sort()
        .flatMap((name) =>
            readFileSync(path.join(dir, name), "utf8")
                .trim()
                .split("\n")
                .filter(Boolean)
                .map((line) => JSON.parse(line) as Record<string, unknown>),
        );
}

function preTool(w: World, tool: string, input: Record<string, unknown>, more: Record<string, unknown> = {}) {
    return {
        hook_event_name: "PreToolUse",
        session_id: "session-1",
        cwd: w.sessionRoot,
        tool_name: tool,
        tool_input: input,
        ...more,
    };
}

function decisionOf(stdout: string): string {
    if (stdout.trim() === "") return "allow";
    return String(JSON.parse(stdout).hookSpecificOutput?.permissionDecision);
}

describe("the outer hook broker", () => {
    test("denies a secret read, a gh pr merge and a workflow-held write while allowing a workspace read", async () => {
        const w = world();
        put(path.join(w.home, ".aws", "credentials"), "[default]\naws_secret_access_key=hidden\n");
        const broker = await brokerFor(w);
        try {
            const secret = await runOuter(
                broker.socketPath,
                preTool(w, "Read", { file_path: path.join(w.home, ".aws", "credentials") }),
            );
            assert.equal(secret.status, 0, secret.stderr);
            assert.equal(decisionOf(secret.stdout), "deny");

            const merge = await runOuter(broker.socketPath, preTool(w, "Bash", { command: "gh pr merge 42 --squash" }));
            assert.equal(merge.status, 0, merge.stderr);
            assert.equal(decisionOf(merge.stdout), "deny");

            put(
                path.join(w.stateDir, "workflow-holds.json"),
                JSON.stringify({
                    version: 1,
                    holds: [
                        {
                            ticket: "ACME-1",
                            workflow: "feature",
                            stage: "build",
                            until: "tests-pass-at-head",
                            calls: ["write", "edit", "git push"],
                            repos: [w.sessionRoot],
                        },
                    ],
                }),
            );
            const heldWrite = await runOuter(
                broker.socketPath,
                preTool(w, "Write", { file_path: path.join(w.sessionRoot, "src.ts"), content: "x" }),
            );
            assert.equal(decisionOf(heldWrite.stdout), "deny");
            assert.match(heldWrite.stdout, /held by workflow feature/);
            const heldRead = await runOuter(
                broker.socketPath,
                preTool(w, "Read", { file_path: path.join(w.sessionRoot, "README.md") }),
            );
            assert.equal(decisionOf(heldRead.stdout), "allow");
            assert.equal(heldRead.stdout, "");

            const records = recordLines(w);
            const denied = records.filter((record) => record.kind === "decision" && record.decision === "deny");
            assert.ok(denied.length >= 3);
            assert.ok(
                records.some(
                    (record) => record.kind === "decision" && record.decision === "allow" && record.tool === "Read",
                ),
            );
            assert.ok(records.every((record) => record.enforcedBy === "hook" && record.agent === "claude-code"));
            assert.ok(!JSON.stringify(records).includes("hidden"));
        } finally {
            await broker.close();
        }
    });

    test("outer mode denies writing Claude's skills path instead of asking", async () => {
        const w = world();
        const broker = await brokerFor(w);
        try {
            const skillPath = path.join(w.claudeDir, "skills", "foo", "SKILL.md");
            const result = await runOuter(
                broker.socketPath,
                preTool(w, "Write", { file_path: skillPath, content: "# skill\n" }),
            );
            assert.equal(result.status, 0, result.stderr);
            assert.equal(decisionOf(result.stdout), "deny");
            assert.match(result.stdout, /guarded/);
            assert.ok(!result.stdout.includes('"permissionDecision":"ask"'));
        } finally {
            await broker.close();
        }
    });

    test("redacts a secret in PostToolUse output", async () => {
        const w = world();
        const broker = await brokerFor(w);
        try {
            const token = ["gh", "p_", "b2".repeat(18)].join("");
            const result = await runOuter(broker.socketPath, {
                hook_event_name: "PostToolUse",
                session_id: "session-1",
                cwd: w.sessionRoot,
                tool_name: "Bash",
                tool_input: { command: "env" },
                tool_response: { stdout: `TOKEN=${token}`, stderr: "", interrupted: false, isImage: false },
            });
            assert.equal(result.status, 0, result.stderr);
            const parsed = JSON.parse(result.stdout) as {
                hookSpecificOutput: { updatedToolOutput: { stdout: string } };
            };
            assert.equal(parsed.hookSpecificOutput.updatedToolOutput.stdout, "TOKEN=[redacted]");
        } finally {
            await broker.close();
        }
    });

    test("syncs a valid profile transcript's usage on Stop but drops a transcript outside the profile", async () => {
        const w = world();
        const broker = await brokerFor(w);
        try {
            const transcript = path.join(w.claudeDir, "projects", "-work-orders-api", "sess-1.jsonl");
            put(
                transcript,
                `${JSON.stringify({
                    type: "assistant",
                    timestamp: "2026-12-11T06:32:45.443Z",
                    sessionId: "sess-1",
                    message: {
                        id: "msg_1",
                        model: "claude-sonnet-5-5",
                        usage: {
                            input_tokens: 1000,
                            output_tokens: 100,
                            cache_read_input_tokens: 5000,
                            cache_creation_input_tokens: 2000,
                        },
                    },
                })}\n`,
            );
            const stop = await runOuter(broker.socketPath, {
                hook_event_name: "Stop",
                session_id: "sess-1",
                cwd: w.sessionRoot,
                transcript_path: transcript,
            });
            assert.equal(stop.status, 0, stop.stderr);
            assert.equal(stop.stdout, "");
            assert.ok(existsSync(path.join(w.stateDir, "usage", "claude-code", "sess-1.json")));
            const turns = recordLines(w).filter((record) => record.kind === "turn");
            assert.equal(turns.length, 1);
            assert.deepEqual(
                [turns[0]?.agent, turns[0]?.model, turns[0]?.messageId, turns[0]?.costFrom],
                ["claude-code", "claude-sonnet-5-5", "msg_1", "prices"],
            );

            const outside = path.join(w.root, "outside-secret.jsonl");
            put(
                outside,
                `${JSON.stringify({
                    type: "assistant",
                    timestamp: "2026-12-11T06:32:45.443Z",
                    sessionId: "forged",
                    message: { id: "msg_2", model: "claude-sonnet-5-5", usage: { input_tokens: 50, output_tokens: 5 } },
                })}\n`,
            );
            const forged = await runOuter(broker.socketPath, {
                hook_event_name: "Stop",
                session_id: "forged",
                cwd: w.sessionRoot,
                transcript_path: outside,
            });
            assert.equal(forged.status, 0, forged.stderr);
            assert.equal(forged.stdout, "");
            assert.equal(existsSync(path.join(w.stateDir, "usage", "claude-code", "forged.json")), false);
            assert.ok(!recordLines(w).some((record) => record.kind === "turn" && record.session === "forged"));

            const link = path.join(w.claudeDir, "projects", "link.jsonl");
            symlinkSync(outside, link);
            const forgedLink = await runOuter(broker.socketPath, {
                hook_event_name: "Stop",
                session_id: "forged-link",
                cwd: w.sessionRoot,
                transcript_path: link,
            });
            assert.equal(forgedLink.stdout, "");
            assert.equal(existsSync(path.join(w.stateDir, "usage", "claude-code", "forged-link.json")), false);
        } finally {
            await broker.close();
        }
    });

    test("rejects unknown events, invalid JSON and oversized lines without side effects", async () => {
        const w = world();
        const broker = await brokerFor(w);
        try {
            const unknown = await runOuter(broker.socketPath, {
                hook_event_name: "ApprovalDecision",
                session_id: "session-1",
                cwd: w.sessionRoot,
            });
            assert.equal(unknown.status, 0, unknown.stderr);
            assert.equal(decisionOf(unknown.stdout), "deny");

            const invalid = await runOuter(broker.socketPath, "{ not json");
            assert.equal(invalid.status, 0, invalid.stderr);
            assert.equal(decisionOf(invalid.stdout), "deny");

            const oversized = `${JSON.stringify({ payload: "x".repeat(600 * 1024) })}\n`;
            const raw = await askRaw(broker.socketPath, oversized);
            assert.equal(decisionOf(JSON.parse(raw).stdout), "deny");
            assert.ok(broker.stats().rejected >= 3);
            assert.deepEqual(recordLines(w), []);
            assert.equal(existsSync(path.join(w.stateDir, "usage")), false);
        } finally {
            await broker.close();
        }
    });

    test("rate-limits a burst with a fail-closed deny and keeps serving", async () => {
        const w = world();
        const broker = await brokerFor(w, { rateLimit: { max: 2, burst: 2, windowMs: 60_000 } });
        try {
            const valid = `${JSON.stringify({ payload: JSON.stringify(preTool(w, "Read", { file_path: path.join(w.sessionRoot, "README.md") })) })}\n`;
            const first = JSON.parse(await askRaw(broker.socketPath, valid));
            const second = JSON.parse(await askRaw(broker.socketPath, valid));
            const third = JSON.parse(await askRaw(broker.socketPath, valid));
            assert.equal(first.stdout, undefined);
            assert.equal(second.stdout, undefined);
            assert.equal(decisionOf(third.stdout), "deny");
            const stats = broker.stats();
            assert.ok(stats.rateLimited >= 1);
            assert.ok(stats.rejected >= 1);
            assert.ok(stats.requests >= 3);
        } finally {
            await broker.close();
        }
    });

    test("cleans up its socket directory on close and fails closed when the broker is stopped", async () => {
        const w = world();
        const broker = await brokerFor(w);
        const socketPath = broker.socketPath;
        const socketDir = broker.socketDir;
        assert.ok(broker.socketPath.length < 104);
        await broker.close();
        assert.equal(existsSync(socketDir), false);
        await broker.close();

        const denied = await runOuter(
            socketPath,
            preTool(w, "Read", { file_path: path.join(w.sessionRoot, "README.md") }),
        );
        assert.equal(denied.status, 0, denied.stderr);
        assert.equal(
            denied.stdout.trim(),
            JSON.stringify({
                hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: "deny",
                    permissionDecisionReason: "Jig outer hook broker is unavailable, so this call is blocked.",
                },
            }),
        );
        const stop = await runOuter(socketPath, { hook_event_name: "Stop", session_id: "session-1" });
        assert.equal(stop.status, 0, stop.stderr);
        assert.equal(stop.stdout, "");
        const unparseable = await runOuter(socketPath, "not json");
        assert.equal(unparseable.status, 0, unparseable.stderr);
        assert.equal(decisionOf(unparseable.stdout), "deny");
    });
});
