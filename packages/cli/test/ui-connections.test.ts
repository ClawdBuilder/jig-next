// The connections the workbench lists: where each value of a connector's section came from, the shape of its rows, the caps,
// and the status that carries them. (The secrets' states are in ui-connections-secrets.test.ts.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { UiConnections } from "@clawdbuilder/jig-ui";
import { connectionsOf } from "../src/ui-connections.ts";
import { ALL_BACKENDS, rowOf, sectionOf, setup, valueIn } from "./connections-support.ts";
import { machine, NOW } from "./support.ts";

describe("where a value came from", () => {
    test("is the company's, yours, or yours over the company's, by looking at both files", () => {
        const { look } = setup(
            {
                sections: {
                    mongo: { connections: { staging: { user: "builder", password: "pass:mongo/staging" } } },
                    jira: { site: "https://jira.example.com" },
                },
            },
            {
                sections: {
                    mongo: { connections: { staging: { uri: "mongodb://db.example.com", user: "agent" } } },
                    jira: { site: "https://jira.example.com" },
                },
            },
        );
        const staging = rowOf(sectionOf(look(), "mongo"), "connections.staging");
        assert.deepEqual(
            staging.values.map((one) => [one.path, one.origin]),
            [
                ["connections.staging.uri", "company"],
                ["connections.staging.user", "yours-over-company"],
                ["connections.staging.password", "yours"],
            ],
        );
        // The same value in both is yours: nothing of the company's is changed.
        assert.equal(valueIn(rowOf(sectionOf(look(), "jira"), "site"), "site").origin, "yours");
    });

    test("is not shown for a value yours removes with null", () => {
        const { look } = setup(
            { sections: { mongo: { connections: { prod: { via: null, requireIndex: true } } } } },
            {
                sections: {
                    mongo: { connections: { prod: { uri: "mongodb://db.example.com", via: { tunnel: "corp" } } } },
                },
            },
        );
        const prod = rowOf(sectionOf(look(), "mongo"), "connections.prod");
        assert.deepEqual(
            prod.values.map((one) => [one.path, one.origin]),
            [
                ["connections.prod.uri", "company"],
                ["connections.prod.requireIndex", "yours"],
            ],
        );
    });

    test("is yours over the company's for a list yours replaces, and a text yours turns into an object", () => {
        const { look } = setup(
            { sections: { git: { base: { name: "main" }, labels: ["a"] } } },
            { sections: { git: { base: "develop", labels: ["a", "b"] } } },
        );
        const git = sectionOf(look(), "git");
        assert.equal(valueIn(rowOf(git, "base"), "base.name").origin, "yours");
        assert.equal(valueIn(rowOf(git, "labels"), "labels").origin, "yours-over-company");
        assert.equal(valueIn(rowOf(git, "labels"), "labels").text, "a");
    });
});

describe("the sections listed", () => {
    test("are the built-in connectors' in the gateway's order, then the rest by name, and never what Plugins shows", () => {
        const connections = setup(
            {
                sections: {
                    zeta: { a: 1 },
                    ops: { a: 1 },
                    upstreams: { x: {} },
                    mongo: { a: 1 },
                    connectors: { y: "./y.mjs" },
                },
                // A section may also be written at the top level.
                git: { base: "main" },
            },
            {
                sections: {
                    alpha: { a: 1 },
                    jira: { site: "https://jira.example.com" },
                    skills: { sources: [] },
                    transports: { r: { a: 1 } },
                },
            },
        ).look();
        assert.deepEqual(
            connections.sections.map((one) => [one.name, one.connector]),
            [
                ["git", "git-forge"],
                ["jira", "jira"],
                ["mongo", "mongo"],
                ["ops", "ops"],
                ["alpha", undefined],
                ["transports", undefined],
                ["zeta", undefined],
            ],
        );
    });

    test("leave out a built-in connector that has no section, and a section that is only a null", () => {
        const { look } = setup({ sections: { mongo: null, logs: { backend: { type: "loki" } } } });
        assert.deepEqual(
            look().sections.map((one) => one.name),
            ["logs"],
        );
    });

    test("are none when there is no jig.json", () => {
        const m = machine();
        assert.deepEqual(connectionsOf(loadPolicyConfig({ file: m.files.jig }), m.env, m.home), {
            sections: [],
            environments: [
                { name: "local", kind: "local", masked: false },
                { name: "external", kind: "external", masked: false },
                { name: "production", kind: "production", masked: true },
            ],
        });
    });
});

describe("the environments listed", () => {
    test("are the built-in ones first, then the defined ones with their kind and whether results are masked", () => {
        const { look } = setup(
            { environments: { sandbox: { kind: "test" }, qa: { kind: "test", mask: true } } },
            { environments: { staging: { kind: "test" }, prod: { kind: "production" } } },
        );
        assert.deepEqual(look().environments, [
            { name: "local", kind: "local", masked: false },
            { name: "external", kind: "external", masked: false },
            { name: "production", kind: "production", masked: true },
            { name: "staging", kind: "test", masked: false },
            { name: "prod", kind: "production", masked: true },
            { name: "sandbox", kind: "test", masked: false },
            { name: "qa", kind: "test", masked: true },
        ]);
    });

    test("keep a name that is production as production, whichever file says so", () => {
        const { look } = setup(
            { environments: { staging: { kind: "production" }, prod: { kind: "test" } } },
            { environments: { staging: { kind: "test" }, prod: { kind: "production" } } },
        );
        const environments = look().environments ?? [];
        // Yours raised the company's test environment to production, and could not lower the company's production.
        assert.deepEqual(
            environments.filter((one) => one.name === "staging" || one.name === "prod"),
            [
                { name: "staging", kind: "production", masked: true },
                { name: "prod", kind: "production", masked: true },
            ],
        );
    });

    test("do not list a name nobody defined: the page counts it as production", () => {
        const { look } = setup({ sections: { jira: { site: "https://jira.example.com", environment: "typo" } } });
        assert.ok(!(look().environments ?? []).some((one) => one.name === "typo"));
    });

    test("are listed even when no section is set, and are plain JSON", () => {
        const { look } = setup({ environments: { staging: { kind: "test" } } });
        const connections = look();
        assert.deepEqual(connections.sections, []);
        assert.deepEqual(
            connections.environments?.map((one) => one.name),
            ["local", "external", "production", "staging"],
        );
        assert.deepEqual(JSON.parse(JSON.stringify(connections)), connections);
    });
});

describe("the rows of a section", () => {
    const { look } = setup({
        sections: {
            mongo: {
                connections: {
                    staging: {
                        orders: { uri: "mongodb://db.example.com/orders" },
                        billing: { uri: "mongodb://db.example.com/billing" },
                    },
                    prod: { uri: "mongodb://db2.example.com", services: { orders: "orders" }, tls: true },
                },
                access: { staging: { deny: ["billing.cards", "*.notes"] } },
            },
            jira: { site: "https://jira.example.com", auth: { type: "token", token: "pass:jira/token" } },
            workflow: { rules: [{ tool: "git", action: "push" }, { tool: "jira" }], tests: {}, flags: [] },
        },
    });

    test("are one per key, and one per entry of a map of named entries", () => {
        const connections = look();
        assert.deepEqual(
            sectionOf(connections, "mongo").rows.map((one) => one.path),
            ["connections.staging", "connections.prod", "access.staging"],
        );
        assert.deepEqual(
            sectionOf(connections, "jira").rows.map((one) => one.path),
            ["site", "auth"],
        );
    });

    test("keep several named clusters of one environment in the row of that environment", () => {
        const staging = rowOf(sectionOf(look(), "mongo"), "connections.staging");
        assert.deepEqual(
            staging.values.map((one) => [one.path, one.text]),
            [
                ["connections.staging.orders.uri", "mongodb://db.example.com/orders"],
                ["connections.staging.billing.uri", "mongodb://db.example.com/billing"],
            ],
        );
    });

    test("list the leaves with dotted paths, a list of plain values on one line, and objects of a list by position", () => {
        const connections = look();
        const prod = rowOf(sectionOf(connections, "mongo"), "connections.prod");
        assert.deepEqual(
            prod.values.map((one) => [one.path, one.text]),
            [
                ["connections.prod.uri", "mongodb://db2.example.com"],
                ["connections.prod.services.orders", "orders"],
                ["connections.prod.tls", "true"],
            ],
        );
        assert.equal(
            valueIn(rowOf(sectionOf(connections, "mongo"), "access.staging"), "access.staging.deny").text,
            "billing.cards, *.notes",
        );
        const workflow = sectionOf(connections, "workflow");
        assert.deepEqual(
            rowOf(workflow, "rules").values.map((one) => [one.path, one.text]),
            [
                ["rules.0.tool", "git"],
                ["rules.0.action", "push"],
                ["rules.1.tool", "jira"],
            ],
        );
        // An empty object or list is still a value, so the row is not blank.
        assert.equal(valueIn(rowOf(workflow, "tests"), "tests").text, "(empty)");
        assert.equal(valueIn(rowOf(workflow, "flags"), "flags").text, "(empty)");
    });
});

describe("the caps", () => {
    test("a row shows 40 values and says how many it left out, and a section 60 rows", () => {
        const wide = Object.fromEntries(
            Array.from({ length: 45 }, (_, index) => [`key${String(index).padStart(2, "0")}`, index]),
        );
        const many = Object.fromEntries(
            Array.from({ length: 70 }, (_, index) => [`env${index}`, { uri: "mongodb://db.example.com" }]),
        );
        const { look } = setup({
            sections: { mongo: { connections: many, access: { staging: wide } } },
            secrets: { backends: ALL_BACKENDS },
        });
        const mongo = sectionOf(look(), "mongo");
        const rows = mongo.rows.map((one) => one.path);
        assert.equal(rows.length, 61);
        assert.equal(rows[0], "connections.env0");
        assert.equal(rows[59], "connections.env59");
        assert.deepEqual(mongo.rows[60], {
            path: "…",
            values: [{ path: "…", text: "11 more rows not shown", origin: "yours" }],
        });

        const { look: lookWide } = setup({ sections: { mongo: { access: { staging: wide } } } });
        const staging = rowOf(sectionOf(lookWide(), "mongo"), "access.staging");
        assert.equal(staging.values.length, 41);
        assert.equal(staging.values[39]?.path, "access.staging.key39");
        assert.deepEqual(staging.values[40], { path: "…", text: "5 more values not shown", origin: "yours" });
    });

    test("a secret pasted into the part that was cut off is still a problem, up to twenty of them and a count of the rest", () => {
        const wide: Record<string, unknown> = Object.fromEntries(
            Array.from({ length: 45 }, (_, index) => [`key${index}`, index]),
        );
        for (let index = 0; index < 25; index++) wide[`pw${index}`] = { password: `value-${index}` };
        const { look } = setup({ sections: { mongo: { access: { staging: wide } } } });
        const mongo = sectionOf(look(), "mongo");
        assert.equal(mongo.problems.length, 21);
        assert.equal(
            mongo.problems[0],
            "mongo.access.staging.pw0.password: holds a value where a secret reference belongs",
        );
        assert.equal(mongo.problems[20], "mongo: 5 more values hold a value where a secret reference belongs");
        assert.ok(!JSON.stringify(mongo).includes("value-0"));
    });

    test("a long text is cut to 200 characters, and an address's user is still removed first", () => {
        const long = `https://agent:s3cr3t@db.example.com/${"x".repeat(400)}`;
        const { look } = setup({ sections: { mongo: { connections: { staging: { uri: long } } } } });
        const text = valueIn(rowOf(sectionOf(look(), "mongo"), "connections.staging"), "connections.staging.uri").text;
        assert.equal(text.length, 200);
        assert.ok(text.startsWith("https://•••@db.example.com/xxx"));
        assert.ok(text.endsWith("…"));
    });

    test("nesting past ten levels is not followed", () => {
        let deep: unknown = "end";
        for (let index = 0; index < 15; index++) deep = { next: deep };
        const { look } = setup({ sections: { mongo: { connections: { staging: deep } } } });
        const values = rowOf(sectionOf(look(), "mongo"), "connections.staging").values;
        assert.equal(values.length, 1);
        assert.equal(values[0]?.text, "(too deep to show)");
    });
});

describe("the workbench's status", () => {
    test("carries the connections, and its revision changes when a secret it looked at appears", async () => {
        const { createUiSource } = await import("../src/ui-source.ts");
        const { createContext } = await import("../src/context.ts");
        const ui = await import("@clawdbuilder/jig-ui");
        const m = machine();
        const store = path.join(m.root, "store");
        m.settings({
            secrets: { pass: { storeDir: store } },
            sections: { mongo: { connections: { staging: { password: "pass:mongo/staging" } } } },
        });
        const source = createUiSource(
            createContext({ env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => NOW }, undefined),
            ui,
        );
        const first = await source.status();
        const mongo = sectionOf(first.connections as UiConnections, "mongo");
        assert.equal(mongo.connector, "mongo");
        assert.equal(
            valueIn(rowOf(mongo, "connections.staging"), "connections.staging.password").secret?.state,
            "missing",
        );
        const before = await source.revision();
        assert.deepEqual(await source.revision(), before);
        m.put(path.join(store, "mongo", "staging.gpg"), "x");
        const after = await source.revision();
        assert.notEqual(after.status, before.status);
        assert.deepEqual([after.tickets, after.trace], [before.tickets, before.trace]);
        const again = await source.status();
        assert.equal(
            valueIn(
                rowOf(sectionOf(again.connections as UiConnections, "mongo"), "connections.staging"),
                "connections.staging.password",
            ).secret?.state,
            "found",
        );
    });

    test("is plain JSON, which is all the page is given", async () => {
        const { look } = setup({
            sections: { mongo: { connections: { staging: { uri: "mongodb://db.example.com" } } } },
        });
        const connections = look();
        assert.deepEqual(JSON.parse(JSON.stringify(connections)), connections);
    });
});

describe("what the module loads", () => {
    test("no child process: a secret is only looked at, never fetched", () => {
        const source = readFileSync(path.join(import.meta.dirname, "../src/ui-connections.ts"), "utf8");
        const imports = [...source.matchAll(/^import [^;]*? from "([^"]+)";/gms)].map((match) => match[1]);
        assert.ok(
            !imports.some((name) => /child_process|node:(http|https|net|tls|dns)/.test(name ?? "")),
            imports.join(", "),
        );
        assert.doesNotMatch(source, /child_process|\bspawn\b|\bexecFile\b|\breadFileSync\b|\bopenSync\b/);
    });
});
