// The `workflow` tool in a real runtime, over real git repositories: starting and binding, the state and holds files,
// each condition and the evidence it rests on, the questions the person answers, stage moves and their events, and
// holds enforced by the policy engine and by the connector's gate.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { evaluateOperation, loadPolicyConfig } from "@clawdbuilder/jig-policy";
import type { ConnectorModule, Operation, SandboxProvider } from "@clawdbuilder/jig-protocol";
import { commit, FEATURE, git, harness, ok, PLAN, started, succeeded, writeNotes, writePlan } from "./support.ts";
import type { Harness } from "./support.ts";

const stateFile = (h: Harness, ticket = "ACME-1") => path.join(h.stateDir, "workflows", ticket, "workflow.json");
const state = (h: Harness, ticket = "ACME-1") => JSON.parse(readFileSync(stateFile(h, ticket), "utf8"));
const mode = (file: string) => statSync(file).mode & 0o777;

/** The policy engine's judgement in another process: what a Claude Code hook decides with the same state folder. */
function hook(h: Harness, op: Operation) {
    const config = loadPolicyConfig({ file: path.join(h.configDir, "jig.json") });
    return evaluateOperation(op, {
        config,
        cwd: h.workspace,
        home: h.home,
        env: { JIG_STATE_DIR: h.stateDir },
        configDir: h.configDir,
        stateDir: h.stateDir,
        hasUI: true,
    });
}
const write = (file: string): Operation => ({ kind: "file.write", rawTool: "Write", path: file });
const bash = (command: string, cwd: string): Operation => ({ kind: "shell.exec", rawTool: "Bash", command, cwd });

/** Moves ACME-1 to the stage `build`: notes written, plan approved. */
async function toBuild(h: Harness): Promise<void> {
    await started(h);
    writeNotes(h, "# ACME-1 notes\n\nTotals are rounded in OrdersService.\n");
    succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
    writePlan(h);
    succeeded(await h.call({ action: "submit_plan", ticket: "ACME-1" }));
    succeeded(await h.call({ action: "advance", ticket: "ACME-1" }));
}

describe("list", () => {
    test("shows each workflow, and a file that failed without stopping the others", async () => {
        const broken = { name: "broken", stages: [{ id: "a", exit: ["coffee-break"] }] };
        const h = harness({ workflows: [FEATURE, broken] });
        const text = succeeded(await h.call({ action: "list" }));
        assert.match(text, /^feature: A change from plan to acceptance/);
        assert.match(text, /stages: understand \[notes-updated\] → plan \[plan-approved\]/);
        assert.match(text, /matches tickets: \^ACME-\\d\+\$/);
        assert.match(
            text,
            /holds: git commit, write, edit until plan-approved; git push, pr create until tests-pass-at-head/,
        );
        assert.match(
            text,
            /Files that could not be used:\n {2}.*broken\.json: stages\[0\]\.exit\[0\]: "coffee-break" is not a condition/,
        );
        assert.equal(h.asked.length, 0);
    });
});

describe("start and bind", () => {
    test("start makes the ticket folder, the private state and the holds file, and announces the stage", async () => {
        const h = harness();
        const text = succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        assert.match(text, /^Started feature on ACME-1\.\nStage 1 of 6: understand\./);
        assert.match(text, /made notes\.md and plan\.md/);
        assert.equal(readFileSync(path.join(h.ticketsDir, "ACME-1", "notes.md"), "utf8"), "# ACME-1 notes\n\n");
        assert.match(
            readFileSync(path.join(h.ticketsDir, "ACME-1", "plan.md"), "utf8"),
            /## Approach\n\n## Repositories/,
        );
        assert.equal(mode(stateFile(h)), 0o600);
        assert.equal(mode(path.dirname(stateFile(h))), 0o700);
        assert.equal(mode(path.join(h.stateDir, "workflow-holds.json")), 0o600);
        assert.deepEqual(h.holdsFile(), { version: 1, holds: [] }, "nothing is bound, so nothing is held");
        const saved = state(h);
        assert.equal(saved.stage, "understand");
        assert.match(saved.notesAtStage, /^[0-9a-f]{64}$/);
        assert.deepEqual(h.events, [
            {
                ticket: "ACME-1",
                workflow: "feature",
                from: null,
                to: "understand",
                at: saved.startedAt,
                last: false,
                via: "start",
            },
        ]);
    });

    test("start never overwrites notes or a plan that are there", async () => {
        const h = harness();
        const dir = path.join(h.ticketsDir, "ACME-1");
        await import("node:fs").then((fs) => fs.mkdirSync(dir, { recursive: true }));
        writeFileSync(path.join(dir, "notes.md"), "kept notes");
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        assert.equal(readFileSync(path.join(dir, "notes.md"), "utf8"), "kept notes");
        assert.ok(existsSync(path.join(dir, "plan.md")));
    });

    test("start picks the workflow whose pattern matches, and refuses a ticket key that is not one", async () => {
        const h = harness();
        const other = await h.call({ action: "start", ticket: "OTHER-1" });
        assert.equal(other.isError, true);
        assert.match(other.text, /no workflow's match pattern fits OTHER-1/);
        const bad = await h.call({ action: "start", ticket: "../etc" });
        assert.equal(bad.isError, true);
        assert.match(bad.text, /not a ticket key/);
        assert.equal(bad.outcome, "blocked");
        succeeded(await h.call({ action: "start", ticket: "OTHER-1", workflow: "feature" }));
    });

    test("a second start refuses; replace asks, and archives the old state", async () => {
        const h = harness();
        await started(h);
        const again = await h.call({ action: "start", ticket: "ACME-1" });
        assert.equal(again.isError, true);
        assert.match(again.text, /already runs feature at stage understand.*replace: true/);
        h.person = () => "decline";
        const declined = await h.call({ action: "start", ticket: "ACME-1", replace: true });
        assert.match(declined.text, /declined/);
        assert.match(
            h.asked[0]?.preview.summary ?? "",
            /^Replace feature at stage understand on ACME-1 with feature\?/,
        );
        assert.match(h.asked[0]?.preview.body ?? "", /1 bound repository/);
        h.person = () => "allow";
        const replaced = succeeded(await h.call({ action: "start", ticket: "ACME-1", replace: true }));
        assert.match(replaced, /The earlier state is kept in .*workflow-history\/.*\.json/);
        assert.deepEqual(state(h).repos, []);
        const archived = /kept in (\S+\.json)/.exec(replaced)?.[1] as string;
        assert.deepEqual(JSON.parse(readFileSync(archived, "utf8")).repos, [h.repo]);
        assert.equal(mode(archived), 0o600);
    });

    test("bind resolves the repository's root from a folder inside it, once", async () => {
        const h = harness();
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        const sub = path.join(h.repo, "src");
        await import("node:fs").then((fs) => fs.mkdirSync(sub));
        assert.match(
            succeeded(await h.call({ action: "bind", ticket: "ACME-1" }, sub)),
            /^Bound .*orders-api to ACME-1/,
        );
        assert.match(
            succeeded(await h.call({ action: "bind", ticket: "ACME-1", repo: "orders-api" }, h.workspace)),
            /^Already bound/,
        );
        assert.deepEqual(state(h).repos, [h.repo]);
        const outside = await h.call({ action: "bind", ticket: "ACME-1", repo: h.home });
        assert.match(outside.text, /not in a git work tree/);
    });

    test("bind with worktree makes one on the workflow's branch and binds it", async () => {
        const h = harness();
        succeeded(await h.call({ action: "start", ticket: "ACME-1" }));
        const text = succeeded(await h.call({ action: "bind", ticket: "ACME-1", repo: h.repo, worktree: true }));
        const tree = path.join(h.workspace, "orders-api-ACME-1");
        assert.match(text, /on the branch feature\/ACME-1/);
        assert.equal(git(tree, "branch", "--show-current"), "feature/ACME-1");
        assert.deepEqual(state(h).repos, [tree]);
        assert.match(
            succeeded(await h.call({ action: "bind", ticket: "ACME-1", repo: h.repo, worktree: true })),
            /^Already bound/,
        );
    });

    test("unbind always asks with a fingerprinted preview, clears holds and per-repo evidence, and keeps other repos bound", async () => {
        const h = harness();
        await started(h);
        // Bind a worktree alongside the original checkout (the real-world stale first-bind case).
        succeeded(await h.call({ action: "bind", ticket: "ACME-1", repo: h.repo, worktree: true }));
        const tree = path.join(h.workspace, "orders-api-ACME-1");
        assert.deepEqual(state(h).repos, [h.repo, tree]);

        // Unbound repo or non-bound cwd is refused before asking.
        const unknown = await h.call({ action: "unbind", ticket: "ACME-1", repo: "no-such-repo" });
        assert.equal(unknown.isError, true);
        assert.match(unknown.text, /is not bound to ACME-1/);
        assert.equal(h.asked.length, 0);

        // Decline keeps both bound and leaves holds intact.
        h.person = () => "decline";
        const declined = await h.call({ action: "unbind", ticket: "ACME-1", repo: h.repo });
        assert.equal(declined.errorKind, "declined");
        assert.equal(h.asked.length, 1);
        assert.match(h.asked[0]?.preview.summary ?? "", /^Unbind orders-api \(.*orders-api\) from ACME-1\?/);
        assert.match(h.asked[0]?.preview.body ?? "", /working tree is clean/);
        assert.match(h.asked[0]?.preview.body ?? "", /Remaining bound repositories: .*orders-api-ACME-1/);
        assert.deepEqual(state(h).repos, [h.repo, tree]);
        assert.equal(hook(h, write(path.join(h.repo, "src", "A.ts"))).finalDecision, "deny");

        // Changing the repo between preview and approval (making it dirty) invalidates the fingerprint.
        h.person = () => {
            writeFileSync(path.join(h.repo, "dirty.txt"), "changed\n");
            return "allow";
        };
        const moved = await h.call({ action: "unbind", ticket: "ACME-1", repo: h.repo });
        assert.equal(moved.errorKind, "refused");
        assert.match(moved.text, /changed since the preview/);
        assert.deepEqual(state(h).repos, [h.repo, tree]);

        // Approving a dirty checkout shows the warning, unbinds it, clears its hold, and keeps the worktree held.
        h.person = () => "allow";
        const unbound = succeeded(await h.call({ action: "unbind", ticket: "ACME-1", repo: h.repo }));
        assert.match(h.asked.at(-1)?.preview.body ?? "", /working tree has uncommitted changes/);
        assert.match(unbound, /^Unbound .*orders-api from ACME-1\. Workflow holds no longer apply there\./);
        assert.match(unbound, /Remaining bound repositories: .*orders-api-ACME-1/);
        assert.deepEqual(state(h).repos, [tree]);
        assert.notEqual(hook(h, write(path.join(h.repo, "src", "A.ts"))).finalDecision, "deny");
        assert.equal(hook(h, write(path.join(tree, "src", "A.ts"))).finalDecision, "deny");
    });

    test("unbind removes per-repo test/review evidence, lets the remaining worktree advance, and can unbind a deleted worktree", async () => {
        const h = harness();
        await toBuild(h);
        succeeded(await h.call({ action: "bind", ticket: "ACME-1", repo: h.repo, worktree: true }));
        const tree = path.join(h.workspace, "orders-api-ACME-1");
        // Test + review pass on the worktree, and main checkout has a test record too.
        succeeded(await h.call({ action: "test", ticket: "ACME-1", repo: "orders-api" }));
        assert.ok(state(h).tests[h.repo] !== undefined);
        // Unbind main checkout by name; its test record is cleared while the worktree stays bound.
        const cleared = succeeded(await h.call({ action: "unbind", ticket: "ACME-1", repo: "orders-api" }));
        assert.match(h.asked.at(-1)?.preview.body ?? "", /Recorded evidence that will be removed:/);
        assert.match(h.asked.at(-1)?.preview.body ?? "", /test result at/);
        assert.match(cleared, /^Unbound .*orders-api from ACME-1/);
        assert.equal(state(h).tests[h.repo], undefined);
        // Now tests + review on the worktree alone unlock the build stage.
        succeeded(await h.call({ action: "test", ticket: "ACME-1" }));
        succeeded(await h.call({ action: "review", ticket: "ACME-1" }));
        assert.match(
            succeeded(await h.call({ action: "advance", ticket: "ACME-1" })),
            /Moved ACME-1 from build to deliver/,
        );

        // Delete the worktree folder on disk, then unbind it by path cleanly.
        const { rmSync } = await import("node:fs");
        rmSync(tree, { recursive: true, force: true });
        const gone = succeeded(await h.call({ action: "unbind", ticket: "ACME-1", repo: tree }));
        assert.match(h.asked.at(-1)?.preview.body ?? "", /folder no longer exists/);
        assert.match(gone, /No repositories remain bound to ACME-1/);
        assert.deepEqual(state(h).repos, []);
        assert.deepEqual(h.holdsFile().holds, []);
    });
});

describe("holds, across processes", () => {
    test("until the plan is approved, writes and commits in the bound repository are refused; notes stay writable", async () => {
        const h = harness();
        await started(h);
        const holds = h.holdsFile().holds;
        assert.deepEqual(holds[0], {
            ticket: "ACME-1",
            workflow: "feature",
            stage: "understand",
            until: "plan-approved",
            calls: ["git commit", "write", "edit"],
            repos: [h.repo],
        });
        const denied = hook(h, write(path.join(h.repo, "src", "Orders.ts")));
        assert.equal(denied.finalDecision, "deny");
        assert.match(
            denied.finalReason ?? "",
            /^held by workflow feature on ACME-1 \(stage understand\): write in orders-api waits for plan-approved/,
        );
        assert.equal(hook(h, bash("cd orders-api && git commit -am wip", h.workspace)).finalDecision, "deny");
        assert.notEqual(hook(h, write(path.join(h.ticketsDir, "ACME-1", "notes.md"))).finalDecision, "deny");
        assert.notEqual(hook(h, bash("git status", h.repo)).finalDecision, "deny");
        assert.equal(
            hook(h, { kind: "file.read", rawTool: "Read", path: path.join(h.repo, "README.md") }).finalDecision,
            "allow",
        );
    });

    test("the state, the holds file and the workflow files are guarded from the agent's file tools", async () => {
        const h = harness();
        await started(h);
        for (const file of [
            stateFile(h),
            path.join(h.stateDir, "workflow-holds.json"),
            path.join(h.configDir, "workflows", "feature.json"),
        ]) {
            assert.equal(hook(h, write(file)).finalDecision, "deny", file);
        }
        const listed = h.jig.protectedPaths.list().map((entry) => entry.path);
        assert.ok(listed.includes(path.join(h.configDir, "workflows")));
    });

    test("tests that pass at HEAD lift the push hold until HEAD moves, before any workflow call", async () => {
        const h = harness();
        await toBuild(h);
        assert.equal(hook(h, bash("git push", h.repo)).finalDecision, "deny");
        const tested = succeeded(await h.call({ action: "test", ticket: "ACME-1" }));
        assert.match(
            tested,
            /^orders-api: PASSED: command succeeded \(exit 0\), no output at [0-9a-f]{7} outside the sandbox, as approved/,
        );
        const head = git(h.repo, "rev-parse", "HEAD");
        const pushHold = h.holdsFile().holds.find((hold) => hold.until === "tests-pass-at-head");
        assert.deepEqual(pushHold?.metAt, { [h.repo]: head });
        assert.notEqual(hook(h, bash("git push origin HEAD", h.repo)).finalDecision, "deny");
        commit(h.repo);
        const again = hook(h, bash("git push origin HEAD", h.repo));
        assert.equal(again.finalDecision, "deny");
        assert.match(
            again.finalReason ?? "",
            /waits for tests-pass-at-head, which was met at [0-9a-f]{7}, and HEAD has moved/,
        );
    });

    test("the gate and the policy hold a gateway tool such as pr create", async () => {
        const created: string[] = [];
        const forge: ConnectorModule = {
            name: "forge",
            version: "0.0.0",
            tools: [
                {
                    tool: "pr",
                    plugin: "forge",
                    label: "PR",
                    description: "pull requests",
                    input: { type: "object" },
                    usesFolder: true,
                    classify: (input) => ({ action: String(input.action), environment: "local", effect: "write" }),
                    execute: async (input) => {
                        created.push(String(input.action));
                        return { text: "done" };
                    },
                },
            ],
        };
        const h = harness({ connectors: [forge] });
        await toBuild(h);
        const held = await h.tool("pr", { action: "create" });
        assert.equal(held.isError, true);
        assert.match(
            held.text,
            /held by workflow feature on ACME-1 \(stage build\): pr create in orders-api waits for tests-pass-at-head/,
        );
        assert.deepEqual(created, []);
        succeeded(await h.tool("pr", { action: "view" }));
        succeeded(await h.tool("pr", { action: "create" }, h.workspace));
        assert.deepEqual(created, ["view", "create"]);
    });
});

describe("conditions and the questions", () => {
    test("advance refuses with the checklist until notes change, then moves and announces it", async () => {
        const h = harness();
        await started(h);
        const refused = await h.call({ action: "advance", ticket: "ACME-1" });
        assert.equal(refused.isError, true);
        assert.match(
            refused.text,
            /ACME-1 stays at understand: not every exit condition is met\.\n {2}notes-updated: NOT MET/,
        );
        writeNotes(h, "# ACME-1 notes\n\nTotals are rounded.\n");
        assert.match(
            succeeded(await h.call({ action: "advance", ticket: "ACME-1" })),
            /^Moved ACME-1 from understand to plan\./,
        );
        assert.equal(h.asked.length, 0, "no stage here lists you-approve");
        assert.partialDeepStrictEqual(h.events.at(-1), { from: "understand", to: "plan", via: "advance", last: false });
    });

    test("submit_plan checks the plan before asking, shows it, and records only the text approved", async () => {
        const h = harness();
        await started(h);
        const empty = await h.call({ action: "submit_plan", ticket: "ACME-1" });
        assert.equal(empty.isError, true);
        assert.match(
            empty.text,
            /plan\.md cannot be submitted yet: ## Approach: is empty ## Repositories: needs a list/,
        );
        assert.equal(h.asked.length, 0, "an invalid plan is not put to the person");

        writePlan(h);
        h.person = () => "decline";
        assert.match((await h.call({ action: "submit_plan", ticket: "ACME-1" })).text, /declined/);
        const question = h.asked.at(-1);
        assert.equal(question?.kind, "review");
        assert.equal(question?.preview.format, "markdown");
        assert.match(
            question?.preview.summary ?? "",
            /^Approve the plan for ACME-1: 2 scenarios, repositories orders-api/,
        );
        assert.match(question?.preview.body ?? "", /## Scenarios\n1\. An order of 3 items/);
        assert.match(question?.preview.fingerprint ?? "", /^[0-9a-f]{64}$/);
        assert.equal(state(h).planApproved, undefined);

        // The plan changes while the person reads it.
        h.person = () => {
            writePlan(h, PLAN.replace("0.30", "0.31"));
            return "allow";
        };
        const changed = await h.call({ action: "submit_plan", ticket: "ACME-1" });
        assert.equal(changed.isError, true);
        assert.match(changed.text, /changed since the preview/);
        assert.equal(state(h).planApproved, undefined);

        h.person = () => "allow";
        assert.match(
            succeeded(await h.call({ action: "submit_plan", ticket: "ACME-1" })),
            /^The person approved the plan for ACME-1/,
        );
        assert.equal(state(h).planApproved.scenarios, 2);
        assert.equal(
            h.holdsFile().holds.some((hold) => hold.until === "plan-approved"),
            false,
        );
        writePlan(h, `${PLAN}\nOne more line.\n`);
        const status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(
            status,
            /Held until their condition is met:\n {2}git commit, write, edit until plan-approved \(in orders-api\)/,
        );
    });

    test("test asks without a sandbox, records a failure, and runs in the sandbox without asking", async () => {
        const h = harness({ section: { tests: { "orders-api": "echo boom >&2; exit 3" } } });
        await toBuild(h);
        const failed = succeeded(await h.call({ action: "test", ticket: "ACME-1" }));
        assert.match(failed, /^orders-api: FAILED: failed \(exit 3\)/);
        assert.match(h.asked.at(-1)?.preview.summary ?? "", /OUTSIDE the sandbox/);
        assert.match(h.asked.at(-1)?.preview.body ?? "", /`echo boom >&2; exit 3`/);
        assert.equal(state(h).tests[h.repo].passed, false);

        const ran: string[] = [];
        const sandbox: SandboxProvider = {
            active: true,
            canWrite: () => false,
            run: async (command, options) => {
                ran.push(`${options.cwd}: ${command}`);
                return { code: 0, output: "all good", timedOut: false, truncated: false };
            },
        };
        const boxed = harness({
            sandbox,
            section: { tests: { "orders-api": { command: "make test", env: { JAVA_HOME: "~/jdk" } } } },
        });
        await toBuild(boxed);
        const before = boxed.asked.length;
        assert.match(
            succeeded(await boxed.call({ action: "test", ticket: "ACME-1" })),
            /PASSED: command succeeded \(exit 0\) at [0-9a-f]{7} in the sandbox/,
        );
        assert.equal(boxed.asked.length, before, "a sandboxed run does not ask");
        assert.deepEqual(ran, [`${boxed.repo}: export JAVA_HOME='${boxed.home}/jdk'; make test`]);
    });

    test("test outside a sandbox supports allow-session and rules, while start --replace always asks", async () => {
        const h = harness({ section: { tests: { "orders-api": "echo ok" } } });
        await toBuild(h);
        h.person = () => "allow-session";

        succeeded(await h.call({ action: "test", ticket: "ACME-1" }));
        assert.equal(h.asked.at(-1)?.allowSession, true, "test outside sandbox offers session allow");

        // After allow-session, a test run at a new commit runs without prompting or deadlocking.
        commit(h.repo, "after-session.txt", "v2");
        const beforeSecondTest = h.asked.length;
        succeeded(await h.call({ action: "test", ticket: "ACME-1" }));
        assert.equal(h.asked.length, beforeSecondTest, "second test call uses session allow without prompting");

        // An explicit user rule in jig.json lets workflow test run with 0 prompts.
        const ruled = harness({
            section: { tests: { "orders-api": "echo ok" } },
            settings: { rules: [{ tool: "workflow", action: "test", decision: "allow" }] },
        });
        await toBuild(ruled);
        const beforeRuled = ruled.asked.length;
        succeeded(await ruled.call({ action: "test", ticket: "ACME-1" }));
        assert.equal(ruled.asked.length, beforeRuled, "explicit allow rule runs tests without prompting");

        // A preview that changes before the person answers is still refused.
        const shifting = harness({ section: { tests: { "orders-api": "echo ok" } } });
        await toBuild(shifting);
        shifting.person = () => {
            commit(shifting.repo, "mid-preview.txt", "changed");
            return "allow";
        };
        const stale = await shifting.call({ action: "test", ticket: "ACME-1" });
        assert.equal(stale.isError, true);
        assert.match(stale.text, /changed since the preview/);

        // start --replace still always asks and never offers session allow.
        const beforeFirstReplace = h.asked.length;
        succeeded(await h.call({ action: "start", ticket: "ACME-1", workflow: "feature", replace: true }));
        assert.equal(h.asked.length, beforeFirstReplace + 1);
        assert.equal(h.asked.at(-1)?.allowSession, false, "start --replace must not offer session allow");

        const beforeSecondReplace = h.asked.length;
        succeeded(await h.call({ action: "start", ticket: "ACME-1", workflow: "feature", replace: true }));
        assert.equal(h.asked.length, beforeSecondReplace + 1);
        assert.equal(h.asked.at(-1)?.allowSession, false);
    });

    test("test reports progress while running", async () => {
        const h = harness({ section: { tests: { "orders-api": "echo ok" } } });
        await toBuild(h);
        const notes: string[] = [];
        const result = await h.runtime.executeCall({
            callId: "progress-test",
            tool: "workflow",
            input: { action: "test", ticket: "ACME-1" },
            cwd: h.repo,
            progress: (text) => notes.push(text),
        });
        succeeded(result);
        assert.equal(notes.length >= 1, true);
        assert.match(notes[0] ?? "", /^Running tests in orders-api: echo ok$/);
    });

    test("tests on a tree with uncommitted changes do not count", async () => {
        const h = harness();
        await toBuild(h);
        writeFileSync(path.join(h.repo, "dirty.txt"), "x");
        assert.match(
            succeeded(await h.call({ action: "test", ticket: "ACME-1" })),
            /uncommitted changes, so this does not count/,
        );
        const status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /tests-pass-at-head: NOT MET\n {4}orders-api: the tests ran with uncommitted changes/);
    });

    test("review shows the change and records the approval at the commits shown; a moved HEAD is refused", async () => {
        const h = harness();
        await toBuild(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        const head = commit(h.repo, "Orders.ts", "round()");
        h.person = () => {
            commit(h.repo, "Orders.ts", "round(2)");
            return "allow";
        };
        const moved = await h.call({ action: "review", ticket: "ACME-1" });
        assert.match(moved.text, /changed since the preview/);
        assert.equal(state(h).reviews[h.repo], undefined);
        const question = h.asked.at(-1);
        assert.match(
            question?.preview.summary ?? "",
            new RegExp(`^Approve the change of ACME-1 at orders-api ${head.slice(0, 7)}\\?`),
        );
        assert.match(question?.preview.body ?? "", /compared with `main`/);
        assert.match(question?.preview.body ?? "", /Orders\.ts/);

        h.person = () => "allow";
        succeeded(await h.call({ action: "review", ticket: "ACME-1" }));
        assert.equal(state(h).reviews[h.repo].head, git(h.repo, "rev-parse", "HEAD"));
        succeeded(await h.call({ action: "test", ticket: "ACME-1" }));
        assert.match(
            succeeded(await h.call({ action: "advance", ticket: "ACME-1" })),
            /^Moved ACME-1 from build to deliver/,
        );
    });

    test("pull-request-open and checks-pass read gh with the account git.accounts names, and status saves the reading", async () => {
        // The `git` section is the forge connector's; a stand-in registers it here.
        const gitSection: ConnectorModule = {
            name: "git",
            version: "0.0.0",
            tools: [],
            sections: [{ name: "git", validate: () => [] }],
        };
        const h = harness({
            connectors: [gitSection],
            settings: { git: { accounts: { "github.com:acme/*": "acme-work" } } },
        });
        await toBuild(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        const head = commit(h.repo);
        let pr: Record<string, unknown> | undefined;
        h.gh = (line) => {
            if (!line.startsWith("pr view feature/ACME-1 --json")) return undefined;
            return pr === undefined
                ? { code: 1, stdout: "", stderr: 'no pull requests found for branch "feature/ACME-1"', timedOut: false }
                : ok(JSON.stringify(pr));
        };
        writeFileSync(stateFile(h), JSON.stringify({ ...state(h), stage: "deliver" }));
        let status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /pull-request-open: NOT MET\n {4}orders-api: no pull request for feature\/ACME-1/);
        assert.deepEqual(h.ghRuns[0]?.options.credential, { program: "gh", account: "acme-work", host: "github.com" });

        pr = {
            number: 7,
            state: "OPEN",
            isDraft: false,
            url: "https://github.com/acme/orders-api/pull/7",
            headRefOid: head,
            statusCheckRollup: [
                { status: "COMPLETED", conclusion: "SUCCESS" },
                { status: "IN_PROGRESS", conclusion: "" },
            ],
        };
        status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /pull-request-open: met\n {4}orders-api: pull request #7 is open/);
        assert.match(status, /checks-pass: NOT MET\n {4}orders-api: 1 of 2 checks are still running/);
        assert.equal(state(h).pullRequests[h.repo].pr.number, 7);

        pr.statusCheckRollup = [{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }];
        status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /checks-pass: met\n {4}orders-api: all 2 checks passed/);
        assert.match(
            succeeded(await h.call({ action: "advance", ticket: "ACME-1" })),
            /^Moved ACME-1 from deliver to accept/,
        );
    });

    test("pull-request-open resolves SSH alias remotes and passes -R without bogus GH_HOST", async () => {
        const gitSection: ConnectorModule = {
            name: "git",
            version: "0.0.0",
            tools: [],
            sections: [{ name: "git", validate: () => [] }],
        };
        const h = harness({
            connectors: [gitSection],
            settings: {
                git: {
                    accounts: {
                        "github.com:acme/*": "acme-work",
                        "ghe.example.com:acme/*": "acme-ghe",
                    },
                    forges: {
                        "ghe-alias": { forge: "github", host: "ghe.example.com" },
                    },
                },
            },
        });
        await toBuild(h);
        git(h.repo, "checkout", "--quiet", "-b", "feature/ACME-1");
        const head = commit(h.repo);
        git(h.repo, "remote", "set-url", "origin", "git@github.com-work:acme/orders-api.git");
        writeFileSync(stateFile(h), JSON.stringify({ ...state(h), stage: "deliver" }));
        h.gh = () =>
            ok(
                JSON.stringify({
                    number: 12,
                    state: "OPEN",
                    isDraft: false,
                    url: "https://github.com/acme/orders-api/pull/12",
                    headRefOid: head,
                    statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }],
                }),
            );

        const status = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(status, /pull-request-open: met\n {4}orders-api: pull request #12 is open/);
        assert.match(status, /checks-pass: met\n {4}orders-api: all 1 checks passed/);
        assert.equal(h.ghRuns[0]?.args.includes("-R"), true);
        assert.equal(h.ghRuns[0]?.args.at(-1), "acme/orders-api");
        assert.equal(h.ghRuns[0]?.options.env?.GH_HOST, undefined);
        assert.deepEqual(h.ghRuns[0]?.options.credential, { program: "gh", account: "acme-work", host: "github.com" });

        // Self-hosted SSH alias mapped through git.forges sets GH_HOST and host-qualified -R.
        git(h.repo, "remote", "set-url", "origin", "git@ghe-alias:acme/orders-api.git");
        succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.equal(h.ghRuns[1]?.args.at(-1), "ghe.example.com/acme/orders-api");
        assert.equal(h.ghRuns[1]?.options.env?.GH_HOST, "ghe.example.com");
        assert.deepEqual(h.ghRuns[1]?.options.credential, {
            program: "gh",
            account: "acme-ghe",
            host: "ghe.example.com",
        });
    });

    test("scenarios need the approved plan; a pass needs evidence; a waiver asks; you-approve asks with the evidence", async () => {
        const h = harness();
        await started(h);
        const early = await h.call({
            action: "scenario",
            ticket: "ACME-1",
            number: 1,
            status: "pass",
            evidence: "saw 0.30",
        });
        assert.match(early.text, /the plan is not approved as it stands/);
        writePlan(h);
        succeeded(await h.call({ action: "submit_plan", ticket: "ACME-1" }));
        const bare = await h.call({ action: "scenario", ticket: "ACME-1", number: 1, status: "pass" });
        assert.match(bare.text, /a pass needs evidence/);
        const unknown = await h.call({ action: "scenario", ticket: "ACME-1", number: 9, status: "fail" });
        assert.match(unknown.text, /the plan has no scenario 9; it has 1 to 2/);
        succeeded(await h.call({ action: "scenario", ticket: "ACME-1", number: 1, status: "fail" }));
        const passed = succeeded(
            await h.call({
                action: "scenario",
                ticket: "ACME-1",
                number: 1,
                status: "pass",
                evidence: "The order showed 0.30.",
            }),
        );
        assert.match(passed, /1 of 2 scenarios passed or waived/);
        const asked = h.asked.length;
        succeeded(
            await h.call({
                action: "waive",
                ticket: "ACME-1",
                number: 2,
                reason: "Empty orders are rejected upstream.",
            }),
        );
        assert.equal(h.asked.length, asked + 1);
        assert.match(
            h.asked.at(-1)?.preview.body ?? "",
            /\*\*Scenario 2:\*\* An empty order totals 0\.\n\n\*\*Reason:\*\* Empty orders/,
        );
        assert.equal(state(h).scenarios["2"].status, "waived");

        // To the stage that lists you-approve and names scenario 1 alone.
        writeFileSync(stateFile(h), JSON.stringify({ ...state(h), stage: "accept" }));
        h.person = () => "decline";
        const declined = await h.call({ action: "advance", ticket: "ACME-1" });
        assert.match(declined.text, /declined/);
        assert.equal(state(h).stage, "accept");
        const question = h.asked.at(-1);
        assert.equal(question?.preview.summary, "Move ACME-1 from accept to done?");
        assert.match(question?.preview.body ?? "", /scenarios-pass: met/);
        assert.match(
            question?.preview.body ?? "",
            /1\. An order of 3 items at 0\.10 totals 0\.30\. — \*\*passed: The order showed 0\.30\.\*\*/,
        );
        h.person = () => "allow";
        assert.match(
            succeeded(await h.call({ action: "advance", ticket: "ACME-1" })),
            /^Moved ACME-1 from accept to done, with the person's yes/,
        );
        assert.partialDeepStrictEqual(h.events.at(-1), { to: "done", last: true, via: "advance" });
        assert.deepEqual(h.holdsFile().holds, [], "a workflow at its last stage holds nothing");
        assert.match(succeeded(await h.call({ action: "advance", ticket: "ACME-1" })), /the work is done/);
    });

    test("you-approve with other conditions unmet is refused before anyone is asked", async () => {
        const h = harness();
        await started(h);
        writeFileSync(stateFile(h), JSON.stringify({ ...state(h), stage: "accept" }));
        const refused = await h.call({ action: "advance", ticket: "ACME-1" });
        assert.equal(refused.isError, true);
        assert.match(refused.text, /scenarios-pass: NOT MET/);
        assert.equal(h.asked.length, 0);
    });

    test("back moves to an earlier stage and erases nothing", async () => {
        const h = harness();
        await toBuild(h);
        const text = succeeded(await h.call({ action: "back", ticket: "ACME-1", stage: "plan" }));
        assert.match(text, /^Moved ACME-1 back from build to plan\. Nothing recorded was erased/);
        assert.ok(state(h).planApproved !== undefined);
        assert.partialDeepStrictEqual(h.events.at(-1), { from: "build", to: "plan", via: "back" });
        const forward = await h.call({ action: "back", ticket: "ACME-1", stage: "deliver" });
        assert.match(forward.text, /is not before plan/);
    });
});

describe("status", () => {
    test("with a ticket: the stage, the folder, each condition, the holds and the repositories", async () => {
        const h = harness();
        await started(h);
        const text = succeeded(await h.call({ action: "status", ticket: "ACME-1" }));
        assert.match(text, /^ACME-1 · feature · stage 1 of 6: understand\nGoal: Write what you learn in the notes\n/);
        assert.match(
            text,
            new RegExp(`Ticket folder: ${path.join(h.ticketsDir, "ACME-1")} \\(notes\\.md, plan\\.md\\)`),
        );
        assert.match(text, /To leave this stage:\n {2}notes-updated: NOT MET\n {4}notes\.md has not changed/);
        assert.match(
            text,
            /Held until their condition is met:\n {2}git commit, write, edit until plan-approved \(in orders-api\)\n {2}git push, pr create until tests-pass-at-head/,
        );
        assert.match(text, /Repositories:\n {2}orders-api \(.*\) on main at [0-9a-f]{7}, tree clean/);
    });

    test("without a ticket: every active workflow, and a state file that is not valid", async () => {
        const h = harness();
        await started(h);
        await started(h, "ACME-2");
        await import("node:fs").then((fs) =>
            fs.mkdirSync(path.join(h.stateDir, "workflows", "ACME-3"), { recursive: true }),
        );
        writeFileSync(stateFile(h, "ACME-3"), "{ not json");
        const text = succeeded(await h.call({ action: "status" }));
        assert.match(
            text,
            /^ACME-1: feature, stage understand \(1 of 6\); held: git commit, write, edit until plan-approved/m,
        );
        assert.match(text, /^ACME-2: feature, stage understand/m);
        assert.match(text, /^ACME-3: the state file is not valid/m);
    });

    test("a corrupt holds file fails closed in the hook until status writes it again", async () => {
        const h = harness();
        await started(h);
        writeFileSync(path.join(h.stateDir, "workflow-holds.json"), "{ broken");
        const blocked = hook(h, write(path.join(h.ticketsDir, "ACME-1", "notes.md")));
        assert.equal(blocked.finalDecision, "deny");
        assert.match(blocked.finalReason ?? "", /cannot read the workflow holds/);
        succeeded(await h.call({ action: "status" }));
        assert.notEqual(hook(h, write(path.join(h.ticketsDir, "ACME-1", "notes.md"))).finalDecision, "deny");
    });
});

describe("the tool's input", () => {
    test("each action takes what it needs and nothing else, blocked before anyone is asked", async () => {
        const h = harness();
        const cases: Array<[Record<string, unknown>, RegExp]> = [
            [{ action: "fly" }, /unknown action "fly"/],
            [
                { action: "start" },
                /workflow start needs ticket\. Usage: workflow start \{ticket, workflow\?, replace\?\}/,
            ],
            [{ action: "list", ticket: "ACME-1" }, /workflow list does not use ticket/],
            [{ action: "scenario", ticket: "ACME-1", number: 1 }, /needs status/],
        ];
        for (const [input, expected] of cases) {
            const result = await h.call(input);
            assert.equal(result.isError, true);
            assert.match(result.text, expected);
        }
        assert.equal(h.asked.length, 0);
    });
});

describe("the connector", () => {
    test("guards the workflow folders, registers its gate, and refuses a second runtime", async () => {
        const h = harness({ section: { folders: ["flows"] } });
        const listed = h.jig.protectedPaths.list().map((entry) => entry.path);
        assert.ok(listed.includes(path.join(h.configDir, "flows")));
        const { createWorkflowConnector } = await import("@clawdbuilder/jig-workflow");
        const connector = createWorkflowConnector();
        connector.register?.(h.jig);
        assert.throws(() => connector.register?.(harness().jig), /one connector for each runtime/);
    });
});
