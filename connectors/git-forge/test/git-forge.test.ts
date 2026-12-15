// The connector as data, how each action is classified, the `git` section, and which repository a call means.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import {
    createGitForgeConnector,
    GIT_ACTIONS,
    GIT_FORGE_VERSION,
    PR_ACTIONS,
    RELEASE_ACTIONS,
    resolveRepo,
    settingsFrom,
    validateGitSection,
} from "@clawdbuilder/jig-git-forge";
import type { EngineTool } from "@clawdbuilder/jig-protocol";
import { createRuntime, InputError } from "@clawdbuilder/jig-runtime";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import type { JsonSchemaType } from "@modelcontextprotocol/server";
import { ruledTitle } from "../src/pr-template.ts";
import { folder, realRepo } from "./support.ts";

const PACKAGE = path.resolve(import.meta.dirname, "..");
const connector = createGitForgeConnector();
const tool = (name: string): EngineTool => connector.tools.find((made) => made.tool === name) ?? assert.fail(name);

type Properties = Record<string, { enum?: string[] }>;
const propertiesOf = (name: string) => tool(name).input.properties as Properties;

describe("the connector", () => {
    test("is the pr and release tools, one git section and a skill", () => {
        assert.equal(connector.name, "git-forge");
        const manifest = JSON.parse(readFileSync(path.join(PACKAGE, "package.json"), "utf8"));
        assert.equal(connector.version, manifest.version);
        assert.equal(GIT_FORGE_VERSION, manifest.version);
        assert.deepEqual(
            connector.tools.map((made) => made.tool),
            ["pr", "release", "git"],
        );
        for (const made of connector.tools) {
            assert.equal(made.usesFolder, true, made.tool);
            assert.equal(made.sequential, true, made.tool);
            assert.equal(made.plugin, "git-forge");
            assert.doesNotMatch(`${made.description} ${JSON.stringify(made.input)}`, /\bPi\b|bash/);
        }
        assert.deepEqual(
            connector.sections?.map((section) => [section.name, section.first]),
            [["git", ["accounts"]]],
        );
        const skills = connector.skillsDir ?? assert.fail();
        assert.equal(skills, path.join(PACKAGE, "skills"));
        const skill = readFileSync(path.join(skills, "git-forge/SKILL.md"), "utf8");
        assert.match(skill, /^---\nname: git-forge\ndescription: .{20,1000}\n---\n/);
        assert.doesNotMatch(skill, /\bPi\b/);
        assert.ok(existsSync(skills));
    });

    test("depends on Jig's own packages alone", () => {
        const manifest = JSON.parse(readFileSync(path.join(PACKAGE, "package.json"), "utf8"));
        assert.deepEqual(manifest.dependencies, {
            "@clawdbuilder/jig-policy": GIT_FORGE_VERSION,
            "@clawdbuilder/jig-protocol": GIT_FORGE_VERSION,
            "@clawdbuilder/jig-runtime": GIT_FORGE_VERSION,
        });
    });

    test("has plain JSON schemas that MCP compiles, with every parameter of every action", async () => {
        for (const [name, table] of [
            ["pr", PR_ACTIONS],
            ["release", RELEASE_ACTIONS],
            ["git", GIT_ACTIONS],
        ] as const) {
            const input = tool(name).input;
            assert.deepEqual(JSON.parse(JSON.stringify(input)), input, name);
            const compiled = fromJsonSchema(input as JsonSchemaType);
            const check = async (value: unknown) => (await compiled["~standard"].validate(value)).issues;
            const [action] = Object.keys(table);
            assert.equal(await check({ action }), undefined);
            assert.ok(await check({ action: "watch" }));
            assert.ok(await check({ action, token: "x" }));
            assert.ok(await check({}));
            assert.deepEqual(propertiesOf(name).action?.enum, Object.keys(table));
            const used = Object.values(table).flatMap((spec) => {
                const some: { required?: readonly string[]; optional?: readonly string[] } = spec;
                return [...(some.required ?? []), ...(some.optional ?? [])];
            });
            assert.deepEqual([...new Set(["action", ...used])].sort(), Object.keys(propertiesOf(name)).sort(), name);
            assert.ok(!Object.hasOwn(propertiesOf(name), "dir"), "the host adds dir");
        }
        assert.equal(Object.keys(PR_ACTIONS).length, 13);
    });

    test("serves one runtime, and a preview needs the call's folder", async () => {
        const one = createGitForgeConnector();
        const signal = new AbortController().signal;
        const preview = one.tools[0]?.preview?.bind(one.tools[0]) ?? assert.fail();
        await assert.rejects(preview({ action: "view" }, signal, "/"), /not registered/);
        const options = { cwd: folder(), configDir: folder(), stateDir: folder() };
        createRuntime({ ...options, connectors: [one] });
        assert.throws(() => createRuntime({ ...options, connectors: [one] }), /one connector for each runtime/);
        await assert.rejects(preview({ action: "view" }, signal), /working folder of the call is not known/);
    });
});

describe("classify", () => {
    const reads = (action: string) => ({ action, environment: "external", effect: "read" });
    const writes = (action: string) => ({ action, environment: "external", effect: "write" });
    const reviewed = (action: string) => ({ ...writes(action), approval: "review" });

    test("every pr action: reads and writes act outside, and none is looser or stricter by itself", () => {
        const expected = {
            view: reads("view"),
            list: reads("list"),
            comments: reads("comments"),
            files: reads("files"),
            diff: reads("diff"),
            create: reviewed("create"),
            edit: reviewed("edit"),
            ready: writes("ready"),
            comment: reviewed("comment"),
            reply: reviewed("reply"),
            resolve: writes("resolve"),
            review: reviewed("review"),
            merge: writes("merge"),
        };
        assert.deepEqual(Object.keys(expected), Object.keys(PR_ACTIONS));
        for (const [action, classified] of Object.entries(expected)) {
            const seen = tool("pr").classify({ action });
            assert.deepEqual(seen, classified, action);
            assert.equal(seen?.atLeast, undefined, action);
            assert.equal(seen?.always, undefined, action);
        }
        for (const action of ["watch", "approve", undefined]) {
            assert.equal(tool("pr").classify({ action }), undefined, String(action));
        }
    });

    test("every release action: tags are local, the releases and a pushed tag are outside", () => {
        const expected = {
            tags: { action: "tags", environment: "local", effect: "read" },
            releases: reads("releases"),
            tag_create: { action: "tag_create", environment: "local", effect: "write" },
            tag_push: writes("tag_push"),
            release_create: writes("release_create"),
        };
        assert.deepEqual(Object.keys(expected), Object.keys(RELEASE_ACTIONS));
        for (const [action, classified] of Object.entries(expected)) {
            assert.deepEqual(tool("release").classify({ action }), classified, action);
        }
        assert.equal(tool("release").classify({ action: "delete" }), undefined);
    });

    test("every git action: fetch reads outside, push writes outside", () => {
        const expected = {
            fetch: reads("fetch"),
            push: writes("push"),
        };
        assert.deepEqual(Object.keys(expected), Object.keys(GIT_ACTIONS));
        for (const [action, classified] of Object.entries(expected)) {
            assert.deepEqual(tool("git").classify({ action }), classified, action);
        }
        for (const action of ["force_push", "delete", undefined]) {
            assert.equal(tool("git").classify({ action }), undefined, String(action));
        }
    });
});

describe("the git section", () => {
    test("accepts every key the section may hold, and names what is wrong", () => {
        const section = {
            base: "develop",
            protected: ["main", "release/*"],
            commitMessage: "^PROJ-",
            branchName: "^feature/",
            prTitle: "^PROJ-",
            prTemplate: "docs/template.md",
            cloneHost: "github.com-work",
            watchComments: "off",
            watchBots: false,
            forges: { "gitlab.example.com": "gitlab", "work.example.com": { forge: "github", host: "github.com" } },
            accounts: { "github.com:acme/*": "acme-work" },
        };
        assert.deepEqual(validateGitSection(section), []);
        assert.deepEqual(validateGitSection(7), ["git must be an object"]);
        const wrong = validateGitSection({ bsae: "x", prTitle: "(", accounts: { "acme/*": "a" }, watch: {} });
        assert.match(wrong.join("\n"), /git\.bsae: unknown field\. Did you mean "base"\?/);
        assert.match(wrong.join("\n"), /git\.prTitle is not a valid regular expression/);
        assert.match(wrong.join("\n"), /remote pattern/);
        assert.match(wrong.join("\n"), /git\.watch moved to ops\.watch/);
    });

    test("accepts the rules as templates, and reports a bad one by name, with the same words the hook uses", () => {
        const templates = {
            ticketKeys: ["ABC", "XYZ"],
            protected: ["main"],
            branchName: { formats: ["feature/{ticket}[-{word}]", "INTEG_{ticket}[-{number}]..."] },
            commitMessage: { startsWith: "ticket", forbid: ["Co-authored-by"] },
            prTitle: { startsWith: "ticket" },
        };
        assert.deepEqual(validateGitSection(templates), []);
        const wrong = validateGitSection({
            ticketKeys: ["abc"],
            branchName: { formats: ["feature/{tikcet}"] },
            commitMessage: { startsWith: "word" },
            prTitle: {},
            protected: "main",
        }).join("\n");
        assert.match(wrong, /git\.ticketKeys/);
        assert.match(wrong, /git\.branchName\.formats\[0\].*{tikcet}.*not a placeholder/);
        assert.match(wrong, /git\.commitMessage/);
        assert.match(wrong, /git\.prTitle/);
        assert.match(wrong, /git\.protected must be a list of branch names/);
        // With no ticket keys, a ticket is any KEY-123.
        assert.deepEqual(validateGitSection({ prTitle: { startsWith: "ticket" } }), []);
    });
});

describe("the pull request title rule", () => {
    const settings = (section: unknown) => settingsFrom(section);

    test("a template is compiled, and the refusal says the rule in words", () => {
        const given = settings({ ticketKeys: ["ABC", "XYZ"], prTitle: { startsWith: "ticket" } });
        assert.equal(given.prTitle?.kind, "template");
        assert.equal(ruledTitle("ABC-123 Fix login", given), "ABC-123 Fix login");
        assert.throws(
            () => ruledTitle("Fix login", given),
            (error: unknown) =>
                error instanceof InputError &&
                /^Jig refuses this pull request title: a pull request title starts with a ticket, such as ABC-123 Fix login\. A ticket is ABC-123 or XYZ-123\. Yours starts with 'Fix'\.$/.test(
                    error.message,
                ),
        );
    });

    test("a plain regular expression still works, and is called a custom pattern", () => {
        const given = settings({ prTitle: "^PROJ-\\d+" });
        assert.equal(given.prTitle?.kind, "custom");
        assert.equal(given.prTitle?.sentence, "Custom pattern");
        assert.equal(ruledTitle("PROJ-12 Fix", given), "PROJ-12 Fix");
        assert.throws(() => ruledTitle("Fix", given), InputError);
    });

    test("no rule, or a section with errors, accepts any one-line title; a title is always one line", () => {
        assert.equal(ruledTitle("anything", settings({})), "anything");
        assert.equal(ruledTitle("anything", settings({ prTitle: { startsWith: "word" } })), "anything");
        assert.throws(() => ruledTitle("two\nlines", settings({})), InputError);
    });
});

describe("resolveRepo", () => {
    const jig = createRuntime({ cwd: folder(), configDir: folder(), stateDir: folder() }).api;
    const resolve = (input: string | undefined, cwd: string) => resolveRepo(input, cwd, jig);

    function workspace(owner = "acme") {
        const root = folder();
        const orders = realRepo(path.join(root, "orders-api"), `https://github.com/${owner}/orders-api.git`);
        const billing = realRepo(path.join(root, "billing"), `git@github.com:${owner}/billing.git`);
        const deep = path.join(orders, "src");
        const plain = path.join(root, "notes");
        mkdirSync(deep);
        mkdirSync(plain);
        return { root, orders, billing, deep, plain };
    }

    test("without repo is the repository that holds the working folder", async () => {
        const made = workspace();
        assert.deepEqual(await resolve(undefined, made.deep), { root: made.orders, name: "orders-api" });
        assert.deepEqual(await resolve("", made.billing), { root: made.billing, name: "billing" });
    });

    test("finds a sibling by name or by owner/name, and takes an absolute path", async () => {
        const made = workspace();
        const billing = { root: made.billing, name: "billing" };
        assert.deepEqual(await resolve("billing", made.deep), billing);
        // From the folder that holds the repositories too.
        assert.deepEqual(await resolve("billing", made.root), billing);
        assert.deepEqual(await resolve("acme/billing", made.orders), billing);
        assert.deepEqual(await resolve(made.billing, made.plain), { root: made.billing, name: made.billing });
    });

    test("refuses what is not a repository, in words that fit any agent", async () => {
        const made = workspace();
        await assert.rejects(resolve(undefined, made.plain), (error: Error) => {
            assert.ok(error instanceof InputError);
            assert.match(error.message, /the working folder is not inside a git repository/);
            assert.doesNotMatch(error.message, /\bPi\b/);
            return true;
        });
        await assert.rejects(resolve("missing", made.orders), /not found in/);
        await assert.rejects(resolve("notes", made.orders), /not inside a git work tree/);
        await assert.rejects(resolve(`${made.orders}/../billing`, made.orders), /must not contain "\.\."/);
        await assert.rejects(resolve("--upload-pack=x", made.orders), /must be a folder name/);
        await assert.rejects(resolve("acme/unknown", made.orders), /no folder .* has that origin/);
        await assert.rejects(resolve(undefined, "relative"), /absolute path/);
    });

    test("keeps nothing between calls: two folders at once each get their own", async () => {
        const one = workspace("acme");
        const two = workspace("example-org");
        const calls = Array.from({ length: 6 }, (_, index) => (index % 2 === 0 ? one : two));
        const found = await Promise.all(
            calls.flatMap((made) => [resolve(undefined, made.deep), resolve("billing", made.orders)]),
        );
        assert.deepEqual(
            found.map((repo) => repo.root),
            calls.flatMap((made) => [made.orders, made.billing]),
        );
        await assert.rejects(resolve(undefined, one.plain), /not inside a git repository/);
        assert.equal((await resolve(undefined, two.billing)).root, two.billing);
    });
});
