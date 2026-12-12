// The workbench's "Test connection" as the CLI gives it: a card's id becomes a request to the gateway program (here a stand-in
// script of the test's own), whose one line comes back checked, and whose every failure is a plain `ok: false`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createContext } from "../src/context.ts";
import type { CliContext } from "../src/context.ts";
import { gatewayEntry, requestFor, testConnection } from "../src/ui-connection-test.ts";
import { createUiSource } from "../src/ui-source.ts";
import { machine, NOW } from "./support.ts";
import type { Machine } from "./support.ts";

const AT = NOW.toISOString();

/** A stand-in for `jig-gateway --probe`: `body` is the script's own text, given `argv` and the request it read on stdin. */
function standIn(m: Machine, body: string, name = "gateway.mjs"): string {
    return m.put(
        path.join(m.root, name),
        [
            "const chunks = [];",
            "for await (const chunk of process.stdin) chunks.push(chunk);",
            "const request = Buffer.concat(chunks).toString('utf8');",
            "const argv = process.argv.slice(2);",
            body,
        ].join("\n"),
    );
}

const contextOf = (m: Machine, entry?: string): CliContext =>
    createContext(
        {
            env: m.env,
            cwd: m.cwd,
            adapters: m.adapters(),
            now: () => NOW,
            ...(entry === undefined ? {} : { gatewayEntry: entry }),
        },
        m.configDir,
    );

describe("the id of a connection card", () => {
    test("names the connector, and for a Mongo database the environment", () => {
        assert.deepEqual(requestFor("jira"), { connector: "jira" });
        assert.deepEqual(requestFor("logs"), { connector: "logs" });
        assert.deepEqual(requestFor("mongo:staging"), { connector: "mongo", environment: "staging" });
        assert.deepEqual(requestFor("mongo:prod-eu_1.2"), { connector: "mongo", environment: "prod-eu_1.2" });
    });

    test("is otherwise not one that can be tested", () => {
        for (const id of [
            "git",
            "workflow",
            "api",
            "transports:relay",
            "mongo",
            "mongo:",
            "jira:staging",
            "logs:prod",
            "mongo:a b",
            "Jira",
            "",
        ]) {
            assert.equal(requestFor(id), undefined, id);
        }
    });
});

describe("testing a connection", () => {
    test("starts the gateway with --probe and the config folder, sends the request, and returns its one line", async () => {
        const m = machine();
        const entry = standIn(
            m,
            "console.log(JSON.stringify({ ok: true, summary: 'Signed in as Dana', environment: 'external', ms: 41.6, saw: { argv, request } }));",
        );
        const result = await testConnection(contextOf(m), "jira", { entry });
        assert.deepEqual(result, { ok: true, summary: "Signed in as Dana", environment: "external", ms: 42, at: AT });
        const echo = await testConnection(contextOf(m), "mongo:staging", {
            entry: standIn(
                m,
                "console.log(JSON.stringify({ ok: false, summary: argv.join(' '), detail: request, ms: 3 }));",
                "echo.mjs",
            ),
        });
        assert.equal(echo.ok, false);
        assert.equal(echo.summary, `--probe --config-dir ${m.configDir}`);
        assert.deepEqual(JSON.parse(echo.detail as string), { connector: "mongo", environment: "staging" });
    });

    test("gives the program the person's environment and the folder the command ran in", async () => {
        const m = machine();
        m.env.ORDERS_TOKEN = "from-the-environment";
        const entry = standIn(
            m,
            "console.log(JSON.stringify({ ok: true, summary: process.env.ORDERS_TOKEN + ' in ' + process.cwd(), ms: 1 }));",
        );
        const result = await testConnection(contextOf(m), "logs", { entry });
        assert.equal(result.summary, `from-the-environment in ${m.cwd}`);
    });

    test("reads the last line, so a notice before it does no harm", async () => {
        const m = machine();
        const entry = standIn(
            m,
            "console.log('a notice'); console.log(JSON.stringify({ ok: true, summary: 'Reached it', ms: 5 })); console.log('');",
        );
        assert.equal((await testConnection(contextOf(m), "logs", { entry })).summary, "Reached it");
    });

    test("is not offered for an id it does not know, and starts nothing for it", async () => {
        const m = machine();
        const entry = standIn(m, "console.log(JSON.stringify({ ok: true, summary: 'ran', ms: 1 }));");
        for (const id of ["git", "mongo", "transports:relay"]) {
            assert.deepEqual(await testConnection(contextOf(m), id, { entry }), {
                ok: false,
                summary: "This connection cannot be tested yet.",
                at: AT,
            });
        }
    });

    test("keeps what the program says short, and drops what is not a result", async () => {
        const m = machine();
        const long = await testConnection(contextOf(m), "jira", {
            entry: standIn(
                m,
                "console.log(JSON.stringify({ ok: false, summary: 'x'.repeat(2000), detail: 'y'.repeat(2000), ms: -4 }));",
            ),
        });
        assert.equal(long.summary.length, 500);
        assert.equal(long.detail?.length, 500);
        assert.equal("ms" in long, false, "a negative time is left out");
        const bad = [
            "console.log('not json');",
            "console.log(JSON.stringify({ ok: 'yes', summary: 'x' }));",
            "console.log(JSON.stringify({ ok: true }));",
            "console.log(JSON.stringify({ ok: true, summary: '  ' }));",
            "console.log(JSON.stringify([1]));",
            "console.log('null');",
            "",
        ];
        for (const [index, body] of bad.entries()) {
            const result = await testConnection(contextOf(m), "jira", { entry: standIn(m, body, `bad-${index}.mjs`) });
            assert.deepEqual(result, { ok: false, summary: "The test could not run.", at: AT }, body);
        }
    });

    test("says only that it could not run when the program fails, and shows none of its error output", async () => {
        const m = machine();
        const entry = standIn(m, "console.error('/home/dev/.config/jig token=SECRET-VALUE'); process.exit(3);");
        const result = await testConnection(contextOf(m), "jira", { entry });
        assert.deepEqual(result, { ok: false, summary: "The test could not run.", at: AT });
        const noisy = standIn(
            m,
            "console.error('token=SECRET-VALUE'); console.log(JSON.stringify({ ok: true, summary: 'Fine', ms: 1 }));",
            "noisy.mjs",
        );
        const fine = await testConnection(contextOf(m), "jira", { entry: noisy });
        assert.ok(fine.ok);
        assert.ok(!JSON.stringify(fine).includes("SECRET-VALUE"));
    });

    test("ends a program that does not answer in time", async () => {
        const m = machine();
        const entry = standIn(m, "await new Promise((resolve) => setTimeout(resolve, 60_000));");
        const started = Date.now();
        const result = await testConnection(contextOf(m), "jira", { entry, timeoutMs: 300 });
        assert.deepEqual(result, { ok: false, summary: "No answer within 1 second.", at: AT });
        assert.ok(Date.now() - started < 10_000);
    });

    test("ends a program that prints far too much", async () => {
        const m = machine();
        const entry = standIn(
            m,
            "process.stdout.write('x'.repeat(100_000)); await new Promise((resolve) => setTimeout(resolve, 60_000));",
        );
        const result = await testConnection(contextOf(m), "jira", { entry, timeoutMs: 20_000 });
        assert.deepEqual(result, { ok: false, summary: "The test could not run.", at: AT });
    });

    test("says so when there is no gateway program to start", async () => {
        const m = machine();
        const missing = await testConnection(contextOf(m), "jira", { entry: path.join(m.root, "nowhere.mjs") });
        assert.deepEqual(missing, { ok: false, summary: "The test could not run.", at: AT });
        const none = await testConnection(contextOf(m), "jira", { find: () => undefined });
        assert.deepEqual(none, {
            ok: false,
            summary: "This install has no gateway program to test with, so it cannot test connections.",
            at: AT,
        });
    });
});

describe("the gateway program's place", () => {
    test("is the OpenCode adapter's build when the CLI runs from the sources, and absent when nothing is built there", () => {
        const found = gatewayEntry();
        if (found !== undefined) {
            assert.ok(existsSync(found));
            assert.equal(path.basename(found), "jig-gateway.mjs");
            assert.ok(found.endsWith(path.join("adapters", "opencode", "dist", "jig-gateway.mjs")), found);
        }
    });

    test("is beside the bundled CLI when its plugin bundle is there", () => {
        const m = machine();
        m.put(path.join(m.root, "dist", "jig-plugin.js"), "");
        m.put(path.join(m.root, "dist", "jig-gateway.mjs"), "");
        assert.equal(
            gatewayEntry(`file://${path.join(m.root, "dist", "jig.mjs")}`),
            path.join(m.root, "dist", "jig-gateway.mjs"),
        );
        assert.equal(gatewayEntry(`file://${path.join(m.root, "other", "jig.mjs")}`), undefined);
    });
});

describe("the workbench's source", () => {
    test("has the test, and answers through the gateway program the context names", async () => {
        const m = machine();
        const entry = standIn(
            m,
            "console.log(JSON.stringify({ ok: true, summary: 'Reached the log store.', ms: 7 }));",
        );
        const ui = await import("@clawdbuilder/jig-ui");
        const source = createUiSource(contextOf(m, entry), ui);
        assert.equal(typeof source.testConnection, "function");
        assert.deepEqual(await source.testConnection?.("logs"), {
            ok: true,
            summary: "Reached the log store.",
            ms: 7,
            at: AT,
        });
    });
});
