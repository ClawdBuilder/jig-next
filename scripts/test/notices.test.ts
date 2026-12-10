// THIRD-PARTY-NOTICES.txt from a bundle's metafile: every package in it, its license and NOTICE files, the allowlist,
// the stand-in for a missing license file, and the committed notices of the workbench page against its lockfile.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";
import type { Metafile } from "esbuild";
import { collectNotices, licenseAllowed, noticesDrift, OVERRIDES } from "../notices.mjs";
import { put, REPOSITORY, temporary } from "./support.ts";

const MIT = "MIT License\n\nCopyright (c) the a authors\n";

/** A metafile whose inputs are these files, relative to `root`. */
const metafile = (...inputs: string[]): Metafile => ({
    inputs: Object.fromEntries(inputs.map((input) => [input, { bytes: 1, imports: [] }])),
    outputs: {},
});

function packages(root: string): void {
    put(root, "node_modules/a/package.json", JSON.stringify({ name: "a", version: "1.0.0", license: "MIT" }));
    put(root, "node_modules/a/LICENSE", MIT);
    put(root, "node_modules/a/NOTICE.txt", "a includes software from b.\n");
    put(
        root,
        "node_modules/@s/b/package.json",
        JSON.stringify({ name: "@s/b", version: "2.0.0", license: "Apache-2.0" }),
    );
    put(root, "node_modules/@s/b/LICENSE.md", "Apache License, Version 2.0\n");
    put(
        root,
        "node_modules/a/node_modules/c/package.json",
        JSON.stringify({ name: "c", version: "3.0.0", license: "(ISC OR GPL-3.0)" }),
    );
    put(root, "node_modules/a/node_modules/c/LICENCE", "ISC License\n");
}

describe("the notices of a bundle", () => {
    test("list every package in it, nested ones too, each with its license and NOTICE files, and the extra files", () => {
        const root = temporary();
        packages(root);
        const extra = put(root, "page-notices.txt", "The page's own notices.\n");
        const text = collectNotices({
            title: "a bundle",
            metafiles: [
                metafile("node_modules/a/index.js", "src/main.ts", "jig-gateway-parts:gateway"),
                metafile("node_modules/@s/b/lib/b.js", "node_modules/a/node_modules/c/c.js", "node_modules/a/lib/x.js"),
            ],
            extra: [{ title: "the page", file: extra }],
            root,
        });
        assert.match(text, /^Third-party notices for a bundle\n/);
        const list = text.slice(text.indexOf("Packages"), text.indexOf("Also in this file"));
        assert.deepEqual(
            list.split("\n").filter((line) => line.startsWith("  ")),
            ["  @s/b 2.0.0  (Apache-2.0)", "  a 1.0.0  (MIT)", "  c 3.0.0  ((ISC OR GPL-3.0))"],
        );
        for (const part of [
            MIT.trim(),
            "NOTICE\n\na includes software from b.",
            "Apache License, Version 2.0",
            "ISC License",
        ]) {
            assert.ok(text.includes(part), part);
        }
        assert.ok(text.trimEnd().endsWith("The page's own notices."));
        assert.equal(text.split("\na 1.0.0  (MIT)\n").length, 2, "each package once, however many files of it are in");
    });

    test("fail, naming each package, for a license that is not allowed and for a missing license file", () => {
        const root = temporary();
        packages(root);
        put(
            root,
            "node_modules/g/package.json",
            JSON.stringify({ name: "g", version: "1.0.0", license: "GPL-3.0-only" }),
        );
        put(root, "node_modules/g/LICENSE", "GNU GENERAL PUBLIC LICENSE\n");
        put(root, "node_modules/u/package.json", JSON.stringify({ name: "u", version: "1.0.0" }));
        put(root, "node_modules/n/package.json", JSON.stringify({ name: "n", version: "4.0.1", license: "MIT" }));
        const metafiles = [
            metafile("node_modules/a/a.js", "node_modules/g/g.js", "node_modules/u/u.js", "node_modules/n/n.js"),
        ];
        assert.throws(
            () => collectNotices({ title: "a bundle", metafiles, root, overrides: path.join(root, "overrides") }),
            (error: Error) => {
                assert.match(error.message, /g@1\.0\.0 is under "GPL-3\.0-only", which is not an allowed license/);
                assert.match(error.message, /u@1\.0\.0 is under null, which is not an allowed license/);
                assert.match(
                    error.message,
                    /n@4\.0\.1 ships no license file: put its text in overrides\/n@4\.0\.1\.txt/,
                );
                assert.doesNotMatch(error.message, /\ba@1\.0\.0/);
                return true;
            },
        );
    });

    test("take a missing license file from the overrides, for that exact version", () => {
        const root = temporary();
        put(root, "node_modules/@s/n/package.json", JSON.stringify({ name: "@s/n", version: "4.0.1", license: "MIT" }));
        const overrides = path.join(root, "overrides");
        put(overrides, "@s+n@4.0.1.txt", "MIT License\n\nCopyright (c) the n authors\n");
        const text = collectNotices({ title: "n", metafiles: [metafile("node_modules/@s/n/n.js")], root, overrides });
        assert.match(text, /@s\/n 4\.0\.1 {2}\(MIT\)\n-+\n\nMIT License\n\nCopyright \(c\) the n authors\n/);
    });
});

describe("a license expression", () => {
    test("is allowed when its one id is, when one side of an OR is, and when both sides of an AND are", () => {
        assert.equal(licenseAllowed("MIT"), true);
        assert.equal(licenseAllowed("(MIT OR GPL-3.0)"), true);
        assert.equal(licenseAllowed("MIT AND Apache-2.0"), true);
        assert.equal(licenseAllowed("MIT AND GPL-3.0"), false);
        assert.equal(licenseAllowed("SEE LICENSE IN LICENSE.txt"), false);
        assert.equal(licenseAllowed("OFL-1.1"), false, "fonts come only with the pages' committed notices");
        assert.equal(licenseAllowed(undefined), false);
    });
});

describe("the workbench page's committed notices", () => {
    const notices = path.join(OVERRIDES, "ui-web-notices.txt");
    const lock = path.join(REPOSITORY, "packages/ui/web/package-lock.json");

    test("list the versions the page is built with, and every package it holds", () => {
        const required = ["react", "react-dom", "scheduler", "marked", "tailwindcss", "vite"];
        assert.deepEqual(noticesDrift(notices, lock, required), []);
    });

    test("fail when the page is built with another version, or a package is not listed", () => {
        const root = temporary();
        const file = put(root, "notices.txt", "x\n\nPackages\n--------\n\n  react 19.0.0  (MIT)\n\nreact text\n");
        const locked = put(
            root,
            "lock.json",
            JSON.stringify({ packages: { "node_modules/react": { version: "19.3.1" } } }),
        );
        assert.deepEqual(noticesDrift(file, locked, ["react", "marked"]), [
            "react is listed at 19.0.0, and the page is built with 19.3.1",
            "marked is in the page and not listed",
        ]);
    });
});
