// The pull request of a repository's branch, as `gh` shows it, for `pull-request-open`, `checks-pass` and
// `pull-request-merged`. `gh pr view <branch>` finds a pull request in any state, an open one first, so a merged one
// comes back with state MERGED (and `mergedAt`) after its branch is deleted too. `gh` runs
// through Jig's `exec.run`, which attaches the token of the account `git.accounts` names for origin, so this connector
// never sees a credential. An SSH alias in origin (such as `github.com-work`) is resolved to its real host before
// talking to `gh`, matching `connectors/git-forge`.
import type { JigApi, RunOptions } from "@clawdbuilder/jig-protocol";
import { errorMessage, isObject } from "@clawdbuilder/jig-runtime";
import type { Remote, RepoView } from "./repos.ts";
import type { PullRequestReading } from "./store.ts";
import { firstLine } from "./values.ts";

const GITHUB_COM = "github.com";
const GH_TIMEOUT_MS = 30_000;
const SSH_G_TIMEOUT_MS = 3_000;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FIELDS = "state,url,number,headRefOid,isDraft,statusCheckRollup,mergedAt";
const NO_PR = /no (?:open )?pull requests? found|could not find any pull requests?/i;
const SIGN_IN = /gh auth login|not logged in|HTTP 401|bad credentials|authentication required/i;
const PASSED = new Set(["SUCCESS"]);
const SKIPPED = new Set(["SKIPPED", "NEUTRAL"]);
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

function byConvention(host: string): string {
    if (host.startsWith("github.com-") || host === "ssh.github.com") return GITHUB_COM;
    return host;
}

/** `hostname` from `ssh -G <host>`, in lower case, or undefined when ssh could not say. Never connects. */
async function askSsh(jig: JigApi, host: string, cwd: string, signal?: AbortSignal): Promise<string | undefined> {
    if (!HOST.test(host)) return undefined;
    try {
        const result = await jig.exec.run("ssh", ["-G", host], {
            cwd,
            timeoutMs: SSH_G_TIMEOUT_MS,
            input: "",
            ...(signal === undefined ? {} : { signal }),
        });
        if (result.code !== 0 || result.timedOut) return undefined;
        const name = /^hostname[ \t]+(\S+)[ \t]*$/m.exec(result.stdout)?.[1]?.toLowerCase();
        return name !== undefined && HOST.test(name) ? name : undefined;
    } catch {
        return undefined;
    }
}

function configuredHost(gitSection: unknown, alias: string, real: string): string | undefined {
    const forges = isObject(gitSection) && isObject(gitSection.forges) ? gitSection.forges : undefined;
    if (forges === undefined) return undefined;
    for (const key of [alias, real]) {
        const entry = forges[key];
        if (isObject(entry) && typeof entry.host === "string" && entry.host.trim() !== "") {
            return entry.host.trim().toLowerCase();
        }
    }
    return undefined;
}

/** Resolves an origin host (including SSH config aliases and `git.forges` overrides) to the host `gh` should talk to. */
async function resolveOriginHost(
    jig: JigApi,
    origin: Remote,
    cwd: string,
    gitSection: unknown,
    signal?: AbortSignal,
): Promise<{ host: string; accountCandidates: string[] }> {
    const alias = origin.host.toLowerCase();
    const answered = origin.ssh === true ? await askSsh(jig, alias, cwd, signal) : undefined;
    const real = byConvention(answered ?? alias);
    const host = configuredHost(gitSection, alias, real) ?? real;
    return { host, accountCandidates: [...new Set([host, real, alias])] };
}

/** `mergedAt` as `gh` prints it: a time. Anything else (null, an empty or zero time) says nothing. */
function isMoment(value: unknown): value is string {
    return typeof value === "string" && !value.startsWith("0001-") && !Number.isNaN(Date.parse(value));
}

/** The checks of a roll-up, counted: a check run by its conclusion, a commit status by its state. */
export function countChecks(rollup: unknown): NonNullable<PullRequestReading["checks"]> {
    const counts = { pass: 0, fail: 0, pending: 0, skipped: 0, total: 0 };
    for (const item of Array.isArray(rollup) ? rollup : []) {
        if (!isObject(item)) continue;
        counts.total++;
        const status = String(item.status ?? "").toUpperCase();
        const outcome = String(item.conclusion ?? item.state ?? "").toUpperCase();
        if ((status !== "" && status !== "COMPLETED") || PENDING.has(outcome) || outcome === "") counts.pending++;
        else if (PASSED.has(outcome)) counts.pass++;
        else if (SKIPPED.has(outcome)) counts.skipped++;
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
    const gitSection = jig.config.section("git");
    const resolved =
        view.origin === undefined
            ? { host: GITHUB_COM, accountCandidates: [GITHUB_COM] }
            : await resolveOriginHost(jig, view.origin, view.root, gitSection, signal);
    const { host } = resolved;
    const account =
        view.origin === undefined
            ? undefined
            : resolved.accountCandidates
                  .map((candidate) => accountFor(gitSection, candidate, view.origin?.path ?? ""))
                  .find((found) => found !== undefined);
    const repoFlags =
        view.origin === undefined ? [] : ["-R", host === GITHUB_COM ? view.origin.path : `${host}/${view.origin.path}`];
    const options: RunOptions = {
        cwd: view.root,
        timeoutMs: GH_TIMEOUT_MS,
        ...(signal === undefined ? {} : { signal }),
        ...(account === undefined ? {} : { credential: { program: "gh", account, host } }),
        ...(host === GITHUB_COM ? {} : { env: { GH_HOST: host } }),
    };
    let result: Awaited<ReturnType<JigApi["exec"]["run"]>>;
    try {
        result = await jig.exec.run("gh", ["pr", "view", view.branch, "--json", FIELDS, ...repoFlags], options);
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
    const state = pr.state.toUpperCase();
    return {
        ...reading,
        pr: {
            number: pr.number,
            state,
            isDraft: pr.isDraft === true,
            url: typeof pr.url === "string" ? pr.url : "",
            headRefOid: typeof pr.headRefOid === "string" ? pr.headRefOid : "",
            ...(state === "MERGED" && isMoment(pr.mergedAt) ? { mergedAt: pr.mergedAt } : {}),
        },
        checks: countChecks(pr.statusCheckRollup),
    };
}
