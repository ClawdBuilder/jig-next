// The connector as data: one tool and one section, a skill folder, made fresh for each runtime. Without an "api" section
// every call is refused with what to add.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { JigApi } from "@clawdbuilder/jig-protocol";
import * as api from "../src/index.ts";
import { API_ACTIONS, API_VERSION, createApiConnector } from "../src/index.ts";
import { installFakeJig } from "./support/fake-jig.ts";

const manifest = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as {
    name: string;
    version: string;
};

describe("the connector", () => {
    test("has one tool and one section, both named api, and the package's version", () => {
        const connector = createApiConnector();
        assert.equal(connector.name, "api");
        assert.equal(connector.version, API_VERSION);
        assert.equal(manifest.name, "@clawdbuilder/jig-api");
        assert.equal(manifest.version, API_VERSION);
        assert.deepEqual(
            connector.tools.map((tool) => tool.tool),
            ["api"],
        );
        assert.deepEqual(
            connector.sections?.map((section) => section.name),
            ["api"],
        );
        assert.equal(connector.close, undefined, "it holds nothing open");
    });

    test("its skill is in its skills folder", () => {
        const { skillsDir } = createApiConnector();
        assert.ok(skillsDir !== undefined);
        assert.ok(fs.existsSync(path.join(skillsDir, "api", "SKILL.md")));
    });

    test("takes one runtime: a second one is refused, the same one again is not", () => {
        const connector = createApiConnector();
        const first = {} as JigApi;
        connector.register?.(first);
        connector.register?.(first);
        assert.throws(
            () => connector.register?.({} as JigApi),
            /^Error: api: make one connector for each runtime with createApiConnector\(\)$/,
        );
    });

    test("its input is a plain JSON Schema that names every action, refresh among them", () => {
        const [tool] = createApiConnector().tools;
        assert.ok(tool);
        const input = tool.input as {
            type: string;
            required: string[];
            additionalProperties: boolean;
            properties: Record<string, { enum?: string[] }>;
        };
        assert.equal(input.type, "object");
        assert.deepEqual(input.required, ["action"]);
        assert.equal(input.additionalProperties, false);
        assert.deepEqual(input.properties.action?.enum, [...API_ACTIONS]);
        assert.deepEqual(
            [...API_ACTIONS],
            ["list", "show", "run", "run_folder", "call", "postman_environments", "refresh"],
        );
        assert.equal(tool.sequential, true, "one call at a time: a write is done before the read that checks it");
    });

    test("the section's check accepts a smallest section and names a mistake", () => {
        const [section] = createApiConnector().sections ?? [];
        assert.ok(section?.validate);
        assert.deepEqual(section.validate({ collections: { orders: { http: "/work/orders" } } }), []);
        assert.match(section.validate({ collections: {}, allowPlainLocal: true }).join("\n"), /allowPlainLocal/);
        assert.ok(section.setup, "it can be set up with questions");
    });

    test("the package exports what its index names", () => {
        assert.deepEqual(Object.keys(api).sort(), [
            "API_ACTIONS",
            "API_VERSION",
            "createApiConnector",
            "readApi",
            "readKey",
            "settingsOf",
            "validateApi",
        ]);
    });
});

describe("in a runtime", () => {
    test("without an api section, a call is invalid input that says what to add", async () => {
        const jig = installFakeJig(() => [createApiConnector()]);
        try {
            const request = { callId: "c1", tool: "api", input: { action: "list" }, cwd: jig.root };
            assert.equal((await jig.runtime.assess(request)).decision, "deny", "nobody is asked");
            const result = await jig.runtime.executeCall({ ...request, callId: "c2" });
            assert.equal(result.isError, true);
            assert.equal(result.errorKind, "invalid");
            assert.match(
                result.text,
                /api is not set up: ask the person to add an "api" section with "collections" to jig\.json/,
            );
        } finally {
            await jig.remove();
        }
    });
});
