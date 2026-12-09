// How Jig classifies a call: its action is one of the tool's fixed verbs (`run`, `run_folder`, `call`, ...), never a name
// from a collection's files, the environment is the collection's name for it mapped through api.environments (a name nobody
// mapped has no pinned hosts, so nothing runs there), and the effect is a read for GET, HEAD and OPTIONS or for a request
// named in `reads` outside production, a write otherwise. A folder is as strict as its strictest request. Anything invalid is
// a TypeError, which Jig takes to mean that nobody should be asked.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import type { CallClass } from "@clawdbuilder/jig-protocol";
import { acmeSection, useAcme } from "./support/acme.ts";
import { ok, setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";

let h: Harness;
before(async () => {
    h = await setupHarness();
});
after(() => h.close());
beforeEach(() => {
    h.reset();
    useAcme(h);
});

/** The class Jig would get for a call, which must be one. */
function classify(input: Record<string, unknown>): CallClass {
    const found = h.declaration.classify(input);
    assert.ok(found, "the call is classified");
    return found;
}
/** The values each request of the fixture needs, so that a run of it is complete. */
const VALUES: Record<string, Record<string, string>> = {
    "Get order": { orderId: "1" },
    "Cancel order": { orderId: "1" },
    "Create order": { sku: "s", quantity: "1", note: "n" },
    "Search orders": { text: "x" },
};
const run = (request: string, extra: Record<string, unknown> = {}) => ({
    action: "run",
    request,
    collection: "acme",
    environment: "Staging",
    variables: VALUES[request] ?? {},
    ...extra,
});

/** A collection of the test's own, in a folder of the harness, as a Postman file of requests by method. */
function collectionOf(name: string, items: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
    const file = path.join(h.dir, `${name}.postman_collection.json`);
    fs.writeFileSync(file, JSON.stringify({ info: { name }, item: items }));
    const env = path.join(h.dir, `${name}.env.json`);
    fs.writeFileSync(env, JSON.stringify({ values: [{ key: "baseUrl", value: h.api.origin, enabled: true }] }));
    return {
        collections: { [name]: { postman: file, environments: { Staging: env, Prod: env } } },
        environments: { Staging: h.env("staging"), Prod: h.env("production") },
        allowPlainLocal: h.ports,
        ...extra,
    };
}
/** The call is classified as invalid input: a TypeError whose message matches. */
const rejected = (input: Record<string, unknown>, pattern: RegExp): void =>
    assert.throws(
        () => classify(input),
        (error: unknown) => error instanceof TypeError && pattern.test(error.message),
        JSON.stringify(input).slice(0, 100),
    );
const request = (name: string, method: string, path = "/x"): Record<string, unknown> => ({
    name,
    request: { method, url: { raw: `{{baseUrl}}${path}` } },
});

describe("the class of a run", () => {
    test("the action is the fixed verb run, and the environment the one the collection's name maps to", () => {
        assert.deepEqual(classify(run("Get order")), { action: "run", environment: "staging", effect: "read" });
        assert.deepEqual(classify(run("Get order", { environment: "Production" })), {
            action: "run",
            environment: "production",
            effect: "read",
        });
        assert.deepEqual(classify(run("Create order")), { action: "run", environment: "staging", effect: "write" });
    });

    test("the action never carries a name from the collection's files: a request named like a verb is still run", () => {
        h.configure(collectionOf("verbs", [request("refresh", "GET"), request("run_folder", "POST")]));
        for (const [name, effect] of [
            ["refresh", "read"],
            ["run_folder", "write"],
        ] as const) {
            assert.deepEqual(
                classify({ action: "run", request: name, environment: "Staging" }),
                { action: "run", environment: "staging", effect },
                name,
            );
        }
    });

    test("a GET, a HEAD and an OPTIONS read; every other method writes", () => {
        const methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"];
        h.configure(
            collectionOf(
                "verbs",
                methods.map((method) => request(method, method)),
            ),
        );
        for (const method of methods) {
            const expected = ["GET", "HEAD", "OPTIONS"].includes(method) ? "read" : "write";
            assert.deepEqual(
                classify({ action: "run", request: method, environment: "Staging" }),
                { action: "run", environment: "staging", effect: expected },
                method,
            );
        }
    });

    test("a request named in `reads` reads although its method does not: a POST that searches", () => {
        assert.deepEqual(classify(run("Search orders")), { action: "run", environment: "staging", effect: "read" });
        h.configure(acmeSection(h, { reads: [] }));
        assert.equal(classify(run("Search orders")).effect, "write");
        h.configure(acmeSection(h, { reads: ["DELETE acme:Orders/Cancel order"] }));
        assert.equal(classify(run("Cancel order")).effect, "read", "the configuration's word is taken, for any method");
    });

    test("an entry of `reads` names one request of one collection: the same name elsewhere still writes", () => {
        h.configure(acmeSection(h, { reads: ["POST acme:Orders/Search orders"] }));
        assert.equal(classify(run("Search orders")).effect, "read");
        // The ledger collection has a request of the same name, which the configuration did not name.
        assert.equal(classify(run("Search orders", { collection: "ledger", environment: "staging" })).effect, "write");
        // The same method and collection but another path is another request.
        h.configure(acmeSection(h, { reads: ["POST acme:Reports/Search orders"] }));
        assert.equal(classify(run("Search orders")).effect, "write");
    });

    test("`reads` applies outside production only: there a POST search is a write, and the floor denies it", async () => {
        const staging = classify(run("Search orders"));
        assert.deepEqual([staging.environment, staging.effect], ["staging", "read"]);
        const production = classify(run("Search orders", { environment: "Production" }));
        assert.deepEqual(production, { action: "run", environment: "production", effect: "write" });
        // What Jig does with that class: the floor denies it, so the list cannot talk a production write past it.
        const verdict = await h.runtime.assess({
            callId: "floor-1",
            tool: "api",
            input: run("Search orders", { environment: "Production" }),
            cwd: h.jig.root,
        });
        assert.equal(verdict.decision, "deny");
        const result = await h.call(run("Search orders", { environment: "Production" }));
        assert.match(result.error?.message ?? result.blocked ?? "", /production/);
        assert.equal(h.prod.requests.length, 0);
    });

    test("only the request and the environment decide: not the values the agent gives", () => {
        const plain = classify(run("Get order"));
        assert.deepEqual(classify(run("Get order", { variables: { orderId: "9999" }, timeoutSec: 5 })), plain);
    });

    test("an environment nobody mapped has no pinned hosts, so nothing runs there: a forgotten mapping refuses, it never loosens", () => {
        h.configure(acmeSection(h, { environments: { Staging: h.env("staging") } }));
        const none =
            /is not a pinned host of Production \(none\): api\.environments does not map Production, so it has no hosts$/;
        rejected(run("Get order", { environment: "Production" }), none);
        rejected(run("Create order", { environment: "Production" }), none);
        // The environment that is mapped still runs.
        assert.equal(classify(run("Get order")).environment, "staging");
        h.configure(acmeSection(h, { environments: {}, adHoc: [] }));
        rejected(
            run("Get order"),
            /is not a pinned host of Staging \(none\): api\.environments does not map Staging, so it has no hosts$/,
        );
    });

    test("a mapped environment runs only on the hosts jig.json pins for it: another host of the collection is refused", () => {
        h.configure(
            acmeSection(h, { environments: { Staging: { environment: "staging", hosts: ["only.example.test"] } } }),
        );
        rejected(
            run("Get order"),
            /goes to 127\.0\.0\.1:\d+, which is not a pinned host of Staging \(only\.example\.test\): ask the person to add it to api\.environments\.Staging\.hosts in jig\.json if it belongs there$/,
        );
    });

    test("is made from the configuration and the files, and reads them again for every call", () => {
        assert.equal(classify(run("Get order")).environment, "staging");
        h.configure(acmeSection(h, { environments: { Staging: h.env("qa") }, adHoc: [] }));
        assert.equal(classify(run("Get order")).environment, "qa");
    });

    test("is made without touching the network or a secret", () => {
        classify(run("Create order"));
        classify(run("Get order"));
        assert.equal(h.api.requests.length + h.prod.requests.length + h.auth.requests.length, 0);
        assert.deepEqual(h.jig.secretCalls, []);
    });
});

describe("a run of a folder", () => {
    const read = (name: string) => request(name, "GET");
    const write = (name: string) => request(name, "POST");

    test("is as strict as its strictest request: one write makes it a write", () => {
        h.configure(
            collectionOf("flows", [
                { name: "Checks", item: [read("One"), read("Two")] },
                { name: "Mixed", item: [read("Three"), write("Four"), read("Five")] },
                { name: "Nested", item: [read("Six"), { name: "Deeper", item: [write("Seven")] }] },
            ]),
        );
        const folder = (name: string) => classify({ action: "run_folder", folder: name, environment: "Staging" });
        assert.deepEqual(folder("Checks"), { action: "run_folder", environment: "staging", effect: "read" });
        assert.deepEqual(folder("Mixed"), { action: "run_folder", environment: "staging", effect: "write" });
        assert.deepEqual(folder("Nested"), { action: "run_folder", environment: "staging", effect: "write" });
        assert.deepEqual(folder("Nested/Deeper"), { action: "run_folder", environment: "staging", effect: "write" });
    });

    test("a write that the configuration calls a read does not make the folder a write", () => {
        h.configure(
            collectionOf("flows", [{ name: "Mixed", item: [read("Three"), write("Search")] }], {
                reads: ["POST flows:Mixed/Search"],
            }),
        );
        assert.equal(classify({ action: "run_folder", folder: "Mixed", environment: "Staging" }).effect, "read");
    });

    test("is in the environment the call names, and a folder of reads in production is a read in production", () => {
        h.configure(collectionOf("flows", [{ name: "Checks", item: [read("One")] }]));
        assert.deepEqual(classify({ action: "run_folder", folder: "Checks", environment: "Prod" }), {
            action: "run_folder",
            environment: "production",
            effect: "read",
        });
    });

    test("a folder with a request that cannot be run cannot be run: it is invalid input, not a partial run", () => {
        assert.throws(
            () => classify({ action: "run_folder", folder: "Admin", collection: "acme", environment: "Staging" }),
            /"Rebuild index" is refused: it has a pre-request script \(the folder Admin\)/,
        );
        assert.throws(
            () => classify({ action: "run_folder", folder: "Orders", collection: "acme", environment: "Staging" }),
            (error: unknown) => error instanceof TypeError && /^no value for /.test(error.message),
        );
        assert.deepEqual(
            classify({ action: "run_folder", folder: "Smoke", collection: "acme", environment: "Staging" }),
            { action: "run_folder", environment: "staging", effect: "read" },
        );
    });

    test("an unknown folder is invalid input that names the folders there are", () => {
        assert.throws(
            () => classify({ action: "run_folder", folder: "Nope", collection: "acme", environment: "Staging" }),
            (error: unknown) =>
                error instanceof TypeError &&
                /^no folder named "Nope"; folders: Orders, Smoke, Admin/.test(error.message),
        );
    });
});

describe("list and show", () => {
    test("read this machine's files and nothing else: a local read", () => {
        assert.deepEqual(classify({ action: "list" }), { action: "list", environment: "local", effect: "read" });
        assert.deepEqual(classify({ action: "show", request: "Get order", collection: "acme" }), {
            action: "show",
            environment: "local",
            effect: "read",
        });
    });
});

describe("invalid input", () => {
    test("an unknown request, an unknown environment and an unknown collection are TypeErrors that say what there is", () => {
        rejected(run("Nope"), /^no request named "Nope"; use list to see them$/);
        rejected(run("Get order", { environment: "Qa" }), /^no environment named "Qa"; acme has: Staging, Production$/);
        rejected(
            run("Get order", { collection: "nope" }),
            /^no collection named "nope"\. Known collections: acme, ledger$/,
        );
        rejected(run("Get order", { collection: undefined }), /^"Get order" names 2 requests/);
    });

    test("a missing variable is a TypeError that names it", () => {
        rejected(
            { action: "run", request: "Get order", collection: "acme", environment: "Staging" },
            /^no value for orderId in Staging: pass the ones the request uses in variables/,
        );
    });

    test("a script, an unsupported protocol and a variable that would set the host are TypeErrors", () => {
        rejected(run("Rebuild index"), /is refused: it has a pre-request script/);
        rejected(run("Watch orders"), /cannot be sent: the address uses ws:\/\//);
        rejected(
            run("Get order", { variables: { orderId: "1", baseUrl: "https://evil.example.test" } }),
            /baseUrl would set the host of the request/,
        );
        rejected(
            run("Get order", { variables: { orderId: "1", status: "open" } }),
            /^"status" is not a variable of Get order; it uses baseUrl, apiVersion, orderId, token$/,
        );
    });

    test("a call with the wrong shape is refused with the usage line", () => {
        rejected(
            { action: "run", environment: "Staging" },
            /^api run needs request\. Usage: api run \{request, environment, collection\?, folder\?, variables\?, timeoutSec\?\}$/,
        );
        rejected(
            { action: "run", request: "Get order", environment: "Staging", url: "x" },
            /^api run does not use url\. Usage: api run \{/,
        );
        rejected(
            { action: "fly" },
            /^api: unknown action "fly"\. Usage: api <action> \(list, show, run, run_folder, call, postman_environments, refresh\)$/,
        );
        rejected({}, /^api: unknown action "undefined"\. Usage:/);
        rejected({ action: "list", collection: 5 }, /^api list: collection must be text \(got 5\)/);
        rejected(
            { action: "refresh", request: "Get order" },
            /^api refresh does not use request\. Usage: api refresh \{collection\?\}$/,
        );
        rejected(
            { action: "run", request: "Get order", environment: "Staging", variables: [1] },
            /variables must be an object of name to value/,
        );
    });

    test("is not decided by Jig: the call is blocked, nobody is asked, and nothing is sent", async () => {
        for (const input of [run("Nope"), run("Create order", { variables: {} }), run("Rebuild index")]) {
            const result = await h.call(input);
            assert.match(result.blocked ?? "", /^/);
            assert.equal(result.preview, undefined, "nobody was asked");
            assert.equal(result.error, undefined, "the tool did not run");
        }
        assert.equal(h.api.requests.length, 0);
    });

    test("the tool itself refuses it too, when Jig runs it without a classification", async () => {
        await assert.rejects(
            h.tool.execute(run("Nope"), {
                callId: "call-x",
                cwd: h.jig.root,
                signal: new AbortController().signal,
                jig: h.jig.api,
            }),
            (error: unknown) => error instanceof TypeError && /no request named "Nope"/.test(error.message),
        );
        const preview = h.declaration.preview;
        assert.ok(preview);
        await assert.rejects(preview(run("Nope"), new AbortController().signal), TypeError);
        assert.equal(h.api.requests.length, 0);
    });
});

describe("a tool that is not set up", () => {
    /** What the call shows for being refused before it ran, as Jig words it: it is cut at 200 characters. */
    const refusal = (result: Awaited<ReturnType<Harness["call"]>>): string =>
        (result.result?.text ?? "").replace(/^Blocked by Jig: /, "");

    test("without an api section every call is invalid input that says what to add, within the 200 characters a preview keeps", async () => {
        h.jig.reset();
        const message =
            /^api is not set up: ask the person to add an "api" section with "collections" to jig\.json \(see the api README\)$/;
        rejected({ action: "list" }, message);
        for (const input of [{ action: "list" }, run("Get order"), { action: "refresh" }]) {
            const result = await h.call(input);
            assert.match(result.blocked ?? "", message, JSON.stringify(input));
            assert.equal(result.preview, undefined, "nobody was asked");
            assert.ok(refusal(result).length <= 200, `${refusal(result).length} characters`);
        }
    });

    test("a section with an error reads as absent, as Jig reports it at start-up, and the tool says it is set up wrongly", async () => {
        h.configure({ collections: { orders: { http: "relative/path" } } });
        const result = await h.call({ action: "list" });
        const said = result.blocked ?? "";
        assert.match(said, /^api's settings have a problem: api\.collections\.orders\.http: /);
        assert.ok(said.endsWith("; ask the person to fix the api section of jig.json"), said);
        assert.doesNotMatch(said, /add an "api" section/);
        assert.ok(refusal(result).length <= 200, `${refusal(result).length} characters`);
    });
});

describe("a call that asks", () => {
    test("a write to a test environment asks, with a preview that names the request and the environment", async () => {
        const result = await h.call(run("Create order"));
        assert.equal(result.cls?.effect, "write");
        assert.ok(result.preview, "a write outside the machine asks, so it has a preview");
        assert.match(result.preview.body ?? "", /^Request: Create order \(acme\) in Staging \(staging\)/);
        ok(result);
    });

    test("a read does not ask by default, and can be made to ask by a rule: then it has a preview with a fingerprint too", async () => {
        const quiet = await h.call(run("Get order"));
        assert.equal(quiet.preview, undefined);
        const asked = await h.call(run("Get order"), { ask: true });
        assert.match(asked.preview?.fingerprint ?? "", /^[0-9a-f]{32}$/);
        assert.equal(asked.error, undefined);
    });
});
