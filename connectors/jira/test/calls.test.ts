// Reads and writes from end to end through a real runtime, over a made-up Jira: what the model reads, what the person is
// asked, what is sent, and what stops a write.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { HttpRequest } from "@clawdbuilder/jig-protocol";
import { HttpError, renderPreviewPage } from "@clawdbuilder/jig-runtime";
import { DATA_CENTER, fakeJira, harness, reply, served, settingsWith, SITE } from "./support.ts";
import type { FakeJira, Harness } from "./support.ts";

const get = { action: "get", key: "PROJ-1" };
const addComment = { action: "comment", key: "PROJ-1", text: "h3. Result\nOrder 123 is *done*." };

describe("reads", () => {
    test("get shows the issue, its description and its comments, without asking", async () => {
        const made = harness();
        const result = await made.call(get);
        assert.equal(result.isError, false, result.text);
        for (const part of [
            /PROJ-1/,
            /Totals are rounded twice/,
            /Open/,
            /Order 123 shows \*2\* totals/,
            /Seen on staging/,
        ]) {
            assert.match(result.text, part);
        }
        assert.deepEqual(result.data, { action: "get" });
        assert.equal(made.asked.length, 0);
        assert.deepEqual(made.jira.writes, []);
        const [record] = made.records();
        assert.deepEqual(
            [record?.tool, record?.action, record?.effect, record?.outcome],
            ["jira", "get", "read", "ok"],
        );
    });

    test("search runs the JQL, falls back to the Data Center endpoint once, and lists the matches", async () => {
        const made = harness();
        const input = { action: "search", jql: "project = PROJ AND labels != x" };
        const result = await made.call(input);
        assert.equal(result.isError, false, result.text);
        assert.match(result.text, /PROJ-1.*Totals are rounded twice/);
        assert.match(result.text, /also drops the issues that have no labels/);
        const paths = () => made.requests.map((request) => new URL(request.url).pathname);
        assert.deepEqual(paths(), ["/rest/api/2/search/jql", "/rest/api/2/search"]);
        assert.equal(new URL(made.requests[1]?.url ?? "").searchParams.get("jql"), input.jql);
        await made.call(input);
        assert.deepEqual(paths().slice(2), ["/rest/api/2/search"], "the endpoint is remembered");
    });

    test("search without JQL looks in the listed projects, and a commented search records its numbers", async () => {
        const made = harness();
        const plain = await made.call({ action: "search" });
        assert.match(plain.text, /project in \("PROJ"\) ORDER BY updated DESC/);
        const found = await made.call({ action: "search", commented: { by: "me" } });
        assert.equal(found.isError, false, found.text);
        assert.match(found.text, /PROJ-1/);
        assert.deepEqual([found.facts?.candidates, found.facts?.matched], [1, 1]);
        assert.equal(made.records().at(-1)?.facts !== undefined, true);
    });

    test("a mistake in a call is said at once, and nothing is sent", async () => {
        const made = harness();
        for (const [input, message] of [
            [{ action: "get" }, /jira get needs key\. Usage: jira get/],
            [{ action: "get", key: "nope" }, /key must be an issue key/],
            [{ action: "comment", key: "PROJ-1" }, /jira comment needs text/],
            [{ action: "create", project: "OTHER", type: "Bug", summary: "x" }, /OTHER is not one of your projects/],
        ] as const) {
            const result = await made.call(input);
            assert.equal(result.isError, true);
            assert.match(result.text, message);
        }
        assert.equal(made.asked.length, 0, "an invalid write is not asked about");
        assert.deepEqual(made.requests, []);
    });

    test("names an ambiguous include field, with the ids to use", async () => {
        const made = harness({
            network: (request, jira) => {
                const url = new URL(request.url);
                if (request.method === "GET" && url.pathname.endsWith("/field")) {
                    return reply(200, [
                        { id: "customfield_1", name: "Team", custom: true },
                        { id: "customfield_2", name: "Team", custom: true },
                    ]);
                }
                return served(jira, request.method, request.url, request.body);
            },
        });
        const result = await made.call({ action: "get", key: "PROJ-1", include: ["Team"] });
        assert.equal(result.isError, true);
        assert.match(result.text, /several fields are named "Team"; use the id/);
        assert.equal(made.requests.length, 1);
        assert.match(made.requests[0]?.url ?? "", /\/field$/);
        assert.deepEqual(made.jira.writes, []);
    });
});

describe("writes", () => {
    test("a comment asks with a rendered preview, and is sent once on a yes", async () => {
        const made = harness();
        const result = await made.call(addComment);
        assert.equal(result.isError, false, result.text);
        assert.match(result.text, /^Added comment 21 to PROJ-1\./);
        const [question] = made.asked;
        const preview = question?.preview ?? assert.fail("nothing was asked");
        assert.equal(question?.kind, "review");
        assert.match(preview.summary, /^Add a comment to PROJ-1 "Totals are rounded twice" \(Open\), as Dana/);
        assert.match(preview.body ?? "", /Comment \(Jira wiki markup\):\nh3\. Result\nOrder 123 is \*done\*\./);
        assert.match(preview.html ?? "", /<div class="jira-preview">.*<h3>Result<\/h3>.*<strong>done<\/strong>/s);
        assert.match(preview.fingerprint ?? "", /^[0-9a-f]{32}$/);
        assert.deepEqual(made.jira.writes, ["POST /issue/PROJ-1/comment"]);
        assert.deepEqual(made.jira.bodies, [{ body: addComment.text }]);
        assert.deepEqual(result.facts, { issue: "PROJ-1" });
        assert.deepEqual(result.data, { action: "comment", key: "PROJ-1" });
    });

    test("the preview page keeps every word on the page that answers, and runs nothing", async () => {
        const made = harness();
        made.answer = () => "decline";
        const text =
            "Set style=compact. [docs|https://example.test/style=x] <script>alert(1)</script> {color:red}no{color}";
        await made.call({ ...addComment, text });
        const preview = made.asked[0]?.preview ?? assert.fail("nothing was asked");
        const form = { action: "/answer/1", csrf: "c", allowSession: false };
        const page = await renderPreviewPage(preview, { header: "jira", form });
        assert.match(page, /Set style&#61;compact\./);
        assert.match(page, /href="https:\/\/example\.test\/style&#61;x"[^>]*>docs<\/a>/);
        assert.match(page, /&lt;script&gt;alert\(1\)/);
        assert.doesNotMatch(page, /<script|style="color/);
        assert.match(preview.html ?? "", /<span style="color:red">no<\/span>/, "the connector's own style is kept");
    });

    test("a local path in the text is flagged before anyone approves it", async () => {
        const made = harness();
        made.answer = () => "decline";
        await made.call({ ...addComment, text: "See /home/dana/notes.md" });
        assert.match(made.asked[0]?.preview.summary ?? "", /\[1 pointer flagged\]/);
        assert.match(made.asked[0]?.preview.body ?? "", /local path: \/home\/dana\/notes\.md/);
    });

    test("a no sends nothing", async () => {
        const made = harness();
        made.answer = () => "decline";
        const result = await made.call(addComment);
        assert.equal(result.errorKind, "declined");
        assert.deepEqual(made.jira.writes, []);
    });

    test("an approval expiring before a comment sends nothing, and a later attempt asks again", async () => {
        const made = harness();
        made.answer = () => "expired";
        const expired = await made.call(addComment);
        assert.equal(expired.isError, true);
        assert.equal(expired.outcome, "blocked");
        assert.equal(expired.errorKind, "expired");
        assert.match(expired.text, /ran out of time before it was answered/);
        assert.equal(made.asked.length, 1);
        assert.deepEqual(made.jira.writes, []);

        made.answer = () => "allow";
        const allowed = await made.call(addComment);
        assert.equal(allowed.isError, false, allowed.text);
        assert.equal(made.asked.length, 2, "a fresh preview is shown and asked again");
        assert.deepEqual(made.jira.writes, ["POST /issue/PROJ-1/comment"]);
    });

    test("a create missing a required screen field is refused before anyone is asked", async () => {
        const jira = fakeJira();
        const made = harness({
            jira,
            network: (request) => {
                const url = new URL(request.url);
                const at = url.pathname.slice(url.pathname.indexOf("/rest/api/2") + "/rest/api/2".length);
                if (request.method === "GET" && at === "/issue/createmeta/PROJ/issuetypes") {
                    return reply(200, { values: [{ id: "1", name: "Bug" }], isLast: true });
                }
                if (request.method === "GET" && at === "/issue/createmeta/PROJ/issuetypes/1") {
                    return reply(200, {
                        values: [
                            { fieldId: "summary", name: "Summary", required: true },
                            {
                                fieldId: "priority",
                                name: "Priority",
                                required: true,
                                schema: { type: "option" },
                                allowedValues: [{ name: "High" }, { name: "Low" }],
                            },
                        ],
                        isLast: true,
                    });
                }
                return served(jira, request.method, request.url, request.body);
            },
        });
        const result = await made.call({ action: "create", project: "PROJ", type: "bug", summary: "Totals differ" });
        assert.equal(result.isError, true);
        assert.equal(result.outcome, "blocked");
        assert.equal(result.errorKind, "invalid");
        assert.match(result.text, /also needs Priority \(one of High, Low\); pass them in fields/);
        assert.equal(made.asked.length, 0);
        assert.deepEqual(made.jira.writes, []);
    });

    const writes: Array<[Record<string, unknown>, string, RegExp, RegExp]> = [
        [
            { action: "create", project: "PROJ", type: "bug", summary: "Totals differ", description: "*Wrong*" },
            "POST /issue",
            /^Create a Bug in PROJ: "Totals differ"/,
            /^Created PROJ-3: Totals differ\nhttps:\/\/jira\.example\.com\/browse\/PROJ-3/,
        ],
        [
            { action: "update", key: "PROJ-1", fields: { labels: ["billing", "rounding"] } },
            "PUT /issue/PROJ-1",
            /^Update PROJ-1 .*: labels/,
            /^Updated PROJ-1: labels\./,
        ],
        [
            { action: "edit_comment", key: "PROJ-1", commentId: "10", text: "Seen on _staging_." },
            "PUT /issue/PROJ-1/comment/10",
            /^Replace comment 10 by Dana Developer on PROJ-1/,
            /^Updated comment 10 on PROJ-1\./,
        ],
        [
            { action: "delete_comment", key: "PROJ-1", commentId: "10" },
            "DELETE /issue/PROJ-1/comment/10",
            /^Delete comment 10 .*cannot be undone/,
            /^Deleted comment 10 from PROJ-1\./,
        ],
        [
            { action: "transition", key: "PROJ-1", transition: "Start Work" },
            "POST /issue/PROJ-1/transitions",
            /^Move PROJ-1 .* from Open to In Progress/,
            /^PROJ-1 moved from Open to In Progress/,
        ],
        [
            { action: "link", key: "PROJ-1", to: "PROJ-2", linkType: "blocks" },
            "POST /issueLink",
            /^Link PROJ-1 .* blocks PROJ-2/,
            /PROJ-1 blocks PROJ-2/,
        ],
    ];

    for (const [input, sent, summary, said] of writes) {
        test(`${String(input.action)} asks with its preview and fingerprint, then sends ${sent}`, async () => {
            const made = harness();
            const result = await made.call(input);
            assert.equal(result.isError, false, result.text);
            assert.match(result.text, said);
            const preview = made.asked[0]?.preview ?? assert.fail("nothing was asked");
            assert.match(preview.summary, summary);
            assert.ok((preview.body ?? "").length > 0);
            assert.match(preview.fingerprint ?? "", /^[0-9a-f]{32}$/);
            const rendered = ["create", "edit_comment", "delete_comment"].includes(String(input.action));
            assert.equal(preview.html?.includes('class="jira-preview"') === true, rendered);
            assert.deepEqual(made.jira.writes, [sent]);
        });
    }
});

describe("a change while the person was reading", () => {
    const changes: Array<[string, Record<string, unknown>, (jira: FakeJira) => void]> = [
        [
            "the comment being edited",
            { action: "edit_comment", key: "PROJ-1", commentId: "10", text: "New." },
            (jira) => {
                const [first] = jira.comments;
                if (first !== undefined) first.body = "Someone else's words.";
            },
        ],
        [
            "the comment being deleted",
            { action: "delete_comment", key: "PROJ-1", commentId: "10" },
            (jira) => {
                const [first] = jira.comments;
                if (first !== undefined) first.body = "Now it matters.";
            },
        ],
        [
            "the status of a transition",
            { action: "transition", key: "PROJ-1", transition: "Start Work" },
            (jira) => {
                jira.fields.status = { name: "Blocked" };
            },
        ],
        [
            "the value an update replaces",
            { action: "update", key: "PROJ-1", fields: { description: "Mine." } },
            (jira) => {
                jira.fields.description = "Theirs.";
            },
        ],
    ];

    for (const [what, input, change] of changes) {
        test(`in ${what} refuses to send the write`, async () => {
            const made = harness();
            made.answer = () => {
                change(made.jira);
                return "allow";
            };
            const result = await made.call(input);
            assert.equal(result.isError, true);
            assert.match(result.text, /changed since the preview\. Nothing was changed; run it again/);
            assert.equal(result.errorKind, "refused");
            assert.deepEqual(made.jira.writes, []);
            assert.equal(made.records()[0]?.outcome, "blocked");
        });
    }
});

describe("errors", () => {
    const failing = async (status: number, body: unknown, input: Record<string, unknown> = get) => {
        const made = harness({ network: () => reply(status, body) });
        return made.call(input);
    };

    test("401, 403 and 404 say what to do", async () => {
        for (const [status, message] of [
            [401, /Jira said 401 to GET \/issue\/PROJ-1: .*the token may have expired or be wrong/],
            [403, /Jira said 403 .*the account may lack permission/],
            [404, /Jira said 404 .*Issue Does Not Exist - not found, or the account cannot see it/],
        ] as const) {
            const result = await failing(status, status === 404 ? { errorMessages: ["Issue Does Not Exist"] } : "");
            assert.equal(result.isError, true);
            assert.match(result.text, message);
        }
        const missing = await failing(404, {}, addComment);
        assert.equal(missing.errorKind, "invalid");
        assert.match(missing.text, /PROJ-1 was not found, or the account cannot see it/);
        assert.match(missing.text, /Check the key, or ask for access/);
    });

    test("forbidden and unavailable are different failures with different next steps", async () => {
        const forbidden = await failing(403, "");
        assert.match(forbidden.text, /Jira denied access; the account may lack permission/);
        assert.match(forbidden.text, /Ask for access in Jira; signing in again will not help/);
        assert.doesNotMatch(forbidden.text, /unavailable|no answer/);

        const down = await failing(503, { message: "maintenance" });
        assert.match(down.text, /Jira was unavailable or failed; wait before trying again/);
        assert.doesNotMatch(down.text, /denied access|signing in again/);

        const lost = await harness({
            network: () => {
                throw new HttpError("timeout", "too slow", false);
            },
        }).call(get);
        assert.match(
            lost.text,
            /no answer from Jira \(timed out after 30 s\)\. Check the network or VPN and jira\.site, then retry the read/,
        );
        assert.doesNotMatch(lost.text, /denied access|token may have expired/);
    });

    test("a write Jira turns down says that nothing changed, in Jira's words", async () => {
        const made = harness();
        const refused = { status: 400, body: { errors: { comment: "Comment body is not allowed" } } };
        made.jira.fail.set("POST /issue/PROJ-1/comment", refused);
        const result = await made.call(addComment);
        assert.equal(result.isError, true);
        assert.match(
            result.text,
            /jira comment on PROJ-1: Jira said 400 .*comment: Comment body is not allowed\. Jira changed nothing\./,
        );
        assert.match(result.text, /Fix the fields Jira named, then run it again\./);
        assert.equal(made.jira.writes.length, 1);
    });

    test("a transition refused for missing required fields says what and is never retried", async () => {
        const made = harness();
        made.jira.fail.set("POST /issue/PROJ-1/transitions", {
            status: 400,
            body: { errors: { resolution: "Field 'resolution' is required" } },
        });
        const result = await made.call({ action: "transition", key: "PROJ-1", transition: "Start Work" });
        assert.equal(result.isError, true);
        assert.match(result.text, /resolution: Field 'resolution' is required/);
        assert.match(result.text, /Jira changed nothing\. Fix the fields Jira named, then run it again\./);
        assert.deepEqual(made.jira.writes, ["POST /issue/PROJ-1/transitions"]);
    });

    test("a lost reply is not sent again: one read says what happened", async () => {
        const lose = (request: HttpRequest, jira: FakeJira) => {
            const answer = served(jira, request.method, request.url, request.body);
            if (request.method !== "GET") throw new HttpError("timeout", "timed out", false);
            return answer;
        };
        const made = harness({ network: lose });
        const result = await made.call(addComment);
        assert.equal(result.isError, false, result.text);
        assert.match(result.text, /The write was not sent again\. A read afterwards shows that it happened/);
        assert.deepEqual(made.jira.writes, ["POST /issue/PROJ-1/comment"]);
    });

    test("a relay's unknown write keeps its code and is never sent again", async () => {
        const settings = settingsWith({ site: SITE, auth: { transport: "browser" } });
        const lose = (request: HttpRequest, jira: FakeJira) => {
            const answer = served(jira, request.method, request.url, request.body);
            if (request.method !== "GET") {
                throw new HttpError(
                    "transport_refused",
                    "the site did not answer in time",
                    false,
                    undefined,
                    "TIMEOUT",
                    "req-2",
                );
            }
            return answer;
        };
        const made = harness({ settings, network: lose });
        const result = await made.call(addComment);
        assert.equal(result.isError, false, result.text);
        assert.match(result.text, /The write was not sent again\. A read afterwards shows that it happened/);
        assert.deepEqual(made.jira.writes, ["POST /issue/PROJ-1/comment"]);
        assert.partialDeepStrictEqual(made.records().at(-1)?.facts, {
            issue: "PROJ-1",
            transportCode: "TIMEOUT",
            requestId: "req-2",
        });
    });

    test("a relay's refusal keeps its code in the record", async () => {
        const settings = settingsWith({ site: SITE, auth: { transport: "browser" } });
        const refusal = () => {
            throw new HttpError("transport_refused", "sign in again", true, undefined, "SESSION_EXPIRED", "req-1");
        };
        const made = harness({ settings, network: refusal });
        const result = await made.call(get);
        assert.match(result.text, /Jira refused the read: sign in again \(SESSION_EXPIRED\)/);
        assert.partialDeepStrictEqual(made.records()[0]?.facts, {
            transportCode: "SESSION_EXPIRED",
            requestId: "req-1",
        });
    });

    const unconfigured = async (settings: unknown, message: RegExp) => {
        for (const input of [get, addComment]) {
            const made: Harness = harness({ settings, jira: fakeJira() });
            const result = await made.call(input);
            assert.equal(result.isError, true);
            assert.match(result.text, message);
            assert.equal(made.asked.length, 0, "nobody is asked about a tool that cannot run");
            assert.deepEqual(made.requests, []);
        }
    };

    test("without a jira section, a read and a write say how to set it up", async () => {
        await unconfigured(settingsWith(undefined), /jira is not set up: ask the person to add a "jira" section/);
    });

    test("with a wrong jira section, the first problem is quoted", async () => {
        await unconfigured(
            settingsWith({ ...DATA_CENTER, site: "http://jira.example.com" }),
            /jira's settings have a problem: jira\.site: must be an https address.*ask the person to fix/,
        );
    });
});
