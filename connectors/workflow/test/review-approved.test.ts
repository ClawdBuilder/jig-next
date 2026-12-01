// A review approved in the review page, as `review-done` evidence: the workflow records it for the bound repositories the
// approval covers, at the commit it covers, and writes the holds again. A payload that is not a branch approval of a bound
// repository changes nothing: anyone in the runtime can publish an event.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { recordReviewApproval } from "@clawdbuilder/jig-workflow";
import { commit, git, harness, started, succeeded } from "./support.ts";
import type { Harness } from "./support.ts";

const REVIEWED = {
    name: "reviewed",
    match: { ticket: "^ACME-\\d+$" },
    stages: [{ id: "build", exit: ["review-done"] }, { id: "done" }],
    holds: [{ until: "review-done", calls: ["git push"] }],
};

const state = (h: Harness) =>
    JSON.parse(readFileSync(path.join(h.stateDir, "workflows", "ACME-1", "workflow.json"), "utf8"));

function approval(h: Harness, head: string, more: Record<string, unknown> = {}) {
    return {
        reviewId: "2026-12-01T10-00-00-000Z-abc123",
        scope: "branch",
        ticket: "ACME-1",
        repos: [{ root: h.repo, name: "orders-api", head }],
        covered: { [h.repo]: head },
        files: ["src/a.ts"],
        method: "passkey",
        ...more,
    };
}

describe("a review approved in the review page", () => {
    test("is review-done at the commit it covers, and lifts the hold until HEAD moves", async () => {
        const h = harness({ workflows: [REVIEWED] });
        await started(h);
        const head = git(h.repo, "rev-parse", "HEAD");
        const hold = () => h.holdsFile().holds.find((entry) => entry.until === "review-done");
        assert.deepEqual(hold()?.metAt, {});
        assert.deepEqual(await recordReviewApproval(h.jig, approval(h, head)), ["ACME-1"]);
        assert.deepEqual(state(h).reviews[h.repo], {
            head,
            at: state(h).reviews[h.repo].at,
            summary: "approved in review 2026-12-01T10-00-00-000Z-abc123",
        });
        assert.deepEqual(hold()?.metAt, { [h.repo]: head });
        assert.match(
            succeeded(await h.call({ action: "status", ticket: "ACME-1" })),
            /the person approved the change at [0-9a-f]{7}/,
        );
        commit(h.repo);
        assert.match(
            succeeded(await h.call({ action: "status", ticket: "ACME-1" })),
            /no approved review at [0-9a-f]{7} \(the last approval was at/,
        );
    });

    test("the connector hears the event on the runtime's bus", async () => {
        const h = harness({ workflows: [REVIEWED] });
        await started(h);
        const head = git(h.repo, "rev-parse", "HEAD");
        h.jig.events?.emit("jig:review-approved", approval(h, head));
        const until = Date.now() + 5000;
        while (state(h).reviews[h.repo] === undefined && Date.now() < until)
            await new Promise((r) => setTimeout(r, 10));
        assert.equal(state(h).reviews[h.repo]?.head, head);
    });

    test("anything but a branch approval of a bound repository with an exact commit changes nothing", async () => {
        const h = harness({ workflows: [REVIEWED] });
        await started(h);
        const head = git(h.repo, "rev-parse", "HEAD");
        const ignored = [
            approval(h, head, { scope: "unstaged" }),
            approval(h, head, { covered: {} }),
            approval(h, head, { covered: { [h.repo]: "HEAD" } }),
            approval(h, head, { covered: { "relative/path": head } }),
            approval(h, head, { covered: { [path.join(h.root, "elsewhere")]: head } }),
            approval(h, head, { ticket: "ACME-2" }),
            approval(h, head, { ticket: "../ACME-1" }),
            approval(h, head, { method: "agent" }),
            approval(h, head, { reviewId: "../../x" }),
            "approved",
            null,
        ];
        for (const payload of ignored)
            assert.deepEqual(await recordReviewApproval(h.jig, payload), [], JSON.stringify(payload));
        assert.deepEqual(state(h).reviews, {});
    });
});
