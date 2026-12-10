// The extension's bundle, built into a temporary folder: one file that names no Pi, no TypeBox and no MCP SDK, whose
// default export is the extension. `npm run check:pi` loads the packed bundle and runs a session.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { buildPiExtension } from "../../../scripts/build-pi-extension.mjs";
import { EXACT } from "../../../scripts/check-pinned-deps.mjs";
import { bundledPackages } from "../../../scripts/notices.mjs";
import { manifestProblems } from "../../../scripts/published.mjs";
import { temporary } from "./support.ts";

const PACKAGE = path.resolve(import.meta.dirname, "..");

describe("the bundle", () => {
    test("is one file with nothing from Pi, TypeBox or the MCP SDKs in it", async () => {
        const built = await buildPiExtension({ outDir: temporary() });
        assert.equal(path.basename(built.file), "jig-pi.mjs");
        const source = readFileSync(built.file, "utf8");
        for (const token of ["@earendil-works", "typebox", "@modelcontextprotocol/"]) {
            assert.ok(!source.includes(token), token);
        }
        assert.ok(!/from\s+["']@clawdbuilder\//.test(source), "the workspace packages are inside");
        const loaded = spawnSync(
            process.execPath,
            [
                "--input-type=module",
                "-e",
                `const m = await import(process.argv[1]); console.log(typeof m.default);`,
                built.file,
            ],
            { cwd: path.dirname(built.file), encoding: "utf8", env: { PATH: process.env.PATH, HOME: temporary() } },
        );
        assert.equal(loaded.stdout.trim(), "function", loaded.stderr);
        // Every package in the bundle is in its notices, with its license.
        const notices = readFileSync(built.notices.file, "utf8");
        const packages = bundledPackages([built.metafile]);
        assert.ok(packages.length > 0);
        for (const one of packages) assert.ok(notices.includes(`\n  ${one.name} ${one.version}  (`), one.name);
    });

    test("is what the package names, and the package ships no tests", () => {
        const manifest = JSON.parse(readFileSync(path.join(PACKAGE, "package.json"), "utf8"));
        assert.equal(manifest.name, "@clawdbuilder/jig-pi");
        // Pi lists a package as one by this keyword.
        assert.equal(manifest.keywords[0], "pi-package");
        assert.deepEqual(manifest.pi, { extensions: ["./dist/jig-pi.mjs"] });
        assert.deepEqual(manifest.files, ["dist/**", "README.md", "LICENSE"]);
        // The bundle holds every Jig package, so `pi install` installs nothing else; they are what it is built from.
        assert.equal(manifest.dependencies, undefined);
        assert.equal(manifest.devDependencies["@clawdbuilder/jig-review"], manifest.version);
        assert.equal(manifest.devDependencies["@clawdbuilder/jig-sandbox"], manifest.version);
        for (const version of Object.values(manifest.devDependencies)) assert.match(String(version), EXACT);
        assert.deepEqual(manifestProblems(manifest, "adapters/pi"), []);
    });

    test("src/index.ts reaches none of the extension", () => {
        const index = readFileSync(path.join(PACKAGE, "src/index.ts"), "utf8");
        assert.ok(!/extension/.test(index));
    });
});
