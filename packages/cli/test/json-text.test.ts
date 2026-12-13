// A JSON text edited in place: only the value that changed moves, and the file keeps its indentation, line endings,
// key order and its lists on one line. What a splice cannot do is the caller's to write again, whole.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { hideValues, holds, removeAt, rewrite, scanObject, setAt, styleOf } from "../src/json-text.ts";

const FILE = `{
    "extends": "./company.json",
    "environments": {
        "staging": { "kind": "test" }
    },
    "jira": {
        "site": "https://jira.example.com",
        "auth": { "email": "casey@example.com", "token": "pass:work/jira" },
        "projects": ["ABC", "DEF"]
    },

    "rules": []
}
`;

describe("the style of a text", () => {
    test("is its indentation, line ending, colon, final line break and byte-order mark", () => {
        assert.deepEqual(styleOf(FILE), { indent: "    ", eol: "\n", colon: ": ", bom: false, finalEol: true });
        assert.deepEqual(styleOf('\ufeff{\r\n\t"a":1\r\n}'), {
            indent: "\t",
            eol: "\r\n",
            colon: ":",
            bom: true,
            finalEol: false,
        });
    });

    test("is two spaces and a final line break for a file that is not there", () => {
        assert.deepEqual(styleOf(undefined), { indent: "  ", eol: "\n", colon: ": ", bom: false, finalEol: true });
        assert.deepEqual(styleOf("  \n"), styleOf(undefined));
    });
});

describe("scanning", () => {
    test("finds each value, nested objects and lists included", () => {
        const root = scanObject(FILE);
        assert.deepEqual(
            root?.members?.map((member) => member.key),
            ["extends", "environments", "jira", "rules"],
        );
        assert.equal(scanObject("[1]"), undefined);
        assert.equal(scanObject("{ nope"), undefined);
        assert.equal(scanObject('{"a": 1} x'), undefined);
        assert.equal(scanObject('{"a": "\\"}"}')?.members?.[0]?.value.text, '"}');
    });
});

describe("setting a value", () => {
    const style = styleOf(FILE);

    test("replaces a value where it stands and moves nothing else", () => {
        const next = setAt(FILE, ["jira", "site"], "https://other.example.com", style) as string;
        assert.equal(next, FILE.replace("https://jira.example.com", "https://other.example.com"));
        assert.ok(
            holds(next, { ...JSON.parse(FILE), jira: { ...JSON.parse(FILE).jira, site: "https://other.example.com" } }),
        );
    });

    test("replaces an object whole, written as a hand would: objects open out, short lists stay on a line", () => {
        const next = setAt(FILE, ["jira", "auth"], { oauth: "cmd:jira-oauth", cloudId: "abc-123" }, style) as string;
        assert.match(next, /"auth": \{\n {12}"oauth": "cmd:jira-oauth",\n {12}"cloudId": "abc-123"\n {8}\}/);
        assert.match(next, /"projects": \["ABC", "DEF"\]/);
        assert.match(next, /\n\n {4}"rules": \[\]/, "the blank line stays");
    });

    test("adds a key as the last of its object, with the file's indentation", () => {
        const next = setAt(FILE, ["jira", "environment"], "staging", style) as string;
        assert.match(next, /"projects": \["ABC", "DEF"\],\n {8}"environment": "staging"\n {4}\}/);
        assert.ok(holds(next, { ...JSON.parse(FILE), jira: { ...JSON.parse(FILE).jira, environment: "staging" } }));
    });

    test("adds the objects on the way to a key, and a new key of the whole file", () => {
        const next = setAt(
            FILE,
            ["mongo", "connections", "staging"],
            { uri: "mongodb://db.example.com" },
            style,
        ) as string;
        assert.match(next, /"rules": \[\],?\n/);
        assert.ok(
            holds(next, {
                ...JSON.parse(FILE),
                mongo: { connections: { staging: { uri: "mongodb://db.example.com" } } },
            }),
        );
        const deeper = setAt(next, ["mongo", "access", "staging"], { deny: ["a.b"] }, style) as string;
        assert.ok(
            holds(deeper, {
                ...JSON.parse(FILE),
                mongo: {
                    connections: { staging: { uri: "mongodb://db.example.com" } },
                    access: { staging: { deny: ["a.b"] } },
                },
            }),
        );
    });

    test("fills an empty object and an empty file's object", () => {
        assert.equal(setAt("{}", ["a"], 1, styleOf(undefined)), '{\n  "a": 1\n}');
        assert.equal(
            setAt('{\n  "a": {}\n}', ["a", "b"], true, styleOf('{\n  "a": {}\n}')),
            '{\n  "a": {\n    "b": true\n  }\n}',
        );
    });

    test("adds to an object that is on one line", () => {
        const text = '{"a": 1, "b": 2}';
        assert.equal(setAt(text, ["c"], 3, styleOf(text)), '{"a": 1, "b": 2, "c": 3}');
    });

    test("keeps CRLF line endings and the tab indent", () => {
        const text = '{\r\n\t"a": {\r\n\t\t"b": 1\r\n\t}\r\n}\r\n';
        const next = setAt(text, ["a", "c"], { d: [1, 2] }, styleOf(text)) as string;
        assert.equal(next, '{\r\n\t"a": {\r\n\t\t"b": 1,\r\n\t\t"c": {\r\n\t\t\t"d": [1, 2]\r\n\t\t}\r\n\t}\r\n}\r\n');
        assert.ok(!/[^\r]\n/.test(next));
    });

    test("gives up when a step on the way is not an object, or the text is not one", () => {
        assert.equal(setAt(FILE, ["jira", "site", "x"], 1, style), undefined);
        assert.equal(setAt(FILE, ["jira", "projects", "x"], 1, style), undefined);
        assert.equal(setAt("{ nope", ["a"], 1, style), undefined);
        assert.equal(setAt(FILE, [], 1, style), undefined);
    });
});

describe("removing a key", () => {
    test("takes the member, its comma and its line, in the middle", () => {
        const next = removeAt(FILE, ["environments"]) as string;
        assert.equal(next.includes("environments"), false);
        assert.match(next, /"extends": "\.\/company\.json",\n {4}"jira"/);
        assert.ok(holds(next, (({ environments, ...rest }) => rest)(JSON.parse(FILE))));
    });

    test("takes the last one with the comma before it", () => {
        const next = removeAt(FILE, ["jira", "projects"]) as string;
        assert.match(next, /"auth": \{ "email": "casey@example.com", "token": "pass:work\/jira" \}\n {4}\}/);
        assert.ok(
            holds(next, {
                ...JSON.parse(FILE),
                jira: { site: "https://jira.example.com", auth: JSON.parse(FILE).jira.auth },
            }),
        );
        const tail = removeAt(FILE, ["rules"]) as string;
        assert.ok(holds(tail, (({ rules, ...rest }) => rest)(JSON.parse(FILE))));
    });

    test("leaves {} when it was the only one, and keeps CRLF", () => {
        assert.equal(removeAt('{\n  "a": {\n    "b": 1\n  }\n}', ["a", "b"]), '{\n  "a": {}\n}');
        const text = '{\r\n  "a": 1,\r\n  "b": 2\r\n}\r\n';
        assert.equal(removeAt(text, ["a"]), '{\r\n  "b": 2\r\n}\r\n');
    });

    test("takes a member that shares its line", () => {
        assert.equal(removeAt('{"a": 1, "b": 2, "c": 3}', ["b"]), '{"a": 1, "c": 3}');
        assert.equal(removeAt('{"a": 1, "b": 2, "c": 3}', ["c"]), '{"a": 1, "b": 2}');
    });

    test("is undefined for a key that is not there", () => {
        assert.equal(removeAt(FILE, ["nothing"]), undefined);
        assert.equal(removeAt(FILE, ["jira", "nothing"]), undefined);
        assert.equal(removeAt(FILE, []), undefined);
    });
});

describe("writing the whole object again", () => {
    test("keeps the style of the file it replaces", () => {
        const style = styleOf('\ufeff{\r\n\t"a": 1\r\n}');
        assert.equal(
            rewrite({ a: 1, b: { c: [1] } }, { ...style, finalEol: true }),
            '\ufeff{\r\n\t"a": 1,\r\n\t"b": {\r\n\t\t"c": [1]\r\n\t}\r\n}\r\n',
        );
        assert.equal(rewrite({}, styleOf(undefined)), "{}\n");
    });
});

describe("hiding what is not a reference", () => {
    const credential = (path: readonly string[]): boolean =>
        /token|password|key/i.test(path.findLast((one) => !/^\d+$/.test(one)) ?? "");
    const reference = (value: string): boolean => /^(pass|env):/.test(value);

    test("replaces a credential's value that is no reference, and keeps the rest of the text as it is", () => {
        const text =
            '{\n  "jira": {\n    "auth": { "email": "a@example.com", "token": "pasted-value" },\n    "tokens": ["pass:x", "oops"]\n  },\n  "password": "env:P"\n}';
        const shown = hideValues(text, credential, reference);
        assert.equal(shown, text.replace('"pasted-value"', '"(hidden)"').replace('"oops"', '"(hidden)"'));
        assert.ok(!shown.includes("pasted-value") && !shown.includes("oops"));
    });

    test("gives the text back when it is not an object", () => {
        assert.equal(hideValues("{ nope", credential, reference), "{ nope");
    });
});
