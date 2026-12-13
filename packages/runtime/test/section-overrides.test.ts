// A runtime told to read some sections as drafts: the connector sees them as the person's own, the file stays as it is,
// the company's defaults and locks still apply, and a draft may not stand in for one of Jig's own keys.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { ConnectorModule } from "@clawdbuilder/jig-protocol";
import { isPolicyKey } from "@clawdbuilder/jig-runtime";
import { ordersConnector, world } from "./support.ts";

/** The orders connector, with a probe that says what limit it was given and what the section's own check said. */
function reading(): ConnectorModule {
    const base = ordersConnector();
    return {
        ...base,
        probe: {
            tool: "orders",
            environment: () => "staging",
            run: async (_target, api) => {
                const section = api.config.section("orders") as { limit?: number; baseUrl?: string } | undefined;
                const said = api.config.problems("orders");
                return section === undefined
                    ? { ok: false, summary: `The orders settings are not valid: ${said.join("; ")}` }
                    : { ok: true, summary: `limit ${section.limit}`, detail: String(section.baseUrl) };
            },
        },
    };
}

describe("sectionOverrides", () => {
    test("reads the draft in place of the person's section, and leaves the file as it was", async () => {
        const made = world();
        const before = readFileSync(path.join(made.configDir, "jig.json"), "utf8");
        const runtime = made.runtime({ connectors: [reading()], sectionOverrides: { orders: { limit: 99 } } });
        const outcome = await runtime.probe("orders", {});
        assert.deepEqual([outcome.ok, outcome.summary], [true, "limit 99"]);
        assert.equal(
            outcome.detail,
            "https://api.staging.example.com",
            "the company's default still lies under the draft",
        );
        assert.equal(readFileSync(path.join(made.configDir, "jig.json"), "utf8"), before);
    });

    test("is not read from the file, and a section the file does not have can be a draft", async () => {
        const made = world({ extends: "./company.json" });
        // The company's section holds a limit, but with no file of the person's own, a draft is the only own section.
        const drafted = made.runtime({ connectors: [reading()], sectionOverrides: { orders: { limit: 3 } } });
        assert.equal((await drafted.probe("orders", {})).summary, "limit 3");
        const plain = made.runtime({ connectors: [reading()] });
        assert.equal(
            (await plain.probe("orders", {})).summary,
            "limit 5",
            "without a draft the company's own value is read",
        );
    });

    test("an invalid draft comes back as the section's own problems, in plain words", async () => {
        const made = world();
        const runtime = made.runtime({ connectors: [reading()], sectionOverrides: { orders: { limit: "many" } } });
        const outcome = await runtime.probe("orders", {});
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /orders\.limit: must be a number/);
    });

    test("holds a draft to the company's locks, as the file is", async () => {
        const made = world();
        writeFileSync(
            path.join(made.configDir, "company.json"),
            JSON.stringify({
                environments: { staging: { kind: "test" } },
                secrets: { backends: ["env"] },
                locks: ["orders.baseUrl"],
                orders: { baseUrl: "https://api.staging.example.com", limit: 5 },
            }),
        );
        const fine = made.runtime({ connectors: [reading()], sectionOverrides: { orders: { limit: 7 } } });
        assert.deepEqual(fine.config.problems, []);
        const broken = made.runtime({
            connectors: [reading()],
            sectionOverrides: { orders: { baseUrl: "https://mine.example.com" } },
        });
        assert.match(
            broken.config.problems.map((one) => one.message).join("\n"),
            /sets "orders\.baseUrl", which a company file locks/,
        );
    });

    test("refuses a name that is one of Jig's own keys", () => {
        const made = world();
        assert.equal(isPolicyKey("rules"), true);
        assert.equal(isPolicyKey("orders"), false);
        for (const name of ["rules", "secrets", "locks", "environments", "sections"]) {
            assert.throws(
                () => made.runtime({ sectionOverrides: { [name]: {} } }).config,
                new RegExp(`"${name}" is Jig's own key`),
            );
        }
    });
});
