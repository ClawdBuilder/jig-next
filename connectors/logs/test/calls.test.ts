// Calls of `logs` from end to end through a real runtime: judged, run against a made-up backend, cleaned and recorded.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { HttpRequest, Transport, TransportRequest } from "@clawdbuilder/jig-protocol";
import { HttpError, TransportRefusal } from "@clawdbuilder/jig-runtime";
import { BACKEND, ELASTIC, harness, hits, LOKI, PASSWORD, reply, settingsWith, WINDOW } from "./support.ts";

const ask = { phrase: "order", environment: "staging", ...WINDOW };
const bodyOf = (request: HttpRequest | undefined) => JSON.parse(String(request?.body)) as Record<string, any>;

const PERSONAL = ["jane.doe@example.com", "+14155550123", "203.0.113.9"] as const;
const personalLine = `user ${PERSONAL[0]} phone ${PERSONAL[1]} logged in from ${PERSONAL[2]} order ord-0777`;

describe("sources", () => {
    test("lists the configured sources without a request, an address or a sign-in", async () => {
        const logs = harness({ backend: () => assert.fail("nothing is sent") });
        const result = await logs.call({ action: "sources" });
        assert.equal(result.isError, false, result.text);
        assert.equal(result.decision, "allow");
        assert.equal(
            result.text,
            [
                "2 log sources: Elasticsearch or OpenSearch (query is Lucene). One search covers at most 7d.",
                "- staging: Jig environment staging (test), index app-logs-*",
                "- production: Jig environment production (production, results are masked), index prod-logs-*",
            ].join("\n"),
        );
        assert.doesNotMatch(JSON.stringify(result), /example\.com|LOG_PASSWORD|reader/);
        assert.equal(logs.requests.length, 0);
        assert.partialDeepStrictEqual(logs.records().at(-1), { tool: "logs", action: "sources", environment: "local" });
    });

    test("names Loki's streams", async () => {
        const logs = harness({ settings: settingsWith(LOKI), backend: () => assert.fail("nothing is sent") });
        const result = await logs.call({ action: "sources" });
        assert.match(result.text, /^2 log sources: Loki \(query is a LogQL pipeline/);
        assert.match(
            result.text,
            /- prod: .*\(production, results are masked\), streams \{app="orders-api", env="prod"\}/,
        );
    });

    test("takes no other parameter", async () => {
        const result = await harness().call({ action: "sources", environment: "staging" });
        assert.equal(result.isError, true);
        assert.match(result.text, /logs sources does not use environment\. Usage: logs \{action: "sources"\}/);
    });
});

describe("Elasticsearch and OpenSearch", () => {
    test("sends one bounded request and answers with a header, the hits and facts", async () => {
        const logs = harness({ backend: () => hits(["order accepted ord-1", "order accepted ord-2"]) });
        const said: string[] = [];
        const result = await logs.call(ask, (text) => said.push(text));
        assert.equal(result.isError, false, result.text);
        assert.equal(
            result.text,
            [
                "staging 2026-03-10T09:00:00Z..2026-03-10T10:00:00Z: complete, 2 hits, 2 fetched (oldest first), " +
                    "2 shown, 1 bucket",
                "2026-03-10T09:00:00Z order accepted ord-1",
                "2026-03-10T09:00:01Z order accepted ord-2",
            ].join("\n"),
        );
        assert.deepEqual(result.facts, { status: "complete", hits: 2, atLeast: false, fetched: 2, requests: 1 });
        assert.partialDeepStrictEqual(result.data, { status: "complete", fetched: 2, shown: 2, buckets: 1 });
        assert.deepEqual(said, ["searching staging logs, request 1"]);

        assert.equal(logs.requests.length, 1);
        const [request] = logs.requests;
        assert.equal(request?.system, "logs");
        assert.equal(request?.method, "POST");
        assert.equal(request?.url, "https://logs.example.com:9200/app-logs-*/_search");
        // The credential is named, never held: Jig reads it when it sends.
        assert.deepEqual(request?.auth, { basic: { user: "reader", password: "env:LOG_PASSWORD" } });
        assert.deepEqual(request?.headers, { accept: "application/json", "content-type": "application/json" });
        assert.equal(request?.timeoutMs, 30_000);
        const body = bodyOf(request);
        assert.equal(body.size, 50);
        assert.deepEqual(body.query.bool.filter, [
            {
                range: {
                    "@timestamp": { gte: WINDOW.from, lt: WINDOW.to, format: "strict_date_optional_time" },
                },
            },
            { term: { env: "staging" } },
            { terms: { service: ["orders-api", "billing-api"] } },
        ]);
        assert.deepEqual(body.query.bool.must, [{ match_phrase: { message: "order" } }]);
        assert.deepEqual(body.sort, [{ "@timestamp": { order: "asc", unmapped_type: "date" } }]);
        assert.partialDeepStrictEqual(logs.records().at(-1), { action: "search", environment: "staging" });
    });

    test("a relative window ends now, and a query is one query_string", async () => {
        const logs = harness({ backend: () => hits(["order ord-1"]) });
        const before = Date.now();
        await logs.call({ query: "order AND ord-1", environment: "staging", window: "30m", order: "desc", size: 5 });
        const body = bodyOf(logs.requests[0]);
        const range = body.query.bool.filter[0].range["@timestamp"];
        assert.equal(Date.parse(range.lt) - Date.parse(range.gte), 30 * 60_000);
        assert.ok(Date.parse(range.lt) >= before - 1000 && Date.parse(range.lt) <= Date.now() + 1000);
        assert.equal(body.size, 5);
        assert.deepEqual(body.sort[0]["@timestamp"].order, "desc");
        assert.deepEqual(body.query.bool.must[0].query_string.query, "order AND ord-1");
    });

    test("filters and pages the hits, and cuts a long body without hiding it", async () => {
        const long = `order batch ${JSON.stringify({ items: Array.from({ length: 40 }, (_, n) => ({ sku: `s-${n}` })) })}`;
        const messages = [long, "order ok", "order failed timeout", "order failed other"];
        const logs = harness({ backend: () => hits(messages, 900) });
        const cut = await logs.call({ ...ask, chars: 100 });
        assert.match(cut.text, /complete, 900 hits, 4 fetched/);
        assert.match(cut.text, /order batch \{…\}/);
        assert.match(cut.text, /\{…\} is a JSON body cut for length, not hidden/);
        const filtered = await logs.call({ ...ask, match: ["FAILED"], exclude: ["timeout"] });
        assert.match(filtered.text, /1 of 4 fetched hits contain all 1 match term and none of 1 exclude term/);
        assert.match(filtered.text, /order failed other$/);
        assert.doesNotMatch(filtered.text, /order ok/);
        assert.partialDeepStrictEqual(filtered.data, { fetched: 4, shown: 1, matched: 1 });
    });

    test("says whether the window holds anything when nothing matches", async () => {
        const logs = harness({ backend: (request) => hits([], bodyOf(request).query.bool.must ? 0 : 12) });
        const result = await logs.call(ask);
        assert.match(result.text, /complete, 0 hits, 1 bucket/);
        assert.match(result.text, /Availability: the window holds 12 documents/);
        assert.equal(logs.requests.length, 2);
    });

    test("goes through a Dashboards or Kibana console proxy with its headers", async () => {
        const backend = { ...BACKEND, url: "https://dashboards.example.com/", consoleProxy: "/api/console/proxy" };
        const logs = harness({
            settings: settingsWith({ ...ELASTIC, backend }),
            backend: () => hits(["order ord-1"]),
        });
        const result = await logs.call(ask);
        assert.equal(result.isError, false, result.text);
        const [request] = logs.requests;
        assert.equal(
            request?.url,
            "https://dashboards.example.com/api/console/proxy?path=%2Fapp-logs-*%2F_search&method=POST",
        );
        assert.equal(request?.method, "POST");
        assert.equal(request?.headers?.["osd-xsrf"], "true");
        assert.equal(request?.headers?.["kbn-xsrf"], "true");
        assert.deepEqual(bodyOf(request).query.bool.must, [{ match_phrase: { message: "order" } }]);
        assert.match((await logs.call({ action: "sources" })).text, /through a Dashboards console proxy/);
    });
});

describe("Loki", () => {
    const stream = (lines: string[]) =>
        reply({
            status: "success",
            data: {
                resultType: "streams",
                result: [
                    {
                        stream: { app: "orders-api" },
                        values: lines.map((line, n) => [`${BigInt(Date.parse(WINDOW.from) + n) * 1_000_000n}`, line]),
                    },
                ],
            },
        });

    test("asks query_range with LogQL over the configured streams, and formats the lines", async () => {
        const logs = harness({ settings: settingsWith(LOKI), backend: () => stream(["order a.b one", "order two"]) });
        const result = await logs.call({ phrase: "a.b", environment: "staging", exclude: ["noise"], ...WINDOW });
        assert.equal(result.isError, false, result.text);
        assert.match(result.text, /: complete, 2 hits, 2 fetched \(oldest first\), 2 shown, 1 bucket/);
        assert.match(result.text, /\n2026-03-10T09:00:00\.000Z order a\.b one\n2026-03-10T09:00:00\.001Z order two$/);
        const [request] = logs.requests;
        assert.equal(request?.method, "GET");
        assert.equal(request?.body, undefined);
        assert.equal(request?.headers?.["X-Scope-OrgID"], "orders");
        assert.deepEqual(request?.auth, { bearer: "env:LOG_PASSWORD" });
        const url = new URL(String(request?.url));
        assert.equal(url.pathname, "/loki/api/v1/query_range");
        assert.equal(
            url.searchParams.get("query"),
            '{app="orders-api", env="staging"} |~ "(?i)a\\\\.b" !~ "(?i)noise"',
        );
        assert.equal(url.searchParams.get("limit"), "50");
        assert.equal(url.searchParams.get("direction"), "forward");
    });

    test("appends a checked pipeline, and masks a source whose Jig environment is production", async () => {
        const logs = harness({ settings: settingsWith(LOKI), backend: () => stream([personalLine]) });
        const result = await logs.call({ query: '|= "order" | json', environment: "prod", ...WINDOW });
        assert.equal(result.isError, false, result.text);
        const url = new URL(String(logs.requests[0]?.url));
        assert.equal(url.searchParams.get("query"), '{app="orders-api", env="prod"} |= "order" | json');
        for (const value of PERSONAL) assert.ok(!JSON.stringify(result).includes(value), value);
        assert.match(result.text, /email#[0-9a-f]+/);
    });
});

describe("masking", () => {
    test("a production result has its personal data masked by Jig, the same value as the same token", async () => {
        const logs = harness({ backend: () => hits([personalLine, `retry for ${PERSONAL[0]}`]) });
        const result = await logs.call({ ...ask, environment: "production" });
        assert.equal(result.isError, false, result.text);
        for (const value of PERSONAL) assert.ok(!JSON.stringify(result).includes(value), `${value}: ${result.text}`);
        assert.match(result.text, /phone#[0-9a-f]+/);
        assert.match(result.text, /ip#[0-9a-f]+/);
        assert.match(result.text, /ord-0777/, "identifiers are kept");
        const tokens = result.text.match(/email#[0-9a-f]+/g) ?? [];
        assert.equal(tokens.length, 2);
        assert.equal(new Set(tokens).size, 1);
    });

    test("an environment nobody defined counts as production", async () => {
        const logs = harness({
            settings: settingsWith({ backend: BACKEND, environments: { live: { index: "l-*" } } }),
            backend: () => hits([personalLine]),
        });
        const result = await logs.call({ ...ask, environment: "live" });
        assert.ok(!result.text.includes(PERSONAL[0]), result.text);
    });

    test("a test environment's result is as the backend gave it", async () => {
        const result = await harness({ backend: () => hits([personalLine]) }).call(ask);
        for (const value of PERSONAL) assert.ok(result.text.includes(value), value);
    });
});

describe("errors", () => {
    const echoed = ["upstream", "says", "no"].join(" ");
    const answering = (status: number, body: unknown = { error: echoed }) =>
        harness({ backend: () => reply(body, status) });

    test("a refused sign-in and a denied index stop the search and say what to do", async () => {
        for (const [status, message] of [
            [401, /did not accept the sign-in \(HTTP 401\): sign in again, or check backend\.auth/],
            [403, /denied this sign-in access to the index \(HTTP 403\).*ask for access/],
            [302, /redirect \(HTTP 302\): set backend\.url/],
        ] as const) {
            const logs = answering(status);
            const result = await logs.call(ask);
            assert.equal(result.isError, true);
            assert.match(result.text, message);
            assert.ok(!result.text.includes(echoed));
            assert.equal(logs.requests.length, 1);
        }
    });

    test("a missing index, a busy or failing backend and a rejected query name the gap and the next step", async () => {
        for (const [status, reason, next] of [
            [404, "index_not_found", /Next: The index was not found/],
            [429, "rate_limited", /Next: The backend was unavailable or busy/],
            [503, "upstream_unavailable", /Next: The backend was unavailable or busy/],
            [400, "query_rejected", /Next: The backend rejected the query/],
        ] as const) {
            const result = await answering(status).call(ask);
            assert.equal(result.isError, true, String(status));
            assert.match(result.text, /: failed, no window could be searched/, String(status));
            assert.match(result.text, new RegExp(`Gaps: .* ${reason}`));
            assert.match(result.text, next);
            assert.ok(!result.text.includes(echoed));
            assert.equal(result.facts?.status, "failed");
        }
    });

    test("a backend that gets no reply is tried once more for a minute, then reported as not answering", async () => {
        const logs = harness({
            backend: () => {
                throw new HttpError("timeout", "the request timed out", false);
            },
        });
        const result = await logs.call(ask);
        assert.equal(logs.requests.length, 2, "the search and the check, not a search for every halving");
        const range = bodyOf(logs.requests[1]).query.bool.filter[0].range["@timestamp"];
        assert.deepEqual([range.gte, range.lt], ["2026-03-10T09:59:00Z", WINDOW.to]);
        assert.equal(result.isError, true);
        assert.match(result.text, /: failed, no window could be searched\n/);
        assert.match(result.text, /Gaps: 2026-03-10T09:00:00Z\.\.2026-03-10T10:00:00Z not_answering\n/);
        assert.match(result.text, /Next: The logs backend did not answer at all \(a one-minute count timed out too\)/);
        assert.match(
            result.text,
            /will not help: check that the logs service is reachable \(network or VPN\) and signed in/,
        );
        assert.match(result.text, /report logs as unreachable instead of searching again\.$/);
        assert.doesNotMatch(result.text, /Narrow the window|time_budget|\btimeout\b/);
        assert.deepEqual(result.facts, { status: "failed", hits: 0, atLeast: true, fetched: 0, requests: 2 });
        assert.partialDeepStrictEqual(result.data, { status: "failed", buckets: 1 });
        assert.partialDeepStrictEqual(logs.records().at(-1), { outcome: "error", errorKind: "tool", action: "search" });
    });

    test("a relay's code is kept in the record of a search that stopped for no answer", async () => {
        const logs = harness({
            backend: () => {
                throw new HttpError(
                    "transport_refused",
                    "the relay lost the read",
                    false,
                    undefined,
                    "TIMEOUT",
                    "req-9",
                );
            },
        });
        const result = await logs.call(ask);
        assert.equal(logs.requests.length, 2);
        assert.equal(result.isError, true);
        assert.match(result.text, /not_answering/);
        assert.deepEqual(result.facts, {
            transportCode: "TIMEOUT",
            requestId: "req-9",
            status: "failed",
            hits: 0,
            atLeast: true,
            fetched: 0,
            requests: 2,
        });
        assert.partialDeepStrictEqual(logs.records().at(-1)?.facts, { transportCode: "TIMEOUT", requestId: "req-9" });
    });

    test("a source nobody configured is refused before anything is sent", async () => {
        const logs = harness({ backend: () => assert.fail("nothing is sent") });
        const result = await logs.call({ phrase: "x", environment: "uat" });
        assert.equal(result.outcome, "blocked");
        assert.match(result.text, /logs: unknown environment "uat"; use one of staging, production/);
    });

    test("a wrong call is refused with its usage", async () => {
        const logs = harness({ backend: () => assert.fail("nothing is sent") });
        for (const [input, message] of [
            [{ environment: "staging" }, /logs needs phrase or query\. Usage:/],
            [{ ...ask, query: "x" }, /takes phrase or query, not both/],
            [{ ...ask, limit: 5 }, /logs does not use limit\. Usage:/],
            [{ ...ask, window: "1h" }, /either window or from and to/],
        ] as const) {
            const result = await logs.call(input);
            assert.equal(result.isError, true);
            assert.match(result.text, message);
        }
    });

    test("without a section, or with a broken one, both actions say the tool is not set up", async () => {
        for (const input of [{ action: "sources" }, ask]) {
            const missing = await harness({ settings: settingsWith(undefined) }).call(input);
            assert.equal(missing.isError, true);
            assert.match(missing.text, /logs is not set up: ask the person to add a "logs" section/);
            const broken = await harness({ settings: settingsWith({ ...ELASTIC, maxWindow: "2y" }) }).call(input);
            assert.match(broken.text, /logs's settings have a problem: logs\.maxWindow must be/);
        }
    });
});

describe("the runtime's own sending", () => {
    test("attaches the credential itself, and no result or record holds it", async (t) => {
        const sent: Headers[] = [];
        const pair = Buffer.from(`reader:${PASSWORD}`).toString("base64");
        t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
            sent.push(new Headers(init.headers));
            // A server that echoes what it was sent.
            return new Response(hits([`order seen Basic ${pair} and ${PASSWORD}`]).body);
        });
        const logs = harness();
        const result = await logs.call(ask);
        assert.equal(result.isError, false, result.text);
        assert.equal(sent[0]?.get("authorization"), `Basic ${pair}`);
        assert.match(result.text, /order seen/);
        for (const secret of [PASSWORD, pair]) {
            assert.ok(!JSON.stringify([result, logs.records()]).includes(secret));
        }
    });

    test("sends through a registered transport, and keeps a refusal's code in the record", async () => {
        const settings = settingsWith({ ...ELASTIC, backend: { url: BACKEND.url, transport: "company-relay" } });
        const logs = harness({ settings });
        const sent: TransportRequest[] = [];
        let refuse = false;
        const transport: Transport = {
            async request(request) {
                sent.push(request);
                if (refuse) throw new TransportRefusal("SESSION_EXPIRED", "sign in to the relay again", true, "req-41");
                return { status: 200, headers: {}, body: hits(["order ord-1"]).body };
            },
        };
        logs.runtime.api.transports.register("company-relay", transport);
        const result = await logs.call(ask);
        assert.match(result.text, /order ord-1/);
        assert.equal(sent[0]?.url, "https://logs.example.com:9200/app-logs-*/_search");
        assert.ok(!Object.keys(sent[0]?.headers ?? {}).some((name) => name.toLowerCase() === "authorization"));
        refuse = true;
        const refused = await logs.call(ask);
        assert.equal(refused.isError, true);
        assert.match(refused.text, /refused the read: sign in to the relay again \(SESSION_EXPIRED\)/);
        assert.deepEqual(refused.facts, { transportCode: "SESSION_EXPIRED", requestId: "req-41" });
    });
});
