// What every bundle build shares: the version written in where a module reads its package.json, and the checks that a
// bundle stands alone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import type { Metafile } from "esbuild";
import {
    assertNoRuntimePackageJsonRead,
    assertSelfContained,
    confineToRepo,
    inlinePackageVersion,
    outputFiles,
    ROOT,
} from "../bundle.mjs";
import { put, REPOSITORY, temporary } from "./support.ts";

const bundleOf = async (entry: string, plugins: (typeof inlinePackageVersion)[]) => {
    const outfile = path.join(temporary(), "out.mjs");
    const { metafile } = await build({
        absWorkingDir: ROOT,
        entryPoints: [entry],
        outfile,
        bundle: true,
        platform: "node",
        format: "esm",
        metafile: true,
        logLevel: "silent",
        plugins,
    });
    return { outfile, metafile };
};

describe("a module that reads its version from its package.json", () => {
    test("gets the version written in, and the bundle reads no package.json at run time", async () => {
        const version = JSON.parse(readFileSync(path.join(REPOSITORY, "packages/ui/package.json"), "utf8")).version;
        const { outfile, metafile } = await bundleOf("packages/ui/src/version.ts", [
            inlinePackageVersion,
            confineToRepo,
        ]);
        assert.deepEqual(outputFiles(metafile), [outfile]);
        assertNoRuntimePackageJsonRead([outfile]);
        // Loaded from a folder with no package.json above it, it still knows its version.
        const loaded = (await import(pathToFileURL(outfile).href)) as { UI_VERSION: string };
        assert.equal(loaded.UI_VERSION, version);
    });

    test("left as it is, fails the check", async () => {
        const { outfile } = await bundleOf("packages/ui/src/version.ts", []);
        assert.throws(() => assertNoRuntimePackageJsonRead([outfile]), /still read a package\.json at run time/);
    });

    test("fails the check however the path is quoted", () => {
        const dir = temporary();
        const files = ['x("../package.json")', "x('./package.json')", "x(`../package.json`)"].map((code, index) =>
            put(dir, `${index}.mjs`, code),
        );
        for (const file of files) assert.throws(() => assertNoRuntimePackageJsonRead([file]), /package\.json/);
        assertNoRuntimePackageJsonRead([put(dir, "ok.mjs", 'const name = "package.json";')]);
    });
});

describe("a bundle that stands alone", () => {
    const withImports = (imports: { path: string; kind: string; external?: boolean }[]): Metafile =>
        ({
            inputs: {},
            outputs: { "dist/x.mjs": { imports, exports: [], inputs: {}, bytes: 1 } },
        }) as unknown as Metafile;

    test("may leave Node built-ins, and an optional peer it requires, for run time", () => {
        assertSelfContained(
            withImports([
                { path: "node:fs", kind: "import-statement", external: true },
                { path: "child_process", kind: "require-call", external: true },
                { path: "kerberos", kind: "require-call", external: true },
                { path: "dist/chunk.mjs", kind: "import-statement" },
            ]),
            { optional: ["kerberos"] },
        );
    });

    test("fails for any other package, and for an optional peer that is imported rather than required", () => {
        assert.throws(
            () =>
                assertSelfContained(
                    withImports([
                        { path: "left-pad", kind: "import-statement", external: true },
                        { path: "kerberos", kind: "import-statement", external: true },
                        { path: "@scope/thing/sub", kind: "require-call", external: true },
                    ]),
                    { label: "x.mjs", optional: ["kerberos"] },
                ),
            (error: Error) => {
                assert.match(error.message, /^x\.mjs needs packages it does not hold/);
                assert.match(error.message, /import-statement of "left-pad"/);
                assert.match(error.message, /import-statement of "kerberos"/);
                assert.match(error.message, /require-call of "@scope\/thing\/sub"/);
                return true;
            },
        );
    });
});
