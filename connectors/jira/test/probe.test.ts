// The workbench's "Test connection" for Jira, through a real runtime over the made-up Jira: what it asks, what it tells the
// person, and that it only reads, as a person, in the environment the section names.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { HttpError } from "@clawdbuilder/jig-runtime";
import { CLOUD, DATA_CENTER, fakeJira, harness, reply, served, settingsWith, SITE, TOKEN } from "./support.ts";

const paths = (made: ReturnType<typeof harness>) => made.requests.map((request) => new URL(request.url).pathname);

interface RelayAsk {
    id: string;
    method: string;
    url: string;
    body?: string;
}

/** A made-up relay on loopback: answers each request with what `handle` returns. */
async function localRelay(port: number, handle: (ask: RelayAsk) => Record<string, unknown>) {
    const asks: RelayAsk[] = [];
    const authorizations: Array<string | undefined> = [];
    const server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => {
            const ask = JSON.parse(body) as RelayAsk;
            asks.push(ask);
            authorizations.push(request.headers.authorization);
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify({ protocol: 1, id: ask.id, ...handle(ask) }));
        });
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${address.port}`,
        port: address.port,
        asks,
        authorizations,
        close: (): Promise<void> =>
            new Promise((resolve) => {
                if (!server.listening) {
                    resolve();
                    return;
                }
                server.close(() => resolve());
                server.closeAllConnections();
            }),
    };
}

const relaySettings = (url: string, token?: string) => ({
    ...settingsWith({ site: SITE, auth: { transport: "browser" } }),
    transports: {
        browser: { kind: "relay", url, ...(token === undefined ? {} : { token }) },
    },
});

describe("testing the Jira connection", () => {
    test("asks who is signed in, and says so, with one read and no question", async () => {
        const made = harness();
        const outcome = await made.runtime.probe("jira", {});
        assert.equal(outcome.ok, true, outcome.summary);
        assert.equal(outcome.summary, "Signed in as Dana Developer");
        assert.equal(outcome.environment, "external");
        assert.deepEqual(paths(made), ["/rest/api/2/myself"]);
        assert.deepEqual(
            made.requests.map((request) => request.method),
            ["GET"],
        );
        assert.deepEqual(made.jira.writes, []);
        assert.equal(made.asked.length, 0);
        const [line] = made.records();
        assert.deepEqual(
            [line?.tool, line?.action, line?.effect, line?.environment, line?.origin, line?.decision, line?.outcome],
            ["jira", "probe", "read", "external", "person", "allow", "ok"],
        );
        assert.equal(made.records().length, 1);
    });

    test("signs in the way the section says: Cloud's email and token work too", async () => {
        const made = harness({ settings: settingsWith(CLOUD) });
        const outcome = await made.runtime.probe("jira", {});
        assert.equal(outcome.ok, true, outcome.summary);
        assert.ok(made.requests[0]?.url.startsWith("https://example.atlassian.net/rest/api/2/myself"));
        assert.ok(!JSON.stringify(outcome).includes(TOKEN));
    });

    test("says the sign-in was not accepted on 401 and on 403", async () => {
        for (const status of [401, 403]) {
            const made = harness({ network: () => reply(status, { errorMessages: ["no"] }) });
            const outcome = await made.runtime.probe("jira", {});
            assert.equal(outcome.ok, false);
            assert.equal(outcome.summary, `Jira answered but did not accept the sign-in (${status}).`);
            assert.match(outcome.detail ?? "", new RegExp(`Jira said ${status} to GET /myself`));
            assert.deepEqual(paths(made), ["/rest/api/2/myself"], "a refused sign-in is not tried again");
            assert.deepEqual([made.records()[0]?.outcome, made.records()[0]?.errorKind], ["error", "tool"]);
        }
    });

    test("falls back to the version when the site has no /myself", async () => {
        const made = harness();
        made.jira.fail.set("GET /myself", { status: 404, body: { errorMessages: ["no"] } });
        made.jira.fail.set("GET /serverInfo", { status: 200, body: { version: "9.12.1" } });
        const outcome = await made.runtime.probe("jira", {});
        assert.deepEqual(
            [outcome.ok, outcome.summary],
            [true, "Reached Jira 9.12.1. This site does not say who is signed in."],
        );
        assert.deepEqual(paths(made), ["/rest/api/2/myself", "/rest/api/2/serverInfo"]);
    });

    test("says what the fallback finds when it fails too, or when the sign-in is refused there", async () => {
        const both = harness();
        both.jira.fail.set("GET /myself", { status: 404 });
        const lost = await both.runtime.probe("jira", {});
        assert.equal(lost.ok, false);
        assert.match(lost.summary, /^Jira said 404 to GET \/serverInfo/);

        const refused = harness();
        refused.jira.fail.set("GET /myself", { status: 404 });
        refused.jira.fail.set("GET /serverInfo", { status: 401 });
        const outcome = await refused.runtime.probe("jira", {});
        assert.equal(outcome.summary, "Jira answered but did not accept the sign-in (401).");

        const bare = harness();
        bare.jira.fail.set("GET /myself", { status: 404 });
        bare.jira.fail.set("GET /serverInfo", { status: 200, body: {} });
        assert.equal(
            (await bare.runtime.probe("jira", {})).summary,
            "Reached Jira. This site does not say who is signed in.",
        );
    });

    test("tells a server error, a lost reply and a refused request in the connector's own words", async () => {
        const server = harness({ network: () => reply(500, { errorMessages: ["boom"] }) });
        const failed = await server.runtime.probe("jira", {});
        assert.deepEqual([failed.ok, failed.detail], [false, undefined]);
        assert.match(failed.summary, /^Jira said 500 to GET \/myself: boom/);

        assert.match(failed.summary, /Jira was unavailable or failed; wait before trying again/);

        const down = harness({
            network: () => {
                throw new HttpError("timeout", "too slow", false);
            },
        });
        const timedOut = await down.runtime.probe("jira", {});
        assert.match(timedOut.summary, /^no answer from Jira \(/);
        assert.match(timedOut.summary, /[Cc]heck the network or VPN and jira\.site, then retry the read/);
        assert.doesNotMatch(timedOut.summary, /jira\.auth|jig\.json|token/);

        const proxy = harness({
            settings: settingsWith({ site: SITE, auth: { transport: "browser" } }),
            network: () => {
                throw new HttpError("transport_refused", "sign in again", true, undefined, "SESSION_EXPIRED", "req-1");
            },
        });
        assert.match(
            (await proxy.runtime.probe("jira", {})).summary,
            /Jira refused the read: sign in again \(SESSION_EXPIRED\)/,
        );
    });

    test("never shows a credential, even one that Jira's own error quotes", async () => {
        const made = harness({ network: () => reply(500, { errorMessages: [`rejected ${TOKEN}`] }) });
        // A real request reads the token through the runtime, which then knows it. This network is made up, so say it.
        made.runtime.redactor.register(TOKEN);
        const outcome = await made.runtime.probe("jira", {});
        assert.equal(outcome.ok, false);
        assert.ok(!JSON.stringify([outcome, made.records()]).includes(TOKEN));
    });

    test("is judged in the environment the section names, and a rule can refuse it", async () => {
        const rule = { tool: "jira", action: "probe", environment: "staging", decision: "deny" };
        const settings = { ...settingsWith({ ...DATA_CENTER, environment: "staging" }), rules: [rule] };
        const made = harness({ settings });
        const outcome = await made.runtime.probe("jira", {});
        assert.equal(outcome.ok, false);
        assert.equal(outcome.environment, "staging");
        assert.match(outcome.summary, /^Jig's rules do not allow this test: /);
        assert.deepEqual(made.requests, [], "nothing is sent");
        assert.equal(made.records()[0]?.outcome, "blocked");
    });

    test("says the connector is not set up, and sends nothing, when there is no jira section", async () => {
        const made = harness({ settings: settingsWith(undefined) });
        const outcome = await made.runtime.probe("jira", {});
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /jira is not set up/);
        assert.match(outcome.summary, /jig\.json/);
        assert.deepEqual(made.requests, []);

        const broken = harness({
            settings: settingsWith({ site: "http://jira.example.com", auth: { token: "env:JIRA_TOKEN" } }),
        });
        const wrong = await broken.runtime.probe("jira", {});
        assert.match(wrong.summary, /settings have a problem/);
        assert.match(wrong.summary, /fix the jira section of jig\.json/);
    });

    test("a missing relay token is configuration: names the key and next step, never the address or token", async () => {
        const url = "http://127.0.0.1:9";
        const made = harness({ settings: relaySettings(url), live: true });
        const outcome = await made.runtime.probe("jira", {});
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /transports\.browser\.token is not set/);
        assert.match(outcome.summary, /jig\.json/);
        assert.ok(!outcome.summary.includes(url));
        assert.ok(!outcome.summary.includes("127.0.0.1"));
        assert.ok(!JSON.stringify([outcome, made.records()]).includes(TOKEN));
    });

    test("no relay response is transport: says the relay is not running, not the address", async () => {
        const url = "http://127.0.0.1:9";
        const made = harness({ settings: relaySettings(url, "env:JIRA_TOKEN"), live: true });
        const outcome = await made.runtime.probe("jira", {});
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /the relay for transport "browser" is not running or not answering/);
        assert.match(outcome.summary, /start the relay or check transports\.browser\.url/);
        assert.ok(!outcome.summary.includes(url));
        assert.ok(!outcome.summary.includes("127.0.0.1"));
        assert.ok(!JSON.stringify([outcome, made.records()]).includes(TOKEN));
    });

    test("keeps Jira on its configured relay, recovers when it starts, and still asks before a write", async () => {
        const jira = fakeJira();
        const answer = (ask: RelayAsk) => {
            const got = served(jira, ask.method, ask.url, ask.body);
            return {
                outcome: "response",
                status: got.status,
                headers: got.headers,
                body: got.body,
                truncated: false,
            };
        };
        const stopped = await localRelay(0, answer);
        const url = stopped.url;
        const port = stopped.port;
        await stopped.close();
        const made = harness({ settings: relaySettings(url, "env:JIRA_TOKEN"), live: true, jira });
        const before = await made.runtime.probe("jira", {});
        assert.equal(before.ok, false);
        assert.match(before.summary, /not running/);
        const relay = await localRelay(port, answer);
        try {
            const recovered = await made.runtime.probe("jira", {});
            assert.equal(recovered.ok, true, recovered.summary);
            assert.equal(recovered.summary, "Signed in as Dana Developer");
            assert.ok(made.requests.every((request) => request.transport === "browser"));
            const read = await made.call({ action: "get", key: "PROJ-1" });
            assert.equal(read.isError, false, read.text);
            assert.match(read.text, /Totals are rounded twice/);
            assert.ok(relay.authorizations.every((header) => header === `Bearer ${TOKEN}`));
            assert.ok(!JSON.stringify([before, recovered, read, made.records()]).includes(TOKEN));

            made.answer = () => "expired";
            const comment = await made.call({ action: "comment", key: "PROJ-1", text: "h3. Update" });
            assert.equal(comment.errorKind, "expired");
            assert.deepEqual(jira.writes, []);
        } finally {
            await relay.close();
        }
    });

    test("a write whose relay outcome is unknown is never sent again", async () => {
        const jira = fakeJira();
        let posts = 0;
        const relay = await localRelay(0, (ask) => {
            const got = served(jira, ask.method, ask.url, ask.body);
            if (ask.method !== "GET") {
                posts += 1;
                return { outcome: "unknown", code: "TIMEOUT", message: "the site did not answer in time" };
            }
            return {
                outcome: "response",
                status: got.status,
                headers: got.headers,
                body: got.body,
                truncated: false,
            };
        });
        const made = harness({ settings: relaySettings(relay.url, "env:JIRA_TOKEN"), live: true, jira });
        try {
            const result = await made.call({ action: "comment", key: "PROJ-1", text: "h3. Result" });
            assert.equal(result.isError, false, result.text);
            assert.match(result.text, /The write was not sent again\. A read afterwards shows that it happened/);
            assert.equal(posts, 1);
            assert.deepEqual(jira.writes, ["POST /issue/PROJ-1/comment"]);
            assert.equal(made.asked.length, 1);
            assert.partialDeepStrictEqual(made.records().at(-1)?.facts, {
                issue: "PROJ-1",
                transportCode: "TIMEOUT",
            });
            assert.ok(!JSON.stringify([result, made.records()]).includes(TOKEN));
        } finally {
            await relay.close();
        }
    });

    test("a backend timeout through a relay is distinct from a missing relay token", async () => {
        const relay = await localRelay(0, () => ({
            outcome: "unknown",
            code: "TIMEOUT",
            message: "the site did not answer in time",
        }));
        const made = harness({ settings: relaySettings(relay.url, "env:JIRA_TOKEN"), live: true });
        try {
            const outcome = await made.runtime.probe("jira", {});
            assert.equal(outcome.ok, false);
            assert.match(outcome.summary, /^no answer from Jira \(/);
            assert.match(outcome.summary, /TIMEOUT/);
            assert.match(outcome.summary, /[Cc]heck the network or VPN and jira\.site, then retry the read/);
            assert.doesNotMatch(outcome.summary, /token is not set|not running/);
            assert.ok(!JSON.stringify([outcome, made.records()]).includes(TOKEN));
        } finally {
            await relay.close();
        }
    });
});
