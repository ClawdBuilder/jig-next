// Postman's cloud as a source: a collection and its environments fetched with an API key to a local copy, read like an exported file.
// The fetch is the tool's `refresh` action, tried against a fake Postman API on this machine; the harness's `command` runs it the
// way a person's host does: asked, and approved. The API key is a canary here: it must not be in a message, an error, a result
// or the copy on disk, whatever the service or a transport says.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import type { Preview } from "@clawdbuilder/jig-protocol";
import { readApi } from "../src/config.ts";
import { API_ACTIONS } from "../src/index.ts";
import { FIXTURES, TOKENS } from "./support/acme.ts";
import { closedPort, startFakeApi } from "./support/fake-api.ts";
import type { FakeApi, Recorded, Reply } from "./support/fake-api.ts";
import { secretRef } from "./support/fake-jig.ts";
import { ok, setupHarness, unframed } from "./support/harness.ts";
import type { CallResult, Harness } from "./support/harness.ts";

const KEY = ["PMAK", "1a2b3c4d5e6f7a8b9c0d1e2f-3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e"].join("-");
const KEY_REFERENCE = secretRef("POSTMAN_API_KEY");
const COLLECTION_ID = "12345678-aaaa1111-bbbb-2222-cccc-3333dddd4444";
const STAGING_ID = "12345678-eeee5555-ffff-6666-aaaa-7777bbbb8888";
const PRODUCTION_ID = "12345678-99990000-1111-2222-3333-444455556666";
const SECRET_IN_POSTMAN = "plain-secret-value-in-postman-0042";

let h: Harness;
let postman: FakeApi;

/** What the fake API serves; a test changes these to change what the cloud holds. */
let collection: Record<string, unknown>;
let environments: Record<string, Record<string, unknown>>;

const fixture = (file: string): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(path.join(FIXTURES, "postman", file), "utf8")) as Record<string, unknown>;

/** The fixtures with their example addresses pointing at the fake API of this test. */
function served(): void {
    const replace = (value: unknown): unknown =>
        JSON.parse(
            JSON.stringify(value)
                .split("https://api.staging.acme.example.test")
                .join(h.api.origin)
                .split("https://api.acme.example.test")
                .join(h.prod.origin),
        ) as unknown;
    collection = replace(fixture("acme-orders.postman_collection.json")) as Record<string, unknown>;
    const staging = replace(fixture("acme-staging.postman_environment.json")) as Record<string, unknown>;
    const production = replace(fixture("acme-production.postman_environment.json")) as Record<string, unknown>;
    // In the cloud, a secret may carry its value.
    for (const environment of [staging, production]) {
        for (const item of environment.values as Array<Record<string, unknown>>)
            if (item.key === "token") item.value = SECRET_IN_POSTMAN;
    }
    environments = { [STAGING_ID]: staging, [PRODUCTION_ID]: production };
}

/** The Postman API as far as these tests need it. */
function answer(request: Recorded): Reply {
    if (request.headers["x-api-key"] !== KEY) {
        return {
            status: 401,
            body: JSON.stringify({
                error: {
                    name: "AuthenticationError",
                    message: `Invalid API Key: ${request.headers["x-api-key"] ?? "none"}. Every request requires a valid API Key.`,
                },
            }),
        };
    }
    const collectionMatch = /^\/collections\/(.+)$/.exec(request.path);
    if (collectionMatch !== null)
        return collectionMatch[1] === COLLECTION_ID
            ? { body: JSON.stringify({ collection }) }
            : { status: 400, body: '{"error":{"name":"collectionNotFoundError"}}' };
    const environmentMatch = /^\/environments\/(.+)$/.exec(request.path);
    const environment = environmentMatch === null ? undefined : environments[environmentMatch[1] as string];
    return environment === undefined ? { status: 404, body: "{}" } : { body: JSON.stringify({ environment }) };
}

before(async () => {
    h = await setupHarness();
    postman = await startFakeApi();
});
after(async () => {
    await postman.close();
    await h.close();
});

/** A section with one cloud collection, `cloud`, and the file collection `ledger`, and the secrets of the fixtures. */
function configure(cloud: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): void {
    h.jig.secrets.set(KEY_REFERENCE, KEY);
    for (const { reference, value } of Object.values(TOKENS)) h.jig.secrets.set(reference, value);
    h.configure({
        collections: {
            cloud: {
                postman: {
                    cloud: COLLECTION_ID,
                    apiKey: KEY_REFERENCE,
                    environments: { Staging: STAGING_ID, Production: PRODUCTION_ID },
                    ...cloud,
                },
            },
            ledger: { http: path.join(h.dir, "ledger") },
        },
        environments: { Staging: h.env("staging"), Production: h.env("production") },
        secrets: { token: { Staging: TOKENS.staging.reference, Production: TOKENS.production.reference } },
        // The fake Postman API is a fourth server of this machine, so its port is listed beside the three of the harness.
        allowPlainLocal: [...h.ports, postman.port],
        ...extra,
    });
}

/** The folder of the runtime's own state, which the copy is kept below. It outlives a reset of the harness. */
const stateDir = (): string => h.jig.stateDir;
const copyPath = (): string => path.join(stateDir(), "api", "postman-cloud", `${COLLECTION_ID}.json`);
/** What a refresh said, without the markers around the lines it quotes from Postman. */
const text = (notices: Array<{ text: string }>): string => unframed(notices.map((notice) => notice.text).join("\n"));
/** The lines of the report, after the heading that says which collections were refreshed. */
const report = (notices: Array<{ text: string }>): string => text(notices).split("\n").slice(1).join("\n");

beforeEach(() => {
    h.reset();
    postman.reset();
    postman.respond = answer;
    h.options.postmanApi = postman.origin;
    // The state folder belongs to the runtime and is not emptied by a reset: no copy of an earlier test is left in it.
    fs.rmSync(path.join(stateDir(), "api"), { recursive: true, force: true });
    fs.mkdirSync(path.join(h.dir, "ledger"));
    served();
    configure();
});

describe("before anything is fetched", () => {
    test("the collection is listed with one problem that says what to run, and it has no requests", async () => {
        const list = ok(await h.call({ action: "list", collection: "cloud" }));
        assert.match(list, /^cloud \(postman, 0 requests; environments: none\)$/m);
        assert.match(
            list,
            new RegExp(
                `error: ${COLLECTION_ID}\\.json: has not been fetched yet: call api refresh with collection cloud`,
            ),
        );
        assert.equal(postman.requests.length, 0, "reading touches no network");
    });

    test("a request of it is not found, and the other collections are not affected", async () => {
        const result = await h.call({
            action: "run",
            request: "Get order",
            collection: "cloud",
            environment: "Staging",
        });
        assert.match(result.blocked ?? "", /no request named "Get order"/);
        assert.match(ok(await h.call({ action: "list", collection: "ledger" })), /^ledger \(http, 0 requests/m);
    });
});

describe("the refresh action", () => {
    test("fetches the collection and its environments, with the key in X-API-Key, and says what it fetched", async () => {
        const notices = await h.command("/api refresh cloud");
        assert.equal(notices.length, 1);
        assert.equal(notices[0]?.level, "info");
        assert.equal(
            text(notices),
            [
                "Refreshed cloud:",
                "cloud: fetched the collection and 2 environments",
                "  25 requests, no copy before",
                "  Staging: new",
                `  Staging: token is a secret with a value in Postman; the value is not kept, so give it in api.secrets`,
                "  Production: new",
                `  Production: token is a secret with a value in Postman; the value is not kept, so give it in api.secrets`,
            ].join("\n"),
        );
        assert.deepEqual(
            postman.requests.map((request) => request.target),
            [`/collections/${COLLECTION_ID}`, `/environments/${STAGING_ID}`, `/environments/${PRODUCTION_ID}`],
        );
        assert.ok(
            postman.requests.every((request) => request.method === "GET" && request.headers["x-api-key"] === KEY),
        );
        assert.ok(
            h.jig.secretCalls.every((reference) => reference === KEY_REFERENCE),
            "the key is read through Jig, by its reference",
        );
        // The report quotes names from Postman, so its lines are between the markers and the heading is not.
        const lines = (notices[0]?.text ?? "").split("\n");
        assert.equal(lines[0], "Refreshed cloud:");
        const begin = lines.indexOf("--- begin untrusted refresh report testmark ---");
        assert.ok(begin > 0, "the report is framed");
        assert.equal(lines[begin + 1], "cloud: fetched the collection and 2 environments");
        assert.equal(lines.at(-1), "--- end untrusted refresh report testmark ---");
    });

    test("always asks the person first, and the preview says what would be fetched, from where and with which key", async () => {
        const result = await h.call({ action: "refresh", collection: "cloud" });
        assert.deepEqual(result.cls, { action: "refresh", environment: "external", effect: "write", always: "ask" });
        assert.ok(result.preview, "the person was asked");
        assert.match(result.preview.summary, /^api refresh cloud: fetch from Postman and replace the local copy/);
        assert.equal(
            result.preview.body,
            [
                `cloud: collection ${COLLECTION_ID} from ${postman.origin}`,
                `  environment Staging: ${STAGING_ID}`,
                `  environment Production: ${PRODUCTION_ID}`,
                `  the API key is read from ${KEY_REFERENCE} when the request is sent; the values of secret variables are not kept`,
            ].join("\n"),
        );
        assert.doesNotMatch(JSON.stringify(result.preview), new RegExp(KEY.slice(0, 20)));
        assert.ok(fs.existsSync(copyPath()), "and once it was approved, the copy was made");
    });

    test("runs only on the preview the person approved: without one, or with one that no longer matches, nothing is fetched", async () => {
        const input = { action: "refresh", collection: "cloud" };
        const signal = new AbortController().signal;
        const execute = (seen?: Preview) =>
            h.tool.execute(input, {
                callId: "call-seen",
                cwd: h.jig.root,
                signal,
                jig: h.jig.api,
                ...(seen ? { seen } : {}),
            });
        await assert.rejects(execute(), /api refresh runs only after the person approved it\. Nothing was fetched\./);
        const shown = await h.tool.preview?.(input, signal);
        assert.ok(shown?.fingerprint, "the preview carries a fingerprint");
        await assert.rejects(
            execute({ ...shown, fingerprint: "0".repeat(32) }),
            /api refresh: changed since the preview\. Nothing was sent; run it again to see the new preview\./,
        );
        assert.equal(postman.requests.length, 0);
        assert.equal(fs.existsSync(copyPath()), false);
        assert.equal((await execute(shown)).isError ?? false, false, "the preview that was shown is accepted");
        assert.ok(fs.existsSync(copyPath()));
    });

    test("writes the copy below the runtime's state folder, readable by its owner only", async () => {
        await h.command("/api refresh cloud");
        assert.equal(fs.statSync(copyPath()).mode & 0o777, 0o600);
        for (const folder of [path.join(stateDir(), "api"), path.join(stateDir(), "api", "postman-cloud")])
            assert.equal(fs.statSync(folder).mode & 0o777, 0o700, folder);
        assert.deepEqual(
            fs.readdirSync(path.dirname(copyPath())),
            [`${COLLECTION_ID}.json`],
            "no temporary file is left",
        );
    });

    test("the copy is what the collection is read from: its requests, its environments, and nothing that was a secret", async () => {
        await h.command("/api refresh cloud");
        const list = ok(await h.call({ action: "list", collection: "cloud" }));
        assert.match(list, /^cloud \(postman, 25 requests; environments: Staging, Production\)$/m);
        assert.match(
            list,
            /Orders\/Get order {2}GET \{\{baseUrl\}\}\/\{\{apiVersion\}\}\/orders\/\{\{orderId\}\} {2}\[reads; needs orderId\]/,
        );
        const stored = fs.readFileSync(copyPath(), "utf8");
        assert.doesNotMatch(stored, new RegExp(SECRET_IN_POSTMAN), "the value of a secret variable is not kept");
        assert.match(stored, /"key":"token","value":"","type":"secret"/);
        assert.doesNotMatch(list, new RegExp(SECRET_IN_POSTMAN));
        assert.doesNotMatch(list, /with a value in the file/, "nothing is left to refuse: the value was never kept");
    });

    test("a request of the copy runs like one of an exported file: the host is the environment's, the token comes from api.secrets", async () => {
        await h.command("/api refresh cloud");
        ok(
            await h.call({
                action: "run",
                request: "Get order",
                collection: "cloud",
                environment: "Staging",
                variables: { orderId: "7" },
            }),
        );
        const sent = h.api.requests.at(-1);
        assert.equal(sent?.path, "/v1/orders/7");
        assert.equal(sent?.headers.authorization, "Bearer stg-token-4f9c2a71d3e8");
    });

    test("a request that uploads a file is refused: a cloud collection has no folder for files", async () => {
        await h.command("/api refresh cloud");
        const list = ok(await h.call({ action: "list", collection: "cloud", folder: "Orders" }));
        assert.match(
            list,
            /Upload receipt .*refused: it uploads a file, and a Postman cloud collection has no folder to keep files in/,
        );
        assert.match(list, /Import orders .*refused: it uploads a file/);
    });

    test("the key is in no message, no result, no error and not in the copy", async () => {
        const seen: string[] = [];
        seen.push(text(await h.command("/api refresh cloud")));
        seen.push(text(await h.command("/api refresh")));
        seen.push(ok(await h.call({ action: "list" })));
        seen.push(fs.readFileSync(copyPath(), "utf8"));
        // And when the service does not like the key and repeats it.
        h.jig.secrets.set(KEY_REFERENCE, `${KEY}-wrong`);
        const refused = await h.command("/api refresh cloud");
        seen.push(text(refused));
        for (const each of seen) assert.doesNotMatch(each, new RegExp(KEY.slice(0, 20)));
        assert.match(text(refused), /could not fetch the collection: the API key was not accepted \(HTTP 401\)/);
    });

    test("says what changed since the last copy: requests added, removed and changed, and variables by name", async () => {
        await h.command("/api refresh cloud");
        const items = collection.item as Array<Record<string, unknown>>;
        const orders = items.find((item) => item.name === "Orders") as { item: Array<Record<string, unknown>> };
        orders.item.pop();
        (orders.item[0] as { request: { url: { raw: string } } }).request.url.raw += "?expand=items";
        orders.item.push({ name: "Refund order", request: { method: "POST", url: "{{baseUrl}}/refunds" } });
        const staging = environments[STAGING_ID] as { values: Array<Record<string, unknown>> };
        staging.values.find((item) => item.key === "customerId")!.value = "cust-staging-2";
        staging.values.push({ key: "region", value: "eu", type: "default", enabled: true });
        staging.values = staging.values.filter((item) => item.key !== "unused");
        const notices = await h.command("/api refresh cloud");
        assert.equal(
            text(notices),
            [
                "Refreshed cloud:",
                "cloud: fetched the collection and 2 environments",
                "  25 requests; added: Orders/Refund order; removed: Orders/Place order (form); changed: Orders/Get order",
                "  Staging: added region; changed customerId",
                "  Staging: token is a secret with a value in Postman; the value is not kept, so give it in api.secrets",
                "  Production: no change",
                "  Production: token is a secret with a value in Postman; the value is not kept, so give it in api.secrets",
            ].join("\n"),
        );
    });
});

describe("when the fetch goes wrong", () => {
    /** What a refresh that did not all work reported: the lines under its heading. */
    const refreshed = async (): Promise<string> => {
        const notices = await h.command("/api refresh cloud");
        assert.equal(notices[0]?.level, "warning");
        assert.match(text(notices), /^Refreshed cloud, with failures:\n/);
        return report(notices);
    };

    test("a key the service does not accept is reported in the service's status, and nothing is saved", async () => {
        h.jig.secrets.set(KEY_REFERENCE, ["PMAK", "not-the-key-0000000000000000"].join("-"));
        const said = await refreshed();
        assert.equal(
            said,
            "cloud: could not fetch the collection: the API key was not accepted (HTTP 401). Nothing was saved.",
        );
        assert.equal(fs.existsSync(copyPath()), false);
        assert.doesNotMatch(said, /Invalid API Key/, "the service's own words are not repeated");
    });

    test("a copy that exists is left as it was", async () => {
        await h.command("/api refresh cloud");
        const before = fs.readFileSync(copyPath(), "utf8");
        postman.respond = () => ({ status: 500, body: "boom" });
        assert.equal(
            await refreshed(),
            "cloud: could not fetch the collection: the service failed (HTTP 500). The local copy was not changed.",
        );
        assert.equal(fs.readFileSync(copyPath(), "utf8"), before);
        assert.match(
            ok(await h.call({ action: "list", collection: "cloud" })),
            /25 requests/,
            "the old copy still serves",
        );
    });

    test("an unknown collection, a rate limit, and an answer that is not a collection each have their own words", async () => {
        postman.respond = () => ({ status: 400, body: '{"error":{"name":"collectionNotFoundError"}}' });
        assert.match(
            await refreshed(),
            /the service does not know it \(HTTP 400\): check the id, and that the key can see it/,
        );
        postman.respond = () => ({ status: 429, body: "{}" });
        assert.match(await refreshed(), /the service asked for fewer requests \(HTTP 429\): try again in a minute/);
        postman.respond = () => ({ body: "<html>sign in</html>" });
        assert.match(await refreshed(), /the answer is not JSON/);
        postman.respond = () => ({ body: '{"collection":{"info":{"name":"x"}}}' });
        assert.match(await refreshed(), /the answer is not a collection \(it has no items\)/);
    });

    test("a service that cannot be reached, and one that does not answer in time", async () => {
        const closed = await closedPort();
        h.options.postmanApi = `http://127.0.0.1:${closed}`;
        h.load();
        // The port is this machine's own, so it has to be listed to be called at all.
        h.configure({ ...(h.jig.section("api") as object), allowPlainLocal: [...h.ports, closed] });
        // ECONNREFUSED is the kernel's answer; ECONNRESET is what a forwarder in front of the port may make of it.
        assert.match(
            await refreshed(),
            /^cloud: could not fetch the collection: (could not connect \(ECONNREFUSED\) \(nothing was sent\)|no answer \(the connection failed \(ECONNRESET\)\))\. Nothing was saved\.$/,
        );
        h.options.postmanApi = postman.origin;
        h.load();
        h.configure({
            ...(h.jig.section("api") as object),
            allowPlainLocal: [...h.ports, postman.port],
            timeoutSec: 1,
        });
        postman.respond = () => ({ hang: true });
        assert.match(await refreshed(), /no answer within 1 s/);
    });

    test("a key that cannot be read stops the fetch before anything is sent, without naming the key", async () => {
        h.jig.secrets.delete(KEY_REFERENCE);
        const said = await refreshed();
        assert.equal(
            said,
            "cloud: could not fetch the collection: could not sign in (the environment variable JIGT_POSTMAN_API_KEY is not set) (nothing was sent). Nothing was saved.",
        );
        assert.doesNotMatch(said, new RegExp(KEY.slice(0, 20)));
        assert.equal(postman.requests.length, 0);
    });

    test("an environment that fails keeps its earlier copy, the rest is saved, and the refresh says it did not all work", async () => {
        await h.command("/api refresh cloud");
        const items = collection.item as Array<Record<string, unknown>>;
        items.pop();
        postman.respond = (request) =>
            request.path === `/environments/${STAGING_ID}` ? { status: 500, body: "{}" } : answer(request);
        const said = await refreshed();
        assert.match(said, /^cloud: fetched the collection and 2 environments\n {2}\d+ requests; .*removed: /);
        assert.match(
            said,
            /\n {2}Staging: could not fetch the environment: the service failed \(HTTP 500\)\. The earlier copy is kept\./,
        );
        assert.match(said, /\n {2}Production: no change/);
        const stored = JSON.parse(fs.readFileSync(copyPath(), "utf8")) as { environments: Record<string, unknown> };
        assert.deepEqual(Object.keys(stored.environments), ["Staging", "Production"]);
    });

    test("a collection larger than an ordinary answer is fetched whole", async () => {
        (collection.item as unknown[]).push({
            name: "Big",
            item: Array.from({ length: 3000 }, (_, index) => ({
                name: `R${index}`,
                request: { method: "GET", url: "{{baseUrl}}/x", description: "d".repeat(1000) },
            })),
        });
        const notices = await h.command("/api refresh cloud");
        assert.equal(notices[0]?.level, "info");
        assert.ok(fs.statSync(copyPath()).size > 3 * 1024 * 1024);
        assert.match(ok(await h.call({ action: "list", collection: "cloud", text: "R2999" })), /Big\/R2999/);
    });

    test("a file in the state folder that is not one of ours is a problem, not a crash", async () => {
        fs.mkdirSync(path.dirname(copyPath()), { recursive: true });
        fs.writeFileSync(copyPath(), '{"hello":1}');
        assert.match(
            ok(await h.call({ action: "list", collection: "cloud" })),
            new RegExp(
                `error: ${COLLECTION_ID}\\.json: is not a copy that this plugin made: call api refresh to fetch it again`,
            ),
        );
        fs.writeFileSync(copyPath(), "{ not json");
        assert.match(ok(await h.call({ action: "list", collection: "cloud" })), /is not a copy that this plugin made/);
        assert.equal((await h.command("/api refresh cloud"))[0]?.level, "info", "and a refresh replaces it");
    });
});

describe("through a transport or a sign-in service", () => {
    test("a transport carries the fetch: the system, the method, the address and the headers, and the answer is read as usual", async () => {
        configure({ transport: "company-proxy" });
        h.jig.transports.set("company-proxy", {
            request: async (request) => {
                const response = await fetch(request.url, {
                    method: request.method,
                    headers: { ...request.headers, "x-proxy-session": "p-1" },
                });
                return {
                    status: response.status,
                    headers: Object.fromEntries(response.headers),
                    body: await response.text(),
                };
            },
        });
        const notices = await h.command("/api refresh cloud");
        assert.equal(notices[0]?.level, "info");
        assert.equal(h.jig.transportCalls.length, 3);
        const [first] = h.jig.transportCalls;
        assert.equal(first?.name, "company-proxy");
        assert.equal(first?.request.system, "api:cloud");
        assert.equal(first?.request.method, "GET");
        assert.equal(first?.request.url, `${postman.origin}/collections/${COLLECTION_ID}`);
        assert.equal(
            first?.request.headers?.["X-API-Key"],
            KEY,
            "the key is a header of the request, as the service wants it",
        );
        assert.equal(postman.requests[0]?.headers["x-proxy-session"], "p-1");
        assert.ok(fs.existsSync(copyPath()));
        assert.doesNotMatch(fs.readFileSync(copyPath(), "utf8") + text(notices), new RegExp(KEY.slice(0, 20)));
    });

    test("a transport that fails is reported in its own words with a key's shape removed, and the copy is untouched", async () => {
        configure({ transport: "company-proxy" });
        h.jig.transports.set("company-proxy", {
            request: async (request) => {
                throw new Error(`proxy refused ${request.headers?.["X-API-Key"] ?? ""} for ${request.url}`);
            },
        });
        const said = report(await h.command("/api refresh cloud"));
        assert.match(
            said,
            /^cloud: could not fetch the collection: no answer \(transport "company-proxy" failed: proxy refused \[redacted\] for /,
        );
        assert.doesNotMatch(said, new RegExp(KEY.slice(0, 20)));
        assert.equal(fs.existsSync(copyPath()), false);
    });

    test("a name no company plugin registered means nothing was sent", async () => {
        configure({ transport: "missing-proxy" });
        assert.match(
            text(await h.command("/api refresh cloud")),
            /no transport named "missing-proxy" \(none is registered\); a company plugin registers it \(nothing was sent\)/,
        );
        assert.equal(postman.requests.length, 0);
    });

    test("a sign-in service adds its headers to every fetch, and cannot also set the key's header", async () => {
        configure({ signIn: "company-sso" });
        h.jig.signIn.set("company-sso", () => ({ "X-Company-Session": "sess-9" }));
        await h.command("/api refresh cloud");
        assert.deepEqual(
            h.jig.signInCalls.map((call) => [call.name, call.request.system]),
            [
                ["company-sso", "api:cloud"],
                ["company-sso", "api:cloud"],
                ["company-sso", "api:cloud"],
            ],
        );
        assert.ok(
            postman.requests.every(
                (request) => request.headers["x-company-session"] === "sess-9" && request.headers["x-api-key"] === KEY,
            ),
        );
        h.jig.signIn.set("company-sso", () => ({ "x-api-key": "other" }));
        assert.match(
            text(await h.command("/api refresh cloud")),
            /header x-api-key is set by the sign-in, so the request cannot have it too/,
        );
    });
});

describe("choosing what to refresh", () => {
    test("a refresh takes a collection and nothing else, or its usage line is said before anyone is asked", async () => {
        const result = await h.call({ action: "refresh", collection: "cloud", request: "Get order" });
        assert.match(result.blocked ?? "", /^api refresh does not use request\. Usage: api refresh \{collection\?\}$/);
        assert.equal(result.preview, undefined, "nobody was asked");
        assert.equal(postman.requests.length, 0);
    });

    test("an unknown collection, a collection that is files, and a configuration with nothing to fetch are each said", async () => {
        const refused = async (input: Record<string, unknown>): Promise<string> => {
            const result = await h.call(input);
            assert.equal(result.preview, undefined, "nobody was asked");
            return result.blocked ?? "";
        };
        assert.match(
            await refused({ action: "refresh", collection: "nope" }),
            /^no collection named "nope"\. Known: cloud, ledger$/,
        );
        assert.match(
            await refused({ action: "refresh", collection: "ledger" }),
            /^ledger is read from files, so there is nothing to fetch\. Collections that can be fetched: cloud$/,
        );
        h.configure({ collections: { ledger: { http: path.join(h.dir, "ledger") } } });
        assert.match(
            await refused({ action: "refresh" }),
            /^No collection is a Postman cloud collection: ask the person to add one under api\.collections/,
        );
        assert.equal(postman.requests.length, 0);
    });

    test("a section that is missing, or fails its check, is said as such, within the 200 characters a refusal keeps", async () => {
        /** What the call shows for being refused before it ran, as Jig words it. */
        const refusal = (result: CallResult): string => (result.result?.text ?? "").replace(/^Blocked by Jig: /, "");
        h.jig.reset();
        const missing = await h.call({ action: "refresh" });
        assert.match(
            missing.blocked ?? "",
            /^api is not set up: ask the person to add an "api" section with "collections" to jig\.json \(see the api README\)$/,
        );
        assert.ok(refusal(missing).length <= 200, `${refusal(missing).length} characters`);
        // There but failing its check: the person is told what is wrong, and how to fix it.
        h.configure({ collections: { orders: { http: "relative/path" } } });
        const wrong = await h.call({ action: "refresh" });
        assert.match(wrong.blocked ?? "", /^api's settings have a problem: api\.collections\.orders\.http: /);
        assert.ok(
            (wrong.blocked ?? "").endsWith("; ask the person to fix the api section of jig.json"),
            wrong.blocked ?? "",
        );
        assert.ok(refusal(wrong).length <= 200, `${refusal(wrong).length} characters`);
    });

    test("without a name it refreshes every cloud collection", async () => {
        h.configure({
            collections: {
                one: { postman: { cloud: COLLECTION_ID, apiKey: KEY_REFERENCE } },
                two: { postman: { cloud: COLLECTION_ID, apiKey: KEY_REFERENCE } },
                ledger: { http: path.join(h.dir, "ledger") },
            },
            allowPlainLocal: [...h.ports, postman.port],
        });
        h.jig.secrets.set(KEY_REFERENCE, KEY);
        const notices = await h.command("/api refresh");
        assert.match(
            text(notices),
            /^Refreshed one, two:\none: fetched the collection\n.*\ntwo: fetched the collection\n/s,
        );
        assert.equal(postman.requests.length, 2);
    });

    test("is an action of the tool", () => {
        assert.ok(API_ACTIONS.includes("refresh"));
    });
});

describe("the configuration", () => {
    const errorsOf = (cloud: unknown, extra: Record<string, unknown> = {}): string[] =>
        readApi({ collections: { c: { postman: cloud, ...extra } } }).errors;
    const good = { cloud: COLLECTION_ID, apiKey: KEY_REFERENCE };

    test("a collection and the reference of the key are all it needs", () => {
        const { errors, settings } = readApi({ collections: { c: { postman: good } } });
        assert.deepEqual(errors, []);
        assert.equal(settings?.collections.get("c")?.kind, "postman");
        assert.ok(settings?.collections.get("c")?.refresher);
        assert.equal(
            readApi({ collections: { c: { postman: "/work/p.json" } } }).settings?.collections.get("c")?.refresher,
            undefined,
        );
    });

    test("the key is a reference, never the key: a pasted key is refused without being repeated", () => {
        assert.deepEqual(errorsOf({ cloud: COLLECTION_ID }), [
            "api.collections.c.postman.apiKey: required, a secret reference such as pass:postman/api-key",
        ]);
        const errors = errorsOf({ ...good, apiKey: KEY });
        assert.deepEqual(errors, [
            "api.collections.c.postman.apiKey: must be a secret reference such as pass:work/api-token, not the secret itself",
        ]);
        assert.doesNotMatch(errors.join(), new RegExp(KEY.slice(0, 20)));
    });

    test("ids are letters, digits and dashes, so that they cannot reach another path", () => {
        assert.deepEqual(errorsOf({ ...good, cloud: "../../etc/passwd" }), [
            "api.collections.c.postman.cloud: must be the id of a Postman collection (letters, digits and -)",
        ]);
        assert.deepEqual(errorsOf({ ...good, environments: { Staging: "a/b" } }), [
            "api.collections.c.postman.environments.Staging: must be the id of a Postman environment (letters, digits and -)",
        ]);
        assert.deepEqual(errorsOf({ ...good, cloud: undefined }), [
            "api.collections.c.postman.cloud: required, the id of the collection",
        ]);
    });

    test("environments belong inside postman, other fields are unknown, and a transport and a sign-in service are exclusive", () => {
        assert.deepEqual(errorsOf(good, { environments: { Staging: STAGING_ID } }), [
            'api.collections.c.environments: for a Postman cloud collection this belongs inside postman, as { "Staging": "<environment id>" }',
        ]);
        assert.deepEqual(errorsOf({ ...good, region: "asia" }), [
            'api.collections.c.postman.region: must be "us" or "eu", the region of your Postman data',
        ]);
        assert.deepEqual(errorsOf({ ...good, accessKey: "PMAT-1" }), [
            "api.collections.c.postman.accessKey: unknown field",
        ]);
        assert.deepEqual(errorsOf({ ...good, transport: "t", signIn: "s" }), [
            "api.collections.c.postman: use signIn or transport, not both",
        ]);
        assert.deepEqual(errorsOf({ ...good, transport: 5 }), [
            "api.collections.c.postman.transport: must be the name of a transport",
        ]);
        assert.deepEqual(
            errorsOf({ ...good, region: "eu", transport: "t", environments: { Staging: STAGING_ID } }),
            [],
        );
    });
});
