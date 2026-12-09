// What the person reads before a write, and the guard that ties it to what is sent: a fingerprint of the preview. If what the
// tool would send now differs from what was approved, nothing is sent: "changed since the preview".
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { SHOWN_LINES } from "../src/engine/values.ts";
import { ok, SECRET, SECRET_REFERENCE, setupHarness } from "./support/harness.ts";
import type { Harness } from "./support/harness.ts";

let h: Harness;
before(async () => {
    h = await setupHarness();
});
after(() => h.close());
beforeEach(() => h.reset());

const POST = {
    method: "POST",
    path: "/v1/items?dryRun=true",
    body: { name: "Zed" },
    headers: { "X-Request-Id": "t1" },
};

/** The preview of a call, as Jig asks the tool for it. */
async function previewOf(input: Record<string, unknown>) {
    return h.declaration.preview?.(h.input(input), new AbortController().signal);
}
const fingerprintOf = async (input: Record<string, unknown>): Promise<string | undefined> =>
    (await previewOf(input))?.fingerprint;

describe("what the preview shows", () => {
    test("the request, the sign-in, the method, the full address, the headers and the body", async () => {
        const preview = await previewOf(POST);
        assert.equal(preview?.summary, `POST ${h.api.origin}/v1/items?dryRun=true`);
        assert.equal(preview?.format, "text");
        assert.equal(
            preview?.body,
            [
                "Request: call (base) in Staging (staging)",
                "Sign-in: none",
                "Method: POST",
                `URL: ${h.api.origin}/v1/items?dryRun=true`,
                "Headers:",
                "  X-Request-Id: t1",
                "  Content-Type: application/json",
                "Body (JSON, 14 bytes):",
                "{",
                '  "name": "Zed"',
                "}",
            ].join("\n"),
        );
        assert.match(preview?.fingerprint ?? "", /^[0-9a-f]{32}$/);
    });

    test("a call with no headers and no body shows neither", async () => {
        const preview = await previewOf({ method: "DELETE", path: "/v1/items/7" });
        assert.equal(
            preview?.body,
            [
                "Request: call (base) in Staging (staging)",
                "Sign-in: none",
                "Method: DELETE",
                `URL: ${h.api.origin}/v1/items/7`,
            ].join("\n"),
        );
    });

    test("the body is re-indented with its numbers untouched, and a body that is not an object is shown as it is", async () => {
        assert.match(
            (
                await previewOf({
                    method: "PUT",
                    path: "/x",
                    body: { id: 12345678901234, price: 1.5, ok: true, none: null, list: [] },
                })
            )?.body ?? "",
            /\{\n {2}"id": 12345678901234,\n {2}"price": 1\.5,\n {2}"ok": true,\n {2}"none": null,\n {2}"list": \[\]\n\}$/,
        );
        assert.match(
            (await previewOf({ method: "PUT", path: "/x", body: "text" }))?.body ?? "",
            /Body \(JSON, 6 bytes\):\n"text"$/,
        );
    });

    test("a long body is cut to 200 lines, says how many are left, and the whole body is still what is sent", async () => {
        const body = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`k${index}`, index]));
        const result = await h.call({ method: "POST", path: "/x", body });
        const shown = result.preview?.body ?? "";
        assert.equal(SHOWN_LINES, 200);
        assert.ok(shown.includes('  "k198": 198,'));
        assert.ok(!shown.includes('"k199"'));
        assert.ok(shown.endsWith("[102 more lines not shown; the whole body is sent]"));
        ok(result);
        assert.deepEqual(JSON.parse(h.api.requests[0]?.body ?? ""), body, "all 300 keys were sent");
    });

    test("names how each request signs in, and never a reference, a token or an address of the sign-in", async () => {
        const modes: Array<[Record<string, unknown>, string]> = [
            [{ none: true }, "Sign-in: none"],
            [{ bearer: SECRET_REFERENCE }, "Sign-in: a bearer token, added by the tool"],
            [{ oauthPassword: h.oauth() }, "Sign-in: an OAuth token (password grant), added by the tool"],
            [{ signIn: "company-sso" }, 'Sign-in: sign-in service "company-sso", added by the tool'],
            [{ transport: "company-proxy" }, 'Sign-in: transport "company-proxy", added by the tool'],
        ];
        for (const [auth, line] of modes) {
            h.configure(h.section(auth));
            const preview = await previewOf(POST);
            assert.ok(preview?.body?.split("\n").includes(line), `${line} in ${preview?.body}`);
            for (const hidden of ["pass:", SECRET, "/oauth/token", "portal", "Authorization", "{{token}}"]) {
                assert.ok(!`${preview?.summary}\n${preview?.body}`.includes(hidden), `${hidden} in ${preview?.body}`);
            }
        }
    });

    test("is made from the call and the configuration alone: nothing is resolved, signed in, sent or asked", async () => {
        for (const auth of [
            { bearer: SECRET_REFERENCE },
            { oauthPassword: h.oauth() },
            { signIn: "company-sso" },
            { transport: "company-proxy" },
        ]) {
            h.configure(h.section(auth));
            await previewOf(POST);
        }
        assert.deepEqual([h.jig.secretCalls, h.jig.signInCalls, h.jig.transportCalls], [[], [], []]);
        assert.deepEqual([h.api.requests.length, h.auth.requests.length], [0, 0]);
    });

    test("a long address is cut in the summary and whole in the body", async () => {
        const path = `/${"a".repeat(400)}?${"b".repeat(400)}`;
        const preview = await previewOf({ method: "POST", path });
        assert.equal(preview?.summary.length, 300);
        assert.ok(preview?.summary.endsWith("…"));
        assert.ok(preview?.body?.includes(`URL: ${h.api.origin}${path}`));
    });
});

describe("the fingerprint", () => {
    test("is the same for the same call, whatever the order or the case of the headers, and the timeout", async () => {
        const first = await fingerprintOf({ method: "POST", path: "/x", headers: { "X-A": "1", "X-B": "2" } });
        assert.equal(await fingerprintOf({ method: "POST", path: "/x", headers: { "X-A": "1", "X-B": "2" } }), first);
        assert.equal(await fingerprintOf({ method: "POST", path: "/x", headers: { "X-B": "2", "x-a": "1" } }), first);
        assert.equal(
            await fingerprintOf({ method: "POST", path: "/x", headers: { "X-A": "1", "X-B": "2" }, timeoutSec: 5 }),
            first,
        );
    });

    test("changes with anything that is sent", async () => {
        const base = { method: "POST", path: "/x", body: { a: 1 }, headers: { "X-A": "1" } };
        const variants: Array<Record<string, unknown>> = [
            base,
            { ...base, method: "PUT" },
            { ...base, method: "DELETE" },
            { ...base, path: "/y" },
            { ...base, path: "/x?q=1" },
            { ...base, body: { a: 2 } },
            { ...base, body: { a: 1, b: 2 } },
            { ...base, body: [1] },
            { ...base, body: undefined },
            { ...base, headers: { "X-A": "2" } },
            { ...base, headers: { "X-C": "1" } },
            { ...base, headers: { "X-A": "1", "X-B": "1" } },
            { ...base, headers: undefined },
        ];
        const prints = await Promise.all(variants.map(fingerprintOf));
        assert.equal(new Set(prints).size, variants.length, "every variant has its own fingerprint");
    });

    test("changes with the environment, the address and the way to sign in", async () => {
        const base = await fingerprintOf({ method: "POST", path: "/x" });
        const changed: Array<[Record<string, unknown>, Record<string, unknown>]> = [
            [{ none: true }, { environment: "qa" }],
            [{ bearer: SECRET_REFERENCE }, {}],
            [{ signIn: "company-sso" }, {}],
            [{ signIn: "another-sso" }, {}],
            [{ transport: "company-proxy" }, {}],
            [{ oauthPassword: h.oauth() }, {}],
            [{ oauthPassword: h.oauth({ clientId: "other" }) }, {}],
        ];
        const prints = new Set<string | undefined>([base]);
        for (const [signIn, extra] of changed) {
            h.configure(h.section(signIn, extra));
            prints.add(await fingerprintOf({ method: "POST", path: "/x" }));
        }
        assert.equal(prints.size, changed.length + 1);
        h.configure();
        assert.notEqual(await fingerprintOf({ method: "POST", path: "/y" }), base, "the address");
    });

    test("changes with the secret a variable is bound to, though no secret is read", async () => {
        h.configure(h.section({ bearer: SECRET_REFERENCE }));
        const first = await fingerprintOf({ method: "POST", path: "/x" });
        h.configure(h.section({ bearer: "pass:api/other-token" }));
        assert.notEqual(await fingerprintOf({ method: "POST", path: "/x" }), first);
        assert.deepEqual(h.jig.secretCalls, []);
    });
});

describe("changed since the preview", () => {
    const refusal = (call: string) =>
        `${call}: changed since the preview. Nothing was sent; run it again to see the new preview.`;
    /** What Jig itself says when the input is no longer the one the person was asked about. */
    const STALE = "what this call would do has changed since the person was asked; call it again";
    const ITEM = { method: "POST", path: "/v1/items", body: { name: "Zed" }, headers: { "X-Request-Id": "t1" } };

    /** What a later hook changes in the input of a call, and the call as the tool's refusal names it: as it would now be sent. */
    const changes: Array<[string, (input: Record<string, unknown>) => void, string]> = [
        ["the body", (input) => void (input.body = { name: "Other" }), "api call POST /v1/items"],
        ["the path", (input) => void (input.url = `${h.api.origin}/v1/other`), "api call POST /v1/other"],
        ["a header", (input) => void (input.headers = { "X-Request-Id": "t2" }), "api call POST /v1/items"],
        [
            "an added header",
            (input) => void (input.headers = { "X-Request-Id": "t1", "X-More": "1" }),
            "api call POST /v1/items",
        ],
        ["the method", (input) => void (input.method = "DELETE"), "api call DELETE /v1/items"],
    ];

    /** Runs the tool itself on `now`, with the preview of `approved` as the one the person saw: what Jig does when the
     *  person said yes, except that Jig's own check of the input is left out, so that the tool's check shows. */
    async function runApproved(approved: Record<string, unknown>, now: Record<string, unknown>) {
        const seen = await previewOf(approved);
        const input = h.input(now);
        h.tool.classify(input);
        return h.tool.execute(input, {
            callId: "approved-1",
            cwd: h.jig.root,
            signal: new AbortController().signal,
            jig: h.jig.api,
            ...(seen === undefined ? {} : { seen }),
        });
    }

    test("a body, a path, a header or a method that changed after the person was asked is refused by Jig, and nothing is sent", async () => {
        for (const [what, change] of changes) {
            const result = await h.call(ITEM, { between: change });
            assert.equal(result.blocked, STALE, what);
            assert.equal(result.error, undefined, "the tool did not run");
        }
        assert.equal(h.api.requests.length, 0, "nothing was sent");
        assert.equal(h.jig.facts.size, 0, "nothing happened, so nothing is recorded");
    });

    test("the tool refuses it as well, when it runs with a preview that is no longer its call's, and names the call as it would now be sent", async () => {
        for (const [what, change, call] of changes) {
            const now = h.input(ITEM);
            change(now);
            await assert.rejects(
                runApproved(ITEM, now),
                (error: unknown) => error instanceof Error && error.message === refusal(call),
                what,
            );
        }
        assert.equal(h.api.requests.length, 0, "nothing was sent");
        assert.equal(h.jig.facts.size, 0, "nothing happened, so nothing is recorded");
    });

    test("a file of the collection that changed while the person read is not sent: the sign-in", async () => {
        // Jig reads the section of jig.json once, and the collection's files on every call: what can change is a file.
        const changed: Array<[string, () => Record<string, unknown>, () => void]> = [
            [
                "the sign-in is removed",
                () => h.section({ bearer: SECRET_REFERENCE }),
                () => void h.section({ none: true }),
            ],
            [
                "the scope of an OAuth sign-in changes",
                () => h.section({ oauthPassword: h.oauth() }),
                () => void h.section({ oauthPassword: h.oauth({ scope: "admin" }) }),
            ],
        ];
        for (const [what, section, change] of changed) {
            h.configure(section());
            const result = await h.call(POST, { between: change });
            assert.equal(result.error?.message, refusal("api call POST /v1/items"), what);
        }
        assert.equal(h.api.requests.length, 0);
        assert.equal(h.auth.requests.length, 0, "no token was asked for");
        assert.deepEqual(h.jig.secretCalls, [], "no secret was read");
    });

    test("the refusal names the call without its body, its query or its headers", async () => {
        const secrets = {
            method: "POST",
            path: "/v1/items?token=QUERY-SECRET",
            body: { password: "BODY-SECRET" },
            headers: { "X-Key": "HEADER-SECRET" },
        };
        const now = h.input(secrets);
        now.body = {};
        const messages = [
            (await h.call(secrets, { between: (input) => void (input.body = {}) })).blocked,
            await runApproved(secrets, now).then(
                () => undefined,
                (error: Error) => error.message,
            ),
        ];
        assert.match(messages[0] ?? "", /call it again/);
        assert.equal(messages[1], refusal("api call POST /v1/items"));
        for (const message of messages) {
            for (const secret of ["BODY-SECRET", "QUERY-SECRET", "HEADER-SECRET", "token="])
                assert.ok(!(message ?? "").includes(secret), secret);
        }
    });

    test("running the call again shows the new preview, and a call that then matches goes through", async () => {
        const refused = await h.call(POST, { between: (input) => void (input.url = `${h.api.origin}/v1/other`) });
        assert.match(refused.blocked ?? "", /call it again/);
        const again = await h.call({ ...POST, path: "/v1/other" });
        assert.match(again.preview?.summary ?? "", /\/v1\/other$/);
        assert.match(ok(again), /-> HTTP 200 OK/);
        assert.equal(h.api.requests.length, 1);
        assert.equal(h.api.requests[0]?.target, "/v1/other");

        // The same when a file changed: the tool's own message says to run it again, and the next preview is the new one.
        h.reset();
        h.configure(h.section({ bearer: SECRET_REFERENCE }));
        const stale = await h.call(POST, { between: () => void h.section({ none: true }) });
        assert.match(stale.error?.message ?? "", /run it again to see the new preview/);
        const next = await h.call(POST);
        assert.ok(next.preview?.body?.split("\n").includes("Sign-in: none"), next.preview?.body ?? "no preview");
        assert.match(ok(next), /-> HTTP 200 OK/);
        assert.equal(h.api.requests.length, 1);
        assert.equal(h.api.requests[0]?.headers.authorization, undefined, "the collection no longer signs in");
    });

    test("an unchanged call goes through, and a change that is not sent does not matter to the tool: the timeout", async () => {
        assert.match(ok(await h.call(POST)), /-> HTTP 200 OK/);
        const result = await runApproved(POST, { ...h.input(POST), timeoutSec: 90 });
        assert.match(result.text, /-> HTTP 200 OK/);
        assert.equal(h.api.requests.length, 2);
        // Jig compares the whole input, so for Jig even the timeout is a change, and the person is asked again.
        const asked = await h.call(POST, { between: (input) => void (input.timeoutSec = 90) });
        assert.equal(asked.blocked, STALE);
        assert.equal(h.api.requests.length, 2);
    });

    test("a call that did not ask has no preview to compare, and runs as it finds the files when Jig runs it", async () => {
        h.configure(h.section({ bearer: SECRET_REFERENCE }));
        const result = await h.call(
            { method: "GET", path: "/v1/x" },
            { between: () => void h.section({ none: true }) },
        );
        assert.equal(result.preview, undefined);
        assert.match(ok(result), /Request: call \(base\) in Staging \(staging\)/);
        assert.equal(h.api.requests[0]?.headers.authorization, undefined, "as the collection is now: no sign-in");
    });

    test("a call that did not ask is tied to what Jig decided about: a file that changed since is refused", async () => {
        h.configure(h.section({ bearer: SECRET_REFERENCE }));
        const tool = h.tool;
        const input = h.input({ method: "GET", path: "/v1/x" });
        const context = (callId: string) => ({
            callId,
            cwd: h.jig.root,
            signal: new AbortController().signal,
            jig: h.jig.api,
        });
        tool.classify(input);
        assert.match((await tool.execute(input, context("pinned-1"))).text, /-> HTTP 200 OK/, "as it was decided");
        tool.classify(input);
        h.section({ none: true });
        const changedWhileDeciding =
            /^api call GET \/v1\/[\w-]+: changed while Jig was deciding about it .*Nothing was sent; call it again\.$/;
        await assert.rejects(
            tool.execute(input, context("pinned-2")),
            (error: unknown) => error instanceof Error && changedWhileDeciding.test(error.message),
        );
        await assert.rejects(
            tool.execute(h.input({ method: "GET", path: "/v1/never-decided" }), context("pinned-3")),
            (error: unknown) => error instanceof Error && changedWhileDeciding.test(error.message),
            "a call that Jig never decided about",
        );
        assert.equal(h.api.requests.length, 1, "only the first call was sent");
    });

    test("a preview that could not be built has no fingerprint, and the person's choice stands", async () => {
        const input = h.input({ method: "POST", path: "/v1/items" });
        h.tool.classify(input);
        const result = await h.tool.execute(input, {
            callId: "manual-1",
            cwd: h.jig.root,
            signal: new AbortController().signal,
            jig: h.jig.api,
            seen: { summary: "preview unavailable: it took longer than 15 s" },
        });
        assert.match(result.text, /-> HTTP 200 OK/);
        assert.equal(h.api.requests.length, 1);
    });

    test("the fingerprint is the one the preview gave: a plan made again is the same plan", async () => {
        const result = await h.call(POST);
        assert.equal(result.preview?.fingerprint, await fingerprintOf(POST));
        ok(result);
    });
});

describe("a call that cannot run is not asked about", () => {
    test("invalid input in a write blocks the call with the reason, and nothing is sent", async () => {
        const cases: Array<[Record<string, unknown>, RegExp]> = [
            [{ method: "POST", path: "/a/%252e%252e/b" }, /the path must hold only letters/],
            [
                { method: "POST", path: "/x", headers: { Authorization: "Bearer x" } },
                /header Authorization is set by the tool/,
            ],
            [{ method: "POST", path: "/x", body: { s: "a".repeat(300_000) } }, /body is larger than 256 KiB/],
            [{ method: "POST", path: "/x", timeoutSec: 500 }, /timeoutSec must be a whole number from 1 to 120/],
            [
                { method: "POST", path: "/x", extra: 1 },
                /api call does not use extra\. Usage: api call \{environment, method, url/,
            ],
            [{ method: "TRACE", path: "/x" }, /method must be one of GET, HEAD, OPTIONS, POST, PUT, PATCH, DELETE/],
        ];
        for (const [input, reason] of cases) {
            const result = await h.call(input);
            assert.match(result.blocked ?? "", /^api/);
            assert.match(result.blocked ?? "", reason);
            assert.equal(result.error, undefined, "the tool did not run");
        }
        assert.equal(h.api.requests.length, 0);
    });

    test("a mistake in the tool itself is not mistaken for invalid input: it shows as an ordinary failure", async () => {
        const real = h.jig.api.config.section;
        h.jig.api.config.section = () => {
            throw new TypeError("a bug");
        };
        try {
            await assert.rejects(
                previewOf(POST),
                (error: unknown) =>
                    error instanceof Error &&
                    !(error instanceof TypeError) &&
                    error.message === "internal error: a bug",
            );
        } finally {
            h.jig.api.config.section = real;
        }
    });
});
