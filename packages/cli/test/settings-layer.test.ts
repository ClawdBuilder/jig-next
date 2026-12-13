// How the CLI lays a person's section over a company's, as the page shows it and the form reads it: objects merge key by key,
// but a sign-in of the person's stands alone and keys that exclude each other leave out the company's. The runtime lays the
// sections the same way from each connector's own words; the CLI may not import a connector, so it has the policy package's
// copy of those words (held to the connectors in adapters/claude-code). This holds the CLI to the runtime's layering.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CHOICES, REPLACED_WHOLE } from "@clawdbuilder/jig-policy";
import { layered } from "@clawdbuilder/jig-runtime";
import type { UiConnectionForm } from "../../ui/src/types.ts";
import { effectiveValues } from "../../ui/web/src/connection-edit.ts";
import { layer, rulesOf } from "../src/settings.ts";

/** `value` at a path of names, as nested objects. */
const nest = (names: readonly string[], value: unknown): unknown =>
    names.reduceRight<unknown>((inner, name) => ({ [name]: inner }), value);

const sectionsOfTables = [
    ...new Set(
        [...REPLACED_WHOLE, ...CHOICES.map((choice) => choice.parent)].map((path) => path.split(".")[0] as string),
    ),
];

describe("the CLI's layering follows the runtime's", () => {
    test("knows which sections have rules, and where they sit", () => {
        assert.deepEqual(rulesOf("jira"), { replace: [["auth"]], choices: [] });
        assert.deepEqual(rulesOf("logs"), {
            replace: [["backend", "auth"]],
            choices: [{ parent: ["backend"], keys: ["auth", "transport"] }],
        });
        assert.deepEqual(rulesOf("workflow"), { replace: [], choices: [] });
        assert.ok(rulesOf("mongo").replace.some((path) => path.join(".") === "connections.*.via"));
    });

    for (const name of sectionsOfTables) {
        test(`${name}: an object of the person's where the section says it replaces stands alone, as the runtime has it`, () => {
            const replace = REPLACED_WHOLE.filter((path) => path.startsWith(`${name}.`)).map((path) =>
                path.slice(name.length + 1),
            );
            const oneOf = CHOICES.filter((choice) => choice.parent.startsWith(name)).map((choice) =>
                choice.keys.map((key) => [choice.parent.slice(name.length + 1), key].filter(Boolean).join(".")),
            );
            for (const path of replace) {
                const names = path.split(".").map((part) => (part === "*" ? "x" : part));
                const theirs = nest(names, { one: 1, two: { deep: 2 } });
                const mine = nest(names, { three: 3 });
                const said = layered(theirs, mine, replace, oneOf);
                assert.deepEqual(layer(theirs, mine, rulesOf(name)), said, `${name}.${path}`);
                assert.deepEqual(said, mine, "the person's object alone");
                // The company's own siblings stay beside it.
                const beside = { keep: true, ...(theirs as object) };
                assert.deepEqual(layer(beside, mine, rulesOf(name)), layered(beside, mine, replace, oneOf));
            }
        });
    }

    test("keys that exclude each other: the one the person sets leaves out the company's others", () => {
        const theirs = {
            backend: { url: "https://search.example.com:9200", auth: { apiKey: "pass:co/es" }, transport: "relay" },
        };
        const replace = ["backend.auth"];
        const oneOf = [["backend.auth", "backend.transport"]];
        for (const mine of [
            { backend: { auth: { token: "pass:me/es" } } },
            { backend: { transport: "mine" } },
            { backend: { url: "https://other.example.com:9200" } },
            { backend: { auth: { token: "pass:me/es" }, transport: "mine" } },
            { backend: { auth: null } },
        ]) {
            assert.deepEqual(
                layer(theirs, mine, rulesOf("logs")),
                layered(theirs, mine, replace, oneOf),
                JSON.stringify(mine),
            );
        }
        assert.deepEqual(layer(theirs, { backend: { auth: { token: "pass:me/es" } } }, rulesOf("logs")), {
            backend: { url: "https://search.example.com:9200", auth: { token: "pass:me/es" } },
        });
    });

    test("without rules it is the plain merge: objects key by key, a null removes, anything else replaces", () => {
        assert.deepEqual(layer({ a: { x: 1 }, b: 2 }, { a: { y: 3 }, b: null }), { a: { x: 1, y: 3 } });
        assert.deepEqual(layer({ a: [1] }, { a: [2] }), { a: [2] });
        assert.deepEqual(layer({ a: 1 }, undefined), { a: 1 });
    });

    test("the workbench form reads what is in effect the same way", () => {
        const form = (
            connector: "jira" | "logs",
            values: Record<string, unknown>,
            defaults: Record<string, unknown>,
        ): UiConnectionForm => ({
            connector,
            exists: true,
            own: false,
            values,
            defaults,
            locked: [],
            environments: [],
            secretBackends: [],
        });
        const jira = { site: "https://j.example.com", environment: "e", auth: { transport: "relay", extra: 1 } };
        for (const mine of [
            {},
            { site: "https://k.example.com" },
            { auth: { token: "pass:me/t" } },
            { environment: null },
        ]) {
            assert.deepEqual(
                effectiveValues(form("jira", mine, jira)),
                layered(jira, mine, ["auth"], []),
                JSON.stringify(mine),
            );
        }
        const logs = {
            backend: { url: "https://s.example.com", auth: { apiKey: "pass:co/k" }, transport: "relay" },
            environments: { prod: { index: "p", jigEnvironment: "prod" }, dev: { index: "d" } },
        };
        for (const mine of [
            {},
            { backend: { auth: { token: "pass:me/t" } } },
            { backend: { transport: "mine" } },
            { backend: { url: "https://o.example.com" } },
            { environments: { dev: { index: "d2" }, qa: { index: "q" } } },
        ]) {
            assert.deepEqual(
                effectiveValues(form("logs", mine, logs)),
                layered(logs, mine, ["backend.auth"], [["backend.auth", "backend.transport"]]),
                JSON.stringify(mine),
            );
        }
    });
});
