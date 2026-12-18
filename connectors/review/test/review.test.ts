// The `review` tool in a real runtime, round trip: the agent starts a review and waits in the call; the person comments in
// the page; the agent answers and starts the next round; the person registers a passkey (confirmed through Jig's question)
// and approves with it; the workflow then counts `review-done` at that commit and the push hold lifts. And what must never
// happen: an approval without a passkey, an address or token in a result, a wait that cannot be cancelled.
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { describe, test } from "node:test";
import type { ExecuteResult } from "@clawdbuilder/jig-runtime";
import { FakeAuthenticator } from "../../../packages/runtime/test/authenticator.ts";
import { commit, eventually, git, harness, Page, send, succeeded } from "./support/harness.ts";

const mode = (file: string) => statSync(file).mode & 0o777;

/** A result says nothing of the page's address: no port, no token, no cookie. */
function noAddress(result: ExecuteResult, page?: Page, address?: string): void {
    const all = `${result.text}\n${JSON.stringify(result.data ?? {})}`;
    assert.doesNotMatch(all, /localhost:|127\.0\.0\.1|https?:\/\/|\?k=|jig_review_/);
    if (page !== undefined) {
        assert.ok(!all.includes(String(page.port)), "the port is not in the result");
        assert.ok(!all.includes(page.cookie.split("=")[1] as string), "the cookie is not in the result");
    }
    if (address !== undefined) assert.ok(!all.includes(new URL(address).searchParams.get("k") as string));
}

describe("a review, round trip", () => {
    test("comments reach the agent, answers reach the page, and a passkey approval lifts the workflow's push hold", async () => {
        const h = harness();
        succeeded(await h.workflow({ action: "start", ticket: "ACME-1" }));
        succeeded(await h.workflow({ action: "bind", ticket: "ACME-1" }));
        assert.equal(h.shell("git push origin HEAD").finalDecision, "deny", "held until review-done");

        // Round 1: the person comments on a line.
        const progress: string[] = [];
        const first = h.call({ action: "start", ticket: "ACME-1" }, { progress: (text) => progress.push(text) });
        const address = await h.nextAddress();
        assert.match(address, /^http:\/\/localhost:\d+\/review\/[0-9A-Za-z-]+\/files\?k=[A-Za-z0-9_-]{43}$/);
        const page = await Page.enter(address);
        const shown = await page.review();
        assert.equal(shown.review.fileScope, "branch");
        assert.equal(shown.review.ticket, "ACME-1");
        assert.match(shown.review.iterations[0].diff, /\+export const total = .*Math\.round/);
        const sent = await page.post("/api/comments", {
            comments: [{ body: "Does this round half up?\nSay why.", filePath: "src/orders.ts", line: 1, side: "new" }],
        });
        assert.equal(sent.status, 200, sent.body);
        const r1 = await first;
        const t1 = succeeded(r1);
        assert.match(t1, /The person sent 1 comment on review .* \(round 1, branch, ACME-1\):/);
        assert.match(t1, /\[c1\] src\/orders\.ts:1 \(new\): Does this round half up\?\n {4}Say why\./);
        assert.match(t1, /review resolve/);
        assert.deepEqual((r1.data as any).comments, [
            { id: "c1", file: "src/orders.ts", line: 1, side: "new", body: "Does this round half up?\nSay why." },
        ]);
        noAddress(r1, page, address);
        assert.ok(progress.length > 0, "the wait said it was waiting");
        for (const line of progress) assert.doesNotMatch(line, /localhost|127\.0\.0\.1|\?k=/);

        // The agent answers; the page shows the answer at once.
        const resolved = await h.call({
            action: "resolve",
            comment: "c1",
            resolution: "fixed",
            note: "Math.round rounds half up; a test says so now.",
            lines: [{ file: "src/orders.ts", line: 1, side: "new" }],
        });
        assert.match(succeeded(resolved), /Recorded fixed for c1.*Every comment has an answer/);
        const answered = (await page.review()).review;
        assert.equal(answered.status, "awaiting-agent");
        assert.equal(answered.comments[0].status, "resolved");
        assert.deepEqual(answered.resolutions[0].addressedLocations, [
            { filePath: "src/orders.ts", line: 1, side: "new" },
        ]);

        // Round 2: a new commit, and the person registers a passkey from the page.
        const head = commit(h.repo, "src/orders.test.ts", "// rounds half up\n");
        const second = h.call({ action: "start", ticket: "ACME-1" });
        await h.nextAddress();
        const round2 = await page.review();
        assert.equal(round2.review.iterations.length, 2);
        assert.equal(round2.review.status, "awaiting-review");
        const auth = new FakeAuthenticator();
        const options = (await page.post("/api/passkeys/options")).json().publicKey;
        const registering = page.post(
            "/api/passkeys",
            auth.create({ challenge: options.challenge, origin: page.origin }),
        );
        const r2 = await second;
        assert.equal((r2.data as any).outcome, "passkey-pending");
        assert.match(succeeded(r2), /created a passkey .*call review passkey now/);
        noAddress(r2, page);

        // Only the person's yes in Jig's question stores the key; it shows the fingerprint.
        const confirmed = await h.call({ action: "passkey" });
        assert.match(succeeded(confirmed), /The person trusted the passkey/);
        const question = h.asked.at(-1);
        assert.equal(question?.tool, "review");
        const fingerprint = (r2.data as any).fingerprint as string;
        assert.match(question?.preview.summary ?? "", new RegExp(fingerprint.slice(0, 8)));
        const registered = await registering;
        assert.equal(registered.status, 200, registered.body);
        assert.equal(registered.json().passkey.fingerprint, fingerprint);
        const passkeys = path.join(h.stateDir, "review", "passkeys.json");
        assert.equal(mode(passkeys), 0o600);
        assert.equal(mode(path.dirname(passkeys)), 0o700);

        // The person approves the round they see, with the passkey.
        const third = h.call({ action: "start", ticket: "ACME-1" });
        await h.nextAddress();
        const approving = await page.post("/api/approve/options", { diffHash: round2.diffHash });
        assert.equal(approving.json().method, "passkey");
        const assertion = auth.get({ challenge: approving.json().publicKey.challenge, origin: page.origin });
        const approved = await page.post("/api/approve/passkey", assertion);
        assert.deepEqual(approved.json(), { ok: true, method: "passkey" });
        const r3 = await third;
        assert.match(
            succeeded(r3),
            /approved review .* with a passkey their device verified\. It vouches for the commits orders-api [0-9a-f]{7}\./,
        );
        assert.deepEqual((r3.data as any).covered, { [h.repo]: head });
        noAddress(r3, page);

        // The event, and the workflow's evidence and holds.
        assert.equal(h.events.length, 1);
        const event = h.events[0];
        assert.equal(event?.scope, "branch");
        assert.equal(event?.ticket, "ACME-1");
        assert.equal(event?.method, "passkey");
        assert.deepEqual(event?.covered, { [h.repo]: head });
        assert.deepEqual(event?.files, ["src/orders.test.ts", "src/orders.ts"]);
        await eventually(
            () => h.holdsFile().holds.some((hold) => hold.until === "review-done" && hold.metAt?.[h.repo] === head),
            "the review-done hold to be met at HEAD",
        );
        const reviews = h.workflowState().reviews;
        assert.equal(reviews[h.repo].head, head);
        assert.match(reviews[h.repo].summary, /^approved in review /);
        assert.notEqual(h.shell("git push origin HEAD").finalDecision, "deny", "the hold lifted");
        assert.match(succeeded(await h.workflow({ action: "status", ticket: "ACME-1" })), /review-done/);

        // The record is private, and says how it was approved.
        const record = path.join(h.stateDir, "review", "reviews", `${shown.review.id}.json`);
        assert.equal(mode(record), 0o600);
        assert.equal(mode(path.dirname(record)), 0o700);
        const status = succeeded(await h.call({ action: "status" }));
        assert.match(status, /approved\.\nRepositories: orders-api [0-9a-f]{7}/);
        assert.match(status, /Approval: approved with a passkey at /);

        // A new commit is not covered: the hold is back.
        commit(h.repo, "src/later.ts", "export {};\n");
        assert.equal(h.shell("git push origin HEAD").finalDecision, "deny");
        assert.match(
            succeeded(await h.call({ action: "close" })),
            /stays approved\. The local review page is stopped\./,
        );
    });

    test("approving without a passkey is only noted: the agent is told to finish it elsewhere, and nothing is approved", async () => {
        const h = harness();
        const started = h.call({ action: "start" });
        const address = await h.nextAddress();
        const page = await Page.enter(address);
        const { diffHash } = await page.review();
        const options = await page.post("/api/approve/options", { diffHash });
        assert.deepEqual(options.json(), { method: "none", canRegister: true });
        const pressed = await page.post("/api/approve/page", { diffHash });
        assert.equal(pressed.status, 200);
        assert.equal(pressed.json().ok, false);
        assert.match(pressed.json().message, /Not approved yet/);
        const r = await started;
        assert.equal((r.data as any).outcome, "pending-confirmation");
        assert.match(succeeded(r), /does not approve it: nothing was recorded as approved, and you cannot approve it/);
        noAddress(r, page, address);
        const after = (await page.review()).review;
        assert.equal(after.status, "awaiting-review");
        assert.equal(after.approval, undefined);
        assert.ok(after.pageApprovedAt);
        assert.equal(h.events.length, 0, "nothing was announced");
        assert.match(
            succeeded(await h.call({ action: "status" })),
            /Approval: pending confirmation in the agent session/,
        );

        // A forged assertion, a cookie alone, or a tool parameter cannot approve either.
        const forged = await page.post("/api/approve/passkey", {
            id: "AAAA",
            response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" },
        });
        assert.equal(forged.status, 403, forged.body);
        for (const input of [
            { action: "approve" },
            { action: "start", approve: true },
            { action: "status", method: "passkey" },
        ]) {
            const refused = await h.call(input);
            assert.equal(refused.isError, true, JSON.stringify(input));
        }
        assert.equal((await page.review()).review.status, "awaiting-review");
        assert.equal(h.events.length, 0);
    });
});

describe("the wait", () => {
    test("a cancelled start stops waiting at once, keeps the review, and close stops the page", async () => {
        const h = harness();
        assert.match(succeeded(await h.call({ action: "status" })), /^No review is open\./);
        const controller = new AbortController();
        const waiting = h.call({ action: "start" }, { signal: controller.signal });
        const page = await Page.enter(await h.nextAddress());
        controller.abort();
        const cancelled = await waiting;
        assert.equal(cancelled.isError, true);
        noAddress(cancelled, page);
        const status = succeeded(await h.call({ action: "status" }));
        assert.match(status, /^Open: review .* \(round 1, branch\): waiting for the person\./);
        assert.match(status, /Page: not open\./);
        assert.match(
            succeeded(await h.call({ action: "close" })),
            /it is kept as closed\. The local review page is stopped\./,
        );
        // A stopped server refuses the connection; under load the closing socket may reset it instead. Either way nothing
        // answers.
        await assert.rejects(send(page.port, "GET", "/api/review", { cookie: page.cookie }), /ECONNREFUSED|ECONNRESET/);
        assert.match(succeeded(await h.call({ action: "close" })), /^No review is open/);
    });

    test("the open page hears each change; closing it ends the wait", async () => {
        const h = harness({ pageGoneMs: 50 });
        const first = h.call({ action: "start" });
        const page = await Page.enter(await h.nextAddress());
        const heard: string[] = [];
        const stream = httpRequest({
            host: "127.0.0.1",
            port: page.port,
            agent: false,
            path: "/api/events",
            headers: { host: `localhost:${page.port}`, cookie: page.cookie },
        });
        const connected = new Promise<void>((resolve) => {
            stream.on("response", (res) => {
                res.setEncoding("utf8");
                res.on("data", (chunk: string) => {
                    heard.push(chunk);
                    resolve();
                });
                res.on("error", () => undefined);
            });
        });
        stream.on("error", () => undefined);
        stream.end();
        await connected;
        await page.post("/api/ask", { comments: [{ body: "Why not floor?" }] });
        assert.match(succeeded(await first), /\[c1\] general: Why not floor\?/);
        const updates = () => heard.join("").split("event: review-updated").length - 1;
        await eventually(() => updates() >= 1, "the page to hear the comment");
        succeeded(
            await h.call({ action: "resolve", comment: "c1", resolution: "answered", note: "Round to nearest." }),
        );
        await eventually(() => updates() >= 2, "the page to hear the answer");
        // The page is open, so the next round does not open another one.
        const opened = h.opened.length;
        let waiting: () => void = () => undefined;
        const isWaiting = new Promise<void>((resolve) => {
            waiting = resolve;
        });
        const second = h.call({ action: "start" }, { progress: () => waiting() });
        await isWaiting;
        try {
            assert.equal(h.opened.length, opened, "no second page while one is open");
            await eventually(() => updates() >= 3, "the page to hear about the next round");
            const { review } = await page.review();
            assert.equal(review.iterations.length, 2);
            assert.equal(review.status, "awaiting-review");
        } finally {
            stream.destroy();
        }
        const r = await second;
        assert.equal((r.data as any).outcome, "page-closed");
        assert.match(succeeded(r), /The review page was closed\. .* stays open/);
    });

    test("an opener that fails is an error, and a scope with no changes is nothing to review", async () => {
        const h = harness();
        h.opens = false;
        const failed = await h.call({ action: "start" });
        assert.equal(failed.isError, true);
        assert.match(failed.text, /could not be opened in a browser/);
        noAddress(failed);
        const nothing = await h.call({ action: "start", scope: "staged" });
        assert.match(succeeded(nothing), /^Nothing to review: orders-api has no staged changes\./);
        git(h.repo, "checkout", "--quiet", "main");
        assert.match(
            succeeded(await h.call({ action: "start" })),
            /no unstaged changes/,
            "on main, unstaged is the default",
        );
    });
});

describe("the connector", () => {
    test("guards its folder from the agent's file tools, and checks its input before anyone is asked", async () => {
        const h = harness();
        const guarded = path.join(h.stateDir, "review");
        const entry = h.jig.protectedPaths.list().find((candidate) => candidate.path === guarded);
        assert.equal(entry?.kind, "guarded");
        for (const input of [
            { action: "resolve", comment: "c1" },
            { action: "resolve", comment: "../c1", resolution: "fixed", note: "x" },
            { action: "start", scope: "everything" },
            { action: "start", ticket: "not a ticket" },
            { action: "close", ticket: "ACME-1" },
        ]) {
            const refused = await h.call(input);
            assert.equal(refused.isError, true, JSON.stringify(input));
        }
        const none = await h.call({ action: "passkey" });
        assert.equal(none.isError, true);
        assert.match(none.text, /no passkey change waits/);
        assert.equal(h.asked.length, 0);
    });
});
