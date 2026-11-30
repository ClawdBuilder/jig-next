// `pr` and `release` from start to end through a real runtime: reads, the question a write asks, the fingerprint that
// has to hold, GitLab routing and that no credential in an address comes out.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fail, githubForge, harness, HEAD, json, MOVED, newWorld, ok, PR } from "./support.ts";
import type { World } from "./support.ts";

function github(settings?: unknown) {
    const world = newWorld();
    world.forge = githubForge();
    return harness(world, settings);
}

const sent = (world: World, start: string) => world.runs.filter((run) => run.args.join(" ").startsWith(start));
const SHA256 = /^[0-9a-f]{64}$/;

describe("pr on GitHub", () => {
    test("view and list read without asking", async () => {
        const made = github();
        const view = await made.call("pr", { action: "view", number: 7 });
        assert.equal(view.isError, false, view.text);
        assert.match(view.text, /^PR #7 Round the totals \[open\] by @dev in orders-api\n/);
        assert.match(view.text, /checks: 1 pass, 0 fail, 0 pending, 0 skipped/);
        assert.deepEqual(view.facts, { pr: 7 });
        const list = await made.call("pr", { action: "list" });
        assert.match(list.text, /orders-api: 1 pull request\n#7 open feature\/totals -> main/);
        assert.equal(made.asked.length, 0);
        const [first] = made.world.runs;
        assert.deepEqual(first?.args.slice(-2), ["-R", "acme/orders-api"]);
        assert.equal(first?.options.cwd, made.world.root);
    });

    test("input the schema would refuse is refused without it too, and nothing is run", async () => {
        const made = github();
        for (const input of [
            { action: "list", state: "everything" },
            { action: "view", number: -1 },
            { action: "view", extra: true },
            { action: "watch" },
        ]) {
            const result = await made.call("pr", input);
            assert.equal(result.isError, true, JSON.stringify(input));
        }
        const option = await made.call("release", { action: "tags", pattern: "-d" });
        assert.match(option.text, /pattern must be a glob/);
        assert.equal(made.world.runs.length, 0);
    });

    test("create asks with the whole text as Markdown and a fingerprint, then sends it once", async () => {
        const made = github();
        const input = { action: "create", title: "Round the totals", body: "## What\n\nRounds totals." };
        const result = await made.call("pr", input);
        assert.equal(result.isError, false, result.text);
        assert.match(result.text, /Created pull request #7 feature\/totals -> main/);
        const [question] = made.asked;
        assert.equal(question?.kind, "review");
        assert.equal(question?.preview.format, "markdown");
        assert.equal(question?.preview.body, "# Round the totals\n\n## What\n\nRounds totals.");
        assert.match(question?.preview.fingerprint ?? "", SHA256);
        assert.match(question?.preview.summary ?? "", /in orders-api \(acme\/orders-api\)$/);
        const [create, ...more] = sent(made.world, "pr create");
        assert.equal(more.length, 0);
        assert.equal(create?.options.input, input.body);
    });

    test("create without a body names the template to fill in, and asks nobody", async () => {
        const made = github();
        const result = await made.call("pr", { action: "create", title: "Round the totals" });
        assert.equal(result.errorKind, "invalid");
        assert.match(result.text, /pr create needs body/);
        assert.equal(made.asked.length, 0);
    });

    test("comment asks first, and a decline sends nothing", async () => {
        const made = github();
        made.person = () => "decline";
        const refused = await made.call("pr", { action: "comment", number: 7, body: "Looks right." });
        assert.equal(refused.errorKind, "declined");
        assert.equal(sent(made.world, "pr comment").length, 0);
        made.person = () => "allow";
        const done = await made.call("pr", { action: "comment", number: 7, body: "Looks right." });
        assert.match(done.text, /^Commented on pull request #7 in orders-api: https:/);
        assert.equal(made.asked.at(-1)?.preview.body, "Looks right.");
    });

    test("merge is pinned to the head that was shown", async () => {
        const made = github();
        const result = await made.call("pr", { action: "merge", number: 7, method: "squash" });
        assert.equal(result.isError, false, result.text);
        assert.match(made.asked[0]?.preview.body ?? "", /It merges only while the head is still 1a1a1a1\./);
        const [merge] = sent(made.world, "pr merge");
        assert.deepEqual(merge?.args.slice(3, 6), ["--squash", "--match-head-commit", HEAD]);
    });

    test("refuses to merge when the head moved while the person was reading", async () => {
        const world = newWorld();
        let head = HEAD;
        world.forge = githubForge(() => ({ ...PR, headRefOid: head }));
        const made = harness(world);
        made.person = () => {
            head = MOVED;
            return "allow";
        };
        const result = await made.call("pr", { action: "merge", number: 7, method: "merge" });
        assert.match(result.text, /pr merge: changed since the preview\. Nothing was changed/);
        assert.equal(result.outcome, "blocked");
        assert.equal(result.errorKind, "refused");
        assert.equal(sent(world, "pr merge").length, 0);
    });

    test("refuses a write when origin moved to another repository after the preview", async () => {
        const made = github();
        made.person = () => {
            made.world.origin = "https://github.com/other/elsewhere.git";
            return "allow";
        };
        const result = await made.call("pr", { action: "comment", number: 7, body: "For this repository." });
        assert.match(result.text, /changed since the preview/);
        assert.equal(sent(made.world, "pr comment").length, 0);
    });

    test("a lost reply is checked once and never sent again", async () => {
        const world = newWorld();
        const forge = githubForge();
        let state = "OPEN";
        world.forge = (file, line, options) => {
            if (!line.startsWith("pr merge")) {
                return line.startsWith("pr view 7 --json state,") ? json({ state }) : forge(file, line, options);
            }
            state = "MERGED";
            return fail("HTTP 502: Bad Gateway");
        };
        const result = await harness(world).call("pr", { action: "merge", number: 7, method: "merge" });
        assert.match(result.text, /one check shows it went through\. Nothing was sent twice/);
        assert.equal(sent(world, "pr merge").length, 1);
    });

    test("uses the gh account git.accounts names, and Jig attaches its token", async () => {
        const made = github({ git: { accounts: { "github.com:acme/*": "acme-work" } } });
        await made.call("pr", { action: "view", number: 7 });
        assert.deepEqual(made.world.runs[0]?.options.credential, {
            program: "gh",
            account: "acme-work",
            host: "github.com",
        });
    });

    test("never reads a template through a link that leaves the repository", async () => {
        const { symlinkSync, writeFileSync } = await import("node:fs");
        const made = github();
        const outside = `${made.world.root}-outside.md`;
        writeFileSync(outside, "private notes");
        symlinkSync(outside, `${made.world.root}/pull_request_template.md`);
        const result = await made.call("pr", { action: "create", title: "Round the totals" });
        assert.doesNotMatch(result.text, /private notes/);
    });
});

describe("release on GitHub", () => {
    test("releases lists and shows one without asking", async () => {
        const made = github();
        const list = await made.call("release", { action: "releases" });
        assert.match(list.text, /orders-api: 1 release\nv1\.1\.0 {2}2026-01-02 {2}latest/);
        const view = await made.call("release", { action: "releases", tag: "v1.1.0" });
        assert.match(view.text, /^Release v1\.1\.0 "Totals", published 2026-01-02, target main\n/);
        assert.equal(made.asked.length, 0);
    });

    test("release_create asks with the notes and a fingerprint", async () => {
        const made = github();
        const result = await made.call("release", { action: "release_create", tag: "v1.2.0", notes: "- totals" });
        assert.equal(result.isError, false, result.text);
        assert.match(result.text, /Created the release v1\.2\.0 in acme\/orders-api: https:/);
        assert.equal(made.asked[0]?.preview.body, "# v1.2.0\n\n- totals");
        assert.match(made.asked[0]?.preview.fingerprint ?? "", SHA256);
        assert.equal(sent(made.world, "release create")[0]?.options.input, "- totals");
    });

    test("tag_push refuses when where git would push changed after the preview", async () => {
        const made = github();
        made.person = () => {
            made.world.pushUrl = "https://github.com/other/elsewhere.git";
            return "allow";
        };
        const result = await made.call("release", { action: "tag_push", tag: "v1.2.0" });
        assert.match(result.text, /release tag_push: changed since the preview/);
    });
});

const MR = {
    iid: 5,
    title: "Round the totals",
    state: "opened",
    source_branch: "feature/totals",
    target_branch: "main",
    sha: HEAD,
    detailed_merge_status: "mergeable",
    web_url: "https://gitlab.com/platform/payments/orders-api/-/merge_requests/5",
};

describe("GitLab", () => {
    function gitlab() {
        const world = newWorld("https://gitlab.com/platform/payments/orders-api.git");
        const project = "projects/platform%2Fpayments%2Forders-api";
        world.forge = (file, line) => {
            if (file !== "glab") return undefined;
            if (line === `api --hostname gitlab.com ${project}/merge_requests/5`) return json(MR);
            if (line.endsWith(`-X POST --input - ${project}/merge_requests/5/notes`)) return json({ id: 31 });
            if (line.endsWith(`-X PUT --input - ${project}/merge_requests/5/merge`)) {
                return json({ ...MR, state: "merged" });
            }
            if (line.includes(`${project}/releases?`)) return json([{ tag_name: "v1.1.0" }]);
            return undefined;
        };
        return harness(world);
    }

    test("origin routes pr and release to glab, with no other word from the call", async () => {
        const made = gitlab();
        const view = await made.call("pr", { action: "view", number: 5 });
        assert.match(view.text, /^MR !5 Round the totals \[opened\] in orders-api\n/);
        const releases = await made.call("release", { action: "releases" });
        assert.match(releases.text, /orders-api: 1 release\nv1\.1\.0/);
        assert.deepEqual([...new Set(made.world.runs.map((run) => run.file))], ["glab"]);
        assert.ok(made.world.runs.every((run) => run.options.cwd === made.world.root));
    });

    test("a comment and a merge ask, and send exactly the JSON that was shown", async () => {
        const made = gitlab();
        const comment = await made.call("pr", { action: "comment", number: 5, body: "Looks right." });
        assert.match(comment.text, /Commented on merge request !5 .*#note_31$/);
        const merge = await made.call("pr", { action: "merge", number: 5, method: "squash" });
        assert.match(merge.text, /^Merged merge request !5 into main/);
        assert.equal(made.asked.length, 2);
        for (const question of made.asked) assert.match(question.preview.fingerprint ?? "", SHA256);
        assert.deepEqual(
            made.world.runs.flatMap((run) => (run.options.input ? [JSON.parse(run.options.input)] : [])),
            [{ body: "Looks right." }, { sha: HEAD, squash: true }],
        );
    });

    test("what GitLab does not do is refused before anyone is asked", async () => {
        const made = gitlab();
        const rebase = await made.call("pr", { action: "merge", number: 5, method: "rebase" });
        assert.equal(rebase.errorKind, "invalid");
        const draft = await made.call("release", { action: "release_create", tag: "v2.0.0", draft: true });
        assert.match(draft.text, /GitLab has no draft releases/);
        assert.equal(made.asked.length, 0);
    });
});

describe("a credential in an address", () => {
    const secret = ["hunter", "2value", "9f8e7d"].join("");
    const address = (host: string) => ["https://", "robot", ":", secret, "@", host, "/acme/orders-api.git"].join("");

    test("comes out of no result, question or record", async () => {
        const world = newWorld(address("github.com"));
        world.forge = (file, line) => {
            if (line.startsWith("pr view")) return fail(`could not read ${world.origin}: HTTP 403`);
            return githubForge()(file, line, {});
        };
        const made = harness(world);
        const failed = await made.call("pr", { action: "view", number: 7 });
        assert.equal(failed.isError, true);
        assert.match(failed.text, /could not read https:\/\/github\.com\/acme\/orders-api\.git/);
        made.person = () => "decline";
        await made.call("release", { action: "tag_push", tag: "v1.2.0" });
        assert.match(made.asked[0]?.preview.body ?? "", /To: https:\/\/github\.com\//);
        const everything = [failed.text, JSON.stringify(made.asked), made.records()].join("\n");
        assert.ok(!everything.includes(secret), everything);
        assert.ok(!JSON.stringify(world.runs).includes(secret), "no program is given it");
    });

    test("never reaches the model from an unknown host either", async () => {
        const made = harness(newWorld(address("code.example.com")));
        const result = await made.call("pr", { action: "list" });
        assert.match(result.text, /origin of orders-api is on code\.example\.com, which Jig does not know/);
        assert.ok(!result.text.includes(secret));
        assert.equal(made.world.runs.length, 0);
    });

    test("an ssh alias is resolved by ssh -G, and gh is told the real host", async () => {
        const world = newWorld("git@work-alias:acme/orders-api.git");
        const forge = githubForge();
        world.forge = (file, line, options) =>
            file === "ssh" ? ok("user git\nhostname github.com\n") : forge(file, line, options);
        const result = await harness(world).call("pr", { action: "view", number: 7 });
        assert.equal(result.isError, false, result.text);
        assert.ok(!JSON.stringify(world.runs.filter((run) => run.file === "gh")).includes("work-alias"));
    });
});
