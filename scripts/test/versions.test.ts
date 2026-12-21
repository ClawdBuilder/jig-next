// The version checks of `npm run check` and the script that sets the version: exact pins, prereleases included, and one
// version everywhere Jig states its own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { EXACT, unpinned } from "../check-pinned-deps.mjs";
import { check, workspaceLinkProblems } from "../check-versions.mjs";
import { setVersion } from "../set-version.mjs";
import { put, REPOSITORY, temporary } from "./support.ts";

describe("an exact version", () => {
    test("is a release or a prerelease of one, never a range, a tag or a partial version", () => {
        for (const version of ["1.2.3", "0.2.0-beta.1", "4.0.0-rc.12", "1.0.0-alpha", "2.0.0-x-y.1"]) {
            assert.match(version, EXACT, version);
        }
        for (const version of [
            "^1.2.3",
            "~1.2.3",
            "1.2",
            "*",
            "latest",
            "1.2.3-",
            "1.2.3-beta..1",
            "1.2.3+build",
            ">=1.0.0",
        ]) {
            assert.doesNotMatch(version, EXACT, version);
        }
    });

    test("is what every dependency section takes, and peerDependencies may hold a range", () => {
        const problems = unpinned({
            dependencies: { a: "0.2.0-beta.1", b: "^1.0.0" },
            devDependencies: { c: "1.2.3", d: "latest" },
            optionalDependencies: { e: "1.0.0-rc.1" },
            peerDependencies: { f: "*" },
        });
        assert.deepEqual(problems, [
            'dependencies.b is "^1.0.0", not an exact version such as "1.2.3"',
            'devDependencies.d is "latest", not an exact version such as "1.2.3"',
        ]);
    });
});

/** A small workspace in Jig's shape, at version 1.0.0 everywhere. */
function workspace(): string {
    const root = temporary();
    put(root, "LICENSE", "MIT License\n");
    put(root, "package.json", `${JSON.stringify({ name: "w", version: "1.0.0" }, null, 4)}\n`);
    put(
        root,
        "packages/a/package.json",
        `${JSON.stringify({ name: "@clawdbuilder/jig-a", version: "1.0.0", dependencies: { "@clawdbuilder/jig-b": "1.0.0", other: "3.0.0" } }, null, 2)}\n`,
    );
    put(
        root,
        "packages/b/package.json",
        `${JSON.stringify({ name: "@clawdbuilder/jig-b", version: "1.0.0" }, null, 4)}\n`,
    );
    put(root, "packages/b/web/package.json", `${JSON.stringify({ name: "web", version: "7.0.0" })}\n`);
    put(root, "packages/b/src/version.ts", 'export const B_VERSION = "1.0.0";\n');
    return root;
}

const constants = [{ file: "packages/b/src/version.ts", name: "B_VERSION" }];

describe("one version everywhere", () => {
    test("holds in this repository", () => {
        const { problems, checked } = check(REPOSITORY);
        assert.deepEqual(problems, []);
        assert.ok(checked > 100, `only ${checked} places`);
    });

    test("Jig can only resolve to the checked-out workspace, including nested and aliased copies", () => {
        const name = "@clawdbuilder/jig";
        const key = `node_modules/${name}`;
        const workspaces = new Map([[name, "packages/cli"]]);
        const local = { [key]: { link: true, resolved: "packages/cli" } };
        const remote = { name, version: "1.0.0", resolved: "https://registry.example.com/archive.tgz" };
        assert.deepEqual(workspaceLinkProblems(local, workspaces), []);
        assert.equal(workspaceLinkProblems({}, workspaces).length, 1);
        for (const entries of [
            { [key]: remote },
            { [key]: { link: true, resolved: "other" } },
            { ...local, [`packages/a/${key}`]: remote },
            { ...local, "node_modules/alias": remote },
            { ...local, [`${key}-extra`]: { version: "1.0.0" } },
        ]) {
            assert.equal(workspaceLinkProblems(entries, workspaces).length, 1);
        }
    });

    test("finds a package, a pin and a constant that differ, and a LICENSE that is not the root one", () => {
        const root = workspace();
        put(
            root,
            "packages/a/package.json",
            JSON.stringify({ version: "1.0.0", devDependencies: { "@clawdbuilder/jig-b": "0.9.0" } }),
        );
        put(root, "packages/b/src/version.ts", 'export const B_VERSION = "0.9.0";\n');
        put(root, "packages/b/LICENSE", "Another license\n");
        const { problems } = check(root, { constants, licenses: ["packages/a"] });
        assert.deepEqual(problems, [
            'packages/a/package.json devDependencies.@clawdbuilder/jig-b is "0.9.0", not 1.0.0',
            'packages/b/src/version.ts B_VERSION is "0.9.0", not 1.0.0',
            "packages/a/LICENSE is missing: copy the root LICENSE there",
            "packages/b/LICENSE differs from the root LICENSE: copy the root one over it",
        ]);
    });

    test("leaves out the private pages below a package, and says when a constant is gone", () => {
        const root = workspace();
        put(root, "packages/b/src/version.ts", "export const NOTHING = 1;\n");
        assert.deepEqual(check(root, { constants }).problems, [
            "packages/b/src/version.ts: 0 declarations of B_VERSION, where there should be one",
        ]);
    });
});

describe("setting the version", () => {
    test("changes each version string and keeps the layout of every file", () => {
        const root = workspace();
        const guide = put(root, "README.md", "npm install -g @clawdbuilder/jig\n");
        assert.ok(check(root, { constants }).problems.some((message) => message.includes("README.md install command")));
        const before = readFileSync(path.join(root, "packages/a/package.json"), "utf8");
        const changed = setVersion(root, "2.0.0-beta.1");
        assert.ok(changed.includes("packages/a/package.json"));
        assert.equal(readFileSync(guide, "utf8"), "npm install -g @clawdbuilder/jig@2.0.0-beta.1\n");
        const after = readFileSync(path.join(root, "packages/a/package.json"), "utf8");
        assert.equal(after, before.replaceAll('"1.0.0"', '"2.0.0-beta.1"'));
        assert.equal(JSON.parse(after).dependencies.other, "3.0.0");
        assert.equal(JSON.parse(readFileSync(path.join(root, "packages/b/web/package.json"), "utf8")).version, "7.0.0");
        assert.deepEqual(check(root, { constants: [] }).problems, []);
        assert.deepEqual(setVersion(root, "2.0.0-beta.1"), [], "a second run changes nothing");
    });

    test("refuses what is not an exact version", () => {
        assert.throws(() => setVersion(workspace(), "^2.0.0"), /not an exact version/);
    });
});
