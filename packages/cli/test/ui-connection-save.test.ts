// The workbench's changes to connections, end to end in the CLI: a form read from the settings, a preview that writes nothing,
// and a save that is bound to that preview, copies the old file first, writes the person's own file only, and leaves one
// record line that holds no value. Every refusal leaves the file as it was.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import { createContext } from "../src/context.ts";
import { mergedSection } from "../src/settings.ts";
import { createConnectionEditor, TOKEN_LIFETIME_MS } from "../src/ui-connection-save.ts";
import { machine, NOW } from "./support.ts";
import type { Machine } from "./support.ts";

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const modeOf = (file: string): string => (lstatSync(file).mode & 0o777).toString(8);

const MINE = `{
    "extends": "./company.json",
    "jira": {
        "site": "https://jira.example.com",
        "auth": { "email": "casey@example.com", "token": "pass:work/jira" }
    }
}
`;

/** A machine with the company file beside the person's, whose own text is `own` (undefined: no file). */
function setup(own: string | null = MINE, company: Record<string, unknown> = {}) {
    const m = machine();
    m.put(path.join(path.dirname(m.files.jig), "company.json"), {
        environments: { staging: { kind: "test" } },
        secrets: { backends: ["pass", "env"] },
        ...company,
    });
    if (own !== null) m.put(m.files.jig, own);
    let clock = NOW;
    const ctx = createContext({ env: m.env, cwd: m.cwd, adapters: m.adapters(), now: () => clock }, m.configDir);
    return {
        m,
        ctx,
        editor: createConnectionEditor(ctx),
        advance: (ms: number) => {
            clock = new Date(clock.getTime() + ms);
        },
        text: () => readFileSync(m.files.jig, "utf8"),
        history: () => {
            const folder = path.join(m.stateDir, "settings-history");
            return existsSync(folder) ? readdirSync(folder).map((name) => path.join(folder, name)) : [];
        },
        records: () => {
            const folder = path.join(m.stateDir, "records");
            return existsSync(folder)
                ? readdirSync(folder).flatMap((name) =>
                      readFileSync(path.join(folder, name), "utf8")
                          .split("\n")
                          .filter(Boolean)
                          .map((line) => JSON.parse(line) as Record<string, unknown>),
                  )
                : [];
        },
    };
}

const SITE = { id: "jira", connector: "jira", action: "edit", values: { site: "https://other.example.com" } } as const;

describe("a connection's form", () => {
    test("holds the person's own values, the company's, what is locked and the environments", () => {
        const { editor } = setup(MINE, {
            locks: ["jira.auth"],
            jira: { site: "https://company.example.com", environment: "staging", auth: { token: "pass:co/jira" } },
        });
        const form = editor.form({ id: "jira" });
        assert.ok(form);
        assert.deepEqual(
            { connector: form.connector, id: form.id, exists: form.exists, own: form.own },
            { connector: "jira", id: "jira", exists: true, own: true },
        );
        assert.deepEqual(form.values.site, "https://jira.example.com");
        assert.deepEqual(form.defaults, {
            site: "https://company.example.com",
            environment: "staging",
            auth: { token: "pass:co/jira" },
        });
        assert.deepEqual(form.locked, ["auth"]);
        assert.ok(form.environments.some((one) => one.name === "staging" && one.kind === "test"));
        assert.deepEqual(form.secretBackends, ["pass", "env"]);
    });

    test("never holds a credential that is not a reference, nor an address's user and password", () => {
        const secret = ["pasted", "token"].join("-");
        const { editor } = setup(
            JSON.stringify({
                extends: "./company.json",
                jira: { site: "https://me:pw@jira.example.com", auth: { email: "casey@example.com", token: secret } },
                mongo: {
                    connections: { staging: { uri: "mongodb://u:p@db.example.com", user: "pass:a", password: "oops" } },
                },
            }),
        );
        const jira = editor.form({ id: "jira" });
        assert.deepEqual(jira?.values.auth, { email: "casey@example.com", token: { keep: true } });
        assert.equal(jira?.values.site, "https://jira.example.com");
        const mongo = editor.form({ id: "mongo:staging" });
        assert.deepEqual(mongo?.values.connection, {
            uri: "mongodb://db.example.com",
            user: "pass:a",
            password: { keep: true },
        });
        assert.ok(!JSON.stringify([jira, mongo]).includes(secret));
        assert.ok(!JSON.stringify([jira, mongo]).includes("pw@"));
    });

    test("says a connection does not exist, for a form to add one, and has no form for anything else", () => {
        const { editor } = setup(null);
        const add = editor.form({ connector: "mongo" });
        assert.deepEqual([add?.exists, add?.own, add?.values, add?.id], [false, false, {}, undefined]);
        assert.equal(editor.form({ id: "workflow" })?.connector, undefined);
        assert.equal(editor.form({ connector: "workflow" as "jira" }), undefined);
        assert.equal(editor.form({ id: "mongo:" }), undefined);
    });

    test("marks the whole form locked when the company locks the section", () => {
        const { editor } = setup(MINE, { locks: ["jira"] });
        assert.deepEqual(editor.form({ id: "jira" })?.locked, [""]);
    });
});

describe("a preview", () => {
    test("is the diff of the person's own file and a token, and writes nothing", () => {
        const made = setup();
        const answer = made.editor.preview(SITE);
        assert.deepEqual(answer.problems, []);
        assert.equal(answer.file, made.m.files.jig);
        assert.match(answer.token ?? "", /^[A-Za-z0-9_-]{32}$/);
        assert.equal(
            answer.diff,
            '--- jig.json (now)\n+++ jig.json (after Save)\n@@ -1,7 +1,7 @@\n {\n     "extends": "./company.json",\n     "jira": {\n-        "site": "https://jira.example.com",\n+        "site": "https://other.example.com",\n         "auth": { "email": "casey@example.com", "token": "pass:work/jira" }\n     }\n }\n',
        );
        assert.equal(made.text(), MINE);
        assert.deepEqual(made.history(), []);
        assert.deepEqual(made.records(), []);
    });

    test("hides a credential that is not a reference, and an address's user, in both sides of the diff", () => {
        const secret = ["pasted", "by", "hand"].join("-");
        const own = JSON.stringify(
            {
                extends: "./company.json",
                jira: { site: "https://jira.example.com", auth: { email: "a@example.com", token: secret } },
            },
            null,
            4,
        );
        const made = setup(own);
        const answer = made.editor.preview({
            id: "jira",
            connector: "jira",
            action: "edit",
            values: { site: "https://other.example.com", auth: { email: "a@example.com", token: { keep: true } } },
        });
        assert.deepEqual(answer.problems, []);
        assert.ok(!answer.diff.includes(secret), answer.diff);
        assert.ok(answer.diff.includes('"token": "(hidden)"'));
        assert.ok(answer.diff.includes("other.example.com"));
    });

    test("shows a reference as it is", () => {
        const made = setup();
        const answer = made.editor.preview({ ...SITE, values: { auth: { oauth: "cmd:jira-oauth" } } });
        assert.match(answer.diff, /\+ {12}"oauth": "cmd:jira-oauth"/);
    });

    test("gives no token for a refusal, and says why", () => {
        const made = setup();
        const secret = ["abc", "def", "ghi"].join("-");
        const refused = made.editor.preview({ ...SITE, values: { auth: { token: secret } } });
        assert.equal(refused.token, undefined);
        assert.match(refused.problems.join(" "), /jira\.auth\.token: must be a secret reference/);
        assert.ok(!JSON.stringify(refused).includes(secret));
        assert.equal(refused.diff, "");
        assert.match(made.editor.preview("x").problems.join(" "), /was not understood/);
        assert.match(
            made.editor.preview({ ...SITE, values: { rules: [] } }).problems.join(" "),
            /does not cover "rules"/,
        );
    });

    test("gives no token when the whole result would not load, and shows the diff and the problems", () => {
        const made = setup(MINE, { locks: ["logs.backend.auth"] });
        const answer = made.editor.preview({
            id: "jira",
            connector: "jira",
            action: "edit",
            values: { environment: "staging" },
        });
        assert.deepEqual(answer.problems, []);
        const bad = setup(
            MINE.replace(
                '"extends": "./company.json",',
                '"extends": "./company.json",\n    "rules": [{ "tool": "x", "action": 3 }],',
            ),
        );
        const refused = bad.editor.preview(SITE);
        assert.equal(refused.token, undefined);
        assert.ok(refused.problems.length > 0);
        assert.match(refused.diff, /other\.example\.com/);
    });

    test("refuses a file that is a link, is too large, or is not valid JSON, before it applies anything", () => {
        const made = setup(null);
        const real = path.join(made.m.root, "real.json");
        writeFileSync(real, MINE);
        symlinkSync(real, made.m.files.jig);
        assert.match(made.editor.preview(SITE).problems.join(" "), /is a link/);
        const big = setup(`{ "pad": "${"x".repeat(1024 * 1024)}" }`);
        assert.match(big.editor.preview(SITE).problems.join(" "), /too large/);
        const broken = setup("{ nope");
        assert.match(broken.editor.preview({ ...SITE }).problems.join(" "), /not one valid JSON object/);
    });
});

describe("a save", () => {
    test("writes the file the preview showed, after copying the old one, and leaves one record without a value", () => {
        const made = setup();
        const { token } = made.editor.preview(SITE);
        const saved = made.editor.save(token);
        assert.ok(saved.ok, JSON.stringify(saved));
        assert.equal(
            saved.message,
            "Saved. New sessions use it. Sessions already running keep the old settings until they restart.",
        );
        assert.equal(made.text(), MINE.replace("https://jira.example.com", "https://other.example.com"));
        assert.equal(modeOf(made.m.files.jig), "600");

        const [copy] = made.history();
        assert.equal(made.history().length, 1);
        assert.equal(readFileSync(copy as string, "utf8"), MINE);
        assert.match(path.basename(copy as string), /^2026-03-04T\d\d-\d\d-\d\dZ-jig\.json$/);
        assert.equal(modeOf(copy as string), "600");
        assert.equal(modeOf(path.dirname(copy as string)), "700");
        assert.equal(saved.history, copy);

        const [line, ...rest] = made.records();
        assert.equal(rest.length, 0);
        assert.equal(line?.kind, "settings");
        assert.deepEqual(
            [line?.file, line?.sections, line?.action, line?.connection, line?.proof, line?.agent],
            [made.m.files.jig, ["jira"], "edit", "jira", "session", "jig-ui"],
        );
        assert.equal(line?.before, sha(MINE));
        assert.equal(line?.after, sha(made.text()));
        assert.ok(!JSON.stringify(line).includes("example.com"), "no value in the record");
    });

    test("is single use, and a token that was never given is not one", () => {
        const made = setup();
        const { token } = made.editor.preview(SITE);
        assert.ok(made.editor.save(token).ok);
        const again = made.editor.save(token);
        assert.deepEqual([again.ok, again.ok ? 0 : again.status], [false, 410]);
        for (const given of [undefined, 7, "", "nope", null]) {
            const result = made.editor.save(given);
            assert.deepEqual([result.ok, result.ok ? 0 : result.status], [false, 410], String(given));
        }
        assert.equal(made.history().length, 1);
    });

    test("ends after five minutes", () => {
        const made = setup();
        const { token } = made.editor.preview(SITE);
        made.advance(TOKEN_LIFETIME_MS + 1);
        const result = made.editor.save(token);
        assert.deepEqual([result.ok, result.ok ? 0 : result.status], [false, 410]);
        assert.equal(made.text(), MINE);
        const fresh = made.editor.preview(SITE).token;
        made.advance(TOKEN_LIFETIME_MS - 1000);
        assert.ok(made.editor.save(fresh).ok);
    });

    test("refuses when the file changed since the preview, and leaves the hand edit alone", () => {
        const made = setup();
        const { token } = made.editor.preview(SITE);
        const edited = MINE.replace("casey@", "dana@");
        writeFileSync(made.m.files.jig, edited);
        const result = made.editor.save(token);
        assert.deepEqual([result.ok, result.ok ? 0 : result.status], [false, 409]);
        assert.match(result.ok ? "" : result.message, /changed since you reviewed/);
        assert.equal(made.text(), edited);
        assert.deepEqual(made.history(), []);
        assert.deepEqual(made.records(), []);
    });

    test("refuses when a file appears where there was none", () => {
        const made = setup(null);
        const { token } = made.editor.preview({
            connector: "jira",
            action: "add",
            values: { site: "https://j.example.com", auth: { token: "pass:a" } },
        });
        assert.ok(token);
        made.m.put(made.m.files.jig, "{}");
        const result = made.editor.save(token);
        assert.deepEqual([result.ok, result.ok ? 0 : result.status], [false, 409]);
        assert.equal(made.text(), "{}");
    });

    test("refuses when the file became a link after the preview, though the link leads to the same text", () => {
        const made = setup();
        const { token } = made.editor.preview(SITE);
        const target = path.join(made.m.root, "elsewhere.json");
        writeFileSync(target, MINE);
        rmSync(made.m.files.jig);
        symlinkSync(target, made.m.files.jig);
        const result = made.editor.save(token);
        assert.deepEqual([result.ok, result.ok ? 0 : result.status], [false, 403]);
        assert.match(result.ok ? "" : result.message, /is a link/);
        assert.equal(readFileSync(target, "utf8"), MINE);
        assert.deepEqual(made.history(), []);
    });

    test("checks the whole result again, and refuses what a company file changed meanwhile", () => {
        const made = setup();
        const { token } = made.editor.preview(SITE);
        made.m.put(path.join(path.dirname(made.m.files.jig), "company.json"), { locks: ["jira"] });
        const result = made.editor.save(token);
        assert.deepEqual([result.ok, result.ok ? 0 : result.status], [false, 409]);
        assert.match(result.ok ? "" : result.message, /would not load cleanly.*locks/s);
        assert.equal(made.text(), MINE);
    });

    test("makes the folder (0700) and the file (0600) on a machine that has none", () => {
        const made = setup(null);
        assert.equal(existsSync(path.dirname(made.m.files.jig)), true, "the company file's folder");
        const folder = path.join(made.m.root, "fresh");
        const m2 = machine();
        const ctx = createContext(
            { env: m2.env, cwd: m2.cwd, adapters: m2.adapters(), now: () => NOW },
            path.join(folder, "jig"),
        );
        const editor = createConnectionEditor(ctx);
        const { token } = editor.preview({
            connector: "jira",
            action: "add",
            values: { site: "https://j.example.com", auth: { token: "pass:a" } },
        });
        assert.ok(token);
        const saved = editor.save(token);
        assert.ok(saved.ok, JSON.stringify(saved));
        const file = path.join(folder, "jig", "jig.json");
        assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
            jira: { site: "https://j.example.com", auth: { token: "pass:a" } },
        });
        assert.equal(modeOf(file), "600");
        assert.equal(modeOf(path.dirname(file)), "700");
        assert.equal(saved.history, undefined);
        const [line] = readFileSync(
            path.join(m2.stateDir, "records", readdirSync(path.join(m2.stateDir, "records"))[0] as string),
            "utf8",
        )
            .split("\n")
            .filter(Boolean)
            .map((one) => JSON.parse(one));
        assert.equal("before" in line, false);
        assert.equal(line.action, "add");
    });

    test("never writes an extended file or anything beside the person's file and the state folder", () => {
        const made = setup();
        const company = path.join(path.dirname(made.m.files.jig), "company.json");
        const before = readFileSync(company, "utf8");
        const { token } = made.editor.preview({
            id: "jira",
            connector: "jira",
            action: "edit",
            values: { environment: "staging" },
        });
        assert.ok(made.editor.save(token).ok);
        assert.equal(readFileSync(company, "utf8"), before);
        assert.deepEqual(readdirSync(path.dirname(made.m.files.jig)).sort(), ["company.json", "jig.json"]);
    });

    test("keeps a credential the page never saw, and the diff never held it", () => {
        const secret = ["only", "in", "the", "file"].join("-");
        const own = `${JSON.stringify(
            {
                extends: "./company.json",
                jira: { site: "https://j.example.com", auth: { email: "a@example.com", token: secret } },
            },
            null,
            2,
        )}\n`;
        const made = setup(own);
        const answer = made.editor.preview({
            id: "jira",
            connector: "jira",
            action: "edit",
            values: { site: "https://k.example.com", auth: { email: "a@example.com", token: { keep: true } } },
        });
        assert.ok(!JSON.stringify(answer).includes(secret));
        assert.ok(made.editor.save(answer.token).ok);
        assert.equal(JSON.parse(made.text()).jira.auth.token, secret);
        assert.equal(JSON.parse(made.text()).jira.site, "https://k.example.com");
    });

    test("removes a connection the person added, and the old file stays in the history", () => {
        const made = setup();
        const { token, warnings } = made.editor.preview({
            id: "jira",
            connector: "jira",
            action: "remove",
            values: {},
        });
        assert.match(warnings.join(" "), /loses this connection/);
        assert.ok(made.editor.save(token).ok);
        assert.equal(JSON.parse(made.text()).jira, undefined);
        assert.equal(readFileSync(made.history()[0] as string, "utf8"), MINE);
        assert.equal(made.records()[0]?.action, "remove");
    });
});

describe("testing a draft", () => {
    /** A stand-in for the gateway program that echoes its argv and the request it read. */
    function standIn(m: Machine, body: string): string {
        return m.put(
            path.join(m.root, "gateway.mjs"),
            [
                "const chunks = [];",
                "for await (const chunk of process.stdin) chunks.push(chunk);",
                "const request = Buffer.concat(chunks).toString('utf8');",
                body,
            ].join("\n"),
        );
    }

    test("hands the draft's resulting section to the program on its standard input, and writes no file", async () => {
        const made = setup();
        const entry = standIn(
            made.m,
            "console.log(JSON.stringify({ ok: true, summary: 'Reached it', detail: request, ms: 7 }));",
        );
        const before = readdirSync(path.dirname(made.m.files.jig)).sort();
        const result = await made.editor.testDraft(SITE, { entry });
        assert.equal(result.ok, true);
        assert.deepEqual(JSON.parse(result.detail as string), {
            connector: "jira",
            section: {
                name: "jira",
                value: {
                    site: "https://other.example.com",
                    auth: { email: "casey@example.com", token: "pass:work/jira" },
                },
            },
        });
        assert.deepEqual(readdirSync(path.dirname(made.m.files.jig)).sort(), before);
        assert.equal(made.text(), MINE);
        assert.deepEqual(made.history(), []);
    });

    test("names the Mongo environment, and tests a credential kept as it is", async () => {
        const secret = ["kept", "value"].join("-");
        const own = JSON.stringify({
            extends: "./company.json",
            mongo: { connections: { staging: { uri: "mongodb://db.example.com", user: "pass:a", password: secret } } },
        });
        const made = setup(own);
        const entry = standIn(
            made.m,
            "console.log(JSON.stringify({ ok: true, summary: 'ok', detail: request, ms: 1 }));",
        );
        const result = await made.editor.testDraft(
            {
                id: "mongo:staging",
                connector: "mongo",
                action: "edit",
                environment: "staging",
                values: { connection: { uri: "mongodb://db.example.com", user: "pass:a", password: { keep: true } } },
            },
            { entry },
        );
        const sent = JSON.parse(result.detail as string);
        assert.equal(sent.environment, "staging");
        assert.equal(
            sent.section.value.connections.staging.password,
            secret,
            "the child gets the real value, from the file, on stdin",
        );
    });

    test("is a plain failure for a draft it will not apply, a removal, and a result that would not load", async () => {
        const made = setup();
        const entry = standIn(made.m, "console.log(JSON.stringify({ ok: true, summary: 'ran', ms: 1 }));");
        const secret = ["abc", "123", "xyz"].join("-");
        const refused = await made.editor.testDraft({ ...SITE, values: { auth: { token: secret } } }, { entry });
        assert.equal(refused.ok, false);
        assert.ok(!JSON.stringify(refused).includes(secret));
        const removal = await made.editor.testDraft(
            { id: "jira", connector: "jira", action: "remove", values: {} },
            { entry },
        );
        assert.deepEqual(
            [removal.ok, removal.summary],
            [false, "A connection that is being removed cannot be tested."],
        );
        const locked = setup(MINE, { locks: ["jira"] });
        assert.equal((await locked.editor.testDraft(SITE, { entry })).ok, false);
    });

    test("says so when the settings are too large to send", async () => {
        const made = setup();
        const entry = standIn(made.m, "console.log(JSON.stringify({ ok: true, summary: 'ran', ms: 1 }));");
        const wide = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, "x".repeat(150)]));
        const own = JSON.stringify({
            extends: "./company.json",
            jira: { site: "https://j.example.com", auth: { token: "pass:a" }, fields: wide },
        });
        const big = setup(own);
        const result = await big.editor.testDraft(
            { id: "jira", connector: "jira", action: "edit", values: { site: "https://k.example.com" } },
            { entry },
        );
        assert.deepEqual(
            [result.ok, result.summary],
            [false, "This connection's settings are too large to test here."],
        );
    });
});

describe("a connection that comes from the company's file", () => {
    // The person's file only extends the company's: nothing of the connection is theirs yet.
    const BARE = '{\n    "extends": "./company.json"\n}\n';
    const JIRA = { site: "https://company.example.com", environment: "staging", auth: { transport: "relay" } };
    const STORE = {
        backend: { url: "https://search.example.com:9200", transport: "relay" },
        environments: { prod: { index: "app-prod-*" }, dev: { index: "app-dev-*", filter: { service: ["orders"] } } },
    };
    const MONGO = {
        connections: { staging: { uri: "mongodb://db.example.com/orders", user: "reader", password: "pass:co/mongo" } },
    };
    const merged = (made: ReturnType<typeof setup>, name: string): unknown =>
        mergedSection(loadPolicyConfig({ file: made.m.files.jig }), name);

    test("a form for it says the connection exists and is the company's, and holds its values as defaults", () => {
        const made = setup(BARE, { jira: JIRA });
        const form = made.editor.form({ id: "jira" });
        assert.deepEqual([form?.exists, form?.own, form?.values, form?.defaults], [true, false, {}, JIRA]);
    });

    test("a draft that changes nothing has nothing to write: no token, no file, no copy", () => {
        const made = setup(BARE, { jira: JIRA });
        const preview = made.editor.preview({ id: "jira", connector: "jira", action: "edit", values: {} });
        assert.equal(preview.token, undefined);
        assert.match(preview.problems.join(" "), /Nothing changes/);
        assert.equal(made.text(), BARE);
        assert.deepEqual(made.history(), []);
    });

    test("changing the site writes the site alone, and the rest keeps coming from the company", () => {
        const made = setup(BARE, { jira: JIRA });
        const { token, diff, problems } = made.editor.preview({
            id: "jira",
            connector: "jira",
            action: "edit",
            values: { site: "https://other.example.com" },
        });
        assert.deepEqual(problems, []);
        assert.ok(token, diff);
        assert.ok(made.editor.save(token as string).ok);
        assert.deepEqual(JSON.parse(made.text()), {
            extends: "./company.json",
            jira: { site: "https://other.example.com" },
        });
        assert.deepEqual(merged(made, "jira"), { ...JIRA, site: "https://other.example.com" });
        // A later change of the company's follows through, since your file does not hold a copy.
        made.m.put(path.join(path.dirname(made.m.files.jig), "company.json"), {
            environments: { staging: { kind: "test" } },
            secrets: { backends: ["pass", "env"] },
            jira: { ...JIRA, environment: "external" },
        });
        assert.deepEqual(merged(made, "jira"), { ...JIRA, site: "https://other.example.com", environment: "external" });
    });

    test("a sign-in of the person's replaces the company's whole: the relay is not left beside the token", () => {
        const made = setup(BARE, { jira: JIRA });
        const { token, problems } = made.editor.preview({
            id: "jira",
            connector: "jira",
            action: "edit",
            values: { auth: { email: "casey@example.com", token: "pass:work/jira" } },
        });
        assert.deepEqual(problems, []);
        assert.ok(made.editor.save(token as string).ok);
        assert.deepEqual(JSON.parse(made.text()).jira, {
            auth: { email: "casey@example.com", token: "pass:work/jira" },
        });
        assert.deepEqual(merged(made, "jira"), {
            site: JIRA.site,
            environment: "staging",
            auth: { email: "casey@example.com", token: "pass:work/jira" },
        });
    });

    test("a Mongo connection changed in one key keeps the company's others", () => {
        const made = setup(BARE, { mongo: MONGO });
        const draft = {
            id: "mongo:staging",
            connector: "mongo",
            action: "edit",
            environment: "staging",
            values: { connection: { user: "writer" } },
        };
        const { token, problems } = made.editor.preview(draft);
        assert.deepEqual(problems, []);
        assert.ok(made.editor.save(token as string).ok);
        assert.deepEqual(JSON.parse(made.text()).mongo, { connections: { staging: { user: "writer" } } });
        assert.deepEqual((merged(made, "mongo") as { connections: unknown }).connections, {
            staging: { uri: "mongodb://db.example.com/orders", user: "writer", password: "pass:co/mongo" },
        });
        // And nothing to write is nothing to write, though the person's file has no connection to look at.
        const other = setup(BARE, { mongo: MONGO });
        const none = other.editor.preview({ ...draft, values: {} });
        assert.deepEqual([none.token, none.problems.length], [undefined, 1]);
        assert.match(none.problems.join(" "), /Nothing changes/);
    });

    test("a log store changed in one environment keeps the company's backend and its other environments", () => {
        const made = setup(BARE, { logs: STORE });
        const { token, problems } = made.editor.preview({
            id: "logs",
            connector: "logs",
            action: "edit",
            values: { environments: { dev: { index: "app-dev-2-*" } } },
        });
        assert.deepEqual(problems, []);
        assert.ok(made.editor.save(token as string).ok);
        assert.deepEqual(JSON.parse(made.text()).logs, { environments: { dev: { index: "app-dev-2-*" } } });
        assert.deepEqual(merged(made, "logs"), {
            backend: STORE.backend,
            environments: {
                prod: { index: "app-prod-*" },
                dev: { index: "app-dev-2-*", filter: { service: ["orders"] } },
            },
        });
    });

    test("another way to sign in to the log store leaves out the company's relay, as the sections say", () => {
        const made = setup(BARE, { logs: STORE });
        const { token } = made.editor.preview({
            id: "logs",
            connector: "logs",
            action: "edit",
            values: { backend: { auth: { apiKey: "pass:work/es" } } },
        });
        assert.ok(made.editor.save(token as string).ok);
        assert.deepEqual(merged(made, "logs"), {
            backend: { url: "https://search.example.com:9200", auth: { apiKey: "pass:work/es" } },
            environments: STORE.environments,
        });
    });

    test("testing a draft that changes nothing tests the connection as it stands; one with a change sends only the person's section", async () => {
        const made = setup(BARE, { jira: JIRA });
        const entry = made.m.put(
            path.join(made.m.root, "gateway.mjs"),
            [
                "const chunks = [];",
                "for await (const chunk of process.stdin) chunks.push(chunk);",
                "console.log(JSON.stringify({ ok: true, summary: 'ran', detail: Buffer.concat(chunks).toString('utf8'), ms: 1 }));",
            ].join("\n"),
        );
        const same = await made.editor.testDraft(
            { id: "jira", connector: "jira", action: "edit", values: {} },
            { entry },
        );
        assert.equal(same.ok, true);
        assert.deepEqual(JSON.parse(same.detail as string), { connector: "jira" });
        const changed = await made.editor.testDraft(
            { id: "jira", connector: "jira", action: "edit", values: { site: "https://other.example.com" } },
            { entry },
        );
        assert.deepEqual(JSON.parse(changed.detail as string), {
            connector: "jira",
            section: { name: "jira", value: { site: "https://other.example.com" } },
        });
        assert.equal(made.text(), BARE);
    });
});
