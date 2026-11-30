// A company's policy as files: policy only gets tighter, defaults are yours to change, and every fault is a problem.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { PolicyAddition } from "@clawdbuilder/jig-policy";

const root = mkdtempSync(path.join(tmpdir(), "jig-policy-extends-"));
after(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
/** Writes the files into a new folder and loads its `jig.json`. */
function load(files: Record<string, unknown>, maxDepth?: number) {
    const folder = path.join(root, String(++count));
    for (const [name, value] of Object.entries(files)) {
        const file = path.join(folder, name);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    }
    const file = path.join(folder, "jig.json");
    const config = loadPolicyConfig({ file, ...(maxDepth === undefined ? {} : { maxDepth }) });
    return { folder, config, said: config.problems.map(describeProblem).join("\n") };
}

describe("reading the files", () => {
    test("a missing file is clean defaults and no problem", () => {
        const config = loadPolicyConfig({ file: path.join(root, "nothing", "jig.json") });
        assert.equal(config.exists, false);
        assert.deepEqual(config.problems, []);
        assert.deepEqual(config.files, []);
        assert.deepEqual(config.rules, []);
        assert.deepEqual(config.secrets.backends, ["pass"]);
        assert.equal(config.environments.kindOf("local"), "local");
        assert.equal(config.environments.kindOf("somewhere"), "production");
    });

    test("invalid JSON and a value that is not an object are problems that never quote the file", () => {
        for (const text of ['{ "rules": [ secret-text', "[1]", "null"]) {
            const { config, folder } = load({ "jig.json": text });
            assert.equal(config.exists, true);
            assert.equal(config.problems.length, 1, text);
            assert.doesNotMatch(config.problems[0]?.message ?? "", /secret-text/);
            assert.deepEqual(config.files, [path.join(folder, "jig.json")]);
        }
    });

    test("extends is followed from the folder of the file that says it, and every file read is listed", () => {
        const { config, folder, said } = load({
            "jig.json": { extends: ["company/team.json", "./other.json"] },
            "company/team.json": { extends: "base/base.json" },
            "company/base/base.json": {},
            "other.json": {},
        });
        assert.equal(said, "");
        assert.deepEqual(config.files.map((file) => path.relative(folder, file)).sort(), [
            "company/base/base.json",
            "company/team.json",
            "jig.json",
            "other.json",
        ]);
        assert.equal(config.configFile, path.join(folder, "jig.json"));
    });

    test("a cycle, a file that is not there and a value that is no path are problems", () => {
        assert.match(load({ "jig.json": { extends: "a.json" }, "a.json": { extends: "jig.json" } }).said, /cycle/);
        assert.match(load({ "jig.json": { extends: "jig.json" } }).said, /cycle/);
        assert.match(load({ "jig.json": { extends: "gone.json" } }).said, /is not there/);
        assert.match(load({ "jig.json": { extends: [4] } }).said, /must be a path/);
    });

    test("two files that extend one base read it once, and that is no cycle", () => {
        const { config, said } = load({
            "jig.json": { extends: ["a.json", "b.json"] },
            "a.json": { extends: "base.json" },
            "b.json": { extends: "base.json" },
            "base.json": { maskFields: ["alias"] },
        });
        assert.equal(said, "");
        assert.equal(config.files.length, 4);
    });

    test("more than eight files deep is a problem", () => {
        const chain = (depth: number): Record<string, unknown> =>
            Object.fromEntries(
                Array.from({ length: depth + 1 }, (_, i) => [
                    i === 0 ? "jig.json" : `${i}.json`,
                    i === depth ? {} : { extends: `${i + 1}.json` },
                ]),
            );
        assert.equal(load(chain(8)).said, "");
        assert.match(load(chain(9)).said, /more than 8 files deep/);
        assert.match(load(chain(2), 1).said, /more than 1 files deep/);
    });
});

describe("policy only gets tighter", () => {
    test("production stays production and a mask stays on", () => {
        const { config, said } = load({
            "jig.json": {
                extends: "company.json",
                environments: { live: { kind: "test" }, staging: { kind: "test", mask: false } },
            },
            "company.json": {
                environments: { live: { kind: "production" }, staging: { kind: "test", mask: true } },
            },
        });
        assert.equal(config.environments.kindOf("live"), "production");
        assert.equal(config.environments.masks("staging"), true);
        assert.match(said, /cannot lower it to a test environment/);
    });

    test("your file may make a company environment stricter", () => {
        const { config, said } = load({
            "jig.json": { extends: "company.json", environments: { staging: { kind: "production" } } },
            "company.json": { environments: { staging: { kind: "test" } } },
        });
        assert.equal(said, "");
        assert.equal(config.environments.kindOf("staging"), "production");
    });

    test("your rules come first, then the nearer file's, and the same for classification rules", () => {
        const rule = (tool: string) => ({ tool, decision: "ask" });
        const classify = (tool: string) => ({ tool, param: "p", value: "v", environment: "local", effect: "read" });
        const { config } = load({
            "jig.json": { extends: ["first.json", "second.json"], rules: [rule("mine")], classify: [classify("mine")] },
            "base.json": { rules: [rule("base")], classify: [classify("base")] },
            "first.json": { extends: "base.json", rules: [rule("first")], classify: [classify("first")] },
            "second.json": { rules: [rule("second")], classify: [classify("second")] },
        });
        const order = ["mine", "second", "first", "base"];
        assert.deepEqual(
            config.rules.map((item) => item.tool),
            order,
        );
        assert.deepEqual(
            config.classify.map((item) => item.tool),
            order,
        );
    });

    test("a rule that would lower the floor is left out and named by its file and position", () => {
        const { config, said } = load({
            "jig.json": { extends: "company.json" },
            "company.json": {
                rules: [
                    { tool: "deploy", environment: "production", decision: "allow" },
                    { tool: "*", action: "outside", command: "*", decision: "allow" },
                    { tool: "bash", action: "outside", decision: "allow" },
                    { tool: "deploy", environment: "nowhere", decision: "ask" },
                    { tool: "bash", action: "outside", command: "docker compose *", decision: "allow" },
                    { tool: "deploy", environment: "production", effect: "read", decision: "allow" },
                ],
            },
        });
        assert.deepEqual(
            config.rules.map((item) => item.command ?? item.effect),
            ["docker compose *", "read"],
        );
        assert.equal(config.problems.length, 4, said);
        assert.deepEqual(
            config.problems.map((problem) => problem.key),
            [0, 1, 2, 3].map((i) => `rules[${i}].decision`),
        );
        assert.ok(config.problems.every((problem) => problem.source.endsWith("company.json")));
    });

    test("one wrong entry is left out and the others stay: a mistake takes no protection away", () => {
        const { config, said } = load({
            "jig.json": {
                rules: [{ tool: "git", decision: "never" }, { tool: "git", decision: "deny" }, { decison: "x" }],
                protectedPaths: { secret: ["relative", "~/vault"] },
                classify: [{ tool: "x" }],
                maskFields: ["--", "alias"],
                environments: { local: { kind: "test" } },
            },
        });
        assert.deepEqual(config.rules, [{ tool: "git", decision: "deny" }]);
        assert.deepEqual(config.protectedPaths.personal.secret, ["~/vault"]);
        assert.deepEqual(config.maskFields, ["alias"]);
        assert.deepEqual(config.classify, []);
        for (const key of ["rules[0].decision", "rules[2].decison", "protectedPaths.secret[0]", "maskFields[0]"]) {
            assert.ok(said.includes(key), key);
        }
        assert.match(said, /"local" is built in/);
    });

    test("protected paths and mask fields add up, and nothing of yours removes a company one", () => {
        const { config, said } = load({
            "jig.json": {
                extends: "company.json",
                protectedPaths: { secret: ["~/mine"], guarded: [] },
                maskFields: ["alias", "nickname"],
            },
            "company.json": {
                protectedPaths: { secret: ["~/theirs"], guarded: ["/srv/policy"] },
                maskFields: ["subscriberAlias", "alias"],
            },
        });
        assert.equal(said, "");
        assert.deepEqual(config.protectedPaths, {
            personal: { secret: ["~/mine"], guarded: [] },
            company: { secret: ["~/theirs"], guarded: ["/srv/policy"] },
        });
        assert.deepEqual(config.maskFields, ["subscriberAlias", "alias", "nickname"]);
    });
});

describe("defaults are yours to change", () => {
    test("backends add up, less the ones you turn off; your commands and pass settings win", () => {
        const { config, said } = load({
            "jig.json": {
                extends: "company.json",
                secrets: {
                    backends: ["env"],
                    disabledBackends: ["op"],
                    commands: { token: ["mine", "token"] },
                    pass: { storeDir: "~/my-store" },
                },
            },
            "company.json": {
                secrets: {
                    backends: ["op", "pass"],
                    commands: { token: ["theirs"], other: ["theirs", "other"] },
                    pass: { storeDir: "~/their-store", unlockAtStart: true },
                },
            },
        });
        assert.equal(said, "");
        assert.deepEqual(config.secrets, {
            backends: ["pass", "env"],
            disabledBackends: ["op"],
            commands: { token: ["mine", "token"], other: ["theirs", "other"] },
            pass: { storeDir: "~/my-store", unlockAtStart: true },
        });
    });

    test("with no backend named anywhere pass is on, and you may turn it off", () => {
        assert.deepEqual(load({ "jig.json": {} }).config.secrets.backends, ["pass"]);
        assert.deepEqual(load({ "jig.json": { secrets: { disabledBackends: ["pass"] } } }).config.secrets.backends, []);
    });

    test("an extended file may not turn a backend off or set start checks", () => {
        const { config, said } = load({
            "jig.json": { extends: "company.json" },
            "company.json": { secrets: { disabledBackends: ["pass"] }, startChecks: [] },
        });
        assert.match(said, /secrets\.disabledBackends: only your own jig\.json/);
        assert.match(said, /startChecks: only your own jig\.json/);
        assert.deepEqual(config.secrets.backends, ["pass"]);
        assert.deepEqual(config.sectionDefaults, {});
    });

    test("connector sections are kept, yours apart from the defaults, whatever their names", () => {
        const { config, said } = load({
            "jig.json": { extends: ["base.json", "team.json"], tracker: { project: "PROJ" }, records: {} },
            "base.json": { tracker: { host: "tracker.example.com", fields: { a: 1 } }, "orders-api": true },
            "team.json": { sections: { tracker: { fields: { b: 2 } } } },
        });
        assert.equal(said, "");
        assert.deepEqual(config.sectionDefaults, {
            tracker: { host: "tracker.example.com", fields: { a: 1, b: 2 } },
            "orders-api": true,
        });
        assert.deepEqual(config.sections, { tracker: { project: "PROJ" }, records: {} });
    });

    test("a section named like a prototype key stays a key", () => {
        const { config } = load({ "jig.json": '{ "__proto__": { "polluted": true } }' });
        assert.deepEqual(Object.keys(config.sections), ["__proto__"]);
        assert.equal(({} as Record<string, unknown>).polluted, undefined);
    });
});

describe("what code adds", () => {
    function added(own: unknown, ...additions: PolicyAddition["config"][]) {
        const folder = path.join(root, String(++count));
        mkdirSync(folder, { recursive: true });
        const file = path.join(folder, "jig.json");
        writeFileSync(file, JSON.stringify(own));
        const config = loadPolicyConfig({
            file,
            additions: additions.map((entry, index) => ({ source: `connector:${index}`, config: entry })),
        });
        return { config, file, said: config.problems.map(describeProblem).join("\n") };
    }

    test("is there before the floor is checked, comes after your rules, and lists no file", () => {
        const { config, file, said } = added(
            { rules: [{ tool: "orders", environment: "staging", decision: "allow" }] },
            { environments: { staging: { kind: "test" } }, rules: [{ tool: "orders", decision: "ask" }] },
            { rules: [{ tool: "orders", decision: "deny" }], maskFields: ["subscriberAlias"] },
        );
        assert.equal(said, "");
        assert.deepEqual(
            config.rules.map((rule) => rule.decision),
            ["allow", "ask", "deny"],
        );
        assert.deepEqual(config.maskFields, ["subscriberAlias"]);
        assert.deepEqual(config.files, [file]);
    });

    test("cannot lower production, break the floor or turn a backend off", () => {
        const { config, said } = added(
            { environments: { "live-eu": { kind: "production" } } },
            {
                environments: { "live-eu": { kind: "test" }, "live-us": { kind: "production" } },
                rules: [{ tool: "orders", environment: "live-eu", effect: "write", decision: "allow" }],
                secrets: { disabledBackends: ["pass"] },
            },
            { environments: { "live-us": { kind: "test" } } },
        );
        assert.equal(config.environments.kindOf("live-eu"), "production");
        assert.equal(config.environments.kindOf("live-us"), "production");
        assert.deepEqual(config.rules, []);
        assert.deepEqual(config.secrets.backends, ["pass"]);
        for (const word of [/cannot lower it/, /connector:0/, /disabledBackends/]) assert.match(said, word);
    });

    test("turns a backend on, on top of the default, unless you turned it off", () => {
        const enable = { secrets: { backends: ["env", "op"] } };
        assert.deepEqual(added({}, enable).config.secrets.backends, ["pass", "env", "op"]);
        const off = added({ secrets: { disabledBackends: ["op"] } }, enable);
        assert.deepEqual(off.config.secrets.backends, ["pass", "env"]);
    });
});
