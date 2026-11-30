// Pi's settings as text: which entries count as Jig, and what a merge and its removal leave of the rest.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";
import { mergePiSettings, PI_PACKAGE_SPEC, PiSettingsError, unmergePiSettings } from "../src/index.ts";
import { put, temporary } from "./support.ts";

const withPackage = (entry: unknown) => JSON.stringify({ packages: ["npm:other", entry] });

describe("whether Jig is listed", () => {
    const listed = (entry: unknown, location?: { piDir: string; home: string }) =>
        !mergePiSettings(withPackage(entry), PI_PACKAGE_SPEC, location).changed;

    test("by npm name, with or without a version, also as an object", () => {
        for (const source of ["npm:@clawdbuilder/jig", "npm:@clawdbuilder/jig@0.5.10", "npm: @clawdbuilder/jig@^1"]) {
            assert.ok(listed(source), source);
            assert.ok(listed({ source, extensions: [] }), source);
        }
        for (const source of ["npm:@clawdbuilder/jig-cli", "npm:@other/jig", "npm:jig", 7, { name: "x" }, null]) {
            assert.ok(!listed(source), JSON.stringify(source));
        }
    });

    test("by a repository named jig", () => {
        for (const source of [
            "git:github.com/ClawdBuilder/jig",
            "git:github.com/ClawdBuilder/jig@v0.5.10",
            "git:github.com/ClawdBuilder/jig@feature/x",
            "git:git@github.com:ClawdBuilder/jig.git",
            "https://github.com/ClawdBuilder/jig.git#main",
            "ssh://git@github.com:22/ClawdBuilder/jig/",
            "github:ClawdBuilder/jig",
        ]) {
            assert.ok(listed(source), source);
        }
        for (const source of [
            "git:github.com/ClawdBuilder/jig-herdr",
            "https://jig/other",
            "https://github.com/jig/other.git",
            "git:github.com/orders/api@jig",
            "https://jig",
        ]) {
            assert.ok(!listed(source), source);
        }
    });

    test("by a path whose package.json is named @clawdbuilder/jig", () => {
        const home = temporary();
        const piDir = path.join(home, ".pi", "agent");
        const checkout = path.join(home, "src", "checkout");
        put(path.join(checkout, "package.json"), JSON.stringify({ name: "@clawdbuilder/jig" }));
        put(path.join(home, "src", "jig", "package.json"), JSON.stringify({ name: "something-else" }));
        const location = { piDir, home };
        for (const source of [checkout, "~/src/checkout", "../../src/checkout", `file://${checkout}`]) {
            assert.ok(listed(source, location), source);
        }
        for (const source of ["~/src/jig", "~/src/gone", "builtin:jig", ""]) {
            assert.ok(!listed(source, location), source);
        }
    });

    test("never twice, also when it is the very package asked for", () => {
        const spec = "npm:orders-bundle";
        assert.ok(!mergePiSettings(withPackage(spec), spec).changed);
        const text = withPackage(PI_PACKAGE_SPEC);
        assert.deepEqual(mergePiSettings(text), {
            changed: false,
            text,
            addedSpec: undefined,
            createdFile: false,
            createdList: false,
        });
    });
});

describe("what a merge keeps", () => {
    for (const [name, original] of [
        [
            "tabs, CRLF and a byte-order mark",
            '\u{feff}{\r\n\t"z": 1,\r\n\t"packages": [\r\n\t\t"npm:a"\r\n\t]\r\n}\r\n',
        ],
        ["no final newline", '{\n    "z": {\n        "a": true\n    }\n}'],
        ["one line", '{"theme":"dark","packages":["npm:a"]}'],
        ["an empty list of the person's", '{\n  "packages": []\n}\n'],
        ["an empty object", "{}\n"],
    ] as const) {
        test(`${name}: added and taken out again, the text is as it was`, () => {
            const merged = mergePiSettings(original);
            assert.equal(merged.addedSpec, PI_PACKAGE_SPEC);
            const created = { createdFile: merged.createdFile, createdList: merged.createdList };
            assert.equal(unmergePiSettings(merged.text, PI_PACKAGE_SPEC, created).text, original);
        });
    }

    test("removes the file only when Jig made it and nothing else is in it", () => {
        const made = mergePiSettings(undefined);
        assert.deepEqual([made.createdFile, made.createdList], [true, true]);
        assert.equal(unmergePiSettings(made.text, PI_PACKAGE_SPEC, made).text, undefined);
        const edited = JSON.stringify({ packages: [PI_PACKAGE_SPEC], theme: "dark" });
        assert.equal(unmergePiSettings(edited, PI_PACKAGE_SPEC, made).text, '{"theme":"dark"}');
        // An empty file that was there stays.
        assert.equal(mergePiSettings("").createdFile, false);
    });

    test("leaves the text alone when what it added is gone", () => {
        const text = '{ "packages":   ["npm:a"] }';
        assert.equal(unmergePiSettings(text, PI_PACKAGE_SPEC).text, text);
    });

    test("refuses what it cannot keep whole", () => {
        for (const text of ["{ cut", "[]", '"text"', '{ "packages": {} }', '{ "packages": null }']) {
            assert.throws(() => mergePiSettings(text), PiSettingsError, text);
            assert.throws(() => unmergePiSettings(text, PI_PACKAGE_SPEC), PiSettingsError, text);
        }
    });
});
