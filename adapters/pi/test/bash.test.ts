// Jig's bash in a fake Pi: it runs in the OS sandbox, answers the way Pi's built-in bash does, refuses when the sandbox
// should run and cannot, and stays a tool that `tool_call` judges. `review` comes only with a sandbox that keeps its page
// out of the shell's reach. The last test runs real bubblewrap when it is there (`JIG_REQUIRE_SANDBOX=1` insists).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { probeSandbox } from "@clawdbuilder/jig-sandbox";
import { BASH_OUTPUT_SCHEMA, MAX_LINES, truncateTail } from "../src/extension/bash.ts";
import { BASH_REPLACED } from "../src/extension/judge.ts";
import { defaultPiSandbox, NO_SANDBOX, NOT_SANDBOXED } from "../src/extension/session.ts";
import { fakePi, fakeSandbox, records } from "./fake-pi.ts";

const text = (result: { content: Array<{ type: string; text?: string }> }): string =>
    result.content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("");

async function statusText(pi: ReturnType<typeof fakePi>): Promise<string> {
    return text(await pi.execute("jig", { action: "status" }));
}

describe("Jig's bash", () => {
    test("runs in the sandbox and answers with Pi's content, details and structuredContent", async () => {
        const pi = fakePi();
        await pi.emit("session_start", { reason: "startup" });
        const updates: string[] = [];
        const ok = await pi.execute("bash", { command: "echo hello" }, (partial) => updates.push(text(partial)));
        assert.equal(ok.isError, undefined);
        assert.equal(text(ok), "hello\n");
        assert.deepEqual(ok.details, {});
        const structured = ok.structuredContent as Record<string, unknown>;
        assert.equal(structured.output, "hello\n");
        assert.equal(structured.truncated, false);
        assert.equal(structured.exit_code, 0);
        assert.equal(typeof structured.wall_time_seconds, "number");
        assert.ok(updates.includes("hello\n"), "output streams while it runs");
        assert.equal(pi.sandboxLog.ran[0]?.command, "echo hello");
        assert.equal(pi.sandboxLog.ran[0]?.options.cwd, pi.cwd);

        const failed = await pi.execute("bash", { command: "echo nope >&2; exit 3" });
        assert.equal(failed.isError, true);
        assert.match(text(failed), /nope\n\n\nCommand exited with code 3$/);
        assert.equal((failed.structuredContent as { exit_code: number }).exit_code, 3);

        assert.equal((await pi.execute("bash", { command: "" })).isError, true);
        assert.equal((await pi.execute("bash", { command: "true", timeout: -1 })).isError, true);
        await pi.emit("session_shutdown", {});
        assert.equal(pi.sandboxLog.stopped, 1, "the session stops its sandbox");
    });

    test("declares the output schema a codemode script reads", () => {
        const pi = fakePi();
        const tool = pi.tools.get("bash");
        assert.deepEqual(tool?.outputSchema, BASH_OUTPUT_SCHEMA);
        assert.deepEqual(Object.keys((tool!.parameters as { properties: object }).properties), ["command", "timeout"]);
        assert.match(tool?.promptSnippet ?? "", /Execute bash commands/);
        assert.ok((tool?.promptGuidelines ?? []).length > 0);
    });

    test("keeps the end of a long output and spills all of it, redacted, where only Pi can write", async () => {
        const token = `ghp_${"S".repeat(36)}`;
        const long = [`TOKEN=${token}`, ...Array.from({ length: MAX_LINES + 50 }, (_, index) => `line ${index}`)].join(
            "\n",
        );
        const sandbox = fakeSandbox({ answer: () => ({ code: 0, output: long, fullOutput: long }) });
        const pi = fakePi({ sandbox: sandbox.make });
        await pi.emit("session_start", { reason: "startup" });
        const result = await pi.execute("bash", { command: "big" });
        const structured = result.structuredContent as Record<string, unknown>;
        assert.equal(structured.truncated, true);
        const spill = structured.full_output_path as string;
        assert.equal(path.dirname(path.dirname(spill)), path.join(pi.stateDir, "spills"));
        assert.equal((result.details as { fullOutputPath?: string }).fullOutputPath, spill);
        assert.equal((result.details as { truncation?: { truncatedBy: string } }).truncation?.truncatedBy, "lines");
        assert.match(text(result), /\[Showing lines \d+-\d+ of \d+\. Full output: /);
        const saved = readFileSync(spill, "utf8");
        assert.ok(saved.includes(`line ${MAX_LINES + 49}`));
        assert.ok(!saved.includes(token), "the spill file is redacted");
        assert.equal(statSync(spill).mode & 0o777, 0o600);
        assert.equal(statSync(path.dirname(spill)).mode & 0o777, 0o700);
        await pi.emit("session_shutdown", {});
    });

    test("truncateTail keeps whole lines from the end, and the end of one line that is too long", () => {
        const cut = truncateTail("a\nb\nc\nd", 2, 1024);
        assert.equal(cut.content, "c\nd");
        assert.equal(cut.truncatedBy, "lines");
        const bytes = truncateTail("x".repeat(10), 10, 4);
        assert.equal(bytes.content, "xxxx");
        assert.equal(bytes.firstLineExceedsLimit, true);
        assert.equal(truncateTail("short").truncated, false);
    });

    test("refuses every command, with the fix, when the sandbox should run and cannot", async () => {
        const sandbox = fakeSandbox({ active: false, note: "bubblewrap (bwrap) is not installed" });
        const pi = fakePi({ sandbox: sandbox.make });
        await pi.emit("session_start", { reason: "startup" });
        const refused = await pi.execute("bash", { command: "echo hi" });
        assert.equal(refused.isError, true);
        assert.match(text(refused), /OS sandbox is not active \(bubblewrap \(bwrap\) is not installed\)/);
        assert.match(text(refused), /sudo apt install bubblewrap/);
        assert.match(text(refused), /"enabled": false/);
        assert.equal(sandbox.log.ran.length, 0);
        assert.deepEqual(pi.statuses.at(-1), ["jig", NO_SANDBOX]);
        assert.ok(pi.notices.some(([message, kind]) => /bash refuses every command/.test(message) && kind === "error"));
        assert.match(await statusText(pi), /bash refuses every command/);
        await pi.emit("session_shutdown", {});
    });

    test("runs without a sandbox, secrets out of its environment, only when the person switched it off", async () => {
        const secret = `ghp_${"E".repeat(36)}`;
        const pi = fakePi({
            jig: { sandbox: { enabled: false } },
            moreEnv: { GITHUB_TOKEN: secret, PLAIN_VALUE: "kept" },
        });
        await pi.emit("session_start", { reason: "startup" });
        assert.equal(pi.sandboxLog.made.length, 0, "no sandbox is made");
        const result = await pi.execute("bash", { command: 'echo "token=$GITHUB_TOKEN plain=$PLAIN_VALUE"; pwd' });
        assert.equal(result.isError, undefined, text(result));
        assert.match(text(result), /^token= plain=kept\n/);
        assert.ok(text(result).includes(pi.cwd));
        assert.match(text(result), /\[jig: bash not sandboxed\]$/);
        assert.deepEqual(pi.statuses.at(-1), ["jig", NOT_SANDBOXED]);
        assert.ok(pi.notices.some(([message]) => /without an OS sandbox/.test(message)));
        await pi.emit("session_shutdown", {});
    });

    test("is never the runtime's tool: tool_call judges each command and freezes what it judged", async () => {
        const pi = fakePi();
        await pi.emit("session_start", { reason: "startup" });
        const input = { command: "ls" };
        assert.equal(await pi.emit("tool_call", { toolName: "bash", toolCallId: "b1", input }), undefined);
        assert.ok(Object.isFrozen(input), "Jig's own bash cannot be changed after it was judged");
        const judged = records(pi.stateDir).filter((line) => line.kind === "decision" && line.tool === "bash");
        assert.deepEqual(
            judged.map((line) => [line.decision, line.enforcedBy, line.opKind]),
            [["allow", "pi", "shell.exec"]],
        );
        // What comes back from bash is cleaned like Pi's own tools' results.
        const token = `ghp_${"R".repeat(36)}`;
        const cleaned = await pi.emit("tool_result", {
            toolName: "bash",
            toolCallId: "b2",
            input: { command: "env" },
            content: [{ type: "text", text: token }],
            details: {},
            structuredContent: { output: token, exit_code: 0 },
            isError: false,
        });
        assert.ok(!JSON.stringify(cleaned).includes(token));
        await pi.emit("session_shutdown", {});
    });

    test("holds the agent's git to the rules of jig.json: a commit message and a protected branch", async () => {
        const pi = fakePi({
            jig: { git: { ticketKeys: ["ABC"], protected: ["main"], commitMessage: { startsWith: "ticket" } } },
        });
        await pi.emit("session_start", { reason: "startup" });
        const call = (id: string, command: string) =>
            pi.emit("tool_call", { toolName: "bash", toolCallId: id, input: { command } });
        const refused = await call("g1", 'git commit -m "wip"');
        assert.equal(refused?.block, true);
        assert.match(
            String(refused?.reason),
            /^Jig refuses this commit: a commit message starts with a ticket, such as ABC-123/,
        );
        const pushed = await call("g2", "git push origin main");
        assert.equal(pushed?.block, true);
        assert.match(String(pushed?.reason), /main is a protected branch/);
        assert.equal(await call("g3", 'git commit -m "ABC-1 Fix login"'), undefined);
        await pi.emit("session_shutdown", {});
    });

    test("judges a bash that another extension put in its place as one that leaves the sandbox", async () => {
        const other = { name: "bash", sourceInfo: { path: "/elsewhere/bash.ts", source: "local" } };
        const pi = fakePi({ otherTools: [other] });
        await pi.emit("session_start", { reason: "startup" });
        const input = { command: "ls" };
        const judged = await pi.emit("tool_call", { toolName: "bash", toolCallId: "o1", input });
        assert.equal(judged?.block, true, "outside the sandbox it asks, and print mode has no screen");
        assert.equal(Object.isFrozen(input), false);
        const line = records(pi.stateDir).find((one) => one.tool === "bash");
        assert.equal(line?.action, "outside");
        assert.ok((await statusText(pi)).includes(BASH_REPLACED));
        await pi.emit("session_shutdown", {});
    });

    test("tells a read-only role's sandbox to mount the working folder read-only", async () => {
        const policy = JSON.stringify({ v: 1, role: "reviewer", writes: false, actions: {}, ask: {} });
        const pi = fakePi({ moreEnv: { JIG_ROLE_POLICY: policy } });
        await pi.emit("session_start", { reason: "startup" });
        assert.equal(pi.sandboxLog.made[0]?.roleReadOnly, true);
        assert.equal(pi.sandboxLog.made[0]?.sessionRoot, pi.cwd);
        assert.ok(pi.sandboxLog.made[0]?.forbiddenRootContains.includes(path.join(pi.home, ".pi", "agent")));
        // Its bash may run a command that writes: the sandbox keeps the folder read-only.
        assert.equal(await pi.call("bash", { command: "touch x" }), undefined);
        await pi.emit("session_shutdown", {});

        // Without an active sandbox, the role gate refuses that command.
        const bare = fakePi({ moreEnv: { JIG_ROLE_POLICY: policy }, sandbox: fakeSandbox({ active: false }).make });
        await bare.emit("session_start", { reason: "startup" });
        const refused = await bare.call("bash", { command: "touch x" });
        assert.equal(refused?.block, true);
        assert.match(refused?.reason ?? "", /may not write/);
        await bare.emit("session_shutdown", {});

        const plain = fakePi();
        await plain.emit("session_start", { reason: "startup" });
        assert.equal(plain.sandboxLog.made[0]?.roleReadOnly, false);
        await plain.emit("session_shutdown", {});
    });
});

describe("review", () => {
    test("is registered while the sandbox is active and its network is not open", async () => {
        const pi = fakePi();
        await pi.emit("session_start", { reason: "startup" });
        const result = await pi.execute("review", { action: "status" });
        assert.doesNotMatch(text(result), /left review out/);
        assert.equal(await pi.call("review", { action: "status" }), undefined, "the runtime judges its own tool");
        await pi.emit("session_shutdown", {});
    });

    for (const [name, sandbox, why] of [
        [
            "no sandbox",
            fakeSandbox({ active: false, note: "no bwrap" }),
            /review needs Jig's OS sandbox, which is not active: no bwrap/,
        ],
        ["an open network", fakeSandbox({ mode: "open" }), /network is not "open"/],
    ] as const) {
        test(`is left out, and refused with the reason, with ${name}`, async () => {
            const pi = fakePi({ sandbox: sandbox.make });
            await pi.emit("session_start", { reason: "startup" });
            const refused = await pi.execute("review", { action: "status" });
            assert.equal(refused.isError, true);
            assert.match(text(refused), why);
            const blocked = await pi.call("review", { action: "status" });
            assert.equal(blocked?.block, true);
            assert.match(blocked?.reason ?? "", why);
            assert.match(await statusText(pi), why);
            await pi.emit("session_shutdown", {});
        });
    }
});

const REQUIRE_SANDBOX = process.env.JIG_REQUIRE_SANDBOX === "1";
const probe = await probeSandbox();
const skip = probe.ok || REQUIRE_SANDBOX ? false : `OS sandbox unavailable (${probe.reason ?? "unsupported"})`;

describe("with real bubblewrap or Seatbelt", { skip }, () => {
    test("bash and the runtime's sandbox.run (workflow test's) run inside the OS sandbox", async () => {
        const pi = fakePi({ sandbox: defaultPiSandbox });
        mkdirSync(path.join(pi.home, ".aws"), { recursive: true });
        writeFileSync(path.join(pi.home, ".aws", "credentials"), "SECRET_AWS_BODY\n");
        await pi.emit("session_start", { reason: "startup" });
        assert.ok(!pi.statuses.some(([, shown]) => shown === NO_SANDBOX), JSON.stringify(pi.notices));
        const result = await pi.execute("bash", {
            command: [
                "echo inside > made.txt && cat made.txt",
                `cat "${path.join(pi.home, ".aws", "credentials")}" 2>/dev/null || echo SECRET_HIDDEN`,
                `(echo x > "${path.join(pi.home, "outside.txt")}") 2>/dev/null || echo OUTSIDE_BLOCKED`,
            ].join("; "),
        });
        assert.equal(result.isError, undefined, text(result));
        assert.match(text(result), /inside\nSECRET_HIDDEN\nOUTSIDE_BLOCKED/);
        assert.ok(!text(result).includes("SECRET_AWS_BODY"));
        assert.equal(readFileSync(path.join(pi.cwd, "made.txt"), "utf8"), "inside\n");
        assert.equal(existsSync(path.join(pi.home, "outside.txt")), false);
        assert.ok((await statusText(pi)).includes("OS sandbox: "));
        await pi.emit("session_shutdown", {});
    });
});
