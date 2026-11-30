// GitHub, through the `gh` command. gh keeps its own sign-in, so these tools never see a token: gh is started from an
// argument list through Jig, and what it prints is read. When `git.accounts` names an account for the remote, Jig reads
// that account's token and attaches it to the one call.
//
// Which repository gh is told, and as which account, is settled once while a call is planned (`ghTarget`) and used for
// everything the plan then does, so origin cannot move between what the person saw and what is sent.
import type { RunResult } from "@clawdbuilder/jig-protocol";
import type { Call } from "./call.ts";
import { githubRepo } from "./forge.ts";
import { GITHUB_COM } from "./origin-host.ts";
import type { Remote, Repo } from "./repo.ts";
import { scrub, summaryOf } from "./run.ts";
import { sendOnce } from "./sent.ts";
import type { Sent } from "./sent.ts";

const T_GH_READ = 30_000;
const T_GH_WRITE = 90_000;

/** What gh is told about one repository. */
export interface GhTarget {
    repo: Repo;
    /** The GitHub repository behind origin; undefined when origin names none, and gh reads the repository's remotes. */
    remote: Remote | undefined;
    /** `-R [host/]owner/name`, or nothing. */
    flags: readonly string[];
    /** What names the repository in a preview's digest. */
    id: string;
}

export interface GhOptions {
    cwd: string;
    signal?: AbortSignal | undefined;
    timeoutMs?: number;
    /** Written to gh's standard input, for `--body-file -` and `--input -`. */
    input?: string | undefined;
    /** The GitHub host gh is told (`GH_HOST`). Left out for github.com, gh's own default. */
    host?: string | undefined;
    /** The gh account a matched `git.accounts` entry names. */
    account?: string | undefined;
}

/** What names a repository to gh: `owner/name` on github.com, `host/owner/name` on another host. */
function repoArgument(remote: Remote): string {
    return remote.host === GITHUB_COM ? remote.slug : `${remote.host}/${remote.slug}`;
}

export async function ghTarget(repo: Repo, call: Call): Promise<GhTarget> {
    const remote = await githubRepo(repo, call);
    return {
        repo,
        remote,
        flags: remote === undefined ? [] : ["-R", repoArgument(remote)],
        id: remote === undefined ? `folder:${repo.root}` : repoArgument(remote),
    };
}

/** The options of a gh call about one repository. */
export function ghOptions(target: GhTarget, call: Call): GhOptions {
    return {
        cwd: target.repo.root,
        signal: call.signal,
        host: target.remote?.host,
        account: target.remote?.account,
    };
}

export function gh(call: Call, args: readonly string[], options: GhOptions): Promise<RunResult> {
    const { account, signal, input } = options;
    const host = options.host ?? GITHUB_COM;
    return call.jig.exec.run("gh", args, {
        cwd: options.cwd,
        timeoutMs: options.timeoutMs ?? T_GH_READ,
        ...(signal === undefined ? {} : { signal }),
        ...(input === undefined ? {} : { input }),
        ...(account === undefined ? {} : { credential: { program: "gh" as const, account, host } }),
        ...(host === GITHUB_COM ? {} : { env: { GH_HOST: host } }),
    });
}

const SIGN_IN = /gh auth login|not logged in|HTTP 401|bad credentials|authentication required|no oauth token/i;
const MISSED = /could not resolve to a repository|HTTP 404|\bnot found\b/i;

/** A one-line error for a failed gh call: what was run, gh's own first line of complaint, and how to mend it. */
export function ghFailure(what: string, result: RunResult, options?: GhOptions): Error {
    const reason = result.timedOut ? "timed out" : summaryOf(result.stderr || result.stdout) || `exit ${result.code}`;
    const signIn = SIGN_IN.test(result.stderr) ? " (gh is not signed in: ask the person to run gh auth login)" : "";
    const account = options?.account;
    const missed =
        account !== undefined && MISSED.test(`${result.stderr}\n${result.stdout}`)
            ? ` (used gh account "${account}" on ${options?.host ?? GITHUB_COM}; if that account cannot see it, change the "git.accounts" entry for this remote, or ask the person to run "gh auth login" for that account)`
            : "";
    return new Error(`${what} failed: ${reason}${signIn}${missed}`);
}

/** The parsed JSON of a gh call that reads. Any other outcome is a one-line error naming the call. */
export async function ghJson<T>(call: Call, what: string, args: readonly string[], options: GhOptions): Promise<T> {
    const result = await gh(call, args, options);
    if (result.code !== 0 || result.timedOut) throw ghFailure(what, result, options);
    try {
        return JSON.parse(result.stdout) as T;
    } catch {
        throw new Error(`${what} returned output that is not JSON`);
    }
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

interface GraphqlAnswer<T> {
    data?: T;
    errors?: { message?: string }[];
}

/** A GraphQL read. The query and its variables travel on standard input, so nothing in them is read as an option. */
export async function graphql<T>(
    call: Call,
    query: string,
    variables: Record<string, unknown>,
    options: GhOptions,
): Promise<T> {
    const result = await gh(call, ["api", "graphql", "--input", "-"], {
        ...options,
        input: JSON.stringify({ query, variables }),
    });
    const parsed = safeJson(result.stdout) as GraphqlAnswer<T> | undefined;
    if (parsed?.errors?.length) throw new Error(`GitHub: ${scrub(parsed.errors[0]?.message ?? "the query failed")}`);
    if (result.code !== 0 || result.timedOut || parsed?.data === undefined) {
        throw ghFailure("gh api graphql", result, options);
    }
    return parsed.data;
}

/** Runs a gh command that changes something on GitHub, once. */
export function ghWrite(call: Call, what: string, args: readonly string[], options: GhOptions): Promise<Sent> {
    const timeoutMs = options.timeoutMs ?? T_GH_WRITE;
    return sendOnce({
        signal: options.signal,
        timeoutMs,
        send: () => gh(call, args, { ...options, timeoutMs }),
        failure: (result) => ghFailure(what, result, options),
    });
}

/** The last `/pull/<number>` in gh's output: gh prints the URL of what it created. */
export function prNumberFromUrl(text: string): number | undefined {
    const last = [...text.matchAll(/\/pull\/(\d+)\b/g)].at(-1);
    return last ? Number(last[1]) : undefined;
}

export function lastLine(text: string): string {
    return text.trim().split("\n").filter(Boolean).at(-1) ?? "";
}
