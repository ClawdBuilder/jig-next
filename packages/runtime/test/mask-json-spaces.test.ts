// JSON in text whose indentation is not made of JSON spaces: text pasted from a web page often has no-break spaces
// there. It is read and masked like any other JSON, and JSON that is wrong in any other way is still withheld.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { createMasker, readsAsJson } from "@clawdbuilder/jig-runtime";

const root = mkdtempSync(path.join(tmpdir(), "jig-runtime-mask-spaces-"));
after(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
const masker = () =>
    createMasker({ stateDir: path.join(root, `state-${++count}`), now: () => new Date("2026-03-04T10:00:00Z") });

const WITHHELD = "[removed:unparseable]";
const NBSP = "\u00a0";
const email = ["casey.sample", "example.com"].join("@");
const phone = ["+1", "415", "555", "0134"].join(" ");
const secret = "hunter2-hunter2";

/** A request body of several lines, each indented with `space` twice, its lines ended by `eol`. */
function body(space: string, eol: string, last = `${space}${space}"password": "${secret}"`): string {
    const indent = space + space;
    return [
        "{",
        `${indent}"orderRef": "ord-abc-123456",`,
        `${indent}"phone": "${phone}",`,
        `${indent}"email": "${email}",`,
        last,
        "}",
    ].join(eol);
}

function assertMasked(out: string): void {
    for (const value of [email, phone, secret]) assert.ok(!out.includes(value), out);
    assert.match(out, /"phone":"phone#[0-9a-f]+-0134"/);
    assert.match(out, /"email":"email#[0-9a-f]+"/);
    assert.match(out, /"password":"\[removed:credential\]"/);
    assert.match(out, /"orderRef":"ord-abc-123456"/, "identifiers stay readable");
}

describe("JSON indented with no-break spaces", () => {
    for (const [name, eol] of [
        ["CRLF", "\r\n"],
        ["LF", "\n"],
    ] as const) {
        test(`is masked by its field rules, not withheld whole (${name} line ends)`, () => {
            const text = `Steps to reproduce:${eol}${body(NBSP, eol)}${eol}Expected: the order is created`;
            const out = masker().text(text);
            assert.notEqual(out, WITHHELD);
            assert.ok(out.startsWith(`Steps to reproduce:${eol}{`), out);
            assert.ok(out.endsWith(`}${eol}Expected: the order is created`), out);
            assertMasked(out);
        });
    }

    test("is masked the same as JSON indented with ordinary spaces", () => {
        const plain = masker();
        const spaced = plain.text(`before\n${body(" ", "\n")}\nafter`);
        assert.equal(plain.text(`before\n${body(NBSP, "\n")}\nafter`), spaced);
    });

    test("is read for every space character that JSON does not allow, on both sides of a colon", () => {
        const spaces = [
            "\u00a0",
            "\u1680",
            "\u2000",
            "\u2003",
            "\u2007",
            "\u200a",
            "\u2028",
            "\u202f",
            "\u205f",
            "\u3000",
            "\ufeff",
            "\v",
            "\f",
        ];
        for (const space of spaces) {
            const text = `{${space}"email"${space}:${space}"${email}"${space}}`;
            const out = masker().text(`see ${text} here`);
            assert.match(
                out,
                /^see \{"email":"email#[0-9a-f]+"\} here$/,
                `U+${space.charCodeAt(0).toString(16)}: ${out}`,
            );
        }
    });

    test("is masked inside JSON that was itself written into a string", () => {
        const out = masker().text(`payload={\\"email\\":${NBSP}\\"${email}\\",${NBSP}\\"orderRef\\":\\"ord-1\\"} done`);
        assert.ok(!out.includes(email), out);
        assert.match(out, /email#[0-9a-f]+/);
        assert.match(out, /ord-1/);
        assert.notEqual(out, WITHHELD);
    });

    test("has what a string value holds masked as text", () => {
        const text = `{${NBSP}${NBSP}"note": "mail ${email} soon"${NBSP}}`;
        const out = masker().text(text);
        assert.ok(!out.includes(email), out);
        assert.match(out, /"note":"mail email#[0-9a-f]+ soon"/);
    });

    test("keeps a no-break space inside a string value, and an escaped quote does not end the string", () => {
        const text = body(NBSP, "\r\n", `${NBSP}${NBSP}"note": "keep${NBSP}this \\"quoted\\"${NBSP}here"`);
        const out = masker().text(text);
        assert.notEqual(out, WITHHELD);
        assert.ok(out.includes(`"note":"keep${NBSP}this \\"quoted\\"${NBSP}here"`), JSON.stringify(out));
    });
});

describe("JSON that is wrong in another way", () => {
    const cases: [string, (space: string) => string][] = [
        ["a missing comma", (space) => body(space, "\r\n").replace(`"ord-abc-123456",`, `"ord-abc-123456"`)],
        ["a missing quote", (space) => body(space, "\r\n").replace('"phone"', '"phone')],
        ["a closing brace that is missing", (space) => body(space, "\r\n").replace(/\r\n\}$/, "")],
        ["a trailing comma", (space) => body(space, "\r\n", `${space}"password": "${secret}",`)],
    ];
    for (const space of [" ", NBSP]) {
        for (const [name, make] of cases) {
            test(`is still withheld whole: ${name}, indented with ${space === " " ? "spaces" : "no-break spaces"}`, () => {
                const out = masker().text(`before\r\n${make(space)}\r\nafter`);
                assert.equal(out, WITHHELD);
            });
        }
    }

    test("is still withheld when a no-break space splits a token instead of sitting between tokens", () => {
        const out = masker().text(`{"id": 12${NBSP}34, "email": "${email}"}`);
        assert.equal(out, WITHHELD);
    });

    test("reads only well-formed JSON as JSON", () => {
        assert.equal(readsAsJson(`{${NBSP}"a":${NBSP}1}`), true);
        assert.equal(readsAsJson(`{${NBSP}"a":${NBSP}}`), false);
        assert.equal(readsAsJson(`{"a":${NBSP}"b${NBSP}`), false);
        assert.equal(readsAsJson(`{"a":${NBSP}tru${NBSP}e}`), false);
    });
});
