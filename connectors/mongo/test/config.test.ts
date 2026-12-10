// The `mongo` section of jig.json: what is valid, and the refusals that keep a credential out of a connection string. The
// section's check is of its shape alone; what production needs (an allow list, no JavaScript, TLS over a network) is checked
// when a call is made, from the kind Jig gives then.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { layered } from "@clawdbuilder/jig-runtime";
import {
    accessFor,
    connectionKey,
    environmentsOf,
    MONGO_REPLACE,
    readMongo,
    settingsOf,
    validateMongoSection as validateMongo,
} from "../src/config.ts";
import type { MongoSettings } from "../src/config.ts";
import { isReference, productionProblem } from "../src/connection.ts";
import { InputError } from "../src/values.ts";
import { defaultSection } from "./section.ts";

/** The access rules as a call gets them: `production` is what Jig said the environment's kind is. */
const accessOf = (settings: MongoSettings, environment: string, production: boolean, cluster?: string) =>
    accessFor(settings, environment, production, cluster);

const connection = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    uri: "mongodb://db.staging.example.com:27017",
    user: "agent",
    password: "pass:mongo/staging",
    ...extra,
});
const section = (connections: Record<string, unknown>, access?: Record<string, unknown>): Record<string, unknown> => ({
    connections,
    ...(access === undefined ? {} : { access }),
});
const errorsOf = (raw: unknown): string => validateMongo(raw).join("\n");

describe("a valid section", () => {
    test("the example of the README is valid, with a route for production", () => {
        const raw = {
            connections: {
                staging: {
                    uri: "mongodb://db.staging.example.com:27017",
                    user: "agent",
                    password: "pass:mongo/staging",
                },
                production: {
                    uri: "mongodb://db.example.com:27017",
                    user: "agent-readonly",
                    password: "pass:mongo/production",
                    via: { ssh: { host: "bastion.example.com", user: "agent", key: "pass:ssh/bastion" } },
                },
            },
            access: {
                staging: { deny: ["billing.cards", "*.notes"] },
                production: { allow: { "orders.orders": ["_id", "status", "items", "createdAt"] } },
            },
        };
        assert.deepEqual(validateMongo(raw), []);
        const settings = settingsOf(raw);
        assert.deepEqual([...(settings?.connections.keys() ?? [])], ["staging", "production"]);
        assert.deepEqual(settings?.connections.get("production")?.via, {
            kind: "ssh",
            host: "bastion.example.com",
            user: "agent",
            key: "pass:ssh/bastion",
        });
        assert.deepEqual(settings?.connections.get("staging")?.via, { kind: "direct" });
        assert.equal(settings?.connections.get("production")?.uri.hosts[0]?.port, 27017);
    });

    test("services map a service to a database, and a null in the person's section leaves a company entry out", () => {
        const raw = section({ staging: connection({ services: { orders: "orders_staging", billing: null } }) });
        assert.equal(
            (settingsOf(raw)?.connections.get("staging")?.services as Map<string, string> | undefined)?.get("orders"),
            "orders_staging",
        );
        assert.equal(
            (settingsOf(raw)?.connections.get("staging")?.services as Map<string, string> | undefined)?.has("billing"),
            false,
        );
        assert.match(errorsOf(section({ staging: connection({ services: { "not a name": "x" } }) })), /service name/);
        assert.match(
            errorsOf(section({ staging: connection({ services: { orders: "not a database!" } }) })),
            /must be a database name or null/,
        );
        const merged = layered(
            { connections: { staging: { services: { orders: "orders_staging" } } } },
            { connections: { staging: { services: { orders: null } } } },
        );
        assert.deepEqual(settingsOf(merged)?.connections.get("staging")?.services, undefined);
    });

    test("optional fields: authSource, tls, an ssh port, a tunnel, a replica set list without a route", () => {
        const raw = section({
            staging: connection({
                authSource: "admin",
                tls: true,
                uri: "mongodb://a.example.com:27017,b.example.com:27018/orders?replicaSet=rs0",
            }),
            dev: connection({ via: { tunnel: "corp-net" } }),
            qa: connection({
                via: { ssh: { host: "bastion.example.com", user: "agent", key: "pass:ssh/bastion", port: 2222 } },
            }),
        });
        assert.deepEqual(validateMongo(raw), []);
        const staging = settingsOf(raw)?.connections.get("staging");
        assert.equal(staging?.authSource, "admin");
        assert.equal(staging?.tls, true);
        assert.deepEqual(staging?.uri.hosts, [
            { host: "a.example.com", port: 27017 },
            { host: "b.example.com", port: 27018 },
        ]);
        assert.equal(staging?.uri.database, "orders");
        assert.deepEqual(settingsOf(raw)?.connections.get("dev")?.via, { kind: "tunnel", name: "corp-net" });
        assert.equal((settingsOf(raw)!.connections.get("qa")!.via as { port: number }).port, 2222);
    });

    test("mongodb+srv takes one host and no port", () => {
        assert.deepEqual(
            validateMongo(
                section({ staging: connection({ uri: "mongodb+srv://cluster.staging.example.com/orders" }) }),
            ),
            [],
        );
        assert.match(
            errorsOf(section({ staging: connection({ uri: "mongodb+srv://cluster.example.com:27017" }) })),
            /one host and no port/,
        );
        assert.match(
            errorsOf(section({ staging: connection({ uri: "mongodb+srv://a.example.com,b.example.com" }) })),
            /one host and no port/,
        );
    });

    test("a test environment with no access entry reads everything but what is always denied; production nothing", () => {
        const raw = section({
            staging: connection(),
            production: connection({ uri: "mongodb://db.example.com:27017" }),
        });
        assert.deepEqual(validateMongo(raw), []);
        const settings = settingsOf(raw);
        assert.ok(settings);
        const staging = accessOf(settings, "staging", false);
        assert.equal(staging.mode, "deny");
        staging.namespace("orders", "orders");
        const production = accessOf(settings, "production", true);
        assert.equal(production.mode, "allow");
        assert.throws(() => production.namespace("orders", "orders"), /nothing is allowed yet/);
    });

    test("settings are read again only when the section changes", () => {
        const raw = defaultSection();
        assert.equal(settingsOf(raw), settingsOf(raw));
        assert.equal(settingsOf(undefined), undefined);
        assert.equal(settingsOf("text"), undefined);
    });
});

describe("what is refused", () => {
    test("a connection string that holds a user or a password, and the message does not repeat it", () => {
        const secretWord = ["hunter", "2"].join("");
        const messages = validateMongo(
            section({ staging: connection({ uri: `mongodb://agent:${secretWord}@db.staging.example.com:27017` }) }),
        );
        assert.match(messages.join("\n"), /mongo\.connections\.staging\.uri: must not hold a user or a password/);
        assert.ok(!messages.join("\n").includes(secretWord));
        assert.match(
            errorsOf(section({ staging: connection({ uri: "mongodb://agent@db.staging.example.com:27017" }) })),
            /must not hold a user/,
        );
    });

    test("options that carry a credential or weaken TLS", () => {
        for (const option of [
            "password=x",
            "tlsCertificateKeyFilePassword=x",
            "authMechanismProperties=AWS_SESSION_TOKEN:x",
            "tlsInsecure=true",
            "tlsAllowInvalidCertificates=true",
            "tlsAllowInvalidHostnames=true",
        ]) {
            assert.match(
                errorsOf(section({ staging: connection({ uri: `mongodb://db.example.com:27017/?${option}` }) })),
                /is not allowed/,
                option,
            );
        }
        assert.deepEqual(
            validateMongo(
                section({
                    staging: connection({ uri: "mongodb://db.example.com:27017/?retryWrites=false&appName=x" }),
                }),
            ),
            [],
        );
    });

    test("TLS is turned on or off by the tls field alone, never by an option of the string", () => {
        for (const option of ["tls=false", "ssl=false", "TLS=true", "ssl=true", "tlsDisableOCSPEndpointCheck=true"]) {
            assert.match(
                errorsOf(section({ staging: connection({ uri: `mongodb://db.example.com:27017/?${option}` }) })),
                /is not allowed/,
                option,
            );
        }
        assert.match(
            errorsOf(section({ staging: connection({ uri: "mongodb://db.example.com:27017/?tls=false" }) })),
            /turn TLS on or off with the tls field of the connection/,
        );
    });

    test("a sign-in or a compressor that the bundled driver cannot do is refused, with what it can", () => {
        for (const mechanism of ["GSSAPI", "MONGODB-AWS", "MONGODB-OIDC", "mongodb-aws"]) {
            const errors = errorsOf(
                section({ staging: connection({ uri: `mongodb://db.example.com:27017/?authMechanism=${mechanism}` }) }),
            );
            assert.match(errors, /is not available in Jig's bundled MongoDB driver: use SCRAM-SHA-256/, mechanism);
        }
        for (const compressors of ["snappy", "zlib,zstd", "ZSTD"]) {
            const errors = errorsOf(
                section({ staging: connection({ uri: `mongodb://db.example.com:27017/?compressors=${compressors}` }) }),
            );
            assert.match(
                errors,
                /the compressor .* is not available in Jig's bundled MongoDB driver: use zlib or none/,
            );
        }
        for (const fine of ["authMechanism=SCRAM-SHA-256", "authMechanism=MONGODB-X509", "compressors=zlib"]) {
            assert.deepEqual(
                validateMongo(section({ staging: connection({ uri: `mongodb://db.example.com:27017/?${fine}` }) })),
                [],
                fine,
            );
        }
        assert.match(
            errorsOf(section({ staging: connection({ uri: "mongodb://db.example.com:27017/?appName=%E0%A4%A" }) })),
            /not valid percent-encoding/,
        );
    });

    test("a bad address, a missing uri, a plain password where a reference belongs", () => {
        assert.match(
            errorsOf(section({ staging: connection({ uri: "postgres://db" }) })),
            /mongodb:\/\/ or mongodb\+srv:\/\//,
        );
        assert.match(
            errorsOf(section({ staging: connection({ uri: "mongodb://db.example.com:99999" }) })),
            /host or port/,
        );
        assert.match(errorsOf(section({ staging: connection({ uri: undefined }) })), /uri: required/);
        const plain = ["s3", "cret", "plain"].join("");
        const messages = errorsOf(section({ staging: connection({ password: plain }) }));
        assert.match(messages, /password: must be a secret reference/);
        assert.ok(!messages.includes(plain));
        assert.match(errorsOf(section({ staging: connection({ user: "" }) })), /user: required/);
    });

    test("unknown fields at every level", () => {
        assert.match(errorsOf({ ...section({ staging: connection() }), extra: 1 }), /mongo\.extra: unknown field/);
        assert.match(
            errorsOf(section({ staging: connection({ host: "x" }) })),
            /connections\.staging\.host: unknown field/,
        );
        assert.match(
            errorsOf(section({ staging: connection() }, { staging: { deny: [], extra: 1 } })),
            /access\.staging\.extra: unknown field/,
        );
        assert.match(
            errorsOf(
                section({
                    staging: connection({
                        via: { ssh: { host: "b.example.com", user: "a", key: "pass:k", extra: 1 } },
                    }),
                }),
            ),
            /ssh\.extra: unknown field/,
        );
        assert.match(errorsOf(section({ staging: connection({ via: { other: 1 } }) })), /via\.other: unknown field/);
    });

    test("no connections, too many, a name that is not an environment name, local and external", () => {
        assert.match(errorsOf({}), /connections: required/);
        assert.match(errorsOf({ connections: {} }), /connections: required/);
        assert.match(errorsOf(section({ "bad name": connection() })), /not an environment name/);
        assert.match(
            errorsOf(section({ local: connection() })),
            /connections\.local: a database is a test or production environment/,
        );
        assert.match(errorsOf(section({ external: connection() })), /connections\.external/);
        assert.match(errorsOf("text"), /mongo: must be an object/);
    });

    test("access for an environment with no connection", () => {
        assert.match(
            errorsOf(section({ staging: connection() }, { qa: { deny: [] } })),
            /access\.qa: there is no connection with this name/,
        );
    });
});

describe("production, when a call is made", () => {
    const connections = { production: connection({ uri: "mongodb://db.example.com:27017", tls: true }) };

    test("the section's check takes any list: the kind of an environment is not known to it", () => {
        assert.deepEqual(validateMongo(section(connections, { production: { deny: ["billing.*"] } })), []);
        assert.deepEqual(
            validateMongo(section(connections, { production: { allow: { "orders.orders": ["_id"] } } })),
            [],
        );
        assert.match(
            errorsOf(section(connections, { production: { deny: [], allow: { "orders.orders": ["_id"] } } })),
            /use deny or allow, not both/,
        );
    });

    test("a deny list is refused at the call, saying what production needs", () => {
        const settings = settingsOf(section(connections, { production: { deny: ["billing.*"] } }));
        assert.ok(settings);
        assert.throws(
            () => accessOf(settings, "production", true),
            (error: unknown) =>
                error instanceof InputError &&
                /^production is production: mongo\.access needs an allow list there/.test(error.message),
        );
        // The same rules in an environment Jig calls a test environment read everything but what is denied.
        assert.equal(accessOf(settings, "production", false).mode, "deny");
    });

    test("no rules at all reads nothing until an allow list names it", () => {
        const settings = settingsOf(section(connections));
        assert.ok(settings);
        assert.throws(
            () => accessOf(settings, "production", true).namespace("orders", "orders"),
            /nothing is allowed yet/,
        );
    });

    test("JavaScript is switched off whatever the section says, and a test environment may have it", () => {
        const raw = section(
            { ...connections, staging: connection() },
            {
                production: { allow: { "orders.orders": ["_id"] }, javascript: true },
                staging: { deny: [], javascript: true },
            },
        );
        assert.deepEqual(validateMongo(raw), []);
        const settings = settingsOf(raw);
        assert.ok(settings);
        assert.equal(accessOf(settings, "production", true).javascript, false);
        assert.equal(accessOf(settings, "staging", false).javascript, true);
        assert.match(
            errorsOf(section(connections, { production: { javascript: "yes" } })),
            /javascript: must be true or false/,
        );
    });

    test("a database reached straight over a network is reached with TLS", () => {
        const settingsWith = (extra: Record<string, unknown>) => {
            const settings = settingsOf(section({ production: connection(extra) }));
            assert.ok(settings);
            return settings.connections.get("production");
        };
        const plain = settingsWith({ uri: "mongodb://db.example.com:27017" });
        assert.ok(plain);
        assert.equal(
            productionProblem(plain, "production"),
            "production is production and its connection is not encrypted: set tls to true in its connection, or reach it through via.ssh or a tunnel",
        );
        const off = settingsWith({ uri: "mongodb://db.example.com:27017", tls: false });
        assert.ok(off);
        assert.match(productionProblem(off, "production") ?? "", /not encrypted/);
        for (const fine of [
            { uri: "mongodb://db.example.com:27017", tls: true },
            // mongodb+srv turns TLS on by default.
            { uri: "mongodb+srv://cluster.example.com" },
            // On this machine there is no network to cross.
            { uri: "mongodb://localhost:27017" },
            { uri: "mongodb://127.0.0.1:27017,127.0.0.2:27018" },
            // An SSH forward or a company tunnel is the person's route, and encrypts on its own.
            {
                uri: "mongodb://db.example.com:27017",
                via: { ssh: { host: "bastion.example.com", user: "u", key: "pass:k" } },
            },
            { uri: "mongodb://db.example.com:27017", via: { tunnel: "orders-db" } },
        ]) {
            const connected = settingsWith(fine);
            assert.ok(connected, JSON.stringify(fine));
            assert.equal(productionProblem(connected, "production"), undefined, JSON.stringify(fine));
        }
        const explicitOff = settingsWith({ uri: "mongodb+srv://cluster.example.com", tls: false });
        assert.ok(explicitOff);
        assert.match(productionProblem(explicitOff, "production") ?? "", /not encrypted/);
    });
});

describe("routes", () => {
    const ssh = (extra: Record<string, unknown> = {}) => ({
        ssh: { host: "bastion.example.com", user: "agent", key: "pass:ssh/bastion", ...extra },
    });

    test("an ssh route needs a host, a user and a key reference, and a plain key is refused without being repeated", () => {
        assert.match(
            errorsOf(section({ staging: connection({ via: { ssh: { user: "a", key: "pass:k" } } }) })),
            /ssh\.host: required/,
        );
        assert.match(
            errorsOf(section({ staging: connection({ via: { ssh: { host: "b.example.com", key: "pass:k" } } }) })),
            /ssh\.user: required/,
        );
        const key = ["-----BEGIN", "key"].join(" ");
        const messages = errorsOf(section({ staging: connection({ via: ssh({ key }) }) }));
        assert.match(messages, /ssh\.key: must be a secret reference/);
        assert.ok(!messages.includes(key));
        assert.match(
            errorsOf(section({ staging: connection({ via: ssh({ port: 70000 }) }) })),
            /ssh\.port: must be a whole number from 1 to 65535/,
        );
    });

    test("a host or a user that ssh would read as an option is refused", () => {
        for (const host of ["-oProxyCommand=x", "a b", "", "a;b"]) {
            assert.match(errorsOf(section({ staging: connection({ via: ssh({ host }) }) })), /ssh\.host/, host);
        }
        for (const user of ["-l", "a b", "a@b"]) {
            assert.match(errorsOf(section({ staging: connection({ via: ssh({ user }) }) })), /ssh\.user/, user);
        }
    });

    test("a forward reaches one host and port: a replica set list and mongodb+srv are refused with a route", () => {
        assert.match(
            errorsOf(
                section({
                    staging: connection({ via: ssh(), uri: "mongodb://a.example.com:27017,b.example.com:27017" }),
                }),
            ),
            /exactly one host and port/,
        );
        assert.match(
            errorsOf(section({ staging: connection({ via: ssh(), uri: "mongodb+srv://c.example.com" }) })),
            /exactly one host and port/,
        );
    });

    test("ssh and tunnel together, a bad tunnel name, and an empty route", () => {
        assert.match(
            errorsOf(section({ staging: connection({ via: { ...ssh(), tunnel: "x" } }) })),
            /use ssh or tunnel, not both/,
        );
        assert.match(
            errorsOf(section({ staging: connection({ via: { tunnel: "bad name!" } }) })),
            /tunnel: must be the name of a tunnel/,
        );
        assert.match(errorsOf(section({ staging: connection({ via: {} }) })), /must be \{ "ssh"/);
    });
});

describe("the access lists in the section", () => {
    test("a bad pattern or an allow list with a credential-like field is an error that names the key", () => {
        assert.match(
            errorsOf(section({ staging: connection() }, { staging: { deny: ["notes"] } })),
            /mongo\.access\.staging\.deny: "notes" is not/,
        );
        assert.match(
            errorsOf(
                section({ production: connection() }, { production: { allow: { "orders.orders": ["password"] } } }),
            ),
            /mongo\.access\.production\.allow\.orders\.orders: "password" looks like a credential/,
        );
    });

    test("readMongo gives no settings when there is an error", () => {
        const { settings, errors } = readMongo(section({ staging: connection({ user: "" }) }));
        assert.equal(settings, undefined);
        assert.ok(errors.length > 0);
    });
});

describe("the user, as plain text or as a secret reference", () => {
    test("is plain text unless it starts with the name of a secret backend and a colon", () => {
        for (const user of ["agent", "svc:orders", "Pass:agent", "agent@example.com", "op", "passx:y", "pass:"]) {
            assert.equal(isReference(user), false, user);
        }
        for (const user of ["pass:mongo/staging-user", "env:MONGO_USER", "cmd:mongo-user", "op://work/mongo/user"]) {
            assert.equal(isReference(user), true, user);
        }
    });

    test("the backends it knows are Jig's", () => {
        for (const backend of ["pass", "env", "keychain", "cmd", "file"]) {
            assert.equal(isReference(`${backend}:x`), true, backend);
        }
        assert.equal(isReference("op://vault/item/field"), true);
        assert.equal(isReference("other:x"), false);
    });

    test("a reference is accepted, and so is plain text", () => {
        for (const user of ["pass:mongo/staging-user", "env:MONGO_USER", "agent", "svc:orders"]) {
            assert.deepEqual(validateMongo(section({ staging: connection({ user }) })), [], user);
            assert.equal(
                settingsOf(section({ staging: connection({ user }) }))?.connections.get("staging")?.user,
                user,
            );
        }
    });

    test("a reference with white space, a user with a control character, and a missing user are refused", () => {
        for (const user of ["pass:two words", "env: x", "a\nb", "", 7, undefined]) {
            assert.match(
                errorsOf(section({ staging: connection({ user }) })),
                /staging\.user: required, the database user \(plain text, or a secret reference/,
                String(user),
            );
        }
    });
});

describe("several connections in one environment", () => {
    const named = (extra: Record<string, unknown> = {}) => ({
        orders: connection({ uri: "mongodb://orders.staging.example.com:27017" }),
        billing: connection({ uri: "mongodb://billing.staging.example.com:27017", user: "pass:mongo/billing-user" }),
        ...extra,
    });

    test("an environment may name its connections: each is read as a connection of its own", () => {
        const raw = section({ staging: named(), production: connection({ uri: "mongodb://db.example.com:27017" }) });
        assert.deepEqual(validateMongo(raw), []);
        const settings = settingsOf(raw);
        assert.ok(settings);
        assert.deepEqual([...settings.connections.keys()], ["staging/orders", "staging/billing", "production"]);
        assert.deepEqual([...settings.clusters.entries()], [["staging", ["orders", "billing"]]]);
        assert.deepEqual(environmentsOf(settings), ["staging", "production"]);
        const billing = settings.connections.get(connectionKey("staging", "billing"));
        assert.equal(billing?.environment, "staging");
        assert.equal(billing?.cluster, "billing");
        assert.equal(billing?.user, "pass:mongo/billing-user");
        assert.equal(billing?.uri.hosts[0]?.host, "billing.staging.example.com");
        assert.equal(settings.connections.get("production")?.cluster, undefined, "one connection has no name");
        assert.equal(settings.clusters.has("production"), false);
    });

    test("one connection, written as before, is still one connection", () => {
        const settings = settingsOf(section({ staging: connection() }));
        assert.deepEqual([...(settings?.connections.keys() ?? [])], ["staging"]);
        assert.equal(settings?.clusters.size, 0);
    });

    test("the key of a connection is its environment, or the environment and the name", () => {
        assert.equal(connectionKey("staging"), "staging");
        assert.equal(connectionKey("staging", "orders"), "staging/orders");
    });

    test("a name that cannot be one, and a value that is not a connection, are errors that name the key", () => {
        const bad = errorsOf(section({ staging: named({ "has space": connection(), deny: connection() }) }));
        assert.match(bad, /mongo\.connections\.staging: "has space" is not a usable name for a connection/);
        assert.match(bad, /mongo\.connections\.staging: "deny" is not a usable name for a connection/);
        assert.match(
            errorsOf(section({ staging: named({ extra: "mongodb://x.example.com" }) })),
            /mongo\.connections\.staging\.extra: must be an object with uri, user and password \(a connection of staging\)/,
        );
        // Every key a typo, so none is a field of a connection: read as names, and each is said to be no connection.
        assert.match(
            errorsOf(section({ staging: { urii: "mongodb://x.example.com", usr: "agent" } })),
            /mongo\.connections\.staging\.urii: must be an object/,
        );
    });

    test("each connection is checked on its own, with its own key in the message", () => {
        const errors = errorsOf(
            section({
                staging: named({
                    billing: connection({ uri: "mongodb://u:p@billing.example.com", password: "plain-text" }),
                }),
            }),
        );
        assert.match(errors, /mongo\.connections\.staging\.billing\.uri: must not hold a user or a password/);
        assert.match(errors, /mongo\.connections\.staging\.billing\.password: must be a secret reference/);
        assert.ok(!errors.includes("plain-text") && !errors.includes("u:p@"));
        assert.doesNotMatch(errors, /staging\.orders/);
    });

    test("an environment holds at most ten, and local and external still hold none", () => {
        const many = Object.fromEntries(Array.from({ length: 11 }, (_, index) => [`c${index}`, connection()]));
        assert.match(errorsOf(section({ staging: many })), /staging: at most 10 connections by name/);
        assert.match(errorsOf(section({ local: named() })), /a database is a test or production environment/);
    });

    test("an ssh route needs one host, per connection", () => {
        const via = { ssh: { host: "bastion.example.com", user: "agent", key: "pass:ssh/bastion" } };
        const errors = errorsOf(
            section({
                staging: named({ billing: connection({ uri: "mongodb+srv://billing.example.com", via }) }),
            }),
        );
        assert.match(errors, /mongo\.connections\.staging\.billing\.via\.ssh: needs a uri with exactly one host/);
    });

    test("a company's connections and your credentials lay together, and a route of yours replaces the company's", () => {
        const company = {
            connections: {
                staging: {
                    orders: { uri: "mongodb://orders.staging.example.com:27017", via: { tunnel: "corp-net" } },
                    billing: { uri: "mongodb://billing.staging.example.com:27017", via: { tunnel: "corp-net" } },
                },
                production: { uri: "mongodb://db.example.com:27017", via: { tunnel: "corp-net" } },
            },
            access: { production: { allow: { "orders.orders": ["_id"] } } },
        };
        const mine = {
            connections: {
                staging: {
                    orders: { user: "pass:mongo/orders-user", password: "pass:mongo/orders" },
                    billing: {
                        user: "agent",
                        password: "pass:mongo/billing",
                        via: { ssh: { host: "bastion.example.com", user: "agent", key: "pass:ssh/bastion" } },
                    },
                },
                production: { user: "agent-readonly", password: "pass:mongo/production" },
            },
        };
        assert.deepEqual(validateMongo(layered(company, mine, MONGO_REPLACE)), []);
        assert.match(validateMongo(layered(company, mine)).join("\n"), /use ssh or tunnel, not both/);
    });
});

describe("the access lists of an environment with several connections", () => {
    const environment = (extra: Record<string, unknown> = {}) => ({
        orders: connection({ uri: "mongodb://orders.staging.example.com:27017" }),
        billing: connection({ uri: "mongodb://billing.staging.example.com:27017" }),
        ...extra,
    });
    const production = () => ({
        orders: connection({ uri: "mongodb://orders.example.com:27017" }),
        billing: connection({ uri: "mongodb://billing.example.com:27017" }),
    });

    test("are given per connection, and each applies to its connection only", () => {
        const raw = section(
            { staging: environment() },
            { staging: { orders: { deny: ["*.notes"] }, billing: { deny: ["cards.*"] } } },
        );
        assert.deepEqual(validateMongo(raw), []);
        const settings = settingsOf(raw);
        assert.ok(settings);
        assert.deepEqual([...settings.access.keys()], ["staging/orders", "staging/billing"]);
        const orders = accessOf(settings, "staging", false, "orders");
        const billing = accessOf(settings, "staging", false, "billing");
        assert.throws(() => billing.namespace("cards", "visa"), /denied/);
        billing.namespace("orders", "orders");
        orders.namespace("cards", "visa");
        assert.equal(orders.mode, "deny");
    });

    test("a connection with no rules has the default of its kind, and the other connection's rules do not leak into it", () => {
        const raw = section({ staging: environment() }, { staging: { orders: { deny: ["orders.secret"] } } });
        const settings = settingsOf(raw);
        assert.ok(settings);
        assert.throws(() => accessOf(settings, "staging", false, "orders").namespace("orders", "secret"), /denied/);
        accessOf(settings, "staging", false, "billing").namespace("orders", "secret");
    });

    test("one set of rules for the whole environment is refused, and says to give them by name", () => {
        const errors = errorsOf(section({ staging: environment() }, { staging: { deny: ["*.notes"] } }));
        assert.match(errors, /mongo\.access\.staging\.deny: staging has several connections \(orders, billing\)/);
        assert.match(errors, /so give the rules for each by name/);
        assert.match(
            errorsOf(section({ staging: environment() }, { staging: "deny" })),
            /must be an object by connection name/,
        );
    });

    test("rules for a connection that is not there are refused", () => {
        assert.match(
            errorsOf(section({ staging: environment() }, { staging: { invoices: { deny: ["*.notes"] } } })),
            /mongo\.access\.staging\."invoices": there is no connection with this name in staging/,
        );
    });

    test("each is checked as the rules of an environment are, with the connection in the key", () => {
        assert.match(
            errorsOf(section({ staging: environment() }, { staging: { orders: { deny: ["notes"] } } })),
            /mongo\.access\.staging\.orders\.deny: "notes" is not/,
        );
        // Production: each connection needs an allow list, which a call checks.
        const denied = settingsOf(
            section({ production: production() }, { production: { orders: { deny: ["*.notes"] } } }),
        );
        assert.ok(denied);
        assert.throws(
            () => accessOf(denied, "production", true, "orders"),
            /production\/orders is production: mongo\.access needs an allow list/,
        );
        assert.deepEqual(
            validateMongo(
                section(
                    { production: production() },
                    {
                        production: {
                            orders: { allow: { "orders.orders": ["_id"] } },
                            billing: { allow: { "billing.invoices": ["_id", "total"] } },
                        },
                    },
                ),
            ),
            [],
        );
    });

    test("production reads nothing from a connection that has no allow list, and a deny list is refused again at a call", () => {
        const raw = section({ production: production() });
        const settings = settingsOf(raw);
        assert.ok(settings);
        assert.throws(
            () => accessOf(settings, "production", true, "billing").namespace("orders", "orders"),
            /nothing is allowed yet/,
        );
    });

    test("an environment with one connection keeps the shape it had", () => {
        const raw = section({ staging: connection() }, { staging: { deny: ["*.notes"] } });
        assert.deepEqual(validateMongo(raw), []);
        assert.deepEqual([...(settingsOf(raw)?.access.keys() ?? [])], ["staging"]);
    });
});
