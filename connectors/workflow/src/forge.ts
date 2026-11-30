// The pull request of a repository's branch, as `gh` shows it, for `pull-request-open` and `checks-pass`. `gh` runs
// through Jig's `exec.run`, which attaches the token of the account `git.accounts` names for origin, so this connector
// never sees a credential. A host other than github.com is told to `gh` with `GH_HOST`.
import type { JigApi, RunOptions } from "@clawdbuilder/jig-protocol";
import { errorMessage, isObject } from "@clawdbuilder/jig-runtime";
import type { RepoView } from "./repos.ts";
import type { PullRequestReading } from "./store.ts";
import { firstLine } from "./values.ts";

const GH_TIMEOUT_MS = 30_000;
const FIELDS = "state,url,number,headRefOid,isDraft,statusCheckRollup";
const NO_PR = /no (?:open )?pull requests? found|could not find any pull requests?/i;
const SIGN_IN = /gh auth login|not logged in|HTTP 401|bad credentials|authentication required/i;
const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const PENDING = new Set(["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED"]);

/** A `git.accounts` pattern (`host:owner/name`, `*` for any characters) as a regular expression, without case. */
function accountPattern(pattern: string): RegExp {
    const quoted = pattern.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${quoted.replace(/\*/g, ".*")}$`);
}

/** The `gh` account `git.accounts` names for a remote: the first pattern that matches. */
export function accountFor(gitSection: unknown, host: string, repoPath: string): string | undefined {
    const accounts = isObject(gitSection) && isObject(gitSection.accounts) ? gitSection.accounts : {};
    const remote = `${host}:${repoPath}`.toLowerCase();
    for (const [pattern, account] of Object.entries(accounts)) {
        if (typeof account === "string" && accountPattern(pattern).test(remote)) return account;
    }
    return undefined;
}

/** The checks of a roll-up, counted: a check run by its conclusion, a commit status by its state. */
export function countChecks(rollup: unknown): NonNullable<PullRequestReading["checks"]> {
    const counts = { pass: 0, fail: 0, pending: 0, total: 0 };
    for (const item of Array.isArray(rollup) ? rollup : []) {
        if (!isObject(item)) continue;
        counts.total++;
        const status = String(item.status ?? "").toUpperCase();
        const outcome = String(item.conclusion ?? item.state ?? "").toUpperCase();
        if ((status !== "" && status !== "COMPLETED") || PENDING.has(outcome) || outcome === "") counts.pending++;
        else if (PASSED.has(outcome)) counts.pass++;
        else counts.fail++;
    }
    return counts;
}

/** Reads the pull request of the checked-out branch. Never throws: a failure is the reading's `error`. */
export async function readPullRequest(
    jig: JigApi,
    view: RepoView,
    now: Date,
    signal?: AbortSignal,
): Promise<PullRequestReading> {
    const reading = { at: now.toISOString(), branch: view.branch ?? "", head: view.head ?? "" };
    if (view.head === undefined) return { ...reading, error: view.problem ?? "there is no commit yet" };
    if (view.branch === undefined) return { ...reading, error: "HEAD is detached, so there is no branch to look up" };
    const host = view.origin?.host ?? "github.com";
    const account =
        view.origin === undefined ? undefined : accountFor(jig.config.section("git"), host, view.origin.path);
    const options: RunOptions = {
        cwd: view.root,
        timeoutMs: GH_TIMEOUT_MS,
        ...(signal === undefined ? {} : { signal }),
        ...(account === undefined ? {} : { credential: { program: "gh", account, host } }),
        ...(host === "github.com" ? {} : { env: { GH_HOST: host } }),
    };
    let result: Awaited<ReturnType<JigApi["exec"]["run"]>>;
    try {
        result = await jig.exec.run("gh", ["pr", "view", view.branch, "--json", FIELDS], options);
    } catch (error) {
        return { ...reading, error: firstLine(errorMessage(error)) };
    }
    const said = `${result.stderr}\n${result.stdout}`;
    if (result.code !== 0 || result.timedOut) {
        if (NO_PR.test(said)) return reading;
        const signIn = SIGN_IN.test(said) ? " (gh is not signed in: ask the person to run gh auth login)" : "";
        return { ...reading, error: `gh pr view failed: ${result.timedOut ? "timed out" : firstLine(said)}${signIn}` };
    }
    let pr: unknown;
    try {
        pr = JSON.parse(result.stdout);
    } catch {
        return { ...reading, error: "gh pr view printed something that is not JSON" };
    }
    if (!isObject(pr) || typeof pr.number !== "number" || typeof pr.state !== "string") {
        return { ...reading, error: "gh pr view printed no pull request" };
    }
    return {
        ...reading,
        pr: {
            number: pr.number,
            state: pr.state.toUpperCase(),
            isDraft: pr.isDraft === true,
            url: typeof pr.url === "string" ? pr.url : "",
            headRefOid: typeof pr.headRefOid === "string" ? pr.headRefOid : "",
        },
        checks: countChecks(pr.statusCheckRollup),
    };
}
