// OpenCode's calls in Jig's terms: the V4A patch reader, each built-in tool's operation, the workdir of a shell, the
// declarations, and what a permission question is about.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { extractPatchPaths } from "../src/plugin/patch.ts";
import {
    globFolder,
    opencodeDeclarations,
    permissionOperations,
    resolveWorkdir,
    translateCall,
} from "../src/plugin/translate.ts";

const CWD = "/home/someone/work";
const HOME = "/home/someone";

describe("extractPatchPaths", () => {
    const patch = (...lines: string[]): string => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

    test("gives every file a patch adds, deletes, updates or moves to, each once", () => {
        const text = patch(
            "*** Add File: a.md",
            "+one",
            "*** Delete File: b.md",
            "*** Update File: c.md",
            "*** Move to: d.md",
            "@@ section",
            "-old",
            "+new",
            "*** End of File",
            "*** Update File: a.md",
            "@@",
            "+again",
        );
        assert.deepEqual(extractPatchPaths(text), { ok: true, paths: ["a.md", "b.md", "c.md", "d.md"] });
    });

    test("reads trimmed lines, an environment line after the first, and CRLF", () => {
        const text = [
            "  *** Begin Patch  ",
            "*** Environment ID: env-1",
            "   *** Add File:   spaced name.md  ",
            "+x",
            "*** End Patch",
            "",
        ].join("\r\n");
        assert.deepEqual(extractPatchPaths(text), { ok: true, paths: ["spaced name.md"] });
    });

    test("refuses whatever it does not understand", () => {
        for (const [text, why] of [
            [undefined, /not text/],
            [42, /not text/],
            ["", /does not start/],
            ["*** Add File: a\n+x\n*** End Patch", /does not start/],
            [patch("*** Add File: a").replace("*** End Patch", ""), /does not end/],
            [patch(), /names no file/],
            [patch("*** Add File:   "), /names no file/],
            [patch("*** Rename File: a"), /header Jig does not know/],
            [patch("*** Add File: a", "*** Environment ID: late"), /header Jig does not know/],
            [patch("*** Add File: a", "***"), /header Jig does not know/],
            [`${patch("*** Add File: a")}\n*** Add File: b`, /more after/],
        ] as const) {
            const found = extractPatchPaths(text);
            assert.equal(found.ok, false, String(text));
            if (!found.ok) assert.match(found.reason, why);
        }
    });
});

describe("translateCall", () => {
    const op = (tool: string, input: unknown) => {
        const translated = translateCall(tool, input, CWD, HOME);
        assert.ok(translated.ok, tool);
        return translated.ok ? translated.operations : [];
    };

    test("turns each built-in tool into what it does", () => {
        assert.deepEqual(op("read", { path: "a.md" }), [
            { kind: "file.read", rawTool: "read", path: "a.md", cwd: CWD },
        ]);
        assert.deepEqual(op("write", { path: "/x/a", content: "" }), [
            { kind: "file.write", rawTool: "write", path: "/x/a", cwd: CWD },
        ]);
        assert.deepEqual(op("edit", { path: "a", oldString: "x", newString: "y" })[0]?.kind, "file.write");
        assert.deepEqual(op("glob", { pattern: "../other/**/*.ts" }), [
            { kind: "file.search", rawTool: "glob", path: `${CWD}/../other`, cwd: CWD },
        ]);
        assert.deepEqual(op("grep", { pattern: "x" }), [{ kind: "file.search", rawTool: "grep", path: CWD, cwd: CWD }]);
        assert.deepEqual(op("shell", { command: "ls", workdir: "sub" }), [
            { kind: "shell.exec", rawTool: "shell", command: "ls", unsandboxed: false, cwd: `${CWD}/sub` },
        ]);
        assert.deepEqual(op("webfetch", { url: "https://example.com" }), [
            { kind: "tool.call", rawTool: "webfetch", input: { url: "https://example.com" }, cwd: CWD },
        ]);
        const patched = op("patch", {
            patchText: "*** Begin Patch\n*** Add File: a\n*** Delete File: b\n*** End Patch",
        });
        assert.deepEqual(
            patched.map((one) => [one.kind, one.kind === "file.write" ? one.path : ""]),
            [
                ["file.write", "a"],
                ["file.write", "b"],
            ],
        );
    });

    test("refuses a call whose input cannot be read", () => {
        for (const [tool, input] of [
            ["read", null],
            ["read", []],
            ["read", {}],
            ["write", { path: "" }],
            ["shell", { command: 1 }],
            ["patch", { patchText: "nope" }],
        ] as const) {
            assert.equal(translateCall(tool, input, CWD, HOME).ok, false, `${tool} ${JSON.stringify(input)}`);
        }
    });

    test("puts a shell's workdir where OpenCode does", () => {
        assert.equal(resolveWorkdir(undefined, CWD, HOME), CWD);
        assert.equal(resolveWorkdir("", CWD, HOME), CWD);
        assert.equal(resolveWorkdir("/srv", CWD, HOME), "/srv");
        assert.equal(resolveWorkdir("..", CWD, HOME), HOME);
        assert.equal(resolveWorkdir("~/x", CWD, HOME), `${HOME}/x`);
        assert.equal(globFolder(undefined, "~/.ssh/*", CWD), "~/.ssh");
        assert.equal(globFolder("/a", "/etc/*.conf", CWD), "/etc");
    });
});

describe("opencodeDeclarations", () => {
    test("knows OpenCode's local tools, and leaves codemode, the web and MCP tools unknown", () => {
        const declared = opencodeDeclarations();
        assert.equal(declared.get("question")?.classify({}, CWD)?.effect, "read");
        assert.equal(declared.get("opencode_worktree_create")?.classify({}, CWD)?.effect, "write");
        for (const tool of ["execute", "webfetch", "websearch", "browser_navigate", "jig_pr", "shell"]) {
            assert.equal(declared.has(tool), false, tool);
        }
    });
});

describe("permissionOperations", () => {
    test("reads file actions as paths, shell as commands, and gives nothing for the rest", () => {
        assert.deepEqual(permissionOperations("read", ["a", 3, ""], CWD), [
            { kind: "file.read", rawTool: "read", path: "a", cwd: CWD },
        ]);
        assert.deepEqual(permissionOperations("external_directory", ["/etc/*"], CWD), [
            { kind: "file.search", rawTool: "external_directory", path: "/etc", cwd: CWD },
        ]);
        assert.deepEqual(permissionOperations("shell", ["git push"], CWD), [
            { kind: "shell.exec", rawTool: "shell", command: "git push", unsandboxed: false, cwd: CWD },
        ]);
        assert.deepEqual(permissionOperations("webfetch", ["https://example.com"], CWD), []);
        assert.deepEqual(permissionOperations(undefined, ["a"], CWD), []);
        assert.deepEqual(permissionOperations("read", "a", CWD), []);
    });
});
