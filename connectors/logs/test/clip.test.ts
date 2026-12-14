// Cutting a log message for a hit line must leave something the masker can read, and the masker reads JSON whose
// indentation is made of no-break spaces, so a cut after such a body keeps it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { clipFragment } from "../src/clip.ts";

const NBSP = "\u00a0";
const pasted = (indent: string, eol: string): string =>
    ["{", `${indent}"orderRef": "ord-abc-123456",`, `${indent}"count": 3`, "}"].join(eol);

describe("clipFragment", () => {
    for (const eol of ["\r\n", "\n"]) {
        test(`keeps a complete body indented with no-break spaces when the cut falls after it (${JSON.stringify(eol)})`, () => {
            const message = `${pasted(NBSP + NBSP, eol)} and then a long tail of words that is cut off by the limit`;
            const shown = clipFragment(message, 90);
            assert.ok(shown.startsWith(pasted(NBSP + NBSP, eol)), shown);
            assert.ok(shown.endsWith("…"), shown);
        });
    }

    test("still drops a body that is wrong in another way, and one that is cut off", () => {
        const noComma = pasted(NBSP + NBSP, "\n").replace('"ord-abc-123456",', '"ord-abc-123456"');
        assert.equal(clipFragment(`${noComma} and a long tail of words that is cut`, 90), "{…}");
        const open = pasted(NBSP + NBSP, "\n");
        assert.equal(clipFragment(`${open.slice(0, -2)} and a long tail of words that is cut`, 60), "{…}");
    });
});
