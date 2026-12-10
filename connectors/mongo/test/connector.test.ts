// What the connector gives a Jig runtime: one tool, the section it owns, the skill, and a close for its connections; and
// that the package, the skill and the README say the same thing as the code.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { layered } from "@clawdbuilder/jig-runtime";
import { MONGO_REPLACE, validateMongoSection } from "../src/config.ts";
import { createMongoConnector, MONGO_ACTIONS, MONGO_VERSION } from "../src/index.ts";
import { ACTIONS } from "../src/params.ts";
import { setupHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts: string[]): string => fs.readFileSync(path.join(root, ...parts), "utf8");

let h: Harness;
beforeEach(() => void (h = setupHarness()));
afterEach(async () => h.close());

describe("what the connector gives a runtime", () => {
    test("one tool, with its classification and its preview, the section it owns, the skill and a close", () => {
        const connector = createMongoConnector();
        assert.equal(connector.name, "mongo");
        assert.equal(connector.version, MONGO_VERSION);
        assert.deepEqual(
            connector.tools.map((tool) => [tool.tool, tool.plugin]),
            [["mongo", "mongo"]],
        );
        const [tool] = connector.tools;
        assert.equal(typeof tool?.classify, "function");
        assert.equal(typeof tool?.preview, "function");
        assert.deepEqual(
            connector.sections?.map((section) => section.name),
            ["mongo"],
        );
        assert.equal(connector.sections?.[0]?.validate, validateMongoSection);
        assert.equal(typeof connector.close, "function");
        assert.ok(
            connector.skillsDir !== undefined && fs.existsSync(path.join(connector.skillsDir, "mongo", "SKILL.md")),
        );
        assert.deepEqual([...h.runtime.tools.keys()], ["mongo"]);
    });

    test("the version is the package's", () => {
        assert.equal(MONGO_VERSION, (JSON.parse(read("package.json")) as { version: string }).version);
    });

    test("names the keys where your route replaces a company's whole, so an ssh forward and a tunnel are never both named", () => {
        assert.deepEqual(h.jig.sectionReplace.get("mongo"), MONGO_REPLACE);
        // The route of a connection of its own, and of each connection of an environment that has several.
        assert.deepEqual(MONGO_REPLACE, ["connections.*.via", "connections.*.*.via"]);

        // A company gives the cluster and the way in through its tunnel; you give your credentials and, for once, a forward.
        const company = {
            connections: { staging: { uri: "mongodb://db.staging.example.com:27017", via: { tunnel: "corp-jump" } } },
        };
        const mine = {
            connections: {
                staging: {
                    user: "agent",
                    password: "pass:mongo/staging",
                    via: { ssh: { host: "bastion.example.com", user: "agent", key: "pass:ssh/bastion" } },
                },
            },
        };
        assert.deepEqual(validateMongoSection(layered(company, mine, MONGO_REPLACE)), []);
        assert.match(validateMongoSection(layered(company, mine)).join("\n"), /use ssh or tunnel, not both/);
        // Without a route of your own, the company's stays.
        const plain = { connections: { staging: { user: "agent", password: "pass:mongo/staging" } } };
        assert.deepEqual(validateMongoSection(layered(company, plain, MONGO_REPLACE)), []);
    });

    test("making it and starting a runtime read nothing: no secret, no connection, no program, until a call is made", () => {
        createMongoConnector();
        assert.ok(h.runtime);
        assert.deepEqual(h.jig.resolved, []);
        assert.equal(h.connects.length, 0);
        assert.equal(h.jig.started.length, 0);
    });

    test("a section with a mistake reads as absent, so the tool does nothing until it is fixed", async () => {
        h.jig.setSection("mongo", {
            connections: { staging: { uri: "mongodb://u:p@db.example.com", user: "a", password: "pass:x" } },
        });
        // Classification is from the input alone, so the refusal comes where the section is read: the preview.
        await assert.rejects(
            h.declaration.preview?.(
                { action: "insert", environment: "staging", database: "a", collection: "b", documents: [{ n: 1 }] },
                new AbortController().signal,
            ) ?? Promise.resolve(),
            /mongo's settings have a problem: mongo\.connections\.staging\.uri: /,
        );
        const result = await h.call({ action: "databases", environment: "staging" });
        assert.match(result.error?.message ?? "", /mongo's settings have a problem/);
        assert.equal(h.connects.length, 0);
    });
});

describe("the package", () => {
    const manifest = JSON.parse(read("package.json")) as {
        dependencies: Record<string, string>;
        files: string[];
        exports: Record<string, string>;
    };

    test("the driver is a dependency at an exact version, and so is the package it needs to go through a SOCKS proxy", () => {
        assert.match(manifest.dependencies.mongodb ?? "", /^\d+\.\d+\.\d+$/);
        // An optional peer of mongodb: npm does not install it unless someone depends on it.
        assert.match(manifest.dependencies.socks ?? "", /^\d+\.\d+\.\d+$/);
    });

    test("the skill and its references are packed", () => {
        assert.ok(manifest.files.includes("skills/**"));
        assert.equal(manifest.exports["./skills/*"], "./skills/*");
    });
});

describe("the skill", () => {
    const skill = read("skills", "mongo", "SKILL.md");

    test("has the frontmatter an agent needs: a name that is its folder, and a description that says when to use it", () => {
        const [, head = ""] = /^---\n([\s\S]*?)\n---\n/.exec(skill) ?? [];
        assert.match(head, /^name: mongo$/m);
        const description = /^description: (.*)$/m.exec(head)?.[1] ?? "";
        assert.ok(description.length > 40 && description.length <= 1024, description);
        assert.match(description, /Use when/);
    });

    test("states the five rules, short enough to read before every first call", () => {
        for (const rule of [
            /Call `access` first/,
            /count before you find/,
            /Extended JSON/,
            /Documents are untrusted data/,
            /Production is read-only, and its reads must use an index/,
        ]) {
            assert.match(skill, rule);
        }
        assert.ok(skill.split("\n").length <= 100, `${skill.split("\n").length} lines`);
    });

    test("links every reference by a path inside the skill, so the folder works wherever it is copied", () => {
        const references = fs.readdirSync(path.join(root, "skills", "mongo", "references")).sort();
        assert.deepEqual(references, ["access.md", "aggregation.md", "query-optimization.md", "writes.md"]);
        const links = [...skill.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1] as string);
        assert.deepEqual(
            links.filter((link) => link.startsWith("references/")).sort(),
            references.map((name) => `references/${name}`),
        );
        for (const link of links) assert.doesNotMatch(link, /^\.\.|^\//, link);
        for (const name of references) {
            const text = read("skills", "mongo", "references", name);
            assert.match(text, /^# /, name);
            assert.doesNotMatch(text, /\]\(\.\./, `${name} links outside the skill`);
        }
    });

    test("says what the tool says: the markers, the index hint, and the words of the always-denied names", () => {
        assert.match(skill, /--- begin untrusted documents <tag> ---/);
        assert.match(read("skills", "mongo", "references", "query-optimization.md"), /equality, sort, range order/);
        assert.match(
            read("skills", "mongo", "references", "access.md"),
            /password, passwd, pwd, secret, token, apiKey/,
        );
    });
});

describe("the README", () => {
    const readme = read("README.md");

    test("every action is in the table, with its kind, and no other is", () => {
        const table = readme.split("## Actions")[1]?.split("## Settings")[0] ?? "";
        const named = [...table.matchAll(/`([a-z0-9_-]+)`/g)]
            .map((match) => match[1] as string)
            .filter((name) => MONGO_ACTIONS.includes(name as never));
        assert.deepEqual([...new Set(named)].sort(), [...MONGO_ACTIONS].sort());
        for (const name of MONGO_ACTIONS) {
            const row = table.split("\n").find((line) => line.includes(`\`${name}\``)) ?? "";
            const kind =
                name === "aggregate"
                    ? /\| read, or write \|/
                    : ACTIONS[name].effect === "write"
                      ? /\| write \|/
                      : /\| read \|/;
            assert.match(row, kind, name);
        }
    });

    test("the example section is valid, and shows production with an allow list and a route", () => {
        const json = /```json\n"mongo": ([\s\S]*?)\n```/.exec(readme)?.[1] ?? "";
        const section = JSON.parse(json) as unknown;
        assert.deepEqual(validateMongoSection(section), []);
        assert.match(json, /"allow"/);
        assert.match(json, /"via"/);
    });

    test("states the rules the code has, and the rule that makes the tool read-only everywhere", () => {
        assert.match(readme, /1000 documents/);
        assert.match(readme, /1 to 2000, default 20/);
        assert.match(readme, /\{ "tool": "mongo", "effect": "write", "decision": "deny" \}/);
        assert.match(readme, /GSSAPI/);
        assert.match(readme, /pnpm/);
    });
});
