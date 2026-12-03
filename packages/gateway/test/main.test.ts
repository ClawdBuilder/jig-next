// `main.ts` is both the `jig-gateway` command and where `runGatewayMain` comes from: it serves when Node is started with
// it, also through a link as npm makes for a command, and importing the package starts nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { runGatewayMain } from "@clawdbuilder/jig-gateway";

const MAIN = path.resolve(import.meta.dirname, "../src/main.ts");
const folder = mkdtempSync(path.join(tmpdir(), "jig-gateway-main-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const node = (args: string[]) =>
    spawnSync(process.execPath, args, { cwd: folder, env: { HOME: folder }, encoding: "utf8", timeout: 20_000 });

describe("the jig-gateway command", () => {
    test("runs when Node is started with it, directly or through a link", () => {
        const link = path.join(folder, "jig-gateway");
        symlinkSync(MAIN, link);
        for (const program of [MAIN, link]) {
            // A link without an extension is how npm installs a command; Node follows it to the TypeScript file.
            const result = node([program, "--help"]);
            assert.equal(result.status, 0, result.stderr);
            assert.equal(result.stderr.match(/usage: jig-gateway/g)?.length, 1, result.stderr);
            assert.match(result.stderr, /\[--no-look-approval\]/);
            assert.match(result.stderr, /\[--no-workbench-approval\]/);
            assert.equal(result.stdout, "");
        }
    });

    test("does nothing when the package is only imported", () => {
        const index = path.resolve(import.meta.dirname, "../src/index.ts");
        const result = node(["--input-type=module", "-e", `await import(${JSON.stringify(index)});`]);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout + result.stderr, "");
    });

    test("rejects for a command line it does not know, so the caller says why", async () => {
        await assert.rejects(runGatewayMain(["--nope"]), /--nope/);
    });
});
