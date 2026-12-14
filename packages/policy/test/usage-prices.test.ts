// What tokens cost: model ids reduced to the table's, a person's prices over the defaults, and the sum for one message.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
    costFor,
    costOf,
    DEFAULT_PRICES,
    normalizeModel,
    priceTable,
    priceTokens,
    readPriceOverrides,
    usagePricesOf,
} from "@clawdbuilder/jig-policy";

describe("model ids", () => {
    test("lose a provider's prefix, version, context marker, region and date", () => {
        for (const raw of [
            "claude-sonnet-5-5",
            "Claude-Sonnet-5-5",
            "anthropic/claude-sonnet-5-5",
            "us.anthropic.claude-sonnet-5-5-v1:0",
            "eu.anthropic.claude-sonnet-5-5-v2:0",
            "global.anthropic.claude-sonnet-5-5-20261001-v1:0",
            "anthropic.claude-sonnet-5-5",
            "claude-sonnet-5-5[1m]",
            "claude-sonnet-5-5-global",
            "claude-sonnet-5-5-20261001",
            "claude-sonnet-5-5@20261001",
            "claude-sonnet-5.5",
            "arn:aws:bedrock:eu-west-1:123456789012:inference-profile/eu.anthropic.claude-sonnet-5-5-v1:0",
            "  claude-sonnet-5-5  ",
        ]) {
            assert.equal(normalizeModel(raw), "claude-sonnet-5-5", raw);
        }
    });

    test("keep what tells two models apart", () => {
        assert.equal(normalizeModel("claude-sonnet-5"), "claude-sonnet-5");
        assert.equal(normalizeModel("claude-fable-5-2"), "claude-fable-5-2");
        assert.equal(normalizeModel("deepseek-v4.1-flash"), "deepseek-v4-1-flash");
        assert.equal(normalizeModel(""), "");
    });

    test("every id of the default table is its own normal form", () => {
        for (const model of Object.keys(DEFAULT_PRICES)) assert.equal(normalizeModel(model), model);
    });
});

describe("the default prices", () => {
    const table = priceTable();
    const tokens = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };

    test("one million tokens of each kind cost the list price", () => {
        // input + output + cacheRead + 5-minute write, in dollars.
        const expected: Record<string, number> = {
            "claude-fable-5-2": 8 + 40 + 0.2 + 10,
            "claude-fable-5-1": 10 + 50 + 0.25 + 12.5,
            "claude-mythos-5-1": 10 + 50 + 0.25 + 12.5,
            "claude-fable-5": 10 + 50 + 1 + 12.5,
            "claude-mythos-5": 10 + 50 + 1 + 12.5,
            "claude-opus-5-5": 4 + 20 + 0.2 + 5,
            "claude-opus-5": 5 + 25 + 0.5 + 6.25,
            "claude-sonnet-5-5": 2 + 10 + 0.1 + 2.5,
            "claude-sonnet-5": 2 + 10 + 0.2 + 2.5,
        };
        for (const [model, dollars] of Object.entries(expected)) {
            // A million tokens is over no tier's size, but a prompt of three million is: the long tier is Haiku's alone.
            assert.equal(priceTokens(table, model, tokens).cost, dollars, model);
        }
    });

    test("a 1-hour write costs more than a 5-minute one, and only its part", () => {
        const sonnet = { input: 0, output: 0, cacheRead: 0 };
        assert.equal(priceTokens(table, "claude-sonnet-5-5", { ...sonnet, cacheWrite: 1_000_000 }).cost, 2.5);
        assert.equal(
            priceTokens(table, "claude-sonnet-5-5", { ...sonnet, cacheWrite: 1_000_000, cacheWrite1h: 1_000_000 }).cost,
            4,
        );
        assert.equal(
            priceTokens(table, "claude-sonnet-5-5", { ...sonnet, cacheWrite: 1_000_000, cacheWrite1h: 250_000 }).cost,
            0.75 * 2.5 + 0.25 * 4,
        );
        // The 1-hour part cannot be more than what was written.
        assert.equal(
            priceTokens(table, "claude-sonnet-5-5", { ...sonnet, cacheWrite: 1_000_000, cacheWrite1h: 9_000_000 }).cost,
            4,
        );
    });

    test("a cache read costs a fraction of the input, which is the point of caching", () => {
        const read = priceTokens(table, "claude-opus-5-5", {
            input: 0,
            output: 0,
            cacheRead: 1_000_000,
            cacheWrite: 0,
        });
        assert.equal(read.cost, 0.2);
        assert.ok(read.cost < 4);
    });

    test("a model is found under any provider's name for it", () => {
        const a = priceTokens(table, "us.anthropic.claude-opus-5-5-v1:0", {
            input: 1000,
            output: 100,
            cacheRead: 0,
            cacheWrite: 0,
        });
        const b = priceTokens(table, "claude-opus-5-5", { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 });
        assert.deepEqual(a, b);
        assert.equal(a.priced, true);
    });

    test("Haiku's prompts over 100,000 tokens cost five times as much; at 100,000 they do not", () => {
        const at = { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0 };
        assert.equal(priceTokens(table, "claude-haiku-5-5", at).cost, 0.01);
        const over = { input: 100_001, output: 0, cacheRead: 0, cacheWrite: 0 };
        assert.equal(priceTokens(table, "claude-haiku-5-5", over).cost, 0.0500005);
        // The prompt is input, cache read and cache write together, and the output follows the tier.
        const cached = { input: 1000, output: 1_000_000, cacheRead: 99_000, cacheWrite: 1000 };
        // 1000 input at 0.50, 1,000,000 output at 2.50, 99,000 read at 0.05 and 1000 written at 0.625 per million.
        assert.equal(priceTokens(table, "claude-haiku-5-5", cached).cost, 2.506075);
    });

    test("an unknown model has no price, and costs 0 with priced false", () => {
        assert.deepEqual(priceTokens(table, "acme-model-1", tokens), { cost: 0, priced: false });
        assert.equal(table.lookup("acme-model-1"), undefined);
    });

    test("cost is a whole number of nano-dollars", () => {
        const found = priceTokens(table, "claude-sonnet-5-5", { input: 3, output: 1, cacheRead: 7, cacheWrite: 5 });
        assert.equal(found.cost, Math.round(found.cost * 1e9) / 1e9);
        assert.equal(costOf({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, DEFAULT_PRICES["claude-opus-5"]!), 0);
    });
});

describe("a cost an agent counts itself", () => {
    const table = priceTable();
    const tokens = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

    test("the agent's cost wins when it is more than 0", () => {
        assert.deepEqual(costFor(table, "claude-sonnet-5-5", tokens, 7), { cost: 7, costFrom: "agent" });
    });

    test("a cost of 0, or none, is priced from the table when the model has a price", () => {
        assert.deepEqual(costFor(table, "claude-sonnet-5-5", tokens, 0), { cost: 2, costFrom: "prices" });
        assert.deepEqual(costFor(table, "claude-sonnet-5-5", tokens, undefined), { cost: 2, costFrom: "prices" });
    });

    test("with no price, an outright 0 is the agent's, and no cost at all is marked not priced", () => {
        assert.deepEqual(costFor(table, "acme-model-1", tokens, 0), { cost: 0, costFrom: "agent" });
        assert.deepEqual(costFor(table, "acme-model-1", tokens, undefined), {
            cost: 0,
            costFrom: "prices",
            priced: false,
        });
    });
});

describe("a person's prices", () => {
    test("an override wins over the default, found by the exact name or the normal one", () => {
        const table = priceTable({
            "claude-sonnet-5-5": { input: 3, output: 15 },
            "My-Model@20261001": { input: 1, output: 2 },
        });
        const tokens = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 };
        assert.equal(priceTokens(table, "claude-sonnet-5-5", tokens).cost, 18);
        assert.equal(priceTokens(table, "us.anthropic.claude-sonnet-5-5-v1:0", tokens).cost, 18);
        assert.equal(priceTokens(table, "my-model", tokens).cost, 3);
        // What nobody changed is still the default.
        assert.equal(priceTokens(table, "claude-opus-5", tokens).cost, 30);
    });

    test("the exact name beats the normal form of another entry", () => {
        const table = priceTable({
            "claude-sonnet-5-5-v1:0": { input: 9, output: 9 },
            "claude-sonnet-5-5": { input: 1, output: 1 },
        });
        const tokens = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };
        assert.equal(priceTokens(table, "claude-sonnet-5-5-v1:0", tokens).cost, 9);
        assert.equal(priceTokens(table, "claude-sonnet-5-5", tokens).cost, 1);
    });

    test("an override that names some prices keeps the others of the default model", () => {
        const table = priceTable({ "claude-opus-5-5": { cacheRead: 0.4 } });
        const all = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
        assert.equal(priceTokens(table, "claude-opus-5-5", all).cost, 4 + 20 + 0.4 + 5);
    });

    test("a model with no default needs input and output, and the list ratios fill the cache prices", () => {
        const table = priceTable({ "acme-model-1": { input: 2, output: 8 }, "acme-model-2": { input: 1 } });
        const price = table.lookup("acme-model-1");
        assert.deepEqual(price, { input: 2, output: 8, cacheRead: 0.2, cacheWrite5m: 2.5, cacheWrite1h: 4 });
        assert.equal(table.lookup("acme-model-2"), undefined);
        const own = priceTable({
            "acme-model-1": { input: 2, output: 8, cacheRead: 1, cacheWrite: 3, cacheWrite1h: 5 },
        });
        assert.deepEqual(own.lookup("acme-model-1"), {
            input: 2,
            output: 8,
            cacheRead: 1,
            cacheWrite5m: 3,
            cacheWrite1h: 5,
        });
    });

    test("an override has no long-context price", () => {
        const table = priceTable({ "claude-haiku-5-5": { input: 0.2 } });
        assert.equal(table.lookup("claude-haiku-5-5")?.longContext, undefined);
    });
});

describe("the usage section of jig.json", () => {
    test("is read, a price at a time", () => {
        const read = readPriceOverrides({
            prices: { "acme-model-1": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 } },
        });
        assert.deepEqual(read.problems, []);
        assert.deepEqual(read.overrides, {
            "acme-model-1": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
        });
        assert.deepEqual(readPriceOverrides(undefined), { overrides: {}, problems: [] });
        assert.deepEqual(readPriceOverrides({}), { overrides: {}, problems: [] });
    });

    test("leaves out an entry that is wrong and keeps the rest, saying where each fault is", () => {
        const read = readPriceOverrides({
            prices: {
                good: { input: 1, output: 2 },
                negative: { input: -1, output: 2 },
                text: { input: "1", output: 2 },
                infinite: { input: Number.POSITIVE_INFINITY, output: 2 },
                typo: { inputt: 1, output: 2 },
                empty: {},
                notObject: 5,
            },
        });
        assert.deepEqual(Object.keys(read.overrides), ["good"]);
        const keys = read.problems.map((problem) => problem.key).sort();
        assert.deepEqual(keys, [
            "usage.prices.empty",
            "usage.prices.infinite.input",
            "usage.prices.negative.input",
            "usage.prices.notObject",
            "usage.prices.text.input",
            "usage.prices.typo.inputt",
        ]);
        assert.match(
            read.problems.find((problem) => problem.key.endsWith("typo.inputt"))?.message ?? "",
            /Did you mean "input"/,
        );
    });

    test("says nothing but prices", () => {
        const read = readPriceOverrides({ prices: {}, budget: 5 });
        assert.deepEqual(
            read.problems.map((problem) => problem.key),
            ["usage.budget"],
        );
        assert.equal(readPriceOverrides("cheap").problems[0]?.key, "usage");
        assert.equal(readPriceOverrides({ prices: [] }).problems[0]?.key, "usage.prices");
    });

    test("takes the company's prices under yours, model by model", () => {
        const { overrides, problems } = usagePricesOf({
            sectionDefaults: { usage: { prices: { a: { input: 1, output: 1 }, b: { input: 2, output: 2 } } } },
            sections: { usage: { prices: { b: { input: 5, output: 5 } } } },
        });
        assert.deepEqual(problems, []);
        assert.deepEqual(overrides, { a: { input: 1, output: 1 }, b: { input: 5, output: 5 } });
        assert.deepEqual(usagePricesOf({ sectionDefaults: {}, sections: {} }), { overrides: {}, problems: [] });
    });

    test("a key named like an object property is only a name", () => {
        const read = readPriceOverrides(
            JSON.parse('{"prices":{"__proto__":{"input":1,"output":1},"toString":{"input":2,"output":2}}}'),
        );
        assert.deepEqual(Object.keys(read.overrides).sort(), ["__proto__", "toString"]);
        const table = priceTable(read.overrides);
        assert.equal(table.lookup("tostring")?.input, 2);
        assert.equal(table.lookup("constructor"), undefined);
    });
});
