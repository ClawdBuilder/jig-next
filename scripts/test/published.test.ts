// The three packages Jig publishes, and the rest of the workspace kept private.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { workspaceFolders } from "../check-versions.mjs";
import { manifestProblems, PUBLISHED, tarballProblems } from "../published.mjs";
import { put, REPOSITORY, temporary } from "./support.ts";

const manifestOf = (folder: string) => JSON.parse(readFileSync(path.join(REPOSITORY, folder, "package.json"), "utf8"));

describe("the published packages", () => {
    test("are Jig for Pi, Jig for Claude Code and the CLI, in the order they are published", () => {
        assert.deepEqual(
            PUBLISHED.map((one) => one.name),
            ["@clawdbuilder/jig-pi", "@clawdbuilder/jig-claude-code", "@clawdbuilder/jig-cli"],
        );
        for (const { name, folder } of PUBLISHED) {
            const manifest = manifestOf(folder);
            assert.equal(manifest.name, name);
            assert.deepEqual(manifestProblems(manifest, folder), [], folder);
        }
    });

    test("are the only workspace packages that are not private", () => {
        const published = new Set(PUBLISHED.map((one) => one.folder));
        for (const folder of workspaceFolders(REPOSITORY)) {
            assert.equal(manifestOf(folder).private === true, !published.has(folder), folder);
        }
    });

    test("a manifest that would install dependencies, ship sources or not say where it is from is refused", () => {
        const problems = manifestProblems(
            {
                name: "@clawdbuilder/jig-pi",
                license: "MIT",
                dependencies: { "@clawdbuilder/jig-policy": "1.0.0" },
                files: ["dist/**", "src/**", "README.md"],
                exports: { ".": "./src/index.ts" },
                publishConfig: { access: "public" },
            },
            "adapters/pi",
        );
        for (const expected of [
            /has dependencies \(@clawdbuilder\/jig-policy\)/,
            /files does not list LICENSE/,
            /files ships src\/\*\*/,
            /exports does not give "\.\/package\.json"/,
            /repository is not/,
            /homepage is wrong/,
            /bugs is not/,
            /keywords does not include "jig"/,
            /publishConfig is not/,
        ]) {
            assert.ok(
                problems.some((problem) => expected.test(problem)),
                `${expected} in:\n${problems.join("\n")}`,
            );
        }
    });

    test("a tarball without the root LICENSE and the notices, or with TypeScript, is refused", () => {
        const root = temporary();
        put(root, "LICENSE", "MIT License\n");
        const pkg = path.join(root, "package");
        put(pkg, "LICENSE", "another license\n");
        put(pkg, "package.json", JSON.stringify(manifestOf("adapters/pi")));
        const problems = tarballProblems(
            pkg,
            ["package.json", "LICENSE", "dist/jig-pi.mjs", "dist/x.d.ts", "src/index.ts"],
            "adapters/pi",
            root,
        );
        assert.deepEqual(problems, [
            "LICENSE is not the repository's",
            "dist/THIRD-PARTY-NOTICES.txt is not packed",
            "TypeScript is packed: dist/x.d.ts",
            "TypeScript is packed: src/index.ts",
            "not for users: src/index.ts",
        ]);
    });
});
