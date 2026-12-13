// A draft applied to the person's own jig.json: the file a save would leave, or the plain reasons it cannot be made. No file
// is written here and nothing is resolved.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { describeProblem, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { UiConnectionDraft } from "@clawdbuilder/jig-ui";
import { applyDraft, parseDraft, unexpectedChanges } from "../src/ui-connection-draft.ts";
import type { Applied } from "../src/ui-connection-draft.ts";

const folder = mkdtempSync(path.join(tmpdir(), "jig-cli-draft-"));
after(() => rmSync(folder, { recursive: true, force: true }));
let count = 0;

const COMPANY = {
    environments: { staging: { kind: "test" }, live: { kind: "production" } },
    secrets: { backends: ["pass", "env"] },
    mongo: {
        connections: {
            live: { uri: "mongodb://db.live.example.com:27017", user: "pass:co/user", password: "pass:co/pass" },
        },
    },
};

/** A company file, and the person's own text (undefined: no file). Returns what applyDraft takes. */
function world(own: string | undefined, company: Record<string, unknown> = COMPANY) {
    const dir = path.join(folder, String(++count));
    mkdirSync(dir);
    writeFileSync(path.join(dir, "company.json"), JSON.stringify(company));
    const file = path.join(dir, "jig.json");
    if (own !== undefined) writeFileSync(file, own);
    const jig = loadPolicyConfig({ file });
    return { file, text: own, jig };
}

const MINE = `{
    "extends": "./company.json",
    "environments": {
        "qa": { "kind": "test" }
    },
    "jira": {
        "site": "https://jira.example.com",
        "auth": { "email": "casey@example.com", "token": "pass:work/jira" },
        "projects": ["ABC"]
    },
    "rules": []
}
`;

const draft = (
    rest: Partial<UiConnectionDraft> & Pick<UiConnectionDraft, "connector" | "action">,
): UiConnectionDraft => ({
    values: {},
    ...rest,
});

function applied(base: ReturnType<typeof world>, one: UiConnectionDraft): Applied {
    const parsed = parseDraft(one);
    assert.ok("draft" in parsed, JSON.stringify(parsed));
    const result = applyDraft(parsed.draft, base);
    assert.ok(result.ok, JSON.stringify(result));
    return result;
}

function refused(base: ReturnType<typeof world>, one: UiConnectionDraft): string {
    const parsed = parseDraft(one);
    if ("refusal" in parsed) return parsed.refusal;
    const result = applyDraft(parsed.draft, base);
    assert.equal(result.ok, false, "it was refused");
    return result.ok ? "" : result.problems.join("\n");
}

describe("reading the draft the page sent", () => {
    const edit = (values: Record<string, unknown>) => draft({ id: "jira", connector: "jira", action: "edit", values });

    test("keeps the fields it knows and nothing else", () => {
        const parsed = parseDraft({ ...edit({ site: "https://jira.example.com" }) });
        assert.deepEqual(parsed, { draft: edit({ site: "https://jira.example.com" }) });
    });

    test("refuses what is not a draft: unknown fields, a connector or action it does not know, no values", () => {
        for (const raw of [
            null,
            [],
            "x",
            {},
            { ...edit({}), extra: 1 },
            { ...edit({}), connector: "workflow" },
            { ...edit({}), action: "drop" },
            { ...edit({}), values: [] },
        ]) {
            assert.match((parseDraft(raw) as { refusal: string }).refusal, /was not understood/, JSON.stringify(raw));
        }
    });

    test("needs the card of the connection to edit or remove, and none to add", () => {
        assert.match((parseDraft({ ...edit({}), id: "logs" }) as { refusal: string }).refusal, /not the connection/);
        assert.match(
            (parseDraft({ connector: "jira", action: "edit", values: {} }) as { refusal: string }).refusal,
            /not the connection/,
        );
        assert.match((parseDraft({ ...edit({}), action: "add" }) as { refusal: string }).refusal, /was not understood/);
    });

    test("needs an environment's name for Mongo, and not local or external", () => {
        const mongo = { connector: "mongo", action: "add", values: {} };
        assert.match((parseDraft(mongo) as { refusal: string }).refusal, /name of its environment/);
        assert.match(
            (parseDraft({ ...mongo, environment: "1x" }) as { refusal: string }).refusal,
            /name of its environment/,
        );
        assert.match(
            (parseDraft({ ...mongo, environment: "local" }) as { refusal: string }).refusal,
            /test or production/,
        );
        assert.match(
            (parseDraft({ ...edit({}), environment: "x" }) as { refusal: string }).refusal,
            /was not understood/,
        );
        assert.ok("draft" in parseDraft({ ...mongo, environment: "staging" }));
    });

    test("refuses a key the form does not cover, in the words of a hand edit", () => {
        assert.match(
            (parseDraft(edit({ rules: [] })) as { refusal: string }).refusal,
            /does not cover "rules".*by hand/,
        );
        assert.match(
            (parseDraft(edit({ projects: ["A"] })) as { refusal: string }).refusal,
            /does not cover "projects"/,
        );
    });

    test("refuses a secret in a credential's place, and never repeats it", () => {
        const secret = ["abc", "123", "xyz"].join("-");
        const one = parseDraft(edit({ auth: { email: "casey@example.com", token: secret } })) as { refusal: string };
        assert.match(one.refusal, /jira\.auth\.token: must be a secret reference/);
        assert.ok(!one.refusal.includes(secret));
        assert.match(
            (parseDraft(edit({ auth: { oauth: secret } })) as { refusal: string }).refusal,
            /jira\.auth\.oauth: must be a secret reference/,
        );
        assert.match(
            (parseDraft(edit({ auth: { token: 5 } })) as { refusal: string }).refusal,
            /must be a secret reference/,
        );
        for (const reference of [
            "pass:work/jira",
            "env:JIRA_TOKEN",
            "keychain:jira",
            "op://vault/item/field",
            "cmd:jira-oauth",
            "file:~/.jira",
        ]) {
            assert.ok("draft" in parseDraft(edit({ auth: { token: reference } })), reference);
        }
    });

    test("refuses an address with a user or a password in it, wherever it is", () => {
        const mongo = (uri: string) => ({
            connector: "mongo",
            action: "add",
            environment: "staging",
            values: { connection: { uri } },
        });
        assert.match(
            (parseDraft(mongo("mongodb://user:pw@db.example.com")) as { refusal: string }).refusal,
            /must not hold a user name or password/,
        );
        assert.match(
            (parseDraft(mongo("mongodb+srv://user@db.example.com")) as { refusal: string }).refusal,
            /mongo\.connection\.uri/,
        );
        assert.match(
            (parseDraft(edit({ site: "https://me:pw@jira.example.com" })) as { refusal: string }).refusal,
            /jira\.site/,
        );
        assert.ok("draft" in parseDraft(mongo("mongodb://db.example.com:27017/?replicaSet=rs0")));
    });

    test("takes keep only for a credential", () => {
        assert.ok("draft" in parseDraft(edit({ auth: { email: "casey@example.com", token: { keep: true } } })));
        assert.match((parseDraft(edit({ site: { keep: true } })) as { refusal: string }).refusal, /nothing to keep/);
        assert.match(
            (parseDraft(edit({ auth: { token: { keep: true, more: 1 } } })) as { refusal: string }).refusal,
            /must be a secret reference/,
        );
    });

    test("refuses __proto__, control characters, too much text and too many values", () => {
        const proto = JSON.parse('{"__proto__": {"x": 1}}');
        assert.match(
            (parseDraft(edit({ auth: proto })) as { refusal: string }).refusal,
            /not a name the form can write/,
        );
        assert.match(
            (parseDraft(edit({ site: "https://a.example.com\u0007" })) as { refusal: string }).refusal,
            /control character/,
        );
        assert.match(
            (parseDraft(edit({ site: `https://a.example.com/${"x".repeat(2000)}` })) as { refusal: string }).refusal,
            /too long/,
        );
        const wide = Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`k${i}`, 1]));
        assert.match((parseDraft(edit({ auth: wide })) as { refusal: string }).refusal, /too large for the form/);
    });

    test("takes new environments with a name and a kind, and refuses the rest", () => {
        const add = (newEnvironments: unknown) => ({
            connector: "mongo",
            action: "add",
            environment: "qa2",
            values: {},
            newEnvironments,
        });
        assert.ok("draft" in parseDraft(add([{ name: "qa2", kind: "test" }])));
        assert.match(
            (parseDraft(add([{ name: "qa2", kind: "local" }])) as { refusal: string }).refusal,
            /test or a production/,
        );
        assert.match(
            (parseDraft(add([{ name: "qa2", kind: "test", mask: false }])) as { refusal: string }).refusal,
            /was not understood/,
        );
        assert.match(
            (parseDraft(add([{ name: "9", kind: "test" }])) as { refusal: string }).refusal,
            /new environment's name/,
        );
        assert.match(
            (
                parseDraft(
                    add([
                        { name: "a", kind: "test" },
                        { name: "a", kind: "test" },
                    ]),
                ) as { refusal: string }
            ).refusal,
            /named twice/,
        );
        assert.match((parseDraft(add("x")) as { refusal: string }).refusal, /was not understood/);
    });
});

describe("changing Jira", () => {
    const auth = { email: "casey@example.com", token: "pass:work/jira" };

    test("edits one value and moves nothing else in the file", () => {
        const made = applied(
            world(MINE),
            draft({ id: "jira", connector: "jira", action: "edit", values: { site: "https://other.example.com" } }),
        );
        assert.equal(made.text, MINE.replace("https://jira.example.com", "https://other.example.com"));
        assert.deepEqual(made.sections, ["jira"]);
        assert.equal(made.connection, "jira");
        assert.deepEqual(made.warnings, []);
        assert.deepEqual(made.section, { site: "https://other.example.com", auth, projects: ["ABC"] });
    });

    test("changes the sign-in as one object, and leaves the keys the form does not cover", () => {
        const made = applied(
            world(MINE),
            draft({
                id: "jira",
                connector: "jira",
                action: "edit",
                values: { auth: { oauth: "cmd:jira-oauth", cloudId: "abc-123" } },
            }),
        );
        assert.match(
            made.text,
            /"auth": \{\n {12}"oauth": "cmd:jira-oauth",\n {12}"cloudId": "abc-123"\n {8}\},\n {8}"projects": \["ABC"\]/,
        );
        assert.equal(
            loadPolicyConfig({ file: "/x/jig.json", text: made.text }).problems.length,
            1,
            "only the missing extended file",
        );
    });

    test("leaves a credential as it is when the page says keep, even if it is not a reference", () => {
        const secret = ["pasted", "by", "hand"].join("-");
        const text = MINE.replace("pass:work/jira", secret);
        const made = applied(
            world(text),
            draft({
                id: "jira",
                connector: "jira",
                action: "edit",
                values: {
                    site: "https://other.example.com",
                    auth: { email: "casey@example.com", token: { keep: true } },
                },
            }),
        );
        assert.equal(made.text, text.replace("https://jira.example.com", "https://other.example.com"));
    });

    test("refuses to keep a credential the file does not hold", () => {
        const one = refused(
            world(MINE),
            draft({ id: "jira", connector: "jira", action: "edit", values: { auth: { oauth: { keep: true } } } }),
        );
        assert.match(one, /auth\.oauth: there is nothing in your jig\.json to keep/);
    });

    test("removes a key given as null, and the whole section on remove", () => {
        const text = MINE.replace('"site"', '"environment": "qa",\n        "site"');
        const cleared = applied(
            world(text),
            draft({ id: "jira", connector: "jira", action: "edit", values: { environment: null } }),
        );
        assert.equal(cleared.text, MINE);
        const gone = applied(world(MINE), draft({ id: "jira", connector: "jira", action: "remove" }));
        assert.ok(!gone.text.includes("jira"));
        assert.equal(gone.section, undefined);
        assert.match(gone.warnings.join(" "), /loses this connection/);
        assert.equal(JSON.parse(gone.text).rules.length, 0);
    });

    test("adds the section to a file that has none, and to a file that is not there", () => {
        const values = { site: "https://jira.example.com", auth };
        const first = applied(
            world('{\n  "extends": "./company.json"\n}\n'),
            draft({ connector: "jira", action: "add", values }),
        );
        assert.equal(
            first.text,
            '{\n  "extends": "./company.json",\n  "jira": {\n    "site": "https://jira.example.com",\n    "auth": {\n      "email": "casey@example.com",\n      "token": "pass:work/jira"\n    }\n  }\n}\n',
        );
        const fresh = applied(world(undefined), draft({ connector: "jira", action: "add", values }));
        assert.deepEqual(JSON.parse(fresh.text), { jira: { site: "https://jira.example.com", auth } });
        assert.ok(fresh.text.endsWith("}\n"));
    });

    test("needs a site and a sign-in to add, and refuses an add of one that exists", () => {
        assert.match(
            refused(
                world(undefined),
                draft({ connector: "jira", action: "add", values: { site: "https://jira.example.com" } }),
            ),
            /needs its site and a way to sign in/,
        );
        assert.match(
            refused(
                world(MINE),
                draft({ connector: "jira", action: "add", values: { site: "https://x.example.com", auth } }),
            ),
            /exists already/,
        );
        assert.match(
            refused(
                world(undefined),
                draft({ id: "jira", connector: "jira", action: "edit", values: { site: "https://x.example.com" } }),
            ),
            /no such connection/,
        );
    });

    test("keeps the section where the file has it: under sections", () => {
        const text =
            '{\n  "sections": {\n    "jira": { "site": "https://jira.example.com", "auth": { "token": "pass:a" } }\n  }\n}\n';
        const made = applied(
            world(text),
            draft({ id: "jira", connector: "jira", action: "edit", values: { site: "https://b.example.com" } }),
        );
        assert.equal(made.text, text.replace("jira.example.com", "b.example.com"));
        const both =
            '{ "jira": {"site": "https://a.example.com"}, "sections": { "jira": {"site": "https://b.example.com"} } }';
        assert.match(
            refused(
                world(both),
                draft({ id: "jira", connector: "jira", action: "edit", values: { site: "https://c.example.com" } }),
            ),
            /top level and under "sections"/,
        );
    });

    test("puts a new section under sections when that is where the file keeps them", () => {
        const text =
            '{\n  "sections": {\n    "logs": { "backend": { "type": "loki", "url": "https://l.example.com", "auth": { "token": "pass:l" } } }\n  }\n}\n';
        const made = applied(
            world(text),
            draft({ connector: "jira", action: "add", values: { site: "https://jira.example.com", auth } }),
        );
        assert.ok(JSON.parse(made.text).sections.jira.site);
        assert.equal(Object.hasOwn(JSON.parse(made.text), "jira"), false);
    });

    test("writes a company-only connection's overrides into the person's file, over the company's", () => {
        const company = { ...COMPANY, jira: { site: "https://jira.example.com", auth: { token: "pass:co/jira" } } };
        const made = applied(
            world('{ "extends": "./company.json" }', company),
            draft({ id: "jira", connector: "jira", action: "edit", values: { environment: "staging" } }),
        );
        assert.deepEqual(JSON.parse(made.text).jira, { environment: "staging" });
        assert.match(
            refused(
                world('{ "extends": "./company.json" }', company),
                draft({ id: "jira", connector: "jira", action: "remove" }),
            ),
            /comes from a company file/,
        );
    });
});

describe("changing Mongo", () => {
    const connection = { uri: "mongodb://db.example.com:27017", user: "pass:work/user", password: "pass:work/pass" };

    test("adds a connection in a defined environment", () => {
        const made = applied(
            world(MINE),
            draft({ connector: "mongo", action: "add", environment: "qa", values: { connection } }),
        );
        assert.deepEqual(JSON.parse(made.text).mongo, { connections: { qa: connection } });
        assert.deepEqual(made.sections, ["mongo"]);
        assert.equal(made.connection, "mongo:qa");
        assert.equal(JSON.parse(made.text).jira.site, "https://jira.example.com");
    });

    test("adds a new environment with its kind, and warns about a test one", () => {
        const made = applied(
            world(MINE),
            draft({
                connector: "mongo",
                action: "add",
                environment: "qa2",
                newEnvironments: [{ name: "qa2", kind: "test" }],
                values: { connection },
            }),
        );
        const written = JSON.parse(made.text);
        assert.deepEqual(written.environments, { qa: { kind: "test" }, qa2: { kind: "test" } });
        assert.deepEqual(made.sections, ["mongo", "environments"]);
        assert.match(
            made.warnings.join(" "),
            /qa2.*write there asks you instead of being denied.*not masked for that name in any connector/,
        );
        const live = applied(
            world(MINE),
            draft({
                connector: "mongo",
                action: "add",
                environment: "prod2",
                newEnvironments: [{ name: "prod2", kind: "production" }],
                values: { connection },
            }),
        );
        assert.deepEqual(live.warnings, []);
    });

    test("refuses an environment that is not defined, and a change to one that is", () => {
        assert.match(
            refused(
                world(MINE),
                draft({ connector: "mongo", action: "add", environment: "nowhere", values: { connection } }),
            ),
            /"nowhere" is not defined/,
        );
        for (const name of ["qa", "staging", "live", "production", "external"]) {
            const one = refused(
                world(MINE),
                draft({
                    connector: "mongo",
                    action: "add",
                    environment: "qa3",
                    newEnvironments: [{ name, kind: "test" }],
                    values: { connection },
                }),
            );
            assert.match(one, /is defined already/, name);
        }
    });

    test("refuses an add where a connection exists, and an edit where none does", () => {
        assert.match(
            refused(
                world(MINE),
                draft({ connector: "mongo", action: "add", environment: "live", values: { connection } }),
            ),
            /exists already/,
        );
        assert.match(
            refused(
                world(MINE),
                draft({
                    id: "mongo:qa",
                    connector: "mongo",
                    action: "edit",
                    environment: "qa",
                    values: { connection },
                }),
            ),
            /no such connection/,
        );
    });

    test("edits what the person sets over a company connection, and refuses to remove the company's", () => {
        const made = applied(
            world(MINE),
            draft({
                id: "mongo:live",
                connector: "mongo",
                action: "edit",
                environment: "live",
                values: { connection: { authSource: "admin" } },
            }),
        );
        assert.deepEqual(JSON.parse(made.text).mongo, { connections: { live: { authSource: "admin" } } });
        assert.match(
            refused(
                world(MINE),
                draft({ id: "mongo:live", connector: "mongo", action: "remove", environment: "live" }),
            ),
            /comes from a company file/,
        );
    });

    test("writes several connections by name with their own read limits, and checks their names", () => {
        const several = { orders: connection, billing: { ...connection, tls: true } };
        const made = applied(
            world(MINE),
            draft({
                connector: "mongo",
                action: "add",
                environment: "qa",
                values: { connection: several, access: { orders: { deny: ["a.b"] } } },
            }),
        );
        assert.deepEqual(JSON.parse(made.text).mongo.connections.qa, several);
        assert.deepEqual(JSON.parse(made.text).mongo.access.qa, { orders: { deny: ["a.b"] } });
        assert.match(
            refused(
                world(MINE),
                draft({
                    connector: "mongo",
                    action: "add",
                    environment: "qa",
                    values: { connection: { deny: connection } },
                }),
            ),
            /not deny, allow or javascript/,
        );
        assert.match(
            refused(
                world(MINE),
                draft({
                    connector: "mongo",
                    action: "add",
                    environment: "qa",
                    values: { connection: { "bad name": connection } },
                }),
            ),
            /letters, digits/,
        );
        assert.match(
            refused(
                world(MINE),
                draft({
                    connector: "mongo",
                    action: "add",
                    environment: "qa",
                    values: { connection: { orders: "x" } },
                }),
            ),
            /its own address/,
        );
    });

    test("keeps the form the company chose: one connection, or several by name", () => {
        const company = { ...COMPANY, mongo: { connections: { live: { orders: connection, billing: connection } } } };
        const one = refused(
            world(MINE, company),
            draft({
                id: "mongo:live",
                connector: "mongo",
                action: "edit",
                environment: "live",
                values: { connection: { uri: "mongodb://x.example.com" } },
            }),
        );
        assert.match(one, /defines this environment by name/);
    });

    test("removes the person's connection and its read limits, and the section when it is the last", () => {
        const text = JSON.stringify(
            {
                extends: "./company.json",
                environments: { qa: { kind: "test" } },
                mongo: { connections: { qa: connection }, access: { qa: { deny: ["a.b"] } } },
            },
            null,
            2,
        );
        const gone = applied(
            world(text),
            draft({ id: "mongo:qa", connector: "mongo", action: "remove", environment: "qa" }),
        );
        assert.deepEqual(JSON.parse(gone.text), { extends: "./company.json", environments: { qa: { kind: "test" } } });
        const two = JSON.stringify(
            { mongo: { connections: { qa: connection, qa2: connection }, access: { qa: { deny: ["a.b"] } } } },
            null,
            2,
        );
        const one = applied(
            world(two),
            draft({ id: "mongo:qa", connector: "mongo", action: "remove", environment: "qa" }),
        );
        assert.deepEqual(JSON.parse(one.text), { mongo: { connections: { qa2: connection } } });
    });
});

describe("changing Logs", () => {
    const backend = { type: "loki", url: "https://logs.example.com", auth: { token: "pass:work/logs" } };

    test("adds and edits the backend and its environments, leaving the keys the form does not cover", () => {
        const first = applied(
            world(MINE),
            draft({
                connector: "logs",
                action: "add",
                values: { backend, environments: { staging: { selector: '{app="x"}' } } },
            }),
        );
        const written = JSON.parse(first.text);
        assert.deepEqual(written.logs.backend, backend);
        const text = JSON.stringify({ logs: { backend, maxWindow: "1h" } }, null, 2);
        const second = applied(
            world(text),
            draft({ id: "logs", connector: "logs", action: "edit", values: { backend: { ...backend, tenant: "t1" } } }),
        );
        assert.deepEqual(JSON.parse(second.text).logs, { backend: { ...backend, tenant: "t1" }, maxWindow: "1h" });
    });

    test("leaves the sign-in's credential as it was with keep", () => {
        const secret = ["hand", "typed"].join("-");
        const text = JSON.stringify(
            { logs: { backend: { ...backend, auth: { username: "u", password: secret } } } },
            null,
            2,
        );
        const made = applied(
            world(text),
            draft({
                id: "logs",
                connector: "logs",
                action: "edit",
                values: { backend: { ...backend, auth: { username: "u", password: { keep: true } }, tenant: "t" } },
            }),
        );
        assert.equal(JSON.parse(made.text).logs.backend.auth.password, secret);
        assert.equal(JSON.parse(made.text).logs.backend.tenant, "t");
    });
});

describe("what a company locks", () => {
    const locked = {
        ...COMPANY,
        locks: ["logs.backend.auth", "jira"],
        logs: { backend: { type: "loki", url: "https://logs.example.com", auth: { token: "pass:co/logs" } } },
    };
    const mine = '{ "extends": "./company.json" }';

    test("refuses a change at or under a locked path, naming the lock and not a value", () => {
        const one = refused(
            world(mine, locked),
            draft({
                connector: "jira",
                action: "add",
                values: { site: "https://j.example.com", auth: { token: "pass:me/j" } },
            }),
        );
        assert.match(one, /"jira" is locked by a company file/);
        const two = refused(
            world(mine, locked),
            draft({
                id: "logs",
                connector: "logs",
                action: "edit",
                values: { backend: { auth: { token: "pass:me/l" } } },
            }),
        );
        assert.match(two, /"logs\.backend\.auth" is locked/);
    });

    test("refuses a value that brings a locked key under a parent it sets, and allows taking out what the person holds", () => {
        const text = JSON.stringify({
            extends: "./company.json",
            logs: { environments: { staging: { index: "a-*" } } },
        });
        const one = refused(
            world(text, locked),
            draft({
                id: "logs",
                connector: "logs",
                action: "edit",
                values: { backend: { auth: { token: "pass:me/l" } } },
            }),
        );
        assert.match(one, /"logs\.backend\.auth" is locked/);
        const bring = refused(
            world(mine, locked),
            draft({
                id: "logs",
                connector: "logs",
                action: "edit",
                values: { backend: { url: "https://x.example.com", auth: { token: "pass:me/l" } } },
            }),
        );
        assert.match(
            bring,
            /"logs\.backend\.auth" is locked by a company file, so a change to "logs" cannot be made here/,
        );
        // The person's own section holds nothing locked, so taking it out breaks no lock.
        const gone = applied(world(text, locked), draft({ id: "logs", connector: "logs", action: "remove" }));
        assert.deepEqual(JSON.parse(gone.text), { extends: "./company.json" });
    });

    test("allows a change beside a lock, and the whole result is checked again with the locks", () => {
        const made = applied(
            world(mine, locked),
            draft({ id: "logs", connector: "logs", action: "edit", values: { backend: { tenant: "t" } } }),
        );
        assert.deepEqual(JSON.parse(made.text).logs, { backend: { tenant: "t" } });
        const check = loadPolicyConfig({ file: path.join(folder, String(count), "jig.json"), text: made.text });
        assert.deepEqual(check.problems, []);
    });

    test("leaves a sibling that takes a locked choice's place to the whole-result check", () => {
        const made = applied(
            world(mine, locked),
            draft({ id: "logs", connector: "logs", action: "edit", values: { backend: { transport: "corp" } } }),
        );
        const check = loadPolicyConfig({ file: path.join(folder, String(count), "jig.json"), text: made.text });
        assert.match(
            check.problems.map(describeProblem).join("\n"),
            /logs\.backend\.transport: takes the place of "logs\.backend\.auth"/,
        );
    });
});

describe("what a change may touch", () => {
    test("compares the file before and after: a policy key, an environment's kind, another section", () => {
        const before = {
            rules: [],
            environments: { qa: { kind: "test" } },
            sections: { logs: { a: 1 } },
            jira: { a: 1 },
        };
        const clone = () => structuredClone(before) as Record<string, unknown>;
        assert.deepEqual(unexpectedChanges(before, clone(), "jira", false), []);
        assert.deepEqual(unexpectedChanges(before, { ...clone(), rules: [1] }, "jira", false), ["rules"]);
        assert.deepEqual(unexpectedChanges(before, { ...clone(), secrets: {} }, "jira", true), ["secrets"]);
        assert.deepEqual(unexpectedChanges(before, { ...clone(), jira: { a: 2 } }, "jira", false), []);
        assert.deepEqual(unexpectedChanges(before, { ...clone(), jira: { a: 2 } }, "mongo", false), ["jira"]);
        assert.deepEqual(
            unexpectedChanges(
                before,
                { ...clone(), environments: { qa: { kind: "test" }, b: { kind: "test" } } },
                "jira",
                false,
            ),
            ["environments"],
        );
        assert.deepEqual(
            unexpectedChanges(
                before,
                { ...clone(), environments: { qa: { kind: "test" }, b: { kind: "test" } } },
                "jira",
                true,
            ),
            [],
        );
        assert.deepEqual(
            unexpectedChanges(before, { ...clone(), environments: { qa: { kind: "production" } } }, "jira", true),
            ["environments"],
        );
        assert.deepEqual(unexpectedChanges(before, { ...clone(), environments: {} }, "jira", true), ["environments"]);
        assert.deepEqual(unexpectedChanges(before, { ...clone(), sections: { logs: { a: 2 } } }, "jira", false), [
            "sections.logs",
        ]);
        assert.deepEqual(
            unexpectedChanges(before, { ...clone(), sections: { logs: { a: 1 }, jira: {} } }, "jira", false),
            [],
        );
    });
});

describe("how the file is written", () => {
    test("keeps CRLF line endings, tabs and a byte-order mark", () => {
        const text =
            '\ufeff{\r\n\t"extends": "./company.json",\r\n\t"jira": {\r\n\t\t"site": "https://a.example.com",\r\n\t\t"auth": { "token": "pass:a" }\r\n\t}\r\n}\r\n';
        const made = applied(
            world(text),
            draft({ id: "jira", connector: "jira", action: "edit", values: { environment: "staging" } }),
        );
        assert.equal(
            made.text,
            text.replace(
                '"auth": { "token": "pass:a" }',
                '"auth": { "token": "pass:a" },\r\n\t\t"environment": "staging"',
            ),
        );
    });

    test("writes the whole file again, with its indentation, when a splice does not give the object (and says so)", () => {
        const text =
            '{\n    "jira": { "site": "https://a.example.com", "auth": { "token": "pass:a" } },\n    "jira": { "site": "https://b.example.com", "auth": { "token": "pass:a" } }\n}\n';
        const made = applied(
            world(text),
            draft({ id: "jira", connector: "jira", action: "edit", values: { site: "https://c.example.com" } }),
        );
        assert.equal(JSON.parse(made.text).jira.site, "https://c.example.com");
        assert.match(made.text, /^\{\n {4}"jira": \{\n {8}"site"/);
        assert.match(made.warnings.join(" "), /written again with its own indentation and line endings/);
    });

    test("refuses a file that is not one JSON object", () => {
        assert.match(
            refused(
                world("{ nope"),
                draft({
                    connector: "jira",
                    action: "add",
                    values: { site: "https://a.example.com", auth: { token: "pass:a" } },
                }),
            ),
            /not one valid JSON object/,
        );
        assert.match(
            refused(
                world("[]"),
                draft({
                    connector: "jira",
                    action: "add",
                    values: { site: "https://a.example.com", auth: { token: "pass:a" } },
                }),
            ),
            /not one valid JSON object/,
        );
        assert.match(
            refused(
                world('{ "jira": 3 }'),
                draft({ id: "jira", connector: "jira", action: "edit", values: { site: "https://a.example.com" } }),
            ),
            /is not an object/,
        );
    });

    test("says when nothing would change", () => {
        assert.match(
            refused(
                world(MINE),
                draft({ id: "jira", connector: "jira", action: "edit", values: { site: "https://jira.example.com" } }),
            ),
            /Nothing changes/,
        );
    });
});
