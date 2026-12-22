// Pi's settings as text: which entries count as Jig, and what a merge and its removal leave of the rest.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, test } from "node:test";
import {
    isJigLastInPackages,
    listedJigSource,
    listedLegacyJigSource,
    mergePiSettings,
    PI_PACKAGE_SPEC,
    PiSettingsError,
    unmergePiSettings,
} from "../src/index.ts";
import { put, temporary } from "./support.ts";

const withPackage = (entry: unknown) => JSON.stringify({ packages: ["npm:other", entry] });

describe("whether Jig is listed", () => {
    type Location = { piDir: string; home: string };
    /** Listed as Jig for Pi: setup then adds nothing, and the source is found. */
    const listed = (entry: unknown, location?: Location) => {
        const text = withPackage(entry);
        const found = listedJigSource(text, location) !== undefined;
        assert.equal(!mergePiSettings(text, PI_PACKAGE_SPEC, location).changed, found, JSON.stringify(entry));
        return found;
    };
    const legacy = (entry: unknown, location?: Location) =>
        listedLegacyJigSource(withPackage(entry), location) !== undefined;

    test("by npm name, with or without a version, also as an object", () => {
        for (const source of [
            "npm:@clawdbuilder/jig-pi",
            "npm:@clawdbuilder/jig-pi@0.1.1",
            "npm: @clawdbuilder/jig-pi@^0",
        ]) {
            assert.ok(listed(source), source);
            assert.ok(listed({ source, extensions: [] }), source);
            assert.ok(!legacy(source), source);
        }
        for (const source of ["npm:@clawdbuilder/jig", "npm:@clawdbuilder/jig@0.5.10", "npm: @clawdbuilder/jig@^1"]) {
            assert.ok(legacy(source), source);
            assert.ok(legacy({ source, extensions: [] }), source);
            assert.ok(!listed(source), source);
        }
        for (const source of [
            "npm:@clawdbuilder/jig-other",
            "npm:@other/jig-pi",
            "npm:jig-pi",
            7,
            { name: "x" },
            null,
        ]) {
            assert.ok(!listed(source) && !legacy(source), JSON.stringify(source));
        }
        assert.equal(
            listedJigSource(withPackage({ source: "npm:@clawdbuilder/jig-pi", skills: [] })),
            "npm:@clawdbuilder/jig-pi",
        );
    });

    test("by a repository named jig-pi, or jig for the older package", () => {
        const forms = (name: string) => [
            `git:example.com/ClawdBuilder/${name}`,
            `git:example.com/ClawdBuilder/${name}@v0.5.10`,
            `git:example.com/ClawdBuilder/${name}@feature/x`,
            `git:git@example.com:ClawdBuilder/${name}.git`,
            `https://example.com/ClawdBuilder/${name}.git#main`,
            `ssh://git@example.com:22/ClawdBuilder/${name}/`,
            `github:ClawdBuilder/${name}`,
        ];
        for (const source of forms("jig-pi")) assert.ok(listed(source) && !legacy(source), source);
        for (const source of forms("jig")) assert.ok(legacy(source) && !listed(source), source);
        for (const source of [
            "git:example.com/ClawdBuilder/jig-herdr",
            "https://jig-pi/other",
            "https://example.com/jig-pi/other.git",
            "git:example.com/orders/api@jig-pi",
            "https://jig-pi",
        ]) {
            assert.ok(!listed(source) && !legacy(source), source);
        }
    });

    test("by a path whose package.json is named @clawdbuilder/jig-pi, or @clawdbuilder/jig", () => {
        const home = temporary();
        const piDir = path.join(home, ".pi", "agent");
        const checkout = path.join(home, "src", "checkout");
        const older = path.join(home, "src", "older");
        put(path.join(checkout, "package.json"), JSON.stringify({ name: "@clawdbuilder/jig-pi" }));
        put(path.join(older, "package.json"), JSON.stringify({ name: "@clawdbuilder/jig" }));
        put(path.join(home, "src", "jig-pi", "package.json"), JSON.stringify({ name: "something-else" }));
        const location = { piDir, home };
        for (const source of [checkout, "~/src/checkout", "../../src/checkout", `file://${checkout}`]) {
            assert.ok(listed(source, location) && !legacy(source, location), source);
        }
        assert.ok(legacy(older, location) && !listed(older, location));
        for (const source of ["~/src/jig-pi", "~/src/gone", "builtin:jig-pi", ""]) {
            assert.ok(!listed(source, location), source);
        }
    });

    test("last of the packages, or not", () => {
        assert.ok(isJigLastInPackages(withPackage("npm:@clawdbuilder/jig-pi")));
        assert.ok(isJigLastInPackages(withPackage({ source: "npm:@clawdbuilder/jig-pi@0.1.1" })));
        assert.ok(!isJigLastInPackages(JSON.stringify({ packages: ["npm:@clawdbuilder/jig-pi", "npm:other"] })));
        assert.ok(!isJigLastInPackages(withPackage("npm:@clawdbuilder/jig")));
        assert.ok(!isJigLastInPackages("{}"));
        assert.ok(!isJigLastInPackages(undefined));
    });

    test("never writes a registry package or git source to a fresh profile", () => {
        assert.ok(path.isAbsolute(PI_PACKAGE_SPEC));
        for (const spec of ["npm:@clawdbuilder/jig", "npm:@clawdbuilder/jig-pi", "git:example.com/acme/jig", "../pi"]) {
            assert.throws(() => mergePiSettings(undefined, spec), /absolute local extension folder/);
        }
    });

    test("never twice, also when it is the very package asked for", () => {
        const spec = path.join(temporary(), "orders-bundle");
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
