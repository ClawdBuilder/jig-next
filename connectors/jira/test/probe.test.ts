// The workbench's "Test connection" for Jira, through a real runtime over the made-up Jira: what it asks, what it tells the
// person, and that it only reads, as a person, in the environment the section names.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { HttpError } from "@clawdbuilder/jig-runtime";
import { CLOUD, DATA_CENTER, harness, reply, settingsWith, SITE, TOKEN } from "./support.ts";

const paths = (made: ReturnType<typeof harness>) => made.requests.map((request) => new URL(request.url).pathname);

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

        const down = harness({
            network: () => {
                throw new HttpError("timeout", "too slow", false);
            },
        });
        assert.match((await down.runtime.probe("jira", {})).summary, /^no answer from Jira \(/);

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
        assert.deepEqual(made.requests, []);

        const broken = harness({
            settings: settingsWith({ site: "http://jira.example.com", auth: { token: "env:JIRA_TOKEN" } }),
        });
        assert.match((await broken.runtime.probe("jira", {})).summary, /settings have a problem/);
    });
});
