// How the ticket's status is read: from the `jira` section as data, through `jig.http.request`, naming where the credential
// comes from and never holding it. A made-up `JigApi`: only the two things the reader touches.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { HttpRequest, HttpResponse, JigApi } from "@clawdbuilder/jig-protocol";
import { HttpError } from "@clawdbuilder/jig-runtime";
import { mergeTicketStatus, readTicketStatus, worthSaving } from "../src/ticket-status.ts";

const reply = (status: number, body: unknown, truncated = false): HttpResponse => ({
    status,
    headers: {},
    cookies: [],
    body: typeof body === "string" ? body : JSON.stringify(body),
    bytes: 0,
    truncated,
    binary: false,
});
const DONE = { fields: { status: { name: "Closed", statusCategory: { key: "done" } } } };

function fake(section: unknown, answer: HttpResponse | Error = reply(200, DONE), problems: string[] = []) {
    const asked: Array<{ request: HttpRequest; signal: AbortSignal | undefined }> = [];
    const jig = {
        config: { section: (name: string) => (name === "jira" ? section : undefined), problems: () => problems },
        http: {
            async request(request: HttpRequest, signal?: AbortSignal) {
                asked.push({ request, signal });
                if (answer instanceof Error) throw answer;
                return answer;
            },
        },
    } as unknown as JigApi;
    return { jig, asked };
}

describe("the ticket's status from the jira section", () => {
    const sites = (auth: unknown, extra: Record<string, unknown> = {}) => ({
        site: "https://jira.example.com/",
        auth,
        ...extra,
    });

    test("each way of signing in is passed on as a reference or a name, to the address the section gives", async () => {
        const cases: Array<[unknown, string, Record<string, unknown>]> = [
            [
                { token: "pass:work/jira-token" },
                "https://jira.example.com",
                { auth: { bearer: "pass:work/jira-token" } },
            ],
            [
                { email: "dev@example.com", token: "pass:work/jira-token" },
                "https://jira.example.com",
                { auth: { basic: { user: "dev@example.com", password: "pass:work/jira-token" } } },
            ],
            [
                { oauth: "cmd:jira-oauth", cloudId: "abc-123" },
                "https://api.atlassian.com/ex/jira/abc-123",
                { auth: { oauth: { grant: "command", command: "cmd:jira-oauth", cache: "jira:cmd:jira-oauth" } } },
            ],
            [{ signIn: "acme-sso" }, "https://jira.example.com", { auth: { signIn: "acme-sso" } }],
            [{ transport: "acme-proxy" }, "https://jira.example.com", { transport: "acme-proxy" }],
        ];
        for (const [auth, base, how] of cases) {
            const { jig, asked } = fake(sites(auth));
            assert.deepEqual(await readTicketStatus(jig, "ACME-123"), { ok: true, name: "Closed", category: "done" });
            const request = asked[0]?.request;
            assert.equal(request?.url, `${base}/rest/api/2/issue/ACME-123?fields=status`);
            assert.equal(request?.method, "GET");
            assert.equal(request?.system, "jira");
            for (const [key, value] of Object.entries(how))
                assert.deepEqual((request as unknown as Record<string, unknown>)[key], value);
            assert.equal("body" in (request ?? {}), false);
            // The read is bounded, whatever the secret store does.
            assert.equal(asked[0]?.signal?.aborted, false);
            assert.ok((request?.timeoutMs ?? 0) <= 10_000);
        }
    });

    test("a site with a path keeps it, and the ticket key is escaped into the path", async () => {
        const { jig, asked } = fake({ site: "https://example.com/jira", auth: { token: "env:JIRA_TOKEN" } });
        await readTicketStatus(jig, "ACME-1");
        assert.equal(asked[0]?.request.url, "https://example.com/jira/rest/api/2/issue/ACME-1?fields=status");
    });

    test("no section is said plainly and sends nothing; a section with a problem quotes it", async () => {
        const none = fake(undefined);
        const missing = await readTicketStatus(none.jig, "ACME-1");
        assert.deepEqual(missing, {
            ok: false,
            notSetUp: true,
            error: "Jira is not set up: jig.json has no jira section, so the ticket's status cannot be read",
        });
        const bad = fake(undefined, undefined, ["jira.site: must be an https address"]);
        const problem = await readTicketStatus(bad.jig, "ACME-1");
        assert.equal(problem.ok, false);
        assert.match(
            problem.ok ? "" : problem.error,
            /jira section of jig.json has a problem \(jira.site: must be an https address\)/,
        );
        assert.equal("notSetUp" in problem, false);
        assert.equal(none.asked.length + bad.asked.length, 0);
    });

    test("a section it does not understand sends nothing, and a pasted token is refused without being repeated", async () => {
        const pasted = "ghp_this-is-not-a-reference";
        for (const section of [
            "text",
            { auth: { token: "pass:x" } },
            sites({ token: pasted }),
            sites({ email: "dev@example.com", token: pasted }),
            { site: "http://jira.example.com", auth: { token: "pass:x" } },
            { site: "https://user:secret@jira.example.com", auth: { token: "pass:x" } },
            sites({ oauth: "cmd:x", cloudId: "../x" }),
            sites({ signIn: "" }),
            sites({}),
        ]) {
            const { jig, asked } = fake(section);
            const outcome = await readTicketStatus(jig, "ACME-1");
            assert.equal(outcome.ok, false, JSON.stringify(section));
            assert.equal(asked.length, 0, JSON.stringify(section));
            assert.equal(JSON.stringify(outcome).includes(pasted), false);
            assert.equal(JSON.stringify(outcome).includes("secret@"), false);
        }
    });

    test("what each failure says, with no address or credential in it", async () => {
        const section = sites({ token: "pass:work/jira-token" });
        const say = async (answer: HttpResponse | Error) => {
            const outcome = await readTicketStatus(fake(section, answer).jig, "ACME-1");
            return outcome.ok ? "ok" : outcome.error;
        };
        assert.match(await say(reply(401, "no")), /^Jira said 401: Jira did not accept the sign-in/);
        assert.match(await say(reply(403, "no")), /^Jira said 403: Jira denied access/);
        assert.match(await say(reply(404, "no")), /^Jira said 404: Jira does not know this ticket/);
        assert.match(await say(reply(500, "no")), /^Jira said 500: the read failed/);
        assert.match(await say(reply(302, "")), /redirected the request, which is not followed/);
        assert.match(await say(reply(200, "<html>sign in</html>")), /not JSON, such as a sign-in page/);
        assert.match(await say(reply(200, { fields: {} })), /has no status for ACME-1/);
        assert.match(await say(reply(200, { fields: { status: { name: "Closed" } } })), /has no status for ACME-1/);
        assert.match(await say(reply(200, DONE, true)), /larger than it can be/);
        assert.match(await say(new HttpError("timeout", "the time ran out", true)), /^Jira did not answer within 10 s/);
        assert.match(await say(new HttpError("aborted", "stopped", true)), /^the read was cancelled/);
        assert.match(
            await say(new HttpError("auth_failed", "the secret is locked", true)),
            /^could not sign in to Jira: the secret is locked/,
        );
        assert.match(
            await say(new HttpError("ECONNREFUSED", "connect ECONNREFUSED 10.0.0.1:443", true)),
            /^no answer from Jira \(ECONNREFUSED\)/,
        );
        assert.match(await say(new Error("boom")), /^no answer from Jira \(boom\)/);
    });

    test("the status is one short line; the category is compared in lower case", async () => {
        const long = `Done ${"x".repeat(400)}`;
        const outcome = await readTicketStatus(
            fake(
                sites({ token: "pass:x" }),
                reply(200, { fields: { status: { name: long, statusCategory: { key: " DONE " } } } }),
            ).jig,
            "ACME-1",
        );
        assert.equal(outcome.ok, true);
        if (outcome.ok) {
            assert.equal(outcome.category, "done");
            assert.ok(outcome.name.length <= 190 && !outcome.name.includes("\n"));
        }
    });
});

describe("keeping the reading", () => {
    const at = new Date("2026-03-04T05:06:07.000Z");
    const earlier = { at: "2026-03-04T05:00:00.000Z", name: "In Progress", category: "indeterminate" };

    test("a read that works replaces it; one that fails keeps the name and category and says why", () => {
        assert.deepEqual(mergeTicketStatus(earlier, { ok: true, name: "Closed", category: "done" }, at), {
            at: at.toISOString(),
            name: "Closed",
            category: "done",
        });
        assert.deepEqual(mergeTicketStatus({ ...earlier, error: "old" }, { ok: false, error: "Jira said 503" }, at), {
            ...earlier,
            error: "Jira said 503",
        });
        assert.equal(mergeTicketStatus(undefined, { ok: false, error: "Jira said 503" }, at), undefined);
    });

    test("a reading is written when it differs, or when the stored time is five minutes old", () => {
        const now = (extra: object, time = at) => ({ ...earlier, at: time.toISOString(), ...extra });
        assert.equal(worthSaving(undefined, now({})), true);
        assert.equal(worthSaving(earlier, now({ name: "Closed" })), true);
        assert.equal(worthSaving(earlier, now({ error: "x" })), true);
        assert.equal(worthSaving(earlier, now({}, new Date("2026-03-04T05:02:00.000Z"))), false);
        assert.equal(worthSaving(earlier, now({}, new Date("2026-03-04T05:05:00.000Z"))), true);
    });
});
