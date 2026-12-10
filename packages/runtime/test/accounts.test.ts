// An accounts map: which CLI account a repository's remote is used with. Keys and accounts are checked strictly, because
// both go into a command, and the first pattern that matches the remote wins. Also the folders the agent can write to,
// which a connector that runs programs refuses programs from.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { accountFor, validateAccounts, writableFolders } from "@clawdbuilder/jig-runtime";

describe("validateAccounts", () => {
    test("accepts host:owner/name and host:owner/* patterns with account names", () => {
        assert.deepEqual(
            validateAccounts(
                { "github.com:acme/*": "acme-work", "gitlab.example.test:group/sub/repo": "me.personal_1" },
                "git.accounts",
            ),
            [],
        );
    });

    test("names the setting it was given in every message", () => {
        assert.deepEqual(validateAccounts(["acme"], "ops.accounts"), [
            'ops.accounts must map remote patterns to account names, such as { "github.com:acme/*": "acme-work" }',
        ]);
        assert.deepEqual(validateAccounts({ "github.com:acme/*": "--hostname=evil" }, "ops.accounts"), [
            'ops.accounts["github.com:acme/*"] must be an account name, such as "acme-work"',
        ]);
    });

    test("refuses a pattern with a scheme, a port, no owner, no host, or anything a shell or a flag could read", () => {
        for (const pattern of [
            "https://github.com:acme/x",
            "github.com:8443:acme/x",
            "github.com:acme",
            ":acme/x",
            "github.com:acme/x y",
            "github.com:acme/$(id)",
            "-github.com:acme/x",
        ]) {
            assert.deepEqual(
                validateAccounts({ [pattern]: "acme-work" }, "git.accounts"),
                [`git.accounts["${pattern}"] must be a remote pattern of "host:owner/name" or "host:owner/*"`],
                pattern,
            );
        }
    });

    test("refuses an account that is not a plain name, and more than 100 entries", () => {
        for (const account of ["", "-x", "a b", 7, "x".repeat(101)]) {
            assert.equal(validateAccounts({ "github.com:acme/*": account }, "git.accounts").length, 1, String(account));
        }
        const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`github.com:acme/r${i}`, "acme"]));
        assert.deepEqual(validateAccounts(many, "git.accounts"), ["git.accounts must have at most 100 entries"]);
    });
});

describe("accountFor", () => {
    const accounts = {
        "github.com:acme/secret-*": "acme-admin",
        "github.com:acme/*": "acme-work",
        "github.com:*": "me",
    };

    test("the first pattern that matches wins", () => {
        assert.equal(accountFor(accounts, "github.com:acme/secret-plans"), "acme-admin");
        assert.equal(accountFor(accounts, "github.com:acme/site"), "acme-work");
        assert.equal(accountFor(accounts, "github.com:someone/else"), "me");
    });

    test("hosts and paths compare without case, and nothing matches another host or no map", () => {
        assert.equal(accountFor(accounts, "GitHub.com:ACME/Site"), "acme-work");
        assert.equal(accountFor(accounts, "gitlab.com:acme/site"), undefined);
        assert.equal(accountFor(undefined, "github.com:acme/site"), undefined);
    });

    test("a dot in a pattern is a dot, not any character, and the whole remote must match", () => {
        assert.equal(accountFor({ "github.com:a.b/*": "x" }, "github.com:aXb/repo"), undefined);
        assert.equal(accountFor({ "github.com:acme/x": "x" }, "github.com:acme/x-other"), undefined);
        assert.equal(accountFor({ "github.com:acme/x": "x" }, "evil.github.com:acme/x"), undefined);
    });
});

describe("writableFolders", () => {
    test("are this process's folder, the agent's and the call's, as real paths, never the root", () => {
        const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jig-writable-")));
        try {
            const agent = path.join(base, "agent");
            fs.mkdirSync(agent);
            const link = path.join(base, "link");
            fs.symlinkSync(agent, link);
            const folders = writableFolders(link, { cwd: path.parse(base).root });
            assert.deepEqual(folders, [fs.realpathSync(process.cwd()), agent]);
        } finally {
            fs.rmSync(base, { recursive: true, force: true });
        }
    });
});
