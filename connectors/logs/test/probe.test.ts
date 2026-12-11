// The workbench's "Test connection" for the log store, through a real runtime over a made-up backend: the one request it
// sends, what it tells the person, and that it is judged as a read by a person in the environment's Jig environment.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { HttpRequest } from "@clawdbuilder/jig-protocol";
import { HttpError } from "@clawdbuilder/jig-runtime";
import { ELASTIC, harness, LOKI, PASSWORD, reply, settingsWith } from "./support.ts";

const bodyOf = (request: HttpRequest | undefined) => JSON.parse(String(request?.body)) as Record<string, any>;
const count = (value: number, relation = "eq") =>
    reply({ timed_out: false, hits: { total: { value, relation }, hits: [] } });

describe("testing the log store connection", () => {
    test("asks for a count of the last minute with no hits, in the first environment, and tells it", async () => {
        const logs = harness({ backend: () => count(42) });
        const before = Date.now();
        const outcome = await logs.runtime.probe("logs", {});
        assert.equal(outcome.ok, true, outcome.summary);
        assert.equal(outcome.summary, "Reached the log store. 42 lines in the last minute in staging.");
        assert.equal(outcome.environment, "staging");
        assert.equal(logs.requests.length, 1);
        const [request] = logs.requests;
        assert.deepEqual([request?.method, request?.url], ["POST", "https://logs.example.com:9200/app-logs-*/_search"]);
        const body = bodyOf(request);
        assert.equal(body.size, 0);
        assert.equal(body.track_total_hits, true);
        // The last minute, ending now: the bounds are instants a minute apart.
        const { gte, lt } = body.query.bool.filter[0].range["@timestamp"];
        assert.equal(Date.parse(lt) - Date.parse(gte), 60_000);
        assert.ok(Date.parse(lt) >= before - 1000 && Date.parse(lt) <= Date.now() + 1000, lt);
        // The environment's own filter scopes the count, and nothing else is in it: no phrase, no query.
        assert.deepEqual(body.query.bool.filter.slice(1), [
            { term: { env: "staging" } },
            { terms: { service: ["orders-api", "billing-api"] } },
        ]);
        assert.equal(body.query.bool.must, undefined);
    });

    test("says one line in the singular, and zero lines plainly", async () => {
        assert.match(
            (await harness({ backend: () => count(1) }).runtime.probe("logs", {})).summary,
            /Reached the log store\. 1 line in the last minute in staging\./,
        );
        assert.match(
            (await harness({ backend: () => count(0) }).runtime.probe("logs", {})).summary,
            /Reached the log store\. 0 lines in the last minute in staging\./,
        );
    });

    test("tests the environment that is named, and is judged in that environment's Jig environment", async () => {
        const logs = harness({ backend: () => count(7) });
        const outcome = await logs.runtime.probe("logs", { environment: "production" });
        assert.equal(outcome.ok, true, outcome.summary);
        assert.equal(outcome.environment, "production");
        assert.equal(new URL(logs.requests[0]?.url ?? "").pathname, "/prod-logs-*/_search");
        const [line] = logs.records();
        assert.deepEqual(
            [
                line?.tool,
                line?.action,
                line?.effect,
                line?.environment,
                line?.environmentKind,
                line?.origin,
                line?.outcome,
            ],
            ["logs", "probe", "read", "production", "production", "person", "ok"],
        );
        assert.equal(logs.records().length, 1);
    });

    test("uses the Jig environment the log environment names, not its own name", async () => {
        const logs = harness({
            settings: settingsWith(LOKI),
            backend: () => reply({ status: "success", data: { resultType: "streams", result: [] } }),
        });
        const outcome = await logs.runtime.probe("logs", { environment: "prod" });
        assert.equal(outcome.environment, "production");
        assert.equal(outcome.summary, "Reached the log store. 0 lines in the last minute in production.");
        assert.equal(logs.records()[0]?.environment, "production");
    });

    test("says at least when the store only knows a lower bound, as Loki's one line does", async () => {
        const entry = { stream: { app: "orders-api" }, values: [["1773133200000000000", "order accepted"]] };
        const logs = harness({
            settings: settingsWith(LOKI),
            backend: () => reply({ status: "success", data: { resultType: "streams", result: [entry] } }),
        });
        const outcome = await logs.runtime.probe("logs", { environment: "staging" });
        assert.equal(outcome.summary, "Reached the log store. at least 1 line in the last minute in staging.");
        assert.equal(logs.requests.length, 1);
        assert.equal(new URL(logs.requests[0]?.url ?? "").searchParams.get("limit"), "1");
    });

    test("says what to choose when the environment is not configured, and sends nothing", async () => {
        const logs = harness({ backend: () => assert.fail("nothing is sent") });
        const outcome = await logs.runtime.probe("logs", { environment: "qa" });
        assert.equal(outcome.ok, false);
        assert.equal(outcome.summary, 'There is no log environment called "qa"; configured: staging, production.');
        assert.deepEqual(logs.requests, []);
    });

    test("says it is not set up when there is no logs section", async () => {
        const logs = harness({ settings: settingsWith(undefined), backend: () => assert.fail("nothing is sent") });
        const outcome = await logs.runtime.probe("logs", {});
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /not set up|have a problem/);
    });

    test("tells a refused sign-in, a missing index and a store that is down in the connector's own words", async () => {
        const answers: Array<[number, RegExp, RegExp?]> = [
            [401, /did not accept the sign-in \(HTTP 401\)/],
            [403, /denied this sign-in access to the index \(HTTP 403\)/],
            [404, /did not give a usable answer \(index not found\)/, /The index was not found/],
            [503, /did not give a usable answer \(upstream unavailable\)/, /unavailable or busy/],
            [429, /did not give a usable answer \(rate limited\)/],
        ];
        for (const [status, summary, detail] of answers) {
            const logs = harness({ backend: () => reply({ error: { type: "other" } }, status) });
            const outcome = await logs.runtime.probe("logs", {});
            assert.equal(outcome.ok, false, String(status));
            assert.match(outcome.summary, summary);
            if (detail !== undefined) assert.match(outcome.detail ?? "", detail);
            assert.equal(logs.requests.length, 1, "a failed test is not tried again");
            assert.equal(logs.records()[0]?.outcome, "error");
        }
    });

    test("tells a store that does not answer, and one that cannot be reached", async () => {
        const slow = harness({
            backend: () => {
                throw new HttpError("timeout", "too slow", false);
            },
        });
        assert.match(
            (await slow.runtime.probe("logs", {})).summary,
            /did not give a usable answer \(upstream unavailable|timeout\)/,
        );

        const away = harness({
            backend: () => {
                throw new HttpError("network_error", "getaddrinfo ENOTFOUND logs.example.com", false);
            },
        });
        const outcome = await away.runtime.probe("logs", {});
        assert.equal(outcome.summary, "cannot reach the backend: check backend.url, the network and the certificate");
        assert.ok(!outcome.summary.includes("ENOTFOUND"));
    });

    test("says when the answer is not a search result", async () => {
        const logs = harness({ backend: () => reply("<html>sign in</html>") });
        const outcome = await logs.runtime.probe("logs", {});
        assert.equal(outcome.ok, false);
        assert.match(outcome.summary, /did not give a usable answer \(invalid response\)/);
    });

    test("is a read a rule can refuse, and then nothing is sent", async () => {
        const rule = { tool: "logs", action: "probe", environment: "production", decision: "deny" };
        const logs = harness({
            settings: { ...settingsWith(ELASTIC), rules: [rule] },
            backend: () => count(1),
        });
        const refused = await logs.runtime.probe("logs", { environment: "production" });
        assert.equal(refused.ok, false);
        assert.match(refused.summary, /^Jig's rules do not allow this test: /);
        assert.equal(logs.requests.length, 0);
        assert.equal((await logs.runtime.probe("logs", { environment: "staging" })).ok, true);
    });

    test("never shows the credential", async () => {
        const logs = harness({ backend: () => reply(`bad ${PASSWORD}`, 500) });
        logs.runtime.redactor.register(PASSWORD);
        const outcome = await logs.runtime.probe("logs", {});
        assert.ok(!JSON.stringify([outcome, logs.records()]).includes(PASSWORD));
    });
});
