// Workflow holds read across processes: the file the workflow connector writes in Jig's state folder, matched against
// file writes, shell commands and tool calls, failing closed when the file cannot be read, and through `evaluateOperation`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
    checkWorkflowHolds,
    defaultProtectedPaths,
    evaluateOperation,
    headOf,
    loadPolicyConfig,
    readWorkflowHolds,
    WORKFLOW_HOLDS_FILE,
    workflowFolders,
    workflowTicketsDir,
} from "@clawdbuilder/jig-policy";
import type { ActiveWorkflowHold, WorkflowHoldsContext } from "@clawdbuilder/jig-policy";
import type { Operation } from "@clawdbuilder/jig-protocol";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "jig-policy-holds-")));
after(() => rmSync(root, { recursive: true, force: true }));

const home = path.join(root, "home");
const workspace = path.join(home, "work");
const repo = path.join(workspace, "orders-api");
const other = path.join(workspace, "billing");
const tickets = path.join(home, "tickets", "ACME-123");
for (const folder of [path.join(repo, ".git"), path.join(repo, "src"), path.join(other, ".git"), tickets]) {
    mkdirSync(folder, { recursive: true });
}

let count = 0;
/** A state folder of its own, with these holds written in it. */
function stateWith(holds: readonly ActiveWorkflowHold[] | string | undefined): string {
    const state = path.join(root, `state-${++count}`);
    mkdirSync(state, { recursive: true });
    if (holds !== undefined) {
        const text = typeof holds === "string" ? holds : JSON.stringify({ version: 1, holds });
        writeFileSync(path.join(state, WORKFLOW_HOLDS_FILE), text);
    }
    return state;
}

const hold = (over: Partial<ActiveWorkflowHold> = {}): ActiveWorkflowHold => ({
    ticket: "ACME-123",
    workflow: "feature",
    stage: "build",
    until: "plan-approved",
    calls: ["git commit", "git push", "write", "edit"],
    repos: [repo],
    ...over,
});

const write = (file: string, rawTool = "Write"): Operation => ({ kind: "file.write", rawTool, path: file });
const shell = (command: string, cwd = workspace): Operation => ({ kind: "shell.exec", rawTool: "Bash", command, cwd });
const tool = (rawTool: string, input: Record<string, unknown>, cwd = repo): Operation => ({
    kind: "tool.call",
    rawTool,
    input,
    cwd,
});

function check(op: Operation, state: string, over: Partial<WorkflowHoldsContext> = {}) {
    return checkWorkflowHolds(op, { stateDir: state, cwd: workspace, home, ...over });
}

describe("reading the holds file", () => {
    test("a missing file holds nothing", () => {
        const state = stateWith(undefined);
        assert.equal(readWorkflowHolds(state), undefined);
        assert.equal(check(write(path.join(repo, "a.ts")), state), undefined);
        assert.equal(check(shell("git push", repo), state), undefined);
    });

    test("a state folder that is not a folder has no holds file", () => {
        const notAFolder = path.join(root, "state-is-a-file");
        writeFileSync(notAFolder, "");
        assert.equal(readWorkflowHolds(notAFolder), undefined);
        assert.equal(check(shell("git push", repo), notAFolder), undefined);
    });

    test("a valid file is read whole", () => {
        const state = stateWith([hold()]);
        assert.deepEqual(readWorkflowHolds(state), { version: 1, holds: [hold()] });
    });

    for (const [name, text] of [
        ["not JSON", "{ nope"],
        ["another version", JSON.stringify({ version: 2, holds: [] })],
        ["holds that are not a list", JSON.stringify({ version: 1, holds: {} })],
        ["a hold with no calls", JSON.stringify({ version: 1, holds: [{ ...hold(), calls: "write" }] })],
        ["a relative repository", JSON.stringify({ version: 1, holds: [{ ...hold(), repos: ["orders-api"] }] })],
    ] as const) {
        test(`a corrupt file (${name}) fails closed for writes and lets reads go on`, () => {
            const state = stateWith(text);
            assert.throws(() => readWorkflowHolds(state));
            for (const op of [write(path.join(other, "a.ts")), shell("ls", root), tool("pr", { action: "create" })]) {
                const verdict = check(op, state, { effect: "write" });
                assert.equal(verdict?.decision, "deny", op.kind);
                assert.match(verdict?.reason ?? "", /cannot read the workflow holds/);
                assert.match(verdict?.reason ?? "", /workflow status/);
            }
            assert.equal(check({ kind: "file.read", rawTool: "Read", path: path.join(repo, "a") }, state), undefined);
            assert.equal(check({ kind: "file.search", rawTool: "Grep", path: repo }, state), undefined);
            assert.equal(check(tool("pr", { action: "view" }), state, { effect: "read" }), undefined);
        });
    }

    test("the workflow tool is never held, so it can always write the file again", () => {
        assert.equal(
            check(tool("workflow", { action: "status" }), stateWith("garbage"), { effect: "write" }),
            undefined,
        );
        const state = stateWith([hold({ calls: ["workflow"] })]);
        assert.equal(check(tool("workflow", { action: "advance" }), state), undefined);
    });
});

describe("file writes", () => {
    const state = stateWith([hold()]);

    test("are held inside a bound repository, write and edit alike", () => {
        for (const rawTool of ["Write", "Edit", "NotebookEdit"]) {
            const verdict = check(write(path.join(repo, "src", "Orders.ts"), rawTool), state);
            assert.equal(verdict?.decision, "deny", rawTool);
            assert.match(
                verdict?.reason ?? "",
                /^held by workflow feature on ACME-123 \(stage build\): write in orders-api/,
            );
            assert.match(
                verdict?.reason ?? "",
                /waits for plan-approved, which is not met yet\. Next: workflow submit_plan\./,
            );
        }
        const editOnly = stateWith([hold({ calls: ["edit"] })]);
        assert.match(check(write(path.join(repo, "new.ts")), editOnly)?.reason ?? "", /: edit in orders-api/);
    });

    test("are held for a relative path from the call's folder, and a file that does not exist yet", () => {
        assert.equal(check({ ...write("src/New.ts"), cwd: repo }, state)?.decision, "deny");
        assert.equal(check(write("orders-api/deep/new/file.ts"), state)?.decision, "deny");
        assert.equal(check(write("~/work/orders-api/x.ts"), state)?.decision, "deny");
    });

    test("are not held outside the bound repositories: notes and plan in the ticket folder stay writable", () => {
        assert.equal(check(write(path.join(tickets, "notes.md")), state), undefined);
        assert.equal(check(write(path.join(tickets, "plan.md")), state), undefined);
        assert.equal(check(write(path.join(other, "a.ts")), state), undefined);
        assert.equal(check(write(`${repo}-copy/a.ts`), state), undefined);
        assert.equal(check(write(path.join(repo, "..", "billing", "a.ts")), state), undefined);
    });

    test("a link into a bound repository does not escape the hold", () => {
        const link = path.join(root, "into-orders");
        symlinkSync(path.join(repo, "src"), link);
        assert.equal(check(write(path.join(link, "Orders.ts")), state)?.decision, "deny");
    });

    test("a hold that does not name writes leaves them alone", () => {
        assert.equal(check(write(path.join(repo, "a.ts")), stateWith([hold({ calls: ["git push"] })])), undefined);
    });
});

describe("shell commands", () => {
    const state = stateWith([hold()]);
    const held = (command: string, cwd = workspace) => check(shell(command, cwd), state)?.decision === "deny";

    test("git commit and git push are held in a bound repository", () => {
        assert.ok(held("git commit -m 'Round the totals'", repo));
        assert.ok(held("git push origin HEAD", repo));
        assert.ok(held("git push", path.join(repo, "src")));
        assert.match(check(shell("git push", repo), state)?.reason ?? "", /: git push in orders-api waits for/);
    });

    test("other git commands and other folders are not", () => {
        assert.ok(!held("git status", repo));
        assert.ok(!held("git log --oneline", repo));
        assert.ok(!held("git push", other));
        assert.ok(!held("git push", workspace));
        assert.ok(!held("echo push", repo));
    });

    test("chained commands: cd moves the commands after it", () => {
        assert.ok(held("cd orders-api && git push"));
        assert.ok(held(`cd ${repo} && npm test && git commit -am wip`));
        assert.ok(held("cd orders-api; git status; git push"));
        assert.ok(held("git status || git push", repo));
        assert.ok(held("cd orders-api\ngit commit -m x"));
        assert.ok(held("cd ~/work/orders-api && git push"));
        assert.ok(!held("cd billing && git push"));
        assert.ok(!held("cd orders-api && cd ../billing && git push"));
        assert.ok(!held("git push && cd orders-api && ls"));
    });

    test("git -C and the options before the subcommand", () => {
        assert.ok(held(`git -C ${repo} push`));
        assert.ok(held("git -C orders-api commit -m x"));
        assert.ok(held("git -C orders-api -c core.editor=true commit"));
        assert.ok(held("git -c user.name=x -C orders-api push"));
        assert.ok(held("git --no-pager -C orders-api push --force-with-lease"));
        assert.ok(held(`git --work-tree=${repo} commit -m x`));
        assert.ok(held(`git --git-dir ${path.join(repo, ".git")} push`));
        assert.ok(!held("git -C billing push"));
        assert.ok(!held("git -C orders-api log", workspace));
    });

    test("wrappers, sh -c and eval are read through", () => {
        assert.ok(held("GIT_TRACE=1 git push", repo));
        assert.ok(held("env FOO=1 git push", repo));
        assert.ok(held("sh -c 'cd orders-api && git push'"));
        assert.ok(held(`bash -lc "git -C ${repo} commit -m x"`));
        assert.ok(held("eval git push", repo));
        assert.ok(held("time git push 2>&1 | tee out.log", repo));
        assert.ok(held('echo "pushed: $(git push 2>&1)"', repo));
        assert.ok(held("echo `cd orders-api && git push`"));
    });

    test("quotes are read before the separators", () => {
        const pushOnly = stateWith([hold({ calls: ["git push"] })]);
        assert.equal(check(shell('git commit -m "fix; git push later"', repo), pushOnly), undefined);
        assert.equal(check(shell("echo 'cd orders-api && git push'"), pushOnly), undefined);
        assert.equal(check(shell("sh -c 'cd orders-api && git push'"), pushOnly)?.decision, "deny");
    });

    test("a folder Jig cannot tell errs toward the hold", () => {
        assert.ok(held("cd $REPO && git push"));
        assert.ok(held("cd $(git rev-parse --show-toplevel) && git push"));
        assert.ok(held('git -C "$DIR" push'));
        assert.ok(!held("cd $REPO && git status"));
    });

    test("bash holds every command in a bound repository, and pr create holds gh's and glab's", () => {
        const shellHold = stateWith([hold({ calls: ["bash"] })]);
        assert.equal(check(shell("ls -la", repo), shellHold)?.decision, "deny");
        assert.equal(check(shell("cd orders-api && make"), shellHold)?.decision, "deny");
        assert.equal(check(shell("ls -la", other), shellHold), undefined);
        const prHold = stateWith([hold({ calls: ["pr create"] })]);
        assert.equal(check(shell("gh pr create --fill", repo), prHold)?.decision, "deny");
        assert.equal(check(shell("glab mr create", repo), prHold)?.decision, "deny");
        assert.equal(check(shell("gh pr view", repo), prHold), undefined);
        assert.equal(check(shell("gh pr create", other), prHold), undefined);
    });

    test("Monitor's commands are shell commands too", () => {
        const op: Operation = { kind: "shell.exec", rawTool: "Monitor", command: "git push", cwd: repo };
        assert.equal(check(op, state)?.decision, "deny");
    });
});

describe("tool calls", () => {
    const state = stateWith([hold({ until: "tests-pass-at-head", calls: ["pr create", "release"] })]);

    test("are held by the tool and action in a bound repository", () => {
        const verdict = check(tool("pr", { action: "create", title: "x" }), state, { effect: "write" });
        assert.equal(verdict?.decision, "deny");
        assert.match(verdict?.reason ?? "", /: pr create in orders-api waits for tests-pass-at-head/);
        assert.match(verdict?.reason ?? "", /Next: commit, then workflow test\./);
        assert.equal(check(tool("release", { action: "create" }), state)?.decision, "deny");
        assert.equal(check(tool("pr", { action: "merge" }), state), undefined);
        assert.equal(check(tool("jira", { action: "create" }), state), undefined);
    });

    test("a hold on a merge or a closed ticket names its next step", () => {
        const merged = stateWith([hold({ until: "pull-request-merged", calls: ["release"] })]);
        assert.match(
            check(tool("release", { action: "create" }), merged)?.reason ?? "",
            /waits for pull-request-merged, which is not met yet\. Next: get the pull request merged, then workflow status\./,
        );
        const closed = stateWith([hold({ until: "ticket-closed", calls: ["release"] })]);
        assert.match(
            check(tool("release", { action: "create" }), closed)?.reason ?? "",
            /waits for ticket-closed, which is not met yet\. Next: close the ticket in the issue tracker, then workflow status\./,
        );
    });

    test("the folder is the call's dir, else its working folder; repo names one too", () => {
        assert.equal(check(tool("pr", { action: "create", dir: repo }, root), state)?.decision, "deny");
        assert.equal(check(tool("pr", { action: "create", dir: other }, root), state), undefined);
        assert.equal(check(tool("pr", { action: "create" }, other), state), undefined);
        assert.equal(check(tool("pr", { action: "create", repo: "orders-api" }, other), state)?.decision, "deny");
        assert.equal(check(tool("pr", { action: "create", repo: "billing" }, repo), state), undefined);
        assert.equal(check(tool("pr", { action: "create", repo }, root), state)?.decision, "deny");
    });

    test("the classified action stands in for a tool whose input names none", () => {
        assert.equal(check(tool("pr", { title: "x" }), state, { action: "create" })?.decision, "deny");
    });

    test("a hold with no bound repository holds nothing", () => {
        const none = stateWith([hold({ calls: ["pr create", "git push", "write"], repos: [] })]);
        assert.equal(check(tool("pr", { action: "create" }), none), undefined);
        assert.equal(check(shell("git push", repo), none), undefined);
        assert.equal(check(write(path.join(repo, "a")), none), undefined);
    });
});

describe("through evaluateOperation", () => {
    const configDir = path.join(home, ".config", "jig");
    mkdirSync(configDir, { recursive: true });
    const config = loadPolicyConfig({ file: path.join(configDir, "jig.json") });

    function judge(op: Operation, state: string) {
        return evaluateOperation(op, {
            config,
            cwd: workspace,
            home,
            env: { JIG_STATE_DIR: state },
            stateDir: state,
            hasUI: true,
        });
    }

    test("a hold denies what would be allowed, as a gate, and reads still go", () => {
        const state = stateWith([hold()]);
        const denied = judge(write(path.join(repo, "a.ts")), state);
        assert.equal(denied.finalDecision, "deny");
        assert.equal(denied.finalSource, "gate");
        assert.match(denied.finalReason ?? "", /^held by workflow feature on ACME-123/);
        assert.equal(denied.workflowHold?.decision, "deny");
        assert.equal(judge(shell("git push", repo), state).finalDecision, "deny");
        assert.equal(judge(shell("cd orders-api && git commit -m x"), state).finalDecision, "deny");
        const notes = judge(write(path.join(tickets, "notes.md")), state);
        assert.notEqual(notes.finalDecision, "deny");
        assert.equal(notes.workflowHold, undefined);
        assert.equal(
            judge({ kind: "file.read", rawTool: "Read", path: path.join(repo, "a.ts") }, state).finalDecision,
            "allow",
        );
        assert.equal(judge(shell("git status", repo), state).finalSource !== "gate", true);
    });

    test("the state folder comes from the environment when the context names none", () => {
        const state = stateWith([hold()]);
        const evaluation = evaluateOperation(write(path.join(repo, "a.ts")), {
            config,
            cwd: workspace,
            home,
            env: { JIG_STATE_DIR: state },
            hasUI: true,
        });
        assert.equal(evaluation.finalDecision, "deny");
    });

    test("no file, no hold; a corrupt file fails closed for writes only", () => {
        assert.equal(judge(write(path.join(repo, "a.ts")), stateWith(undefined)).finalDecision, "allow");
        const corrupt = stateWith("[1, 2");
        const denied = judge(write(path.join(other, "a.ts")), corrupt);
        assert.equal(denied.finalDecision, "deny");
        assert.match(denied.finalReason ?? "", /cannot read the workflow holds/);
        const read = judge({ kind: "file.read", rawTool: "Read", path: path.join(repo, "a.ts") }, corrupt);
        assert.equal(read.finalDecision, "allow");
    });

    test("a refusal that comes first keeps its own reason", () => {
        const state = stateWith([hold({ repos: [home] })]);
        const secret = judge({ kind: "file.write", rawTool: "Write", path: path.join(home, ".ssh", "id") }, state);
        assert.equal(secret.finalDecision, "deny");
        assert.equal(secret.finalSource, "floor");
        assert.equal(secret.workflowHold, undefined);
    });

    test("the workflow state and the holds file are guarded from the agent's writes", () => {
        const state = stateWith(undefined);
        const guarded = defaultProtectedPaths({ home, stateDir: state, configDir: "" })
            .filter((entry) => entry.kind === "guarded")
            .map((entry) => entry.path);
        assert.ok(guarded.includes(path.join(state, "workflows")));
        assert.ok(guarded.includes(path.join(state, WORKFLOW_HOLDS_FILE)));
        for (const file of [
            path.join(state, WORKFLOW_HOLDS_FILE),
            path.join(state, "workflows", "ACME-1", "workflow.json"),
        ]) {
            assert.equal(judge(write(file), state).finalDecision, "deny", file);
        }
        const read = judge({ kind: "file.read", rawTool: "Read", path: path.join(state, WORKFLOW_HOLDS_FILE) }, state);
        assert.equal(read.finalDecision, "allow");
    });
});

describe("a hold whose condition was met at a commit", () => {
    const gitEnv = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" };
    const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
            cwd,
            env: gitEnv,
            encoding: "utf8",
        }).trim();
    const real = path.join(root, "real-repo");
    mkdirSync(real);
    git(real, "init", "--quiet", "--initial-branch=main");
    git(real, "commit", "--quiet", "--allow-empty", "-m", "one");

    test("HEAD is read from the files: a branch, packed refs, a detached HEAD and a worktree", () => {
        assert.equal(headOf(real), git(real, "rev-parse", "HEAD"));
        git(real, "pack-refs", "--all");
        assert.equal(headOf(real), git(real, "rev-parse", "HEAD"));
        const tree = path.join(root, "real-repo-ACME-1");
        git(real, "worktree", "add", "--quiet", "-b", "feature/ACME-1", tree);
        git(tree, "commit", "--quiet", "--allow-empty", "-m", "two");
        assert.equal(headOf(tree), git(tree, "rev-parse", "HEAD"));
        assert.notEqual(headOf(tree), headOf(real));
        git(tree, "checkout", "--quiet", "--detach", "HEAD~1");
        assert.equal(headOf(tree), git(tree, "rev-parse", "HEAD"));
        assert.equal(headOf(path.join(root, "home")), undefined);
    });

    test("is lifted while HEAD is still that commit, and back once HEAD moves", () => {
        const met = git(real, "rev-parse", "HEAD");
        const state = stateWith([
            hold({ until: "tests-pass-at-head", calls: ["git push"], repos: [real, other], metAt: { [real]: met } }),
        ]);
        assert.equal(check(shell("git push", real), state), undefined);
        assert.equal(check(shell("git push", other), state)?.decision, "deny", "not met in the other repository");
        git(real, "commit", "--quiet", "--allow-empty", "-m", "after the tests");
        const verdict = check(shell("git push", real), state);
        assert.equal(verdict?.decision, "deny");
        assert.match(verdict?.reason ?? "", new RegExp(`which was met at ${met.slice(0, 7)}, and HEAD has moved`));
    });

    test("a metAt that is not a map of commits makes the file corrupt", () => {
        const state = stateWith(JSON.stringify({ version: 1, holds: [{ ...hold(), metAt: { [real]: "main" } }] }));
        assert.throws(() => readWorkflowHolds(state), /metAt/);
    });
});

describe("the folders workflow files come from", () => {
    test("are the one beside jig.json and the configured ones, absolute", () => {
        const configDir = path.join(home, ".config", "jig");
        const folders = workflowFolders(
            [{ folders: ["/company/flows"] }, { folders: ["flows", "~/shared/flows", 3] }, undefined],
            configDir,
            home,
        );
        assert.deepEqual(folders, [
            path.join(configDir, "workflows"),
            "/company/flows",
            path.join(configDir, "flows"),
            path.join(home, "shared", "flows"),
        ]);
    });

    test("are guarded in every judgement, so a hold cannot be edited away", () => {
        const configDir = path.join(root, "guarded-config");
        mkdirSync(configDir, { recursive: true });
        const file = path.join(configDir, "jig.json");
        writeFileSync(file, JSON.stringify({ workflow: { folders: ["flows", "~/shared/flows"] } }));
        const config = loadPolicyConfig({ file });
        const judged = (target: string) =>
            evaluateOperation(write(target), { config, cwd: workspace, home, configDir, stateDir: "", hasUI: true });
        for (const target of [
            path.join(configDir, "workflows", "feature.json"),
            path.join(configDir, "flows", "feature.json"),
            path.join(home, "shared", "flows", "feature.json"),
        ]) {
            assert.equal(judged(target).finalDecision, "deny", target);
        }
        assert.notEqual(judged(path.join(configDir, "notes.md")).finalDecision, "deny");
    });

    test("ticket notes and plans in ticketsDir can be written without asking, while escapes and home stay protected", () => {
        const configDir = path.join(root, "tickets-config");
        mkdirSync(configDir, { recursive: true });
        const file = path.join(configDir, "jig.json");
        writeFileSync(file, "{}");
        const config = loadPolicyConfig({ file });
        const defaultTicketDir = path.join(home, ".local", "share", "jig", "tickets", "ACME-9");
        mkdirSync(defaultTicketDir, { recursive: true });
        const env = { HOME: home };

        const noteWrite = evaluateOperation(write(path.join(defaultTicketDir, "notes.md")), {
            config,
            cwd: workspace,
            home,
            configDir,
            stateDir: "",
            env,
            hasUI: true,
        });
        assert.equal(noteWrite.finalDecision, "allow");

        // A sibling outside ticketsDir and workspace still asks.
        const outsideWrite = evaluateOperation(write(path.join(home, "outside.txt")), {
            config,
            cwd: workspace,
            home,
            configDir,
            stateDir: "",
            env,
            hasUI: true,
        });
        assert.equal(outsideWrite.finalDecision, "ask");

        // A symlink inside ticketsDir escaping outside still asks or denies.
        const escapeLink = path.join(defaultTicketDir, "escape.md");
        symlinkSync(path.join(home, "outside.txt"), escapeLink);
        const escapeWrite = evaluateOperation(write(escapeLink), {
            config,
            cwd: workspace,
            home,
            configDir,
            stateDir: "",
            env,
            hasUI: true,
        });
        assert.equal(escapeWrite.finalDecision, "ask");

        // Configured ticketsDir works, and a ticketsDir covering home or root is ignored.
        assert.equal(
            workflowTicketsDir([{ ticketsDir: "~/custom-tickets" }], configDir, home, env),
            path.join(home, "custom-tickets"),
        );
        assert.equal(workflowTicketsDir([{ ticketsDir: "~" }], configDir, home, env), undefined);
        assert.equal(workflowTicketsDir([{ ticketsDir: "/" }], configDir, home, env), undefined);

        // Protected paths stay denied even if someone points ticketsDir at them.
        writeFileSync(file, JSON.stringify({ workflow: { ticketsDir: "~/.ssh" } }));
        const badConfig = loadPolicyConfig({ file });
        const sshWrite = evaluateOperation(write(path.join(home, ".ssh", "config")), {
            config: badConfig,
            cwd: workspace,
            home,
            configDir,
            stateDir: "",
            env,
            hasUI: true,
        });
        assert.equal(sshWrite.finalDecision, "deny");
    });

    test("bound workflow repos allow silent writes when write/edit is not held, even when cwd drifted", () => {
        const state = stateWith([hold({ until: "tests-pass-at-head", calls: ["git push"], repos: [repo] })]);
        const driftedCwd = path.join(repo, "src", "sub");
        mkdirSync(driftedCwd, { recursive: true });
        const config = loadPolicyConfig({ file: path.join(root, "no-jig.json") });
        const sibling = evaluateOperation(write(path.join(repo, "other.ts")), {
            config,
            cwd: driftedCwd,
            home,
            stateDir: state,
            hasUI: true,
        });
        assert.equal(sibling.finalDecision, "allow");

        // When write IS held (e.g. before plan-approved), writes inside that bound repo are still denied.
        const heldState = stateWith([hold({ until: "plan-approved", calls: ["write", "edit"], repos: [repo] })]);
        const blocked = evaluateOperation(write(path.join(repo, "other.ts")), {
            config,
            cwd: driftedCwd,
            home,
            stateDir: heldState,
            hasUI: true,
        });
        assert.equal(blocked.finalDecision, "deny");
    });
});
