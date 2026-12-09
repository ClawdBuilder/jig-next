// What a call was classified as is kept until it runs, under a digest of its input: the same input in any key order finds
// it, another input does not, and only the last hundred are kept.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createPins } from "../src/pins.ts";

describe("classification pins", () => {
    test("the same input finds its pin whatever the order of its keys, at every level", () => {
        const pins = createPins();
        pins.set({ action: "run", request: "Get", variables: { a: "1", b: "2" } }, "read:abc");
        assert.equal(pins.get({ variables: { b: "2", a: "1" }, request: "Get", action: "run" }), "read:abc");
    });

    test("another input, or a value of another type, finds nothing", () => {
        const pins = createPins();
        pins.set({ action: "run", request: "Get", timeoutSec: 5 }, "read:abc");
        assert.equal(pins.get({ action: "run", request: "Get", timeoutSec: "5" }), undefined);
        assert.equal(pins.get({ action: "run", request: "Get" }), undefined);
        assert.equal(pins.get({ action: "run", request: "Get", timeoutSec: 5, extra: null }), undefined);
    });

    test("a newer classification of the same input replaces the older one", () => {
        const pins = createPins();
        pins.set({ action: "run" }, "read:one");
        pins.set({ action: "run" }, "write:two");
        assert.equal(pins.get({ action: "run" }), "write:two");
    });

    test("only the last hundred are kept, and setting one again makes it the newest", () => {
        const pins = createPins();
        for (let i = 0; i < 100; i++) pins.set({ n: i }, String(i));
        pins.set({ n: 0 }, "0 again");
        pins.set({ n: 100 }, "100");
        assert.equal(pins.get({ n: 0 }), "0 again", "set again, so kept");
        assert.equal(pins.get({ n: 1 }), undefined, "the oldest went");
        assert.equal(pins.get({ n: 2 }), "2");
        assert.equal(pins.get({ n: 100 }), "100");
    });
});
