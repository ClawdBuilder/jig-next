// The conditions that look past the branch: `pull-request-merged` (`gh` says MERGED, and a merge stands when the person goes
// back to main or commits again) and `ticket-closed` (the issue tracker's status category is done, read through Jig's HTTP
// with a credential reference, never a credential), and the ticket's status the workflow keeps for the workbench.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import type { ConnectorModule, HttpRequest, HttpResponse } from "@clawdbuilder/jig-protocol";
import { HttpError } from "@clawdbuilder/jig-runtime";
import { commit, git, harness, ok, started, succeeded } from "./support.ts";
import type { Harness } from "./support.ts";

const SHIP = {
    name: "ship",
    match: { ticket: "^ACME-\\d+$" },
    branch: "feature/{ticket}",
    stages: [{ id: "merge", exit: ["pull-request-merged"] }, { id: "close", exit: ["ticket-closed"] }, { id: "done" }],
    holds: [
        { until: "pull-request-merged", calls: ["git push"] },
        { until: "ticket-closed", calls: ["pr create"] },
    ],
};

/** The `jira` section belongs to the jira connector; a stand-in registers it here, as the git section's is in workflow.test.ts. */
const jiraSection: ConnectorModule = {
    name: "jira",
    version: "0.0.0",
    tools: [],
    sections: [{ name: "jira", validate: () => [] }],
};
const JIRA = { site: "https://jira.example.com", auth: { token: "pass:work/jira-token" } };

const stateFile = (h: Harness) => path.join(h.stateDir, "workflows", "ACME-1", "workflow.json");
const state = (h: Harness) => JSON.parse(readFileSync(stateFile(h), "utf8"));
const MERGED_AT = "2026-03-04T05:06:07Z";

/** A `gh pr view` answer for the ticket's branch. */
function pullRequest(h: Harness, answer: () => Record<string, unknown> | undefined): void {
    h.gh = (line) => {
        if (!line.startsWith("pr view ")) return undefined;
        const pr = answer();
        const branch = line.split(" ")[2];
        return pr === undefined
            ? { code: 1, stdout: "", stderr: `no pull requests found for branch "${branch}"`, timedOut: false }
            : ok(JSON.stringify(pr));
    };
}

const merged = (head: string) => ({
    number: 7,
    state: "MERGED",
    isDraft: false,
    url: "https://github.com/acme/orders-api/pull/7",
    headRefOid: head,
    mergedAt: MERGED_AT,
    statusCheckRollup: [],
});

describe("pull-request-merged", () => {
    test("is met when gh says MERGED, asks gh for mergedAt, and saves the reading", async () => {
        const h = harness({ workflows: [SHIP] });
        await started(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        const head = commit(h.repo);
        let pr: Record<string, unknown> | undefined;
        pullRequest(h, () => pr);

        assert.match(
            succeeded(await h.call({ action: "status", ticket: "ACME-1" })),
            /pull-request-merged: NOT MET\n {4}orders-api: no pull request for feature\/ACME-1/,
        );
        pr = { ...merged(head), state: "OPEN", mergedAt: null };
        assert.match(
            succeeded(await h.call({ action: "status", ticket: "ACME-1" })),
            /pull-request-merged: NOT MET\n {4}orders-api: pull request #7 is open, not merged/,
        );
        pr = { ...merged(head), state: "CLOSED", mergedAt: null };
        assert.match(
            succeeded(await h.call({ action: "status", ticket: "ACME-1" })),
            /orders-api: pull request #7 is closed without a merge, not merged/,
        );

        pr = merged(head);
        const text = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(text, /pull-request-merged: met\n {4}orders-api: pull request #7 was merged on 2026-03-04/);
        assert.match(h.ghRuns.at(-1)?.args.join(" ") ?? "", /--json [^ ]*mergedAt/);
        assert.equal(state(h).pullRequests[h.repo].pr.state, "MERGED");
        assert.equal(state(h).pullRequests[h.repo].pr.mergedAt, MERGED_AT);
        // Nothing is held for a merge that happened.
        assert.equal(h.holdsFile().holds.filter((hold) => hold.until === "pull-request-merged").length, 0);
    });

    test("is not about HEAD: a new commit does not undo a merge", async () => {
        const h = harness({ workflows: [SHIP] });
        await started(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        pullRequest(h, () => merged(git(h.repo, "rev-parse", "HEAD")));
        succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
        assert.equal(state(h).stage, "close");

        commit(h.repo);
        // `back` writes the holds again from the stored readings alone, with no read of gh.
        succeeded(await h.call({ action: "back", ticket: "ACME-1", stage: "merge" }));
        assert.equal(h.holdsFile().holds.filter((hold) => hold.until === "pull-request-merged").length, 0);
    });

    test("a merge read earlier stands when the repository is back on main", async () => {
        const h = harness({ workflows: [SHIP] });
        await started(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        const head = commit(h.repo);
        pullRequest(h, () => (git(h.repo, "branch", "--show-current") === "main" ? undefined : merged(head)));
        succeeded(await h.call({ action: "status", ticket: "ACME-1" }));

        git(h.repo, "checkout", "--quiet", "main");
        const text = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(
            text,
            /pull-request-merged: met\n {4}orders-api: pull request #7 was merged on 2026-03-04 \(feature\/ACME-1; the repository is on main now\)/,
        );
        // The reading of main (no pull request) did not replace the merge.
        assert.equal(state(h).pullRequests[h.repo].branch, "feature/ACME-1");
        assert.match(text, /pull request #7 merged/);
        assert.match(
            succeeded(await h.call({ action: "advance", ticket: "ACME-1" })),
            /^Moved ACME-1 from merge to close/,
        );
    });

    test("a pull request that cannot be read is not a merge", async () => {
        const h = harness({ workflows: [SHIP] });
        await started(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        h.gh = () => ({ code: 1, stdout: "", stderr: "HTTP 502: bad gateway", timedOut: false });
        assert.match(
            succeeded(await h.call({ action: "status", ticket: "ACME-1" })),
            /pull-request-merged: NOT MET\n {4}orders-api: cannot read the pull request \(gh pr view failed: HTTP 502/,
        );
    });
});

type Reply = HttpResponse | Error;
const answer = (status: number, body: unknown): HttpResponse => ({
    status,
    headers: {},
    cookies: [],
    body: typeof body === "string" ? body : JSON.stringify(body),
    bytes: 0,
    truncated: false,
    binary: false,
});
const issue = (name: string, category: string) => ({ fields: { status: { name, statusCategory: { key: category } } } });

/** Makes `jig.http.request` answer from `reply`, and keeps what was asked. */
function jira(h: Harness, reply: () => Reply): HttpRequest[] {
    const asked: HttpRequest[] = [];
    (h.jig.http as { request: unknown }).request = async (request: HttpRequest) => {
        asked.push(request);
        const given = reply();
        if (given instanceof Error) throw given;
        return given;
    };
    return asked;
}

describe("ticket-closed", () => {
    test("reads the status category through Jig's HTTP with a reference, compares the category, and keeps the reading", async () => {
        const h = harness({ workflows: [SHIP], connectors: [jiraSection], settings: { jira: JIRA } });
        let resolved = 0;
        (h.jig.secrets as { resolve: unknown }).resolve = async () => {
            resolved++;
            return "never-seen";
        };
        let reply: Reply = answer(200, issue("In Progress", "indeterminate"));
        const asked = jira(h, () => reply);
        await started(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        writeFileSync(stateFile(h), JSON.stringify({ ...state(h), stage: "close" }));

        let text = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(text, /Ticket status: In Progress, read just now/);
        assert.match(
            text,
            /ticket-closed: NOT MET\n {4}ACME-1 is not done in the issue tracker \(In Progress, read just now\)/,
        );
        const [request] = asked;
        assert.equal(request?.url, "https://jira.example.com/rest/api/2/issue/ACME-1?fields=status");
        assert.equal(request?.method, "GET");
        assert.equal(request?.system, "jira");
        // The connector names where the credential is; Jig reads it. This connector never asked for it.
        assert.deepEqual(request?.auth, { bearer: "pass:work/jira-token" });
        assert.equal(resolved, 0);
        assert.equal(JSON.stringify(request).includes("never-seen"), false);
        assert.equal(state(h).ticketStatus.name, "In Progress");
        assert.equal(state(h).ticketStatus.category, "indeterminate");
        assert.equal(h.holdsFile().holds.filter((hold) => hold.until === "ticket-closed").length, 1);

        // Names differ by site: the category decides.
        for (const name of ["Closed", "Done", "Resolved", "Fertig"]) {
            reply = answer(200, issue(name, "done"));
            text = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
            assert.match(text, new RegExp(`Ticket status: ${name} \\(done\\), read just now`));
            assert.match(text, /ticket-closed: met\n {4}ACME-1 is done in the issue tracker/);
            assert.equal(state(h).ticketStatus.name, name);
        }
        assert.equal(h.holdsFile().holds.filter((hold) => hold.until === "ticket-closed").length, 0);
        assert.match(
            succeeded(await h.call({ action: "advance", ticket: "ACME-1" })),
            /^Moved ACME-1 from close to done/,
        );
    });

    test("a failed read keeps the name and category with the error; one that works clears it", async () => {
        const h = harness({ workflows: [SHIP], connectors: [jiraSection], settings: { jira: JIRA } });
        let reply: Reply = new HttpError("timeout", "the time ran out", true);
        jira(h, () => reply);
        await started(h);
        writeFileSync(stateFile(h), JSON.stringify({ ...state(h), stage: "close" }));

        // No reading yet, and the first attempt fails: nothing is stored, and the reply says why.
        let text = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(text, /Ticket status: not read \(Jira did not answer within 10 s\)/);
        assert.match(
            text,
            /ticket-closed: NOT MET\n {4}cannot read the status of ACME-1: Jira did not answer within 10 s/,
        );
        assert.equal(state(h).ticketStatus, undefined);

        reply = answer(200, issue("Closed", "done"));
        succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        const first = state(h).ticketStatus;
        assert.equal(first.name, "Closed");
        assert.equal(first.error, undefined);

        // The earlier answer was done, and the latest attempt failed: the name stays for the workbench, the condition fails closed.
        reply = answer(503, "<html>down</html>");
        text = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(text, /Ticket status: Closed \(done\), read just now; the latest read failed: Jira said 503/);
        assert.match(
            text,
            /ticket-closed: NOT MET\n {4}cannot read the status of ACME-1: Jira said 503.*\(the last read, just now, said Closed\)/,
        );
        const after = state(h).ticketStatus;
        assert.deepEqual([after.name, after.category, after.at], ["Closed", "done", first.at]);
        assert.match(after.error, /^Jira said 503/);
        // The holds file is written from the stored reading, which records the failure, so the condition is still unmet.
        assert.equal(h.holdsFile().holds.filter((hold) => hold.until === "ticket-closed").length, 1);

        reply = answer(200, issue("Closed", "done"));
        succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.equal(state(h).ticketStatus.error, undefined);
        assert.equal(h.holdsFile().holds.filter((hold) => hold.until === "ticket-closed").length, 0);
    });

    test("with no jira section the condition says so and is not met, and nothing is sent", async () => {
        const h = harness({ workflows: [SHIP] });
        const asked = jira(h, () => answer(200, issue("Closed", "done")));
        await started(h);
        writeFileSync(stateFile(h), JSON.stringify({ ...state(h), stage: "close" }));
        const text = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(
            text,
            /ticket-closed: NOT MET\n {4}cannot read the status of ACME-1: Jira is not set up: jig.json has no jira section/,
        );
        assert.doesNotMatch(text, /Ticket status:/);
        assert.equal(asked.length, 0);
        assert.equal(state(h).ticketStatus, undefined);
        const refused = await h.call({ action: "advance", ticket: "ACME-1" });
        assert.match(refused.text, /stays at close: not every exit condition is met/);
    });

    test("without a read yet, a hold on the condition waits for workflow status", async () => {
        const h = harness({ workflows: [SHIP], connectors: [jiraSection], settings: { jira: JIRA } });
        const asked = jira(h, () => answer(200, issue("Closed", "done")));
        await started(h);
        // `start` and `bind` write the holds from stored readings and never read the tracker.
        assert.equal(asked.length, 0);
        assert.equal(h.holdsFile().holds.filter((hold) => hold.until === "ticket-closed").length, 1);
    });
});
