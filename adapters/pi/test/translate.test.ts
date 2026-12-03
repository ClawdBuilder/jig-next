// Pi's tool calls in Jig's terms: the paths Pi's file tools really open, and what each of Pi's tools is.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deepFreeze, describeOperation, globFolder, piPath, translatePiCall } from "../src/extension/translate.ts";

const HOME = "/home/dev";
const CWD = "/home/dev/work";

describe("piPath", () => {
    test("resolves a path the way Pi's file tools do", () => {
        const cases: Array<[string, string]> = [
            ["notes.md", "/home/dev/work/notes.md"],
            ["../other/x", "/home/dev/other/x"],
            ["/etc/hosts", "/etc/hosts"],
            ["~", HOME],
            ["~/.ssh/id_ed25519", "/home/dev/.ssh/id_ed25519"],
            ["@~/.ssh/id_ed25519", "/home/dev/.ssh/id_ed25519"],
            ["@src/a.ts", "/home/dev/work/src/a.ts"],
            ["file:///home/dev/.aws/credentials", "/home/dev/.aws/credentials"],
            ["/home/dev/work/a\u{A0}b", "/home/dev/work/a b"],
            ["/home/dev/work/./x/../y", "/home/dev/work/y"],
            ["~user/x", "/home/dev/work/~user/x"],
        ];
        for (const [raw, expected] of cases) assert.equal(piPath(raw, CWD, HOME), expected, raw);
    });
});

describe("translatePiCall", () => {
    const op = (tool: string, input: Record<string, unknown>) => translatePiCall(tool, input, CWD, HOME);

    test("reads and writes by path", () => {
        assert.deepEqual(op("read", { path: "@~/.aws/credentials" }), {
            kind: "file.read",
            rawTool: "read",
            path: "/home/dev/.aws/credentials",
            cwd: CWD,
        });
        for (const tool of ["write", "edit"]) {
            assert.deepEqual(op(tool, { path: "a.ts", content: "x" }), {
                kind: "file.write",
                rawTool: tool,
                path: "/home/dev/work/a.ts",
                cwd: CWD,
            });
        }
        assert.deepEqual(op("read", {}), { kind: "file.read", rawTool: "read", cwd: CWD });
    });

    test("searches in the folder given, else the working folder", () => {
        for (const tool of ["grep", "ls"]) {
            assert.deepEqual(op(tool, { pattern: "x" }), { kind: "file.search", rawTool: tool, path: CWD, cwd: CWD });
            assert.equal((op(tool, { path: "~/.ssh" }) as { path: string }).path, "/home/dev/.ssh");
        }
    });

    test("find searches where its pattern leads", () => {
        assert.equal((op("find", { pattern: "*.ts" }) as { path: string }).path, CWD);
        assert.equal((op("find", { pattern: "../secrets/*" }) as { path: string }).path, "/home/dev/work/../secrets");
        assert.equal((op("find", { pattern: "/etc/**/*.conf" }) as { path: string }).path, "/etc");
        assert.equal((op("find", { pattern: "*", path: "~/.gnupg" }) as { path: string }).path, "/home/dev/.gnupg");
        assert.equal(globFolder(undefined, "~/.ssh/*", CWD), "~/.ssh");
    });

    test("a shell command never asks to leave a sandbox; anything else is a tool call", () => {
        for (const tool of ["bash", "powershell"]) {
            assert.deepEqual(op(tool, { command: "ls -la", timeout: 5 }), {
                kind: "shell.exec",
                rawTool: tool,
                command: "ls -la",
                unsandboxed: false,
                cwd: CWD,
            });
        }
        assert.equal(op("bash", { command: ["rm", "-rf"] }).kind, "tool.call");
        assert.deepEqual(op("web_fetch", { url: "https://example.com" }), {
            kind: "tool.call",
            rawTool: "web_fetch",
            input: { url: "https://example.com" },
            cwd: CWD,
        });
    });
});

describe("helpers", () => {
    test("deepFreeze freezes everything inside, also through a cycle", () => {
        const input: any = { path: "a", nested: { list: [{ x: 1 }] } };
        input.self = input;
        deepFreeze(input);
        assert.ok(Object.isFrozen(input) && Object.isFrozen(input.nested.list[0]));
        assert.throws(() => {
            input.nested.list[0].x = 2;
        }, TypeError);
    });

    test("describeOperation is short and survives arguments JSON cannot hold", () => {
        assert.equal(describeOperation(translatePiCall("bash", { command: "ls" }, CWD, HOME)), "bash: ls");
        const cyclic: any = {};
        cyclic.self = cyclic;
        assert.match(describeOperation(translatePiCall("other", cyclic, CWD, HOME)), /cannot be shown/);
        assert.ok(describeOperation(translatePiCall("bash", { command: "x".repeat(5000) }, CWD, HOME)).length < 500);
    });
});
