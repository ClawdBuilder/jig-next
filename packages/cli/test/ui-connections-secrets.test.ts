// What the Connections list says about a secret reference: a state found by looking, never by resolving, and a text that
// might be a secret is never shown.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { UiConnections } from "@clawdbuilder/jig-ui";
import { connectionsOf } from "../src/ui-connections.ts";
import { ALL_BACKENDS, rowOf, sectionOf, setup, valueIn } from "./connections-support.ts";

describe("a secret reference's state", () => {
    function references() {
        const { m, look } = setup({
            secrets: { backends: ALL_BACKENDS, commands: { gh: ["gh", "auth", "token"] } },
            sections: { mongo: { connections: { staging: { refs: {} } } } },
        });
        const store = path.join(m.root, "store");
        const secrets = path.join(m.root, "secrets");
        mkdirSync(path.join(store, "mongo"), { recursive: true });
        mkdirSync(secrets, { recursive: true });
        writeFileSync(path.join(store, "mongo", "found.gpg"), "not a real entry");
        writeFileSync(path.join(secrets, "token.txt"), "not a real secret");
        mkdirSync(path.join(m.home, ".password-store", "mongo"), { recursive: true });
        writeFileSync(path.join(m.home, ".password-store", "mongo", "default.gpg"), "x");
        writeFileSync(path.join(m.home, "home-secret"), "x");
        const refs: Record<string, string> = {
            passFound: "pass:mongo/found",
            passMissing: "pass:mongo/missing",
            passUp: "pass:../outside",
            passMiddleUp: "pass:mongo/../mongo/found",
            passRoot: "pass:/etc/passwd",
            passDefault: "pass:mongo/default",
            envSet: "env:SET_ONE",
            envNotSet: "env:NOT_SET",
            envEmpty: "env:EMPTY_ONE",
            envInherited: "env:toString",
            fileFound: `file:${path.join(secrets, "token.txt")}`,
            fileMissing: `file:${path.join(secrets, "nope.txt")}`,
            fileFolder: `file:${secrets}`,
            fileRelative: "file:secrets/token.txt",
            fileHome: "file:~/home-secret",
            cmdDeclared: "cmd:gh",
            cmdUndeclared: "cmd:nope",
            op: "op://vault/item/field",
            keychain: "keychain:service/account",
        };
        m.settings({
            secrets: { backends: ALL_BACKENDS, commands: { gh: ["gh", "auth", "token"] }, pass: { storeDir: store } },
            sections: { mongo: { connections: { staging: { refs } } } },
        });
        return { m, look, store, secrets, refs };
    }
    const statesOf = (connections: UiConnections): Record<string, string | undefined> =>
        Object.fromEntries(
            rowOf(sectionOf(connections, "mongo"), "connections.staging").values.map((one) => [
                one.path.replace("connections.staging.refs.", ""),
                one.secret?.state,
            ]),
        );

    test("is found by looking: the entry's file for pass, a stat for file, the environment for env, the declared list for cmd", () => {
        const { m, look } = references();
        const env = { ...m.env, SET_ONE: "x", EMPTY_ONE: "" };
        assert.deepEqual(statesOf(look(env)), {
            passFound: "found",
            passMissing: "missing",
            passUp: "missing",
            passMiddleUp: "missing",
            passRoot: "missing",
            passDefault: "missing",
            envSet: "set",
            envNotSet: "not-set",
            envEmpty: "not-set",
            envInherited: "not-set",
            fileFound: "found",
            fileMissing: "missing",
            fileFolder: "missing",
            fileRelative: "missing",
            fileHome: "found",
            cmdDeclared: "declared",
            cmdUndeclared: "not-declared",
            op: "not-checked",
            keychain: "not-checked",
        });
    });

    test("shows the reference with its backend, as it is written", () => {
        const { m, look } = references();
        const value = valueIn(
            rowOf(sectionOf(look(m.env), "mongo"), "connections.staging"),
            "connections.staging.refs.op",
        );
        assert.deepEqual(value.secret, { reference: "op://vault/item/field", backend: "op", state: "not-checked" });
        assert.equal(value.text, "op://vault/item/field");
    });

    test("finds pass entries in PASSWORD_STORE_DIR, else in the home folder's .password-store, when secrets.pass names no folder", () => {
        const { m } = references();
        const refs = { here: "pass:mongo/default", there: "pass:mongo/found" };
        m.settings({
            secrets: { backends: ALL_BACKENDS },
            sections: { mongo: { connections: { staging: { refs } } } },
        });
        const jig = loadPolicyConfig({ file: m.files.jig });
        const states = (env: NodeJS.ProcessEnv) => statesOf(connectionsOf(jig, env, m.home));
        assert.deepEqual(states(m.env), { here: "found", there: "missing" });
        assert.deepEqual(states({ ...m.env, PASSWORD_STORE_DIR: path.join(m.root, "store") }), {
            here: "missing",
            there: "found",
        });
    });

    test("is backend-off for a backend that secrets.backends does not name, and for one that is turned off", () => {
        const { m, look, store } = references();
        const refs = {
            passOn: "pass:mongo/found",
            envOff: "env:SET_ONE",
            fileOff: "file:/etc/hostname",
            cmdOff: "cmd:gh",
        };
        m.settings({
            secrets: {
                backends: ["pass", "file", "cmd"],
                disabledBackends: ["file"],
                commands: { gh: ["gh"] },
                pass: { storeDir: store },
            },
            sections: { mongo: { connections: { staging: { refs } } } },
        });
        assert.deepEqual(statesOf(look({ ...m.env, SET_ONE: "x" })), {
            passOn: "found",
            envOff: "backend-off",
            fileOff: "backend-off",
            cmdOff: "declared",
        });
    });

    test("is looked at again each time, and the files looked at are reported whether or not they are there", () => {
        const { m, look, store } = references();
        const touched: string[] = [];
        assert.equal(statesOf(look(m.env, touched)).passMissing, "missing");
        assert.ok(touched.includes(path.join(store, "mongo", "missing.gpg")));
        assert.ok(touched.includes(path.join(store, "mongo", "found.gpg")));
        // Names pass would refuse are never turned into a path.
        assert.ok(!touched.some((file) => file.includes("..") || file.includes("/etc/passwd")));
        writeFileSync(path.join(store, "mongo", "missing.gpg"), "x");
        assert.equal(statesOf(look(m.env)).passMissing, "found");
    });
});

describe("what is never shown", () => {
    test("a text at a key that holds a credential and is not a reference is hidden, and named as a problem", () => {
        const { look } = setup({
            secrets: { backends: ALL_BACKENDS },
            sections: {
                mongo: {
                    connections: {
                        staging: {
                            user: "agent",
                            password: "hunter2",
                            apiKey: "abc123",
                            clientSecret: "s3cr3t",
                            privateKey: "PRIVATE",
                            tokens: ["first-secret", "env:OK"],
                            projectKey: "ORD",
                            blank: "",
                            via: { ssh: { key: "pass:ssh/bastion" } },
                        },
                    },
                },
            },
        });
        const connections = look();
        const staging = rowOf(sectionOf(connections, "mongo"), "connections.staging");
        const text = (valuePath: string) => valueIn(staging, valuePath).text;
        const hidden = "(hidden: not a secret reference)";
        for (const key of ["password", "apiKey", "clientSecret", "privateKey", "tokens.0"]) {
            assert.equal(text(`connections.staging.${key}`), hidden, key);
        }
        assert.equal(valueIn(staging, "connections.staging.tokens.1").secret?.reference, "env:OK");
        assert.equal(valueIn(staging, "connections.staging.via.ssh.key").secret?.state, "missing");
        assert.equal(text("connections.staging.projectKey"), "ORD");
        assert.equal(text("connections.staging.user"), "agent");
        assert.equal(text("connections.staging.blank"), "(empty)");
        assert.deepEqual(sectionOf(connections, "mongo").problems, [
            "mongo.connections.staging.password: holds a value where a secret reference belongs",
            "mongo.connections.staging.apiKey: holds a value where a secret reference belongs",
            "mongo.connections.staging.clientSecret: holds a value where a secret reference belongs",
            "mongo.connections.staging.privateKey: holds a value where a secret reference belongs",
            "mongo.connections.staging.tokens.0: holds a value where a secret reference belongs",
        ]);
        const everything = JSON.stringify(connections);
        for (const secret of ["hunter2", "abc123", "s3cr3t", "PRIVATE", "first-secret"]) {
            assert.ok(!everything.includes(secret), `${secret} is not in the result`);
        }
    });

    test("a user and password inside an address are replaced, whatever the key", () => {
        const { look } = setup({
            sections: {
                mongo: {
                    connections: {
                        staging: {
                            uri: "mongodb://agent:s3cr3t@db.example.com:27017/orders?tls=true",
                            srv: "mongodb+srv://agent:p%40ss@cluster.example.com",
                            at: "mongodb://agent:p@ss@db.example.com",
                            clean: "mongodb://db.example.com",
                            mail: "ops@example.com",
                            ssh: "git@github.com:acme/orders.git",
                            hosts: ["https://a:b@one.example.com", "https://two.example.com"],
                        },
                    },
                },
            },
        });
        const connections = look();
        const staging = rowOf(sectionOf(connections, "mongo"), "connections.staging");
        const text = (key: string) => valueIn(staging, `connections.staging.${key}`).text;
        assert.equal(text("uri"), "mongodb://•••@db.example.com:27017/orders?tls=true");
        assert.equal(text("srv"), "mongodb+srv://•••@cluster.example.com");
        assert.equal(text("at"), "mongodb://•••@db.example.com");
        assert.equal(text("clean"), "mongodb://db.example.com");
        assert.equal(text("mail"), "ops@example.com");
        assert.equal(text("ssh"), "git@github.com:acme/orders.git");
        assert.equal(text("hosts"), "https://•••@one.example.com, https://two.example.com");
        const everything = JSON.stringify(connections);
        for (const secret of ["s3cr3t", "p%40ss", "agent:p", "a:b"]) assert.ok(!everything.includes(secret), secret);
    });
});
