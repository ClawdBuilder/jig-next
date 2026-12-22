import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_PROMPT_BYTES, parseResumeParams, parseStartParams, resumePrompt } from "../src/run-params.ts";

const request = { agent: "fake", ticket: "ACME-1", repo: "/tmp/orders" };

test("a default start and resume both refresh evidence and keep working within scope", () => {
    for (const text of [parseStartParams(request, ["fake"]).prompt, resumePrompt("ACME-1")]) {
        assert.match(text, /ACME-1/);
        assert.match(text, /workflow status/);
        assert.match(text, /independent/i);
        assert.match(text, /approval/i);
        assert.match(text, /declined/i);
        assert.match(text, /boundary/i);
        assert.ok(Buffer.byteLength(text) < MAX_PROMPT_BYTES);
    }
});

test("explicit instructions including read-only scope are passed through unchanged", () => {
    const prompt = "List related tickets only. Do not run tests or change anything.\n";
    assert.equal(parseStartParams({ ...request, prompt }, ["fake"]).prompt, prompt);
    assert.equal(parseResumeParams({ runId: "0c4f3b8e-5f8a-4c1e-9d6b-1f0a2b3c4d5e", prompt }).prompt, prompt);
});
