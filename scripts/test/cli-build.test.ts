// The CLI's bundle: what jig.mjs loads before a command runs, and the package's dependencies as the check sees them.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Metafile } from "esbuild";
import { assertLightStart, startupClosure } from "../build-cli.mjs";
import { check } from "../check-runtime-deps.mjs";
import { put, temporary } from "./support.ts";

type Imports = { path: string; kind: string; external?: boolean }[];

/** A metafile of these outputs, each with its inputs and imports. */
const metafile = (outputs: Record<string, { inputs: string[]; imports: Imports }>): Metafile =>
    ({
        inputs: {},
        outputs: Object.fromEntries(
            Object.entries(outputs).map(([name, { inputs, imports }]) => [
                name,
                {
                    inputs: Object.fromEntries(inputs.map((input) => [input, { bytesInOutput: 1 }])),
                    imports,
                    exports: [],
                    bytes: 1,
                },
            ]),
        ),
    }) as unknown as Metafile;

const SPLIT = {
    "dist/jig.mjs": {
        inputs: ["packages/cli/src/main.ts"],
        imports: [
            { path: "dist/chunk-A.mjs", kind: "import-statement" },
            { path: "dist/chunk-UI.mjs", kind: "dynamic-import" },
            { path: "node:fs", kind: "import-statement", external: true },
        ],
    },
    "dist/chunk-A.mjs": { inputs: ["packages/cli/src/run.ts", "packages/policy/src/engine.ts"], imports: [] },
    "dist/chunk-UI.mjs": {
        inputs: ["packages/ui/src/server.ts", "node_modules/@modelcontextprotocol/core/dist/index.js"],
        imports: [{ path: "node:http", kind: "import-statement", external: true }],
    },
};

describe("what jig.mjs loads before a command runs", () => {
    test("is what it reaches through static imports, and stops at import()", () => {
        const closure = startupClosure(metafile(SPLIT), "dist/jig.mjs");
        assert.deepEqual(closure.outputs.sort(), ["dist/chunk-A.mjs", "dist/jig.mjs"]);
        assert.deepEqual(closure.inputs.sort(), [
            "packages/cli/src/main.ts",
            "packages/cli/src/run.ts",
            "packages/policy/src/engine.ts",
        ]);
        assert.deepEqual(closure.external, ["node:fs"]);
        assertLightStart(metafile(SPLIT), "dist/jig.mjs");
    });

    test("fails when the UI, MCP or a network module is imported statically", () => {
        const eager = structuredClone(SPLIT);
        eager["dist/jig.mjs"].imports[1] = { path: "dist/chunk-UI.mjs", kind: "import-statement" };
        assert.throws(
            () => assertLightStart(metafile(eager), "dist/jig.mjs"),
            (error: Error) => {
                assert.match(error.message, /packages\/ui\/src\/server\.ts/);
                assert.match(error.message, /@modelcontextprotocol/);
                assert.match(error.message, /node:http/);
                return true;
            },
        );
    });
});

describe("a workspace package published as a bundle", () => {
    const workspace = (manifest: Record<string, unknown>) => {
        const root = temporary();
        put(root, "package.json", JSON.stringify({ name: "root", version: "1.0.0" }));
        put(root, "packages/cli/package.json", JSON.stringify({ name: "@clawdbuilder/jig-cli", ...manifest }));
        put(root, "packages/cli/src/main.ts", 'import { x } from "@clawdbuilder/jig-ui";\nimport "left-pad";\n');
        return root;
    };

    test("imports its devDependencies, which it is built from", () => {
        const root = workspace({ devDependencies: { "@clawdbuilder/jig-ui": "1.0.0" } });
        assert.deepEqual(check(root).problems, [
            'packages/cli/src/main.ts:2: imports "left-pad", not in the devDependencies of packages/cli/package.json, which its bundle is built from',
        ]);
    });

    test("has no dependencies, since an install of it brings nothing", () => {
        const root = workspace({ dependencies: { "@clawdbuilder/jig-ui": "1.0.0", "left-pad": "1.0.0" } });
        const { problems } = check(root);
        for (const name of ["@clawdbuilder/jig-ui", "left-pad"]) {
            assert.ok(
                problems.includes(
                    `packages/cli/package.json: ${name} is a dependency, and @clawdbuilder/jig-cli ships as a bundle that installs nothing`,
                ),
                problems.join("\n"),
            );
        }
    });
});
