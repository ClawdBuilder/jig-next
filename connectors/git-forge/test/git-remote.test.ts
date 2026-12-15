// `git` tool (`fetch` and `push`) end to end through a real runtime over real git repositories (a bare remote and two
// local clones): reads without asking, fingerprinted push with upstream tracking, protected branches and branch-name
// rules, broken-config fail-closed, non-fast-forward refusal, fingerprint mismatch on moved HEAD/URL, and workflow holds.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createGitForgeConnector } from "@clawdbuilder/jig-git-forge";
import { checkWorkflowHolds, WORKFLOW_HOLDS_FILE } from "@clawdbuilder/jig-policy";
import { createRuntime } from "@clawdbuilder/jig-runtime";
import type { ApprovalRequest, ExecuteResult } from "@clawdbuilder/jig-runtime";
import { folder } from "./support.ts";

const SHA256 = /^[0-9a-f]{64}$/;

function runGit(cwd: string, args: readonly string[]): string {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        env: {
            PATH: process.env.PATH,
            HOME: cwd,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_AUTHOR_NAME: "Dev",
            GIT_AUTHOR_EMAIL: "dev@example.com",
            GIT_COMMITTER_NAME: "Dev",
            GIT_COMMITTER_EMAIL: "dev@example.com",
        },
    }).trim();
}

function realBench(settings: unknown = {}) {
    const root = folder();
    const remote = path.join(root, "remote.git");
    const repo = path.join(root, "orders-api");
    const peer = path.join(root, "peer");
    const configDir = path.join(root, "config");
    const stateDir = path.join(root, "state");
    for (const dir of [remote, repo, peer, configDir, stateDir]) mkdirSync(dir, { recursive: true });
    runGit(remote, ["init", "--bare", "--quiet", "--initial-branch=main"]);
    runGit(repo, ["init", "--quiet", "--initial-branch=main"]);
    runGit(repo, ["remote", "add", "origin", remote]);
    writeFileSync(path.join(repo, "README.md"), "start\n");
    runGit(repo, ["add", "README.md"]);
    runGit(repo, ["commit", "--quiet", "-m", "init"]);
    runGit(repo, ["push", "--quiet", "-u", "origin", "main"]);
    runGit(peer, ["clone", "--quiet", remote, "."]);
    writeFileSync(path.join(configDir, "jig.json"), JSON.stringify(settings));

    const asked: ApprovalRequest[] = [];
    let person: (request: ApprovalRequest) => "allow" | "decline" = () => "allow";
    let calls = 0;
    const runtime = createRuntime({
        cwd: realpathSync(repo),
        configDir,
        stateDir,
        home: root,
        env: { PATH: process.env.PATH, HOME: root },
        connectors: [createGitForgeConnector()],
        askApproval: async (request) => {
            asked.push(request);
            return person(request);
        },
    });
    const call = (input: Record<string, unknown>, cwd = realpathSync(repo)): Promise<ExecuteResult> =>
        runtime.executeCall({ callId: `git-${++calls}`, tool: "git", input, cwd });
    return {
        root,
        remote: realpathSync(remote),
        repo: realpathSync(repo),
        peer: realpathSync(peer),
        stateDir,
        asked,
        setPerson(fn: (request: ApprovalRequest) => "allow" | "decline") {
            person = fn;
        },
        call,
    };
}

describe("git tool (real bare remote)", () => {
    test("fetch reads without asking and updates remote tracking refs without changing local HEAD", async () => {
        const b = realBench();
        runGit(b.peer, ["checkout", "--quiet", "-b", "feature/ACME-9"]);
        writeFileSync(path.join(b.peer, "note.txt"), "peer work\n");
        runGit(b.peer, ["add", "note.txt"]);
        runGit(b.peer, ["commit", "--quiet", "-m", "ACME-9 peer commit"]);
        const peerHead = runGit(b.peer, ["rev-parse", "HEAD"]);
        runGit(b.peer, ["push", "--quiet", "origin", "feature/ACME-9"]);

        const before = runGit(b.repo, ["rev-parse", "HEAD"]);
        const fetched = await b.call({ action: "fetch", branch: "feature/ACME-9" });
        assert.equal(fetched.isError, false, fetched.text);
        assert.equal(b.asked.length, 0);
        assert.match(
            fetched.text,
            new RegExp(
                `Fetched feature/ACME-9 from origin in orders-api \\(origin/feature/ACME-9 at ${peerHead.slice(0, 7)}\\)`,
            ),
        );
        assert.equal(runGit(b.repo, ["rev-parse", "refs/remotes/origin/feature/ACME-9"]), peerHead);
        assert.equal(runGit(b.repo, ["rev-parse", "HEAD"]), before);
    });

    test("push asks with fingerprinted preview, sets upstream tracking, and skips when already up to date", async () => {
        const b = realBench({
            git: {
                protected: ["main", "develop"],
                branchName: { formats: ["feature/{ticket}"] },
                ticketKeys: ["ACME"],
            },
        });
        runGit(b.repo, ["checkout", "--quiet", "-b", "feature/ACME-12"]);
        writeFileSync(path.join(b.repo, "work.txt"), "done\n");
        runGit(b.repo, ["add", "work.txt"]);
        runGit(b.repo, ["commit", "--quiet", "-m", "ACME-12 add work"]);
        const localHead = runGit(b.repo, ["rev-parse", "HEAD"]);

        b.setPerson(() => "decline");
        const declined = await b.call({ action: "push" });
        assert.equal(declined.errorKind, "declined");
        assert.equal(b.asked.length, 1);
        assert.match(b.asked[0]?.preview.fingerprint ?? "", SHA256);
        assert.match(b.asked[0]?.preview.body ?? "", /Branch: feature\/ACME-12 -> origin\/feature\/ACME-12/);
        assert.match(b.asked[0]?.preview.body ?? "", /ACME-12 add work/);
        assert.equal(runGit(b.remote, ["branch", "--list", "feature/ACME-12"]), "");

        b.setPerson(() => "allow");
        const pushed = await b.call({ action: "push" });
        assert.equal(pushed.isError, false, pushed.text);
        assert.match(
            pushed.text,
            new RegExp(
                `^Pushed feature/ACME-12 \\(${localHead.slice(0, 7)}\\) to origin from orders-api \\(upstream set to origin/feature/ACME-12\\)\\.`,
            ),
        );
        assert.equal(runGit(b.remote, ["rev-parse", "refs/heads/feature/ACME-12"]), localHead);
        assert.equal(runGit(b.repo, ["rev-parse", "--abbrev-ref", "@{u}"]), "origin/feature/ACME-12");

        const again = await b.call({ action: "push" });
        assert.equal(again.isError, false, again.text);
        assert.match(again.text, /already at .*; nothing to push/);
    });

    test("push refuses protected branches, bad new branch names, broken git config and non-fast-forward updates before asking", async () => {
        const b = realBench({
            git: {
                protected: ["main", "release/*"],
                branchName: { formats: ["feature/{ticket}"] },
                ticketKeys: ["ACME"],
            },
        });
        const prot = await b.call({ action: "push" });
        assert.equal(prot.errorKind, "invalid");
        assert.match(prot.text, /branch "main" is protected/);
        assert.equal(b.asked.length, 0);

        runGit(b.repo, ["checkout", "--quiet", "-b", "misc-branch"]);
        const badName = await b.call({ action: "push" });
        assert.equal(badName.errorKind, "invalid");
        assert.match(badName.text, /branch name/i);
        assert.equal(b.asked.length, 0);

        // Broken git section fails closed on push.
        const broken = realBench({ git: { protected: "not-a-list" } });
        runGit(broken.repo, ["checkout", "--quiet", "-b", "feature/ACME-1"]);
        const closed = await broken.call({ action: "push" });
        assert.equal(closed.errorKind, "invalid");
        assert.match(closed.text, /git section of jig\.json has problems/);
        assert.equal(broken.asked.length, 0);

        // Diverged remote branch is refused (never force push).
        runGit(b.peer, ["checkout", "--quiet", "-b", "feature/ACME-20"]);
        writeFileSync(path.join(b.peer, "p.txt"), "peer\n");
        runGit(b.peer, ["add", "p.txt"]);
        runGit(b.peer, ["commit", "--quiet", "-m", "peer commit"]);
        runGit(b.peer, ["push", "--quiet", "origin", "feature/ACME-20"]);
        runGit(b.repo, ["checkout", "--quiet", "-b", "feature/ACME-20", "main"]);
        writeFileSync(path.join(b.repo, "l.txt"), "local\n");
        runGit(b.repo, ["add", "l.txt"]);
        runGit(b.repo, ["commit", "--quiet", "-m", "local commit"]);
        await b.call({ action: "fetch", branch: "feature/ACME-20" });
        const diverged = await b.call({ action: "push" });
        assert.equal(diverged.errorKind, "invalid");
        assert.match(diverged.text, /not an ancestor.*force push is never allowed/);
        assert.equal(b.asked.length, 0);
    });

    test("push refuses if HEAD moves between preview and approval, and honours workflow holds on git push", async () => {
        const b = realBench();
        runGit(b.repo, ["checkout", "--quiet", "-b", "feature/ACME-30"]);
        writeFileSync(path.join(b.repo, "a.txt"), "v1\n");
        runGit(b.repo, ["add", "a.txt"]);
        runGit(b.repo, ["commit", "--quiet", "-m", "v1"]);

        b.setPerson(() => {
            writeFileSync(path.join(b.repo, "a.txt"), "v2\n");
            runGit(b.repo, ["add", "a.txt"]);
            runGit(b.repo, ["commit", "--quiet", "-m", "v2"]);
            return "allow";
        });
        const moved = await b.call({ action: "push" });
        assert.equal(moved.errorKind, "refused");
        assert.match(moved.text, /git push: changed since the preview/);
        assert.equal(runGit(b.remote, ["branch", "--list", "feature/ACME-30"]), "");

        // Workflow hold on "git push" matches tool "git" action "push" in workflow-holds.json.
        writeFileSync(
            path.join(b.stateDir, WORKFLOW_HOLDS_FILE),
            JSON.stringify({
                version: 1,
                holds: [
                    {
                        ticket: "ACME-30",
                        workflow: "feature",
                        stage: "build",
                        until: "tests-pass-at-head",
                        calls: ["git push"],
                        repos: [b.repo],
                    },
                ],
            }),
        );
        const held = checkWorkflowHolds(
            { kind: "tool.call", rawTool: "git", input: { action: "push" }, cwd: b.repo },
            { stateDir: b.stateDir, cwd: b.repo, home: b.root, action: "push" },
        );
        assert.equal(held?.decision, "deny");
        assert.match(held?.reason ?? "", /held by workflow feature on ACME-30/);
    });
});
