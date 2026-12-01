// The actions that check the code at HEAD: `test`, which runs each bound repository's tests and records the result
// against the commit, and `review`, which shows the person the change and records their approval at exactly the commits
// they saw. Either result stops counting when HEAD moves.
import { InputError } from "@clawdbuilder/jig-runtime";
import path from "node:path";
import { changeState } from "./actions-plan.ts";
import type { Planned, Reply } from "./planned.ts";
import { git, inspect } from "./repos.ts";
import type { GitAnswer, RepoView } from "./repos.ts";
import type { WorkflowState } from "./store.ts";
import { errorLines, planTest, runTest, testIdentity } from "./tests.ts";
import type { TestPlan } from "./tests.ts";
import { ticketKey } from "./ticket.ts";
import { count, digest, indented, quoted, short } from "./values.ts";
import { startedWorkflow } from "./work.ts";
import type { Work } from "./work.ts";

type Input = Readonly<Record<string, unknown>>;

/** The bound repositories a call covers, read now: all of them, or the one `repo` names by folder, origin name or path. */
async function boundViews(work: Work, state: WorkflowState, repo: unknown): Promise<RepoView[]> {
    if (state.repos.length === 0) {
        throw new InputError(`no repository is bound to ${state.ticket}: bind one with workflow bind`);
    }
    const views = await Promise.all(state.repos.map((root) => inspect(work.jig, root, work.signal)));
    if (repo === undefined) return views;
    if (typeof repo !== "string") throw new InputError("repo must be text");
    const chosen = views.filter(
        (view) => view.name === repo || view.remoteName === repo || view.root === path.resolve(work.cwd, repo),
    );
    if (chosen.length === 0) {
        throw new InputError(
            `${quoted(repo)} is not bound to ${state.ticket}; bound: ${views.map((v) => v.name).join(", ")}`,
        );
    }
    return chosen;
}

// ---- test ---------------------------------------------------------------------------------------------------------

/** Whether a test call runs anything outside a sandbox, so it must ask: there is no sandbox that can run it, or a
 *  repository's command is set to run outside. Read from the settings alone, for `classify`. */
export function testsMayRunOutside(work: Pick<Work, "jig" | "settings">): boolean {
    return !work.jig.sandbox.canRun || work.settings.tests.some((rule) => rule.outside === true);
}

function planLines(plan: TestPlan, view: RepoView, sandboxed: boolean, timeout: number): string[] {
    const env = Object.keys(plan.env ?? {});
    return [
        `- **${plan.name}** at \`${short(view.head)}\`: \`${plan.command}\``,
        `  in ${plan.root}, ${sandboxed ? "in the sandbox" : "**outside the sandbox, as you**"}, at most ${timeout} s (${plan.source})`,
        ...(env.length === 0 ? [] : [`  with ${env.join(", ")} set`]),
        ...(plan.java === undefined ? [] : [`  Java: ${plan.java}`]),
        ...(view.clean === false
            ? ["  The tree has uncommitted changes: this run will not count for the commit."]
            : []),
    ];
}

export async function planTestRun(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { state } = startedWorkflow(work, ticket);
    const views = await boundViews(work, state, input.repo);
    const java = { home: work.places.home, env: process.env, platform: process.platform };
    const plans = views.map((view) => planTest(work.settings, view, ticket, java));
    const problems = plans.flatMap((plan) => (plan.problem === undefined ? [] : [plan.problem]));
    if (problems.length > 0) throw new InputError(problems.join("; "));
    // Where each runs is decided now, not when the call was classified: a sandbox that went away must not become an unasked run.
    const canRun = work.jig.sandbox.canRun;
    const sandboxed = plans.map((plan) => canRun && !plan.outside);
    const outside = sandboxed.filter((inside) => !inside).length;
    const timeout = work.settings.testTimeoutSeconds;
    const fingerprint = digest(
        "test",
        ticket,
        timeout,
        plans.map((plan, index) => [...testIdentity(plan, views[index]?.head), sandboxed[index]]),
    );
    const summary =
        outside === 0
            ? `Run the tests of ${ticket} in the sandbox (${count(plans.length, "repository", "repositories")})`
            : `Run the tests of ${ticket} OUTSIDE the sandbox, as you, with your credentials and network? (${count(outside, "repository", "repositories")})`;
    const body = [
        outside === 0 ? "These run in the sandbox:" : "A test can run anything. These commands would run:",
        "",
        ...plans.flatMap((plan, index) =>
            planLines(plan, views[index] as RepoView, sandboxed[index] === true, timeout),
        ),
    ].join("\n");
    return {
        preview: {
            summary,
            body,
            format: "markdown",
            fingerprint,
            answers: { allow: "Run once", session: "Allow tests this session", decline: "No" },
        },
        // Tests run the configured/detected command rather than recording a human sign-off, so "Allow for this session"
        // or an explicit jig.json rule may let subsequent runs proceed without prompting again. A shown preview's
        // fingerprint is still checked by checkApproved().
        needsApproval: false,
        run: () => runAll(work, ticket, plans, views, sandboxed),
    };
}

const TEST_HEARTBEAT_MS = 15_000;

async function runAll(
    work: Work,
    ticket: string,
    plans: readonly TestPlan[],
    views: readonly RepoView[],
    sandboxed: readonly boolean[],
): Promise<Reply> {
    const lines: string[] = [];
    let passed = 0;
    for (const [index, plan] of plans.entries()) {
        const view = views[index] as RepoView;
        const startedAt = Date.now();
        work.progress?.(`Running tests in ${view.name}: ${plan.command}`);
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        if (work.progress !== undefined) {
            const report = work.progress;
            heartbeat = setInterval(() => {
                const elapsed = Math.round((Date.now() - startedAt) / 1000);
                report(`Still running tests in ${view.name} (${elapsed} s)…`);
            }, TEST_HEARTBEAT_MS);
            heartbeat.unref?.();
        }
        try {
            const run = await runTest(work.jig, plan, view, {
                sandboxed: sandboxed[index] === true,
                timeoutSeconds: work.settings.testTimeoutSeconds,
                now: work.now,
                ...(work.signal === undefined ? {} : { signal: work.signal }),
            });
            await changeState(work, ticket, (state) => {
                state.tests[view.root] = run.record;
            });
            if (run.record.passed && run.record.clean) passed++;
            lines.push(
                `${view.name}: ${run.record.passed ? "PASSED" : "FAILED"}: ${run.record.summary} (${plan.command})`,
                ...(run.record.clean
                    ? []
                    : ["  The tree had uncommitted changes, so this does not count: commit, then test again."]),
                ...(plan.java === undefined ? [] : [`  Java: ${plan.java}`]),
                ...(run.record.passed ? [] : indented(errorLines(run.tail))),
                ...(run.record.passed || run.tail === ""
                    ? []
                    : ["  The end of the output:", ...indented(run.tail.split("\n"), "    ")]),
            );
        } catch (error) {
            // A cancelled call stops here; a repository that cannot be run does not stop the others.
            if (work.signal?.aborted === true) throw error;
            lines.push(`${view.name}: could not run: ${(error as Error).message.split("\n")[0]}`);
        } finally {
            if (heartbeat !== undefined) clearInterval(heartbeat);
        }
    }
    lines.push(`${passed} of ${count(plans.length, "repository", "repositories")} passed at HEAD on a clean tree.`);
    return {
        text: lines.join("\n"),
        data: { ticket, passed, total: plans.length },
        facts: { passed, total: plans.length, sandboxed: sandboxed.every(Boolean) },
    };
}

// ---- review -------------------------------------------------------------------------------------------------------

/** The branch a change is compared with: origin's default branch, else a `main` or `master` that is there. */
async function baseOf(work: Work, view: RepoView): Promise<string | undefined> {
    const origin = await git(
        work.jig,
        view.root,
        ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"],
        work.signal,
    );
    const candidates = [
        ...(origin.ok && origin.out !== "" ? [origin.out] : []),
        "origin/main",
        "origin/master",
        "main",
        "master",
    ];
    for (const candidate of candidates) {
        if (candidate === view.branch) continue;
        const found = await git(
            work.jig,
            view.root,
            ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`],
            work.signal,
        );
        if (found.ok) return candidate;
    }
    return undefined;
}

/** What the person reads about one repository's change: the commits and the files, against its base when one is found. */
async function changeOf(work: Work, view: RepoView): Promise<string[]> {
    const base = await baseOf(work, view);
    const range = base === undefined ? undefined : `${base}...HEAD`;
    const stat =
        range === undefined ? undefined : await git(work.jig, view.root, ["diff", "--stat", range], work.signal);
    const log =
        base === undefined
            ? undefined
            : await git(
                  work.jig,
                  view.root,
                  ["log", "--oneline", "--no-decorate", "-n", "30", `${base}..HEAD`],
                  work.signal,
              );
    const compared = stat?.ok === true && log?.ok === true;
    const said = (answer: GitAnswer): string => (answer.ok ? answer.out : "");
    const files = compared
        ? stat.out
        : said(await git(work.jig, view.root, ["show", "--stat", "--format=", "HEAD"], work.signal));
    const commits = compared
        ? log.out
        : said(await git(work.jig, view.root, ["log", "--oneline", "--no-decorate", "-n", "1"], work.signal));
    return [
        `## ${view.name}`,
        "",
        `- ${view.branch === undefined ? "detached HEAD" : `branch \`${view.branch}\``} at \`${view.head}\``,
        `- ${compared ? `compared with \`${base}\`` : "no base branch was found: showing the last commit"}`,
        ...(view.clean === false ? ["- **The tree has uncommitted changes, which this review does not cover.**"] : []),
        "",
        "### Commits",
        "",
        "```text",
        commits === "" ? "(none)" : commits,
        "```",
        "",
        "### Files changed",
        "",
        "```text",
        files === "" ? "(none)" : files,
        "```",
    ];
}

export async function planReview(work: Work, input: Input): Promise<Planned> {
    const ticket = ticketKey(input.ticket);
    const { state } = startedWorkflow(work, ticket);
    const views = await boundViews(work, state, input.repo);
    const missing = views.filter((view) => view.head === undefined);
    if (missing.length > 0)
        throw new InputError(`${missing.map((view) => view.name).join(", ")}: there is no commit to review`);
    const heads = Object.fromEntries(views.map((view) => [view.root, view.head as string]));
    const sections = await Promise.all(views.map((view) => changeOf(work, view)));
    return {
        preview: {
            summary: `Approve the change of ${ticket} at ${views.map((view) => `${view.name} ${short(view.head)}`).join(", ")}?`,
            body: [`# Review of ${ticket}`, "", ...sections.flatMap((section) => [...section, ""])].join("\n"),
            format: "markdown",
            fingerprint: digest("review", ticket, heads),
            answers: { allow: "Approve the change", decline: "Not yet" },
        },
        needsApproval: true,
        run: async (): Promise<Reply> => {
            const at = work.now().toISOString();
            await changeState(work, ticket, (current) => {
                for (const view of views) {
                    current.reviews[view.root] = {
                        head: view.head as string,
                        at,
                        ...(view.branch === undefined ? {} : { branch: view.branch }),
                    };
                }
            });
            return {
                text: `The person approved the change of ${ticket} at ${views.map((view) => `${view.name} ${short(view.head)}`).join(", ")}. A new commit needs another review.`,
                data: { ticket, heads },
                facts: { repositories: views.length },
            };
        },
    };
}
