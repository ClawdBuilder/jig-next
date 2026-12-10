// Hosts are pinned per environment, in jig.json: the hosts an environment lists are the only hosts a request in it may reach.
// A request whose address comes to another host is refused, even when its collection's own files give it, and the addresses of
// a cloud machine's metadata and of this machine are refused whatever the environment pins.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { CLIENT_SECRET_REFERENCE, ok, setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";
import { useAcme } from "./support/acme.ts";

let h: Harness;
before(async () => {
    h = await setupHarness();
});
after(() => h.close());
beforeEach(() => h.reset());

/** One Postman collection of requests by name and address, with an environment `Staging` of the given values. */
function collection(
    requests: Record<string, string>,
    values: Record<string, string>,
    extra: Record<string, unknown> = {},
    auth?: unknown,
): void {
    const file = path.join(h.dir, "pinned.postman_collection.json");
    fs.writeFileSync(
        file,
        JSON.stringify({
            info: { name: "Pinned" },
            ...(auth === undefined ? {} : { auth }),
            item: Object.entries(requests).map(([name, url]) => ({
                name,
                request: { method: "GET", url: { raw: url } },
            })),
        }),
    );
    const env = path.join(h.dir, "pinned-staging.json");
    fs.writeFileSync(
        env,
        JSON.stringify({ values: Object.entries(values).map(([key, value]) => ({ key, value, enabled: true })) }),
    );
    h.configure({
        collections: { pinned: { postman: file, environments: { Staging: env, Qa: env } } },
        environments: { Staging: h.env("staging"), Qa: h.env("qa") },
        allowPlainLocal: h.ports,
        ...extra,
    });
}
const run = (request: string, extra: Record<string, unknown> = {}) =>
    h.call({ action: "run", request, environment: "Staging", ...extra });
/** The mapping of an environment that pins the hosts of exactly these addresses. */
const pinning = (...addresses: string[]): Record<string, unknown> => ({
    environment: "staging",
    hosts: addresses.map((address) => new URL(address).host),
});
/** A refusal for a host that the environment does not pin: it names the hosts the environment does pin, and what to do. */
function assertNotPinned(blocked: string | undefined, label: string, known: string): void {
    assert.match(
        blocked ?? "",
        new RegExp(
            String.raw`goes to \S+, which is not a pinned host of ${label} \(${known}\): ask the person to add it to api\.environments\.${label}\.hosts in jig\.json if it belongs there$`,
        ),
    );
}
const ONE_HOST = String.raw`127\.0\.0\.1:\d+`;
const TWO_HOSTS = String.raw`127\.0\.0\.1:\d+, 127\.0\.0\.1:\d+`;

describe("the environment pins the hosts", () => {
    test("a request goes to the host its environment gives it, and the other environment's host stays untouched", async () => {
        useAcme(h);
        ok(await h.call({ action: "run", request: "Health", collection: "acme", environment: "Staging" }));
        ok(await h.call({ action: "run", request: "Health", collection: "acme", environment: "Production" }));
        assert.deepEqual([h.api.requests.length, h.prod.requests.length], [1, 1]);
    });

    test("a host written in the request is allowed when the environment pins the same one, and in no other environment", async () => {
        const requests = { Variable: "{{baseUrl}}/a", Literal: `${h.api.origin}/b` };
        const pinned = { Staging: pinning(h.api.origin), Qa: pinning(h.prod.origin) };
        collection(requests, { baseUrl: h.api.origin }, { environments: pinned });
        ok(await run("Variable"));
        ok(await run("Literal"));
        assert.deepEqual(
            h.api.requests.map((r) => r.path),
            ["/a", "/b"],
        );
        // Qa pins the other server only, so the same request is refused there.
        assertNotPinned((await run("Literal", { environment: "Qa" })).blocked, "Qa", ONE_HOST);
        // The pin moves to the other server: the written address is refused, and the variable's follows the environment.
        collection(requests, { baseUrl: h.prod.origin }, { environments: { Staging: pinning(h.prod.origin) } });
        assertNotPinned((await run("Literal")).blocked, "Staging", ONE_HOST);
        ok(await run("Variable"));
        assert.equal(h.api.requests.length, 2, "the host the pin moved away from saw nothing more");
        assert.equal(h.prod.requests.length, 1);
    });

    test("a request with another host entirely is refused with the hosts the environment pins", async () => {
        useAcme(h);
        const refused = await h.call({
            action: "run",
            request: "Other host",
            collection: "acme",
            environment: "Staging",
        });
        assert.match(refused.blocked ?? "", /^the address of "Other host" goes to api\.other\.example\.test, /);
        assertNotPinned(refused.blocked, "Staging", TWO_HOSTS);
        const ledger = await h.call({
            action: "run",
            request: "Other host",
            collection: "ledger",
            environment: "staging",
        });
        assertNotPinned(ledger.blocked, "staging", TWO_HOSTS);
        assert.equal(h.api.requests.length + h.prod.requests.length, 0);
    });

    test("an environment that pins no hosts has none: nothing runs, and the reason says what to do", async () => {
        const requests = { Literal: `${h.api.origin}/b`, Variable: "{{baseUrl}}/a" };
        // Mapped by its name only, or by an object without hosts: either way nothing is pinned.
        for (const mapping of ["staging", { environment: "staging" }]) {
            collection(requests, { baseUrl: h.api.origin }, { environments: { Staging: mapping } });
            for (const request of ["Literal", "Variable"])
                assertNotPinned((await run(request)).blocked, "Staging", "none");
        }
        // An environment that is not mapped at all says so, since the fix is another one.
        collection(requests, { baseUrl: h.api.origin }, { environments: { Qa: h.env("qa") } });
        assert.match(
            (await run("Variable")).blocked ?? "",
            /goes to 127\.0\.0\.1:\d+, which is not a pinned host of Staging \(none\): api\.environments does not map Staging, so it has no hosts$/,
        );
        assert.equal(h.api.requests.length, 0);
    });

    test("a variable that only the path needs does not disturb the pinned host", async () => {
        collection({ Only: "{{baseUrl}}/orders/{{orderId}}" }, { baseUrl: h.api.origin });
        ok(await run("Only", { variables: { orderId: "1" } }));
        assert.equal(h.api.requests[0]?.path, "/orders/1");
    });

    test("a host built from several variables is checked once they are filled in", async () => {
        const url = new URL(h.api.origin);
        collection(
            { Parts: "{{scheme}}://{{host}}:{{port}}/p" },
            { scheme: "http", host: url.hostname, port: url.port },
        );
        ok(await run("Parts"));
        assert.equal(h.api.requests.length, 1);
    });

    test("the agent cannot give any part of the host, however the address is put together", async () => {
        const url = new URL(h.api.origin);
        collection(
            { Parts: "{{scheme}}://{{host}}:{{port}}/p/{{id}}", Sub: "http://{{sub}}{{domain}}:{{port}}/q" },
            { scheme: "http", host: url.hostname, port: url.port, domain: ".localhost" },
        );
        for (const [request, variables, name] of [
            ["Parts", { host: "evil.example.test", id: "1" }, "host"],
            ["Parts", { scheme: "https", id: "1" }, "scheme"],
            ["Parts", { port: "1", id: "1" }, "port"],
            ["Sub", { sub: "evil" }, "sub"],
        ] as const) {
            const result = await run(request, { variables });
            assert.match(
                result.blocked ?? "",
                new RegExp(
                    `${name} would set the host of the request: the host comes from the environment, not from the call`,
                ),
                `${request} ${name}`,
            );
        }
        assert.equal(h.api.requests.length, 0);
    });

    test("the port is part of the host: another port of the same machine is refused, listed in allowPlainLocal or not", async () => {
        let other = Number(new URL(h.api.origin).port) + 1;
        while (h.ports.includes(other)) other++;
        const requests = { Variable: "{{baseUrl}}/a", Elsewhere: `http://127.0.0.1:${other}/b` };
        collection(requests, { baseUrl: h.api.origin });
        // The port is not one the configuration lets plain http reach: the address check stops it first.
        assert.match(
            (await run("Elsewhere")).blocked ?? "",
            new RegExp(`this machine, which needs its port ${other} in "allowPlainLocal" in the api section`),
        );
        // Listed there, it still has to be pinned for the environment: a port of a machine does not open the others.
        collection(requests, { baseUrl: h.api.origin }, { allowPlainLocal: [...h.ports, other] });
        assertNotPinned(
            (await run("Elsewhere")).blocked,
            "Staging",
            String.raw`127\.0\.0\.1:\d+, 127\.0\.0\.1:\d+, 127\.0\.0\.1:\d+`,
        );
        assert.equal(h.api.requests.length, 0);
    });

    test("the way a host is written does not matter: its case and a default port", async () => {
        collection(
            { Variable: "{{baseUrl}}/a", Upper: `HTTP://${new URL(h.api.origin).host.toUpperCase()}/c` },
            { baseUrl: h.api.origin },
        );
        ok(await run("Upper"));
        assert.equal(h.api.requests[0]?.path, "/c");
        // The environment pins its host in capitals and with its default port; a request written plainly or with the port,
        // in any case, is the same host.
        collection(
            { Plain: "https://api.example.test/p", Port: "https://API.example.test:443/p" },
            {},
            { environments: { Staging: { environment: "staging", hosts: ["API.Example.test:443"] } } },
        );
        // Classifying plans the request, host check included, and sends nothing.
        for (const name of ["Plain", "Port"]) {
            assert.doesNotThrow(
                () => h.declaration.classify({ action: "run", request: name, environment: "Staging" }),
                `${name}: the same host, however it is written`,
            );
        }
    });
});

describe("the token endpoint is one of the environment's pinned hosts too", () => {
    const oauth = (tokenUrl: string) => ({
        type: "oauth2",
        oauth2: [
            { key: "grant_type", value: "client_credentials" },
            { key: "accessTokenUrl", value: tokenUrl },
            { key: "clientId", value: "c" },
            { key: "clientSecret", value: "{{clientSecret}}" },
        ],
    });

    test("an endpoint on a host the environment pins is used", async () => {
        collection(
            { Stock: "{{baseUrl}}/stock" },
            { baseUrl: h.api.origin, authUrl: h.auth.origin, clientSecret: "" },
            { secrets: { clientSecret: CLIENT_SECRET_REFERENCE } },
            oauth("{{authUrl}}/oauth/token"),
        );
        ok(await run("Stock"));
        assert.equal(h.auth.requests.length, 1);
    });

    test("an endpoint on any other host is refused, and the client's secret is not sent there", async () => {
        collection(
            { Stock: "{{baseUrl}}/stock" },
            { baseUrl: h.api.origin, clientSecret: "" },
            { secrets: { clientSecret: CLIENT_SECRET_REFERENCE }, environments: { Staging: pinning(h.api.origin) } },
            oauth(`${h.auth.origin}/oauth/token`),
        );
        const result = await run("Stock");
        assert.match(result.blocked ?? "", /^the token address of "Stock" goes to 127\.0\.0\.1:\d+, /);
        assertNotPinned(result.blocked, "Staging", ONE_HOST);
        assert.equal(h.auth.requests.length, 0);
        assert.deepEqual(h.jig.secretCalls, []);
    });
});

describe("addresses that are never called", () => {
    test("a metadata or link-local address is refused even when the environment itself pins it", async () => {
        for (const base of [
            "http://169.254.169.254",
            "https://169.254.169.254",
            "https://metadata.google.internal",
            "https://[fd00:ec2::254]",
            "https://[::ffff:169.254.169.254]",
        ]) {
            collection(
                { Meta: "{{baseUrl}}/latest/meta-data/" },
                { baseUrl: base },
                { environments: { Staging: pinning(base) } },
            );
            const result = await run("Meta");
            assert.match(
                result.blocked ?? "",
                /^the address of "Meta": the address is (?:a link-local or cloud metadata address|a cloud metadata address|a link-local address), which is never called$/,
                base,
            );
        }
    });

    test("this machine is refused unless the configuration lists its port, and other forms of it never", async () => {
        const port = new URL(h.api.origin).port;
        const needs = new RegExp(
            `the address is this machine, which needs its port ${port} in "allowPlainLocal" in the api section`,
        );
        // No port listed, and a port that is not this one: either way this one stays out of reach, although it is pinned.
        collection({ Local: "{{baseUrl}}/x" }, { baseUrl: h.api.origin }, { allowPlainLocal: undefined });
        assert.match((await run("Local")).blocked ?? "", needs);
        collection({ Local: "{{baseUrl}}/x" }, { baseUrl: h.api.origin }, { allowPlainLocal: [h.prod.port] });
        assert.match((await run("Local")).blocked ?? "", needs);
        const forms = ["http://[::1]:9", "http://127.0.0.2:9", "http://0.0.0.0:9"];
        for (const base of ["https://localhost", "https://127.0.0.1:9", ...forms]) {
            collection(
                { Local: "{{baseUrl}}/x" },
                { baseUrl: base },
                { allowPlainLocal: undefined, environments: { Staging: pinning(base) } },
            );
            assert.match(
                (await run("Local")).blocked ?? "",
                /the address (?:is this machine|is a form of this machine)/,
                base,
            );
        }
        // Listing the port opens 127.0.0.1 and localhost on it, and no other form of this machine.
        for (const base of forms) {
            collection(
                { Local: "{{baseUrl}}/x" },
                { baseUrl: base },
                { allowPlainLocal: [9], environments: { Staging: pinning(base) } },
            );
            assert.match(
                (await run("Local")).blocked ?? "",
                /is a form of this machine other than 127\.0\.0\.1 and localhost, which is never called/,
                base,
            );
        }
        assert.equal(h.api.requests.length + h.prod.requests.length + h.auth.requests.length, 0);
    });

    test("true for allowPlainLocal is refused, because it opened every port of this machine", async () => {
        collection({ Local: "{{baseUrl}}/x" }, { baseUrl: h.api.origin });
        const section = h.jig.section("api") as Record<string, unknown>;
        const problems = h.jig.sections.get("api")?.({ ...section, allowPlainLocal: true });
        assert.ok(
            problems?.some((problem) =>
                /true is not accepted, because it opened every port of this machine/.test(problem),
            ),
            String(problems),
        );
        // Jig's own check of the file refuses it the same way, so nothing runs on the strength of it.
        h.configure({ ...section, allowPlainLocal: true });
        assert.match(
            (await run("Local")).blocked ?? "",
            /^api's settings have a problem: api\.allowPlainLocal: must be a list of 1 to 5 ports/,
        );
        assert.equal(h.api.requests.length, 0);
    });

    test("plain http to a remote host is refused", async () => {
        collection({ Plain: "{{baseUrl}}/x" }, { baseUrl: "http://api.staging.example.test" });
        assert.match(
            (await run("Plain")).blocked ?? "",
            /the address must be an https address \(plain http is only for 127\.0\.0\.1 and localhost/,
        );
    });

    test("an address with a user name or a password in it is refused", async () => {
        collection({ Userinfo: "{{baseUrl}}/x" }, { baseUrl: "https://jane:secret@api.staging.example.test" });
        const result = await run("Userinfo");
        assert.match(result.blocked ?? "", /the address must not contain a user name or password/);
        assert.ok(!(result.blocked ?? "").includes("secret@"), "the password is not repeated");
    });

    test("the sending function asks again for every request, whatever plan it was given", async () => {
        const { exchange, NotSentError } = await import("../src/engine/wire.ts");
        for (const url of ["http://169.254.169.254/latest/", "https://169.254.169.254/", "http://127.0.0.1:1/x"]) {
            await assert.rejects(
                exchange(
                    h.jig.api,
                    { system: "api", method: "GET", url, headers: {}, allowPlainLocal: [] },
                    new AbortController().signal,
                ),
                (error: unknown) => error instanceof NotSentError && /^the address is refused \(/.test(error.message),
                url,
            );
        }
    });
});
