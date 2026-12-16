// Connectors from outside: named in `jig.json`, resolved beside it, and one that breaks leaves the rest working.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { connectorProblem, loadConnectorModule } from "@clawdbuilder/jig-gateway";
import { ordersConnector, run, status, world } from "./support.ts";

/** A connector as a file of its own, with no import. */
const source = (name: string, how: "connector" | "default" | "createConnector"): string => {
    const value = `{ name: "${name}", version: "1.0.0", tools: [{ tool: "${name}", plugin: "${name}", label: "${name}",
        description: "Reads.", input: { type: "object" }, classify: () => ({ environment: "local", effect: "read" }),
        execute: async () => ({ text: "from ${name}" }) }] }`;
    if (how === "connector") return `export const connector = ${value};\n`;
    if (how === "default") return `export default ${value};\n`;
    return `export async function createConnector() { return ${value}; }\n`;
};

describe("connectors from outside", () => {
    test("load from paths and packages beside jig.json, however they are exported", async () => {
        const connectors = {
            named: "./named.mjs",
            fallback: "./fallback.mjs",
            made: "./made.mjs",
            packaged: "example-orders-connector",
        };
        const made = world({ extends: "./company.json", connectors });
        const put = (file: string, text: string): void => {
            mkdirSync(path.dirname(path.join(made.configDir, file)), { recursive: true });
            writeFileSync(path.join(made.configDir, file), text);
        };
        put("named.mjs", source("named", "connector"));
        put("fallback.mjs", source("fallback", "default"));
        put("made.mjs", source("made", "createConnector"));
        const installed = "node_modules/example-orders-connector";
        put(`${installed}/package.json`, '{ "name": "example-orders-connector", "main": "index.mjs" }');
        put(`${installed}/index.mjs`, source("packaged", "connector"));
        const gateway = await made.gateway();
        assert.deepEqual(gateway.notes, []);
        assert.deepEqual(
            gateway.entries.map((entry) => entry.name),
            ["jig", "named", "fallback", "made", "packaged"],
        );
        assert.equal((await run(gateway, "made", {})).text, "from made");
        assert.match(await status(gateway), /connectors: set up/);
    });

    test("that break give a note each, and the rest start", async () => {
        const connectors = {
            a: "./missing.mjs",
            b: "./throws.mjs",
            c: "./shape.mjs",
            d: "./taken.mjs",
            e: "no-such-connector-package",
            f: "./good.mjs",
        };
        const made = world({ extends: "./company.json", connectors });
        const put = (file: string, text: string) => writeFileSync(path.join(made.configDir, file), text);
        put("throws.mjs", `throw new Error("broken on load");\n`);
        put("shape.mjs", 'export default { name: "x", version: "1", tools: [{ tool: "x" }] };\n');
        put("taken.mjs", source("jig", "connector"));
        put("good.mjs", source("good", "connector"));
        const gateway = await made.gateway();
        assert.deepEqual(
            gateway.entries.map((entry) => entry.name),
            ["jig", "good"],
        );
        const text = await status(gateway);
        for (const part of [
            /missing\.mjs did not load/,
            /broken on load/,
            /tools\[0\] needs plugin/,
            /connector jig did not start/,
            /no-such-connector-package did not load/,
        ]) {
            assert.match(text, part);
        }
    });

    test("that bring a kind of watch which says not how its spec is checked are named in the status", async () => {
        const made = world({ extends: "./company.json", connectors: { old: "./old.mjs" } });
        writeFileSync(
            path.join(made.configDir, "old.mjs"),
            `export default { name: "old", version: "1.0.0", tools: [], register(api) {
                api.watches.registerKind({ kind: "old-kind", plugin: "old", intervalMs: 1000, describe: () => "x", poll: async () => ({ state: {} }) });
            } };\n`,
        );
        assert.match(await status(await made.gateway()), /watch kind old-kind cannot be run: it names no tool/);
    });

    test("must have the shape of a connector", async () => {
        assert.match(connectorProblem(undefined) ?? "", /exports no connector/);
        assert.match(connectorProblem({ name: "a" }) ?? "", /name and a version/);
        assert.match(connectorProblem({ name: "a", version: "1" }) ?? "", /list of tools/);
        assert.equal(connectorProblem(ordersConnector()), undefined);
        const loaded = await loadConnectorModule("./nowhere.mjs", world().configDir);
        assert.ok("error" in loaded);
    });
});
