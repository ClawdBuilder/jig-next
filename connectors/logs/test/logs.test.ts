// The connector as data: its shape, its schema, its section of jig.json, how a runtime keeps it, and how each call is
// classified before it runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createLogsConnector, LOGS_ACTIONS, LOGS_VERSION, parseLogsConfig } from "@clawdbuilder/jig-logs";
import { validateLogsSection } from "@clawdbuilder/jig-logs";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import { BACKEND, ELASTIC, harness, LOKI, settingsWith } from "./support.ts";

const logsTool = () => {
    const [tool] = createLogsConnector().tools;
    return tool ?? assert.fail("the connector has no tool");
};

describe("the connector", () => {
    test("brings the logs tool, the logs section and its skill, at the package's version", () => {
        const connector = createLogsConnector();
        const manifest = JSON.parse(readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8"));
        assert.equal(connector.name, "logs");
        assert.equal(connector.version, LOGS_VERSION);
        assert.equal(LOGS_VERSION, manifest.version);
        assert.deepEqual(
            connector.tools.map((tool) => [tool.tool, tool.plugin]),
            [["logs", "logs"]],
        );
        const tool = logsTool();
        assert.equal(tool.masksOwnResults, undefined, "Jig masks the results");
        assert.equal(tool.preview, undefined, "a read has nothing to confirm");
        assert.equal(tool.usesFolder, undefined);
        const [section, ...others] = connector.sections ?? [];
        assert.deepEqual(others, []);
        assert.equal(section?.name, "logs");
        assert.deepEqual(section?.replace, ["backend.auth"]);
        assert.deepEqual(section?.oneOf, [["backend.auth", "backend.transport"]]);
        assert.deepEqual(
            section?.methods?.map((method) => method.id),
            ["basic", "api-key", "token", "sign-in-service", "transport"],
        );
        assert.ok((section?.setup?.items?.length ?? 0) > 0);
    });

    test("the skill has frontmatter and names no agent's own commands", () => {
        const folder = createLogsConnector().skillsDir ?? assert.fail("no skills folder");
        const skill = readFileSync(path.join(folder, "logs/SKILL.md"), "utf8");
        assert.match(skill, /^---\nname: logs\ndescription: .{20,}\n---\n/);
        for (const said of [/start narrow/i, /masked/, /"action":"sources"/]) assert.match(skill, said);
        for (const text of [skill, logsTool().description]) assert.doesNotMatch(text, /\bPi\b|jig-core|\/jig\b/);
    });

    test("the schema is plain JSON Schema that an MCP server compiles and holds calls to", async () => {
        const input = logsTool().input;
        assert.deepEqual(JSON.parse(JSON.stringify(input)), input);
        const properties = input.properties as Record<string, { enum?: string[] }>;
        assert.deepEqual(properties.action?.enum, [...LOGS_ACTIONS]);
        const schema = fromJsonSchema(input as Parameters<typeof fromJsonSchema>[0]);
        const issues = async (value: unknown) => (await schema["~standard"].validate(value)).issues;
        for (const good of [
            { action: "sources" },
            { phrase: "order 123", environment: "staging", window: "2h" },
            { action: "search", query: "a AND b", environment: "prod", size: 200, order: "desc", match: ["x"] },
        ]) {
            assert.equal(await issues(good), undefined, JSON.stringify(good));
        }
        for (const bad of [
            { action: "delete" },
            { phrase: "x", environment: "staging", index: "other-*" },
            { phrase: "x", environment: "staging", size: 201 },
            { phrase: "x", environment: "staging", window: "forever" },
            { phrase: "x", environment: "staging", match: [] },
            { phrase: "x", environment: "staging", chars: 10 },
        ]) {
            assert.ok(await issues(bad), JSON.stringify(bad));
        }
    });

    test("one connector serves one runtime", () => {
        const connector = createLogsConnector();
        const classify = () => connector.tools[0]?.classify({ phrase: "x", environment: "staging" });
        assert.throws(classify, /not registered with a Jig runtime/);
        const first = harness().runtime;
        const second = harness().runtime;
        connector.register?.(first.api);
        connector.register?.(first.api);
        assert.throws(() => connector.register?.(second.api), /make one connector for each runtime/);
        assert.throws(
            () => createRuntime({ cwd: first.api.version.toString(), env: {}, connectors: [connector] }),
            /make one connector for each runtime/,
        );
    });

    test("two runtimes classify by their own settings", () => {
        const staging = harness();
        const elsewhere = harness({
            settings: settingsWith({
                backend: BACKEND,
                environments: { staging: { index: "x-*", jigEnvironment: "live" } },
            }),
        });
        const classify = (runtime: Runtime) =>
            runtime.tools.get("logs")?.classify({ phrase: "x", environment: "staging" })?.environment;
        assert.equal(classify(staging.runtime), "staging");
        assert.equal(classify(elsewhere.runtime), "live");
        assert.equal(classify(staging.runtime), "staging");
    });
});

describe("the logs section", () => {
    const proxied = { ...ELASTIC, backend: { ...BACKEND, consoleProxy: "/api/console/proxy" } };

    test("accepts Elasticsearch, OpenSearch, a Dashboards proxy, Loki and a transport", () => {
        const relayed = { ...ELASTIC, backend: { url: "http://logs.example.com", transport: "browser" } };
        for (const good of [ELASTIC, proxied, LOKI, relayed, { ...ELASTIC, maxWindow: "30d", timeoutSeconds: 120 }]) {
            assert.deepEqual(validateLogsSection(good), [], JSON.stringify(good));
        }
    });

    test("fills in the defaults, and gives nothing for a section with a problem", () => {
        const settings = parseLogsConfig(ELASTIC) ?? assert.fail("not parsed");
        assert.equal(settings.type, "elasticsearch");
        assert.equal(settings.timeoutMs, 30_000);
        assert.equal(settings.maxWindowMs, 7 * 86_400_000);
        assert.deepEqual(settings.environments.get("production"), {
            index: "prod-logs-*",
            timeField: "@timestamp",
            messageField: "message",
            filter: {},
            jigEnvironment: "production",
        });
        const loki = parseLogsConfig(LOKI) ?? assert.fail("not parsed");
        assert.equal(loki.type, "loki");
        assert.equal(loki.environments.get("prod")?.jigEnvironment, "production");
        assert.equal(parseLogsConfig(undefined), undefined);
        assert.equal(parseLogsConfig({ ...ELASTIC, extra: 1 }), undefined);
    });

    test("names the key of each problem", () => {
        const environments = ELASTIC.environments;
        const cases: Array<[unknown, RegExp]> = [
            [[], /^logs must be an object$/],
            [{ environments }, /logs\.backend is needed/],
            [{ backend: BACKEND }, /logs\.environments is needed/],
            [{ ...ELASTIC, enviroments: {} }, /logs\.enviroments: unknown field\. Did you mean "environments"\?/],
            [{ backend: { url: BACKEND.url }, environments }, /needs auth .* or a transport/],
            [{ backend: { ...BACKEND, url: "http://logs.example.com" }, environments }, /url must start with https/],
            [{ backend: { ...BACKEND, transport: "browser" }, environments }, /auth cannot be used with transport/],
            [{ backend: { ...BACKEND, auth: { token: "env:A", apiKey: "env:B" } }, environments }, /exactly one of/],
            [{ backend: { ...BACKEND, type: "splunk" }, environments }, /type must be "elasticsearch" or "loki"/],
            [{ backend: { ...BACKEND, consoleProxy: "proxy?x=1" }, environments }, /consoleProxy: must be a path/],
            [{ backend: BACKEND, environments: {} }, /needs at least one environment/],
            [{ backend: BACKEND, environments: { qa: { index: ".." } } }, /qa\.index must be an index name/],
            [{ backend: BACKEND, environments: { qa: { index: "a/_delete" } } }, /qa\.index must be an index name/],
            [{ backend: BACKEND, environments: { qa: { selector: '{a="b"}' } } }, /only used when .* is "loki"/],
            [{ backend: BACKEND, environments: { local: { index: "a" } } }, /cannot be local/],
            [{ backend: BACKEND, environments: { qa: { index: "a", jigEnvironment: "local" } } }, /cannot be local/],
            [{ ...LOKI, environments: { qa: { index: "a-*" } } }, /only used when .* is "elasticsearch"/],
            [{ ...LOKI, environments: { qa: { selector: '{a!="b"}' } } }, /needs a label that equals a value/],
            [{ ...LOKI, environments: { qa: { selector: "app=orders" } } }, /must be a stream selector/],
            [{ ...LOKI, backend: { ...LOKI.backend, tenant: "a b" } }, /tenant must be the tenant id/],
            [{ ...ELASTIC, maxWindow: "2y" }, /logs\.maxWindow must be/],
            [{ ...ELASTIC, timeoutSeconds: 1 }, /logs\.timeoutSeconds: must be/],
        ];
        for (const [section, problem] of cases) {
            assert.match(validateLogsSection(section).join("\n"), problem, JSON.stringify(section));
        }
    });

    test("never repeats a value that may be a pasted secret", () => {
        const pasted = ["hunter", "2", "pasted", "value"].join("-");
        const said = validateLogsSection({ ...ELASTIC, backend: { ...BACKEND, auth: { token: pasted } } }).join("\n");
        assert.match(said, /auth\.token must be a secret reference/);
        assert.ok(!said.includes(pasted));
    });

    test("lays a person's section over a company's: auth is replaced whole, and a transport drops it", () => {
        const company = { logs: { ...ELASTIC, backend: { url: BACKEND.url, auth: { token: "env:COMPANY" } } } };
        const read = (backend: Record<string, unknown>) => {
            const made = harness({ company, settings: { extends: "./company.json", logs: { backend } } });
            assert.deepEqual(made.runtime.api.config.problems("logs"), []);
            return parseLogsConfig(made.runtime.api.config.section("logs"))?.backend;
        };
        const mine = read({ auth: { apiKey: "env:MINE" } });
        assert.deepEqual(mine, { kind: "direct", url: BACKEND.url, auth: { kind: "apiKey", apiKey: "env:MINE" } });
        assert.deepEqual(read({ transport: "browser" }), { kind: "transport", url: BACKEND.url, transport: "browser" });
    });
});

describe("classification", () => {
    /** `null` for `logs`: a jig.json without the section. */
    const classify = (input: Record<string, unknown>, logs: unknown = ELASTIC) =>
        harness({ settings: settingsWith(logs ?? undefined) })
            .runtime.tools.get("logs")
            ?.classify(input);

    test("listing the sources is a local read, set up or not", () => {
        const local = { action: "sources", environment: "local", effect: "read" };
        assert.deepEqual(classify({ action: "sources" }), local);
        assert.deepEqual(classify({ action: "sources" }, null), local);
    });

    test("a search is a read in the Jig environment of the source searched, production included", () => {
        for (const action of [{}, { action: "search" }]) {
            assert.deepEqual(classify({ ...action, phrase: "x", environment: "staging" }), {
                action: "search",
                environment: "staging",
                effect: "read",
            });
        }
        assert.equal(classify({ phrase: "x", environment: "production" })?.environment, "production");
        const prod = classify({ query: '|= "x"', environment: "prod" }, LOKI);
        assert.deepEqual(prod, { action: "search", environment: "production", effect: "read" });
    });

    test("what is not configured or not allowed is invalid input", () => {
        const cases: Array<[Record<string, unknown>, unknown, RegExp]> = [
            [{ phrase: "x", environment: "uat" }, ELASTIC, /unknown environment "uat"; use one of staging, production/],
            [{ phrase: "x" }, ELASTIC, /needs environment: one of staging, production/],
            [{ action: "delete", environment: "staging" }, ELASTIC, /unknown action "delete"; use search or sources/],
            [{ query: '| x or {app="other"}', environment: "staging" }, LOKI, /cannot hold \{ outside quotes/],
            [{ query: "error", environment: "staging" }, LOKI, /must start with \|/],
            [{ phrase: "x", environment: "staging" }, null, /logs is not set up: ask the person to add/],
        ];
        for (const [input, logs, message] of cases) {
            const throws = (error: unknown) => error instanceof TypeError && message.test(error.message);
            assert.throws(() => classify(input, logs), throws, JSON.stringify(input));
        }
    });
});
