// The decision for a mongo call is made from its input alone, so an invalid call is not blocked by `classify`: Jig decides
// from the action and the environment, then builds the preview, and a preview that finds the input invalid blocks the call
// before anyone is asked. These tests drive a real Jig runtime with the connector, so the path is the one a call takes.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { ApprovalRequest, Runtime } from "@clawdbuilder/jig-runtime";
import { createMongoConnector } from "../src/index.ts";

const folders: string[] = [];
after(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A staging connection; writing a denied field is an invalid call, not a decision to make. */
const CONFIG = {
    environments: { staging: { kind: "test" } },
    mongo: {
        connections: {
            staging: { uri: "mongodb://db.staging.example:27017", user: "agent", password: "env:MONGO_PW" },
        },
    },
};

interface Gate {
    runtime: Runtime;
    asked: ApprovalRequest[];
    connected: number;
    stateDir: string;
}

/** A Jig runtime with the connector, deciding and previewing as it does in a session. */
function gate(): Gate {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-mongo-gate-")));
    folders.push(root);
    const configDir = path.join(root, "config");
    mkdirSync(configDir);
    writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(CONFIG));
    const made: Gate = { runtime: undefined as never, asked: [], connected: 0, stateDir: path.join(root, "state") };
    made.runtime = createRuntime({
        cwd: root,
        configDir,
        stateDir: made.stateDir,
        home: root,
        env: { PATH: process.env.PATH, HOME: root },
        connectors: [
            createMongoConnector({
                // Nothing reaches a database: the fake refuses, and the tests count how often it was asked.
                connect: async () => {
                    made.connected++;
                    throw new Error("no database in this test");
                },
            }),
        ],
        askApproval: async (request) => {
            made.asked.push(request);
            return "allow";
        },
    });
    return made;
}

const update = (set: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    action: "update",
    environment: "staging",
    database: "orders",
    collection: "orders",
    filter: { _id: "1" },
    which: "one",
    update: { $set: set },
    ...extra,
});

let calls = 0;
const call = (g: Gate, input: Record<string, unknown>) =>
    g.runtime.executeCall({ callId: `call-${++calls}`, tool: "mongo", input });

function records(g: Gate): Array<Record<string, unknown>> {
    const folder = path.join(g.stateDir, "records");
    return readdirSync(folder)
        .flatMap((name) => readFileSync(path.join(folder, name), "utf8").split("\n"))
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("classification is from the input alone: no section, no environment lookup", () => {
    const tool = createMongoConnector().tools[0];
    assert.ok(tool);
    assert.deepEqual(tool.classify({ action: "update", environment: "staging" }), {
        action: "update",
        environment: "staging",
        effect: "write",
    });
    assert.deepEqual(tool.classify({ action: "find", environment: "staging" }), {
        action: "find",
        environment: "staging",
        effect: "read",
    });
    // `aggregate` is a read or a write by its last stage, and that is in the input too.
    assert.equal(
        tool.classify({ action: "aggregate", environment: "staging", pipeline: [{ $match: {} }] })?.effect,
        "read",
    );
    assert.equal(
        tool.classify({ action: "aggregate", environment: "staging", pipeline: [{ $out: "odd.ball" }] })?.effect,
        "write",
    );
    // `access` reads only jig.json, so it is a local read whatever environment it names.
    assert.deepEqual(tool.classify({ action: "access", environment: "production" }), {
        action: "access",
        environment: "local",
        effect: "read",
    });
    // An action the tool does not have is left unknown, so it is checked before anyone is asked, and a name every
    // object's prototype carries is not an action.
    assert.equal(tool.classify({ action: "nonesuch", environment: "staging" }), undefined);
    for (const name of ["toString", "constructor", "__proto__", "hasOwnProperty"])
        assert.equal(tool.classify({ action: name, environment: "staging" }), undefined, name);
});

test("an empty filter is blocked before anyone is asked", async () => {
    const g = gate();
    const result = await call(g, update({ status: "shipped" }, { filter: {} }));
    assert.equal(result.outcome, "blocked");
    assert.equal(result.errorKind, "invalid");
    assert.match(result.text, /mongo cannot run with this input: .*the filter is empty/);
    assert.equal(g.asked.length, 0, "nobody was asked");
    assert.equal(g.connected, 0, "and nothing connected");
});

test("a write naming a denied field is blocked before anyone is asked", async () => {
    const g = gate();
    const result = await call(g, update({ password: "x" }));
    assert.equal(result.errorKind, "invalid");
    assert.match(result.text, /cannot run with this input/);
    assert.match(result.text, /password/);
    assert.equal(g.asked.length, 0, "nobody was asked");
    assert.equal(g.connected, 0);
});

test("a valid staging write asks, with the preview the tool built", async () => {
    const g = gate();
    const result = await call(g, update({ status: "shipped" }));
    // It asked, and the answer was yes; the preview could not count without a database, so the person saw that.
    assert.equal(g.asked.length, 1, "the valid write asked");
    assert.equal(g.asked[0]?.tool, "mongo");
    assert.notEqual(result.errorKind, "invalid");
    assert.deepEqual(
        records(g).map((record) => [record.tool, record.action, record.environment, record.decision]),
        [["mongo", "update", "staging", "ask"]],
    );
});

test("a production write is refused by Jig's floor, and the tool is never asked for a preview", async () => {
    const g = gate();
    const result = await call(g, { ...update({ status: "shipped" }), environment: "production" });
    assert.equal(result.outcome, "blocked");
    assert.match(result.text, /refused by Jig's floor: it writes to production/);
    assert.equal(g.asked.length, 0);
    assert.equal(g.connected, 0);
});
