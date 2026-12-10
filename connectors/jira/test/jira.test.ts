// The connector as data: its shape, its schema, its skill, its section of jig.json, how a runtime keeps it, and how
// each call is classified before it runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createJiraConnector, JIRA_ACTIONS, JIRA_VERSION } from "@clawdbuilder/jig-jira";
import { parseJiraConfig, validateJiraSection } from "@clawdbuilder/jig-jira";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { Runtime } from "@clawdbuilder/jig-runtime";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import { CLOUD, DATA_CENTER, harness, settingsWith, SITE, TOKEN } from "./support.ts";

const jiraTool = () => {
    const [tool] = createJiraConnector().tools;
    return tool ?? assert.fail("the connector has no tool");
};

const READS = ["get", "search", "comments", "transitions", "changelog", "attachments", "assignable"];
const MORE_READS = ["find_field", "link_types"];
const DIALOG_WRITES = ["delete_comment", "transition", "update", "link", "unlink"];
const REVIEW_WRITES = ["create", "comment", "edit_comment"];

describe("the connector", () => {
    test("brings the jira tool, the jira section and its skill, at the package's version", () => {
        const connector = createJiraConnector();
        const manifest = JSON.parse(readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8"));
        assert.equal(connector.name, "jira");
        assert.equal(connector.version, JIRA_VERSION);
        assert.equal(JIRA_VERSION, manifest.version);
        assert.deepEqual(
            connector.tools.map((tool) => [tool.tool, tool.plugin]),
            [["jira", "jira"]],
        );
        const tool = jiraTool();
        assert.equal(tool.sequential, true);
        assert.equal(tool.usesFolder, undefined);
        assert.equal(tool.masksOwnResults, undefined, "Jig masks the results");
        assert.equal(typeof tool.preview, "function");
        const [section, ...others] = connector.sections ?? [];
        assert.deepEqual(others, []);
        assert.equal(section?.name, "jira");
        assert.deepEqual(section?.replace, ["auth"]);
        assert.deepEqual(section?.union, ["privateNames"]);
        assert.deepEqual(
            section?.methods?.map((method) => method.id),
            ["cloud-basic", "data-center-pat", "oauth", "sign-in-service", "transport"],
        );
        assert.deepEqual(
            section?.setup?.items?.map((item) => item.kind),
            ["info", "text", "text"],
        );
    });

    test("the skill has frontmatter and names no agent's own commands", () => {
        const folder = createJiraConnector().skillsDir ?? assert.fail("no skills folder");
        const skill = readFileSync(path.join(folder, "jira/SKILL.md"), "utf8");
        assert.match(skill, /^---\nname: jira\ndescription: .{20,}\n---\n/);
        for (const said of [/wiki markup/i, /JQL/, /changed since the preview/, /Setup and sign-in/]) {
            assert.match(skill, said);
        }
        for (const action of JIRA_ACTIONS) assert.ok(skill.includes(`\`${action}\``), action);
        for (const text of [skill, jiraTool().description]) assert.doesNotMatch(text, /\bPi\b|jig-core|\/jig\b/);
    });

    test("the schema is plain JSON Schema that an MCP server compiles and holds calls to", async () => {
        const input = jiraTool().input;
        assert.deepEqual(JSON.parse(JSON.stringify(input)), input);
        const properties = input.properties as Record<string, { enum?: string[] }>;
        assert.deepEqual(properties.action?.enum, [...JIRA_ACTIONS]);
        assert.deepEqual(
            [...JIRA_ACTIONS].sort(),
            [...READS, ...MORE_READS, ...DIALOG_WRITES, ...REVIEW_WRITES].sort(),
        );
        const schema = fromJsonSchema(input as Parameters<typeof fromJsonSchema>[0]);
        const issues = async (value: unknown) => (await schema["~standard"].validate(value)).issues;
        for (const good of [
            { action: "get", key: "PROJ-1", include: ["labels"], full: true },
            { action: "search", jql: "project = PROJ", limit: 50, commented: { by: "me", from: "2026-10-01" } },
            { action: "update", key: "PROJ-1", fields: { labels: ["a"], customfield_10016: 3 } },
            { action: "link", key: "PROJ-1", to: "PROJ-2", linkType: "blocks" },
        ]) {
            assert.equal(await issues(good), undefined, JSON.stringify(good));
        }
        for (const bad of [
            { key: "PROJ-1" },
            { action: "purge" },
            { action: "get", key: 7 },
            { action: "search", limit: 101 },
            { action: "search", commented: { from: "2026-10-01" } },
            { action: "update", key: "PROJ-1", fields: ["labels"] },
            { action: "get", key: "PROJ-1", url: "https://elsewhere.example.com" },
        ]) {
            assert.ok(await issues(bad), JSON.stringify(bad));
        }
    });

    test("one connector serves one runtime", () => {
        const connector = createJiraConnector();
        const classify = () => connector.tools[0]?.classify({ action: "get" });
        assert.throws(classify, /not registered with a Jig runtime/);
        const first = harness().runtime;
        const second = harness().runtime;
        connector.register?.(first.api);
        connector.register?.(first.api);
        assert.throws(() => connector.register?.(second.api), /make one connector for each runtime/);
        assert.throws(
            () => createRuntime({ cwd: process.cwd(), env: {}, connectors: [connector] }),
            /make one connector for each runtime/,
        );
    });

    test("two runtimes classify by their own settings", () => {
        const plain = harness();
        const staging = harness({ settings: settingsWith({ ...DATA_CENTER, environment: "staging" }) });
        const classify = (runtime: Runtime) =>
            runtime.tools.get("jira")?.classify({ action: "get", key: "PROJ-1" })?.environment;
        assert.equal(classify(plain.runtime), "external");
        assert.equal(classify(staging.runtime), "staging");
        assert.equal(classify(plain.runtime), "external");
    });
});

describe("the jira section", () => {
    const withAuth = (auth: unknown) => ({ site: SITE, auth });

    test("the README's example is a valid section, with its friendly field name mapped to the field id", () => {
        const readme = readFileSync(path.join(import.meta.dirname, "../README.md"), "utf8");
        const block = /^```json\n([\s\S]*?)^```$/m.exec(readme)?.[1] ?? assert.fail("the README has no json block");
        // The block is the "jira" entry of jig.json, so it is read inside braces.
        const section = JSON.parse(`{${block}}`).jira;
        assert.deepEqual(validateJiraSection(section), []);
        assert.deepEqual(parseJiraConfig(section)?.fields, { "Story Points": "customfield_10016" });
    });

    test("accepts Data Center and Cloud, and every way to sign in", () => {
        for (const good of [
            DATA_CENTER,
            CLOUD,
            { site: `${SITE}/tracker/`, auth: { token: "pass:work/jira-pat" } },
            withAuth({ oauth: "cmd:jira-token" }),
            withAuth({ oauth: "cmd:jira-token", cloudId: "11111111-2222-3333" }),
            withAuth({ signIn: "company-sso" }),
            withAuth({ transport: "browser" }),
            { ...DATA_CENTER, environment: "staging", timeoutSeconds: 120, commentSearch: "read", me: "dev" },
            { ...DATA_CENTER, fields: { "Story Points": "customfield_10016" }, updateFields: ["Story Points"] },
        ]) {
            assert.deepEqual(validateJiraSection(good), [], JSON.stringify(good));
        }
        assert.equal(parseJiraConfig(CLOUD)?.auth.kind, "basic");
        assert.equal(parseJiraConfig(DATA_CENTER)?.auth.kind, "bearer");
        assert.equal(parseJiraConfig({ ...DATA_CENTER, site: `${SITE}/` })?.site, SITE);
        assert.equal(parseJiraConfig({}), undefined);
    });

    test("names the key of every mistake, and never repeats a pasted token", () => {
        const pasted = ["abc", "123", "def456ghi789"].join("");
        const bad: Array<[unknown, RegExp]> = [
            [{ auth: DATA_CENTER.auth }, /^jira\.site: required/],
            [{ ...DATA_CENTER, site: "http://jira.example.com" }, /jira\.site: must be an https address/],
            [{ site: SITE }, /jira\.auth: required/],
            [withAuth({ token: pasted }), /jira\.auth\.token: must be a secret reference/],
            [withAuth({ signIn: "sso", transport: "browser" }), /use exactly one of/],
            [withAuth({ token: "env:JIRA_TOKEN", cloudId: "abc" }), /cloudId: only for OAuth/],
            [{ ...DATA_CENTER, environment: "local" }, /jira\.environment: .*cannot be local/],
            [{ ...DATA_CENTER, project: ["PROJ"] }, /jira\.project: unknown field\. Did you mean "projects"\?/],
            [{ ...DATA_CENTER, createDefaults: { summary: "x" } }, /createDefaults\.summary/],
        ];
        for (const [raw, message] of bad) {
            const errors = validateJiraSection(raw).join("\n");
            assert.match(errors, message, JSON.stringify(raw));
            assert.ok(!errors.includes(pasted), errors);
        }
    });

    test("a person's auth replaces a company's whole, and private names add up", () => {
        const company = {
            environments: { staging: { kind: "test" } },
            secrets: { backends: ["env"] },
            sections: {},
            jira: { ...CLOUD, privateNames: ["warehouse-notes"] },
        };
        const { sections: _unused, ...file } = company;
        const made = harness({
            settings: {
                extends: "./company.json",
                jira: { auth: { transport: "browser" }, privateNames: ["scratch"] },
            },
            company: file,
        });
        const section = made.runtime.api.config.section("jira") as Record<string, unknown>;
        assert.deepEqual(section.auth, { transport: "browser" });
        assert.deepEqual(section.privateNames, ["warehouse-notes", "scratch"]);
        assert.deepEqual(made.runtime.api.config.problems("jira"), []);
    });
});

describe("classify", () => {
    const classify = (runtime: Runtime, input: Record<string, unknown>) => runtime.tools.get("jira")?.classify(input);

    test("every read is a read and every write is a write, with its screen", () => {
        const { runtime } = harness();
        for (const action of [...READS, ...MORE_READS]) {
            assert.deepEqual(classify(runtime, { action }), { action, environment: "external", effect: "read" });
        }
        for (const action of [...DIALOG_WRITES, ...REVIEW_WRITES]) {
            const approval = REVIEW_WRITES.includes(action) ? "review" : "dialog";
            const expected = { action, environment: "external", effect: "write", approval };
            assert.deepEqual(classify(runtime, { action }), expected);
        }
        const described = { action: "update", key: "PROJ-1", fields: { Description: "h3. New" } };
        assert.equal(classify(runtime, described)?.approval, "review");
        assert.equal(classify(runtime, { action: "purge" }), undefined);
    });

    test("a read runs at once, and a write is asked about", async () => {
        const made = harness();
        await made.call({ action: "transitions", key: "PROJ-1" });
        assert.equal(made.asked.length, 0);
        await made.call({ action: "transition", key: "PROJ-1", transition: "Start Work" });
        assert.equal(made.asked.length, 1);
        assert.equal(made.asked[0]?.classification.effect, "write");
    });
});

describe("signing in", () => {
    const first = async (jira: unknown) => {
        const made = harness({ settings: settingsWith(jira) });
        await made.call({ action: "transitions", key: "PROJ-1" });
        return made.requests[0] ?? assert.fail("nothing was sent");
    };

    test("each way names its credential source, and no way carries the secret", async () => {
        const bearer = await first(DATA_CENTER);
        assert.deepEqual(bearer.auth, { bearer: "env:JIRA_TOKEN" });
        assert.equal(bearer.url, `${SITE}/rest/api/2/issue/PROJ-1/transitions`);
        const basic = await first(CLOUD);
        assert.deepEqual(basic.auth, { basic: { user: "dev@example.com", password: "env:JIRA_TOKEN" } });
        const signIn = await first({ site: SITE, auth: { signIn: "company-sso" } });
        assert.deepEqual(signIn.auth, { signIn: "company-sso" });
        const relayed = await first({ site: SITE, auth: { transport: "browser" } });
        assert.equal(relayed.transport, "browser");
        assert.equal(relayed.auth, undefined);
        const oauth = await first({ site: SITE, auth: { oauth: "cmd:jira-token", cloudId: "abc-123" } });
        assert.equal(oauth.url, "https://api.atlassian.com/ex/jira/abc-123/rest/api/2/issue/PROJ-1/transitions");
        assert.deepEqual(oauth.auth, {
            oauth: { grant: "command", command: "cmd:jira-token", cache: "jira:cmd:jira-token" },
        });
        for (const request of [bearer, basic, signIn, relayed, oauth]) {
            assert.ok(!JSON.stringify(request).includes(TOKEN));
        }
    });

    test("a company sign-in service can send a session cookie, which no result shows", async (t) => {
        const cookie = ["SESSION", "4f9c2b7a1e8d"].join("=");
        const sent: Array<string | null> = [];
        t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
            sent.push(new Headers(init.headers).get("cookie"));
            return new Response(JSON.stringify({ errorMessages: [`bad cookie ${cookie}`] }), { status: 403 });
        });
        const made = harness({ settings: settingsWith({ site: SITE, auth: { signIn: "company-sso" } }), live: true });
        made.runtime.api.signIn.register("company-sso", { headers: async () => ({ Cookie: cookie }) });
        const result = await made.call({ action: "transitions", key: "PROJ-1" });
        assert.deepEqual(sent, [cookie]);
        assert.match(result.text, /Jira said 403/);
        assert.ok(!result.text.includes(cookie), result.text);
    });

    test("a token is read by Jig, sent as a bearer token, and shown nowhere", async (t) => {
        const sent: Array<string | null> = [];
        t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
            sent.push(new Headers(init.headers).get("authorization"));
            return new Response(JSON.stringify({ errorMessages: [`token ${TOKEN} refused`] }), { status: 401 });
        });
        const made = harness({ live: true });
        const result = await made.call({ action: "transitions", key: "PROJ-1" });
        assert.deepEqual(sent, [`Bearer ${TOKEN}`]);
        assert.match(result.text, /Jira said 401 .*Jira did not accept the sign-in/);
        assert.ok(!JSON.stringify([result, made.records()]).includes(TOKEN));
    });
});
