// Masking and capping with the state folder the caller names, and that a result which cannot be masked is withheld.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { capResult, cleanupSpills, createMasker, createRuntime, MaskError, textOf } from "@clawdbuilder/jig-runtime";
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";

const root = mkdtempSync(path.join(tmpdir(), "jig-runtime-mask-"));
after(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
const folder = (): string => path.join(root, `state-${++count}`);
const NOW = () => new Date("2026-03-04T10:00:00Z");

const email = ["casey.sample", "example.com"].join("@");
const phone = ["+1", "415", "555", "0134"].join(" ");
const address = [203, 0, 113, 7].join(".");

describe("masking", () => {
    test("turns emails, phone numbers, addresses and company fields into tokens, with the day's key in stateDir", () => {
        const stateDir = folder();
        const elsewhere = folder();
        const before = process.env.JIG_STATE_DIR;
        process.env.JIG_STATE_DIR = elsewhere;
        try {
            const masker = createMasker({ stateDir, extraFields: ["subscriberAlias"], now: NOW });
            assert.equal(existsSync(stateDir), false, "nothing is written until something is masked");
            const text = masker.text(`mail ${email}, call ${phone}, from ${address}`);
            for (const value of [email, phone, address]) assert.ok(!text.includes(value), text);
            assert.match(text, /email#/);
            const data = masker.value({ email, subscriber_alias: "blue-heron", orderId: "ORD-1" });
            assert.match(data.subscriber_alias, /^personal#/);
            assert.equal(data.orderId, "ORD-1");
            assert.equal(masker.value({ email }).email, data.email, "one key gives one token");
            const key = path.join(stateDir, "mask", "2026-03-04.key");
            assert.equal(readFileSync(key).length, 32);
            assert.equal(statSync(key).mode & 0o777, 0o600);
            assert.equal(existsSync(elsewhere), false, "the environment's state folder is never used");
        } finally {
            if (before === undefined) delete process.env.JIG_STATE_DIR;
            else process.env.JIG_STATE_DIR = before;
        }
    });

    test("takes a new key for a new day", () => {
        const stateDir = folder();
        let day = "2026-03-04";
        const masker = createMasker({ stateDir, now: () => new Date(`${day}T10:00:00Z`) });
        const first = masker.text(email);
        day = "2026-03-05";
        assert.notEqual(masker.text(email), first);
        assert.ok(existsSync(path.join(stateDir, "mask", "2026-03-05.key")));
    });

    test("fails closed with a MaskError", () => {
        const blocked = folder();
        mkdirSync(blocked);
        writeFileSync(path.join(blocked, "mask"), "not a folder");
        for (const options of [{ stateDir: "" }, { stateDir: blocked }, { stateDir: folder(), extraFields: ["--"] }]) {
            assert.throws(() => createMasker(options).text("hello"), MaskError);
        }
    });

    test("a runtime withholds a production result it cannot mask, and records no text of it", async () => {
        const stateDir = folder();
        mkdirSync(stateDir);
        writeFileSync(path.join(stateDir, "mask"), "not a folder");
        const connector: ConnectorModule = {
            name: "people",
            version: "1.0.0",
            tools: [
                {
                    tool: "people",
                    plugin: "people",
                    label: "People",
                    description: "Reads people.",
                    input: { type: "object" },
                    classify: () => ({ environment: "production", effect: "read" }),
                    execute: async () => ({ text: email, data: { email } }),
                },
            ],
        };
        const runtime = createRuntime({ cwd: root, configDir: folder(), stateDir, env: {}, connectors: [connector] });
        const result = await runtime.executeCall({ callId: "c1", tool: "people", input: {} });
        assert.equal(result.errorKind, "withheld");
        assert.equal(result.outcome, "error");
        assert.equal(result.isError, true);
        assert.equal(result.data, undefined);
        assert.ok(!result.text.includes(email));
        const day = new Date().toISOString().slice(0, 10);
        const records = readFileSync(path.join(stateDir, "records", `${day}.jsonl`), "utf8");
        assert.match(records, /"errorKind":"withheld"/);
        assert.ok(!records.includes(email));
    });
});

describe("capping", () => {
    const long = "x".repeat(60_000);

    test("cuts a long result and spills the whole text into stateDir, never over an earlier file", () => {
        const stateDir = folder();
        const options = { stateDir, sessionId: "../session", toolCallId: "call_1/2" };
        const blocks = [
            { type: "text", text: long },
            { type: "image", data: "aGk=", mimeType: "image/png" },
        ] as const;
        const capped = capResult(blocks, options);
        assert.ok(capped?.spill);
        assert.equal(capped.spill, path.join(stateDir, "spill", ".._session", "call_1_2.txt"));
        assert.equal(readFileSync(capped.spill, "utf8"), long);
        assert.equal(statSync(capped.spill).mode & 0o777, 0o600);
        assert.ok(textOf(capped.content).length < 9_000);
        assert.equal(capped.content[1]?.type, "image");
        assert.match(capResult(blocks, options)?.spill ?? "", /call_1_2-2\.txt$/);
    });

    test("leaves a short result alone, and takes a limit", () => {
        const options = { stateDir: folder(), sessionId: "s", toolCallId: "c" };
        assert.equal(capResult([{ type: "text", text: "short" }], options), undefined);
        const capped = capResult([{ type: "text", text: "0123456789" }], { ...options, maxChars: 4 });
        assert.match(textOf(capped?.content ?? []), /^0123\n/);
    });

    test("cleans old spill files only", () => {
        const stateDir = folder();
        const spill = capResult([{ type: "text", text: long }], { stateDir, sessionId: "s", toolCallId: "c" })?.spill;
        assert.ok(spill);
        assert.equal(cleanupSpills(stateDir, 7, Date.now()), 0);
        const old = new Date(Date.now() - 30 * 86_400_000);
        utimesSync(spill, old, old);
        assert.equal(cleanupSpills(stateDir, 7, Date.now()), 1);
        assert.equal(existsSync(path.dirname(spill)), false);
    });
});
