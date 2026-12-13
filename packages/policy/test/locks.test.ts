// Company locks: what a company file may reserve, and what the person's own jig.json may then not do. Each break is a
// problem, so the hook and the gateway fail closed, whether the section is written at the top level or under `sections`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { describeProblem, lockOf, loadPolicyConfig } from "@clawdbuilder/jig-policy";

const root = mkdtempSync(path.join(tmpdir(), "jig-policy-locks-"));
after(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
/** A company file with these locks (and sections), and a person's file that extends it. */
function load(locks: unknown, own: Record<string, unknown>, company: Record<string, unknown> = {}) {
    const folder = path.join(root, String(++count));
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, "company.json"), JSON.stringify({ locks, ...company }));
    const file = path.join(folder, "jig.json");
    writeFileSync(file, JSON.stringify({ extends: "company.json", ...own }));
    const config = loadPolicyConfig({ file });
    return { config, file, said: config.problems.map(describeProblem).join("\n") };
}

const COMPANY_LOGS = {
    logs: {
        backend: { url: "https://logs.example.com", auth: { token: "pass:company/logs" } },
        environments: { staging: { index: "app-*" } },
    },
};

describe("a lock is read from a company file", () => {
    test("is a list of section names and dotted paths, and adds up across the files that are extended", () => {
        const folder = path.join(root, "added");
        mkdirSync(folder);
        writeFileSync(path.join(folder, "base.json"), JSON.stringify({ locks: ["jira"] }));
        writeFileSync(
            path.join(folder, "team.json"),
            JSON.stringify({ extends: "base.json", locks: ["logs.backend", "jira"] }),
        );
        writeFileSync(path.join(folder, "jig.json"), JSON.stringify({ extends: "team.json" }));
        const config = loadPolicyConfig({ file: path.join(folder, "jig.json") });
        assert.deepEqual(config.problems, []);
        assert.deepEqual(config.locks.toSorted(), ["jira", "logs.backend"]);
    });

    test("is none when no file locks, and is not a section", () => {
        const { config } = load(undefined, { jira: { site: "https://jira.example.com" } });
        assert.deepEqual(config.locks, []);
        assert.deepEqual(config.problems, []);
        assert.equal(Object.hasOwn(config.sectionDefaults, "locks"), false);
        assert.equal(Object.hasOwn(config.sections, "locks"), false);
    });

    test("is a problem when it is not a list of paths, naming the entry", () => {
        assert.match(load("jira", {}).said, /locks: must be a list/);
        assert.match(load(["jira", 4], {}).said, /locks\[1\]: must be a section name/);
        assert.match(load(["jira site"], {}).said, /locks\[0\]: must be a section name/);
        assert.match(load(["a..b"], {}).said, /locks\[0\]/);
        assert.match(load(["rules"], {}).said, /locks\[0\]: "rules" is one of Jig's own keys/);
        assert.match(load(["sections.jira"], {}).said, /locks\[0\]: "sections" is one of Jig's own keys/);
        assert.match(load(["locks"], {}).said, /locks\[0\]: "locks" is one of Jig's own keys/);
    });

    test("is a problem in the person's own file, which cannot lock or unlock", () => {
        const folder = path.join(root, "own");
        mkdirSync(folder);
        writeFileSync(path.join(folder, "jig.json"), JSON.stringify({ locks: ["jira"] }));
        const config = loadPolicyConfig({ file: path.join(folder, "jig.json") });
        assert.match(config.problems.map(describeProblem).join("\n"), /locks: only a company file/);
        assert.deepEqual(config.locks, []);
    });

    test("finds the lock that covers a path", () => {
        const locks = ["jira", "logs.backend.auth", "mongo.connections.prod"];
        assert.equal(lockOf(locks, ["jira", "site"]), "jira");
        assert.equal(lockOf(locks, ["jira"]), "jira");
        assert.equal(lockOf(locks, ["logs", "backend", "auth", "token"]), "logs.backend.auth");
        assert.equal(lockOf(locks, ["logs", "backend", "url"]), undefined);
        assert.equal(lockOf(locks, ["logs", "backend"]), undefined, "a parent of a lock is not under it");
        assert.equal(lockOf(locks, ["mongo", "connections", "prod", "uri"]), "mongo.connections.prod");
        assert.equal(lockOf(locks, ["mongo", "connections", "staging"]), undefined);
    });
});

describe("a file's text given instead of the file", () => {
    test("is read as your own file, with its extended files and their locks, and the disk is not read", () => {
        const folder = path.join(root, "text");
        mkdirSync(folder);
        writeFileSync(path.join(folder, "company.json"), JSON.stringify({ locks: ["jira"] }));
        const file = path.join(folder, "jig.json");
        const text = JSON.stringify({ extends: "company.json", jira: { site: "https://jira.example.com" } });
        const fresh = loadPolicyConfig({ file, text });
        assert.equal(fresh.exists, true, "there is no file on disk, and the text is its content");
        assert.match(fresh.problems.map(describeProblem).join("\n"), /jira: sets "jira"/);
        writeFileSync(file, JSON.stringify({ extends: "company.json" }));
        assert.deepEqual(loadPolicyConfig({ file }).problems, []);
        assert.equal(loadPolicyConfig({ file, text: "{ nope" }).problems.length, 1, "the text is what is judged");
        assert.deepEqual(
            loadPolicyConfig({ file, text: "\ufeff{}" }).problems,
            [],
            "a byte-order mark is not part of it",
        );
    });
});

describe("the person's file against a lock", () => {
    test("a value at or below a locked path is a problem, at the top level or under sections", () => {
        const top = load(
            ["logs.backend.url"],
            { logs: { backend: { url: "https://mine.example.com" } } },
            COMPANY_LOGS,
        );
        assert.match(top.said, /logs\.backend\.url: sets "logs\.backend\.url", which a company file locks/);
        assert.match(top.said, new RegExp(top.file.replaceAll(".", "\\.")));
        const under = load(["logs.backend"], { sections: { logs: { backend: { tenant: "t" } } } }, COMPANY_LOGS);
        assert.match(under.said, /logs\.backend: sets "logs\.backend"/);
        const deep = load(["jira.auth"], { jira: { auth: { token: "pass:me/jira" } } });
        assert.match(deep.said, /jira\.auth: sets "jira\.auth"/);
        const below = load(["mongo.connections.prod"], { mongo: { connections: { prod: { uri: "x" } } } });
        assert.match(below.said, /mongo\.connections\.prod: sets "mongo\.connections\.prod"/);
    });

    test("a whole section lock stops any value of that section, even an empty one", () => {
        assert.match(load(["jira"], { jira: { site: "https://jira.example.com" } }).said, /jira: sets "jira"/);
        assert.match(load(["jira"], { jira: {} }).said, /jira: sets "jira"/);
        assert.match(load(["jira"], { sections: { jira: {} } }).said, /jira: sets "jira"/);
    });

    test("a null at or above a locked path is a problem, because it would delete it", () => {
        assert.match(
            load(["logs.backend.auth"], { logs: null }, COMPANY_LOGS).said,
            /logs: is null, which would delete "logs\.backend\.auth"/,
        );
        assert.match(
            load(["logs.backend.auth"], { logs: { backend: null } }, COMPANY_LOGS).said,
            /logs\.backend: is null, which would delete/,
        );
        assert.match(
            load(["logs.backend.auth"], { logs: { backend: { auth: null } } }, COMPANY_LOGS).said,
            /logs\.backend\.auth: is null, which would delete/,
        );
    });

    test("a value that is not an object where a parent of a locked path is expected is a problem", () => {
        assert.match(
            load(["mongo.connections.prod"], { mongo: "gone" }).said,
            /mongo: is not an object, which would replace/,
        );
        assert.match(
            load(["mongo.connections.prod"], { mongo: { connections: [1] } }).said,
            /mongo\.connections: is not an object/,
        );
        assert.match(
            load(["logs.backend.auth"], { logs: { backend: "x" } }, COMPANY_LOGS).said,
            /logs\.backend: is not an object/,
        );
    });

    test("an object where the section says yours replaces the company's whole breaks a lock inside it", () => {
        const auth = load(
            ["jira.auth.token"],
            { jira: { auth: { transport: "corp" } } },
            { jira: { auth: { token: "pass:co/jira" } } },
        );
        assert.match(auth.said, /jira\.auth: replaces the company's whole value here, which holds "jira\.auth\.token"/);
        const empty = load(["jira.auth.token"], { jira: { auth: {} } });
        assert.match(empty.said, /jira\.auth: replaces the company's whole/);
        const via = load(["mongo.connections.prod.via.ssh"], {
            mongo: { connections: { prod: { via: { tunnel: "corp" } } } },
        });
        assert.match(via.said, /mongo\.connections\.prod\.via: replaces the company's whole/);
        const named = load(["mongo.connections.prod.orders.via.tunnel"], {
            mongo: { connections: { prod: { orders: { via: { ssh: {} } } } } },
        });
        assert.match(named.said, /mongo\.connections\.prod\.orders\.via: replaces/);
    });

    test("a sibling that takes the place of a locked choice is a problem", () => {
        const transport = load(["logs.backend.auth"], { logs: { backend: { transport: "corp" } } }, COMPANY_LOGS);
        assert.match(transport.said, /logs\.backend\.transport: takes the place of "logs\.backend\.auth"/);
        const other = load(["logs.backend.transport"], { logs: { backend: { auth: { token: "pass:me/logs" } } } });
        assert.match(other.said, /logs\.backend\.auth: takes the place of "logs\.backend\.transport"/);
        const under = load(
            ["logs.backend.auth"],
            { sections: { logs: { backend: { transport: "corp" } } } },
            COMPANY_LOGS,
        );
        assert.match(under.said, /logs\.backend\.transport: takes the place of/);
    });

    test("a null sibling is no choice and a sibling that is no alternative is fine", () => {
        assert.equal(load(["logs.backend.auth"], { logs: { backend: { transport: null } } }, COMPANY_LOGS).said, "");
        assert.equal(load(["logs.backend.auth"], { logs: { backend: { tenant: "orders" } } }, COMPANY_LOGS).said, "");
    });

    test("what is not under a lock is the person's to set", () => {
        const fine = load(
            ["logs.backend.auth", "mongo.connections.prod"],
            {
                logs: { environments: { qa: { index: "qa-*" } }, backend: { tenant: "t" } },
                mongo: { connections: { staging: { uri: "mongodb://db.example.com" } } },
                jira: { site: "https://jira.example.com" },
            },
            COMPANY_LOGS,
        );
        assert.equal(fine.said, "");
        assert.deepEqual(fine.config.locks, ["logs.backend.auth", "mongo.connections.prod"]);
    });

    test("a lock of a section the person's file does not mention is quiet", () => {
        assert.equal(load(["jira", "logs.backend"], {}, COMPANY_LOGS).said, "");
    });

    test("fails closed: a configuration with a broken lock has a problem, so only reads go on", () => {
        const broken = load(["jira"], { jira: { site: "https://jira.example.com" } });
        assert.equal(broken.config.problems.length, 1);
        assert.equal(broken.config.problems[0]?.source, broken.file);
    });
});
