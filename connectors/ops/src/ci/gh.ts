// GitHub, through the `gh` command. gh keeps its own sign-in, so this plugin never sees a token: it starts gh from an
// argument list through jig-core, and reads what gh prints. Reads use gh's JSON output or `gh api`; a write that may
// have reached GitHub without its answer reaching us is checked once and never sent again.
//
// The repository is always named (`-R owner/name`, or a path under `repos/`), from the catalog. gh is started in the
// root folder, in no repository at all, so what it reads cannot depend on the folder the agent is in, and a flagged key
// in that repository's own .git/config cannot stop a CI call.
//
// Nothing is kept here between calls: each run says which account it used, and what was learned about the installed gh
// is the connector's (`GhState`).
import type { JigApi, RunResult } from "@clawdbuilder/jig-protocol";
import { accountFor, isObject } from "@clawdbuilder/jig-runtime";
import type { AccountMap } from "@clawdbuilder/jig-runtime";
import type { GhState } from "../context.ts";
import { outsideName } from "../framing.ts";
import { NEUTRAL_CWD } from "../values.ts";
import { CiFailure } from "./failure.ts";

const T_GH_READ = 30_000;
const T_GH_WRITE = 90_000;

export interface GhOptions {
    /** The Jig API of the call, which starts gh and attaches the account's token. */
    jig: JigApi;
    signal?: AbortSignal | undefined;
    timeoutMs?: number;
    maxBytes?: number;
    /** The GitHub repository the call is about, `owner/name`; `git.accounts` then picks the gh account. */
    slug?: string | undefined;
}

/** One run of gh, and the account it used for which remote, so a failure can name the account and the fix. */
export interface GhRun {
    result: RunResult;
    account?: string;
    remote?: string;
}

/** `git.accounts` from jig.json, when git-forge's section is loaded and valid; the account names are not secrets. */
function accounts(jig: JigApi): AccountMap | undefined {
    const raw = jig.config.section("git");
    if (!isObject(raw) || !isObject(raw.accounts)) return undefined;
    return raw.accounts as AccountMap;
}

/** The repository a gh call names: `-R owner/name`, or the `repos/owner/name` path of `gh api`. */
export function slugOf(args: readonly string[]): string | undefined {
    for (let i = 0; i < args.length - 1; i++) {
        if (args[i] === "-R" || args[i] === "--repo") {
            const value = args[i + 1] ?? "";
            if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) return value;
        }
    }
    if (args[0] === "api") {
        for (const arg of args.slice(1)) {
            const match = /^repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:\/|$)/.exec(arg);
            if (match?.[1] !== undefined) return match[1];
        }
    }
    return undefined;
}

/** The host every GitHub call goes to. A rerun's fingerprint names it, with the account that will send it. */
export const GITHUB_HOST = "github.com";

/** The gh account `git.accounts` picks for a repository, or undefined when none matches and gh's own account is used. */
export function accountOf(jig: JigApi, slug: string): string | undefined {
    return accountFor(accounts(jig), `${GITHUB_HOST}:${slug.toLowerCase()}`);
}

export async function gh(args: readonly string[], options: GhOptions): Promise<GhRun> {
    const slug = options.slug ?? slugOf(args);
    const remote = slug === undefined ? undefined : `${GITHUB_HOST}:${slug.toLowerCase()}`;
    const account = slug === undefined ? undefined : accountOf(options.jig, slug);
    const result = await options.jig.exec.run("gh", args, {
        cwd: NEUTRAL_CWD,
        timeoutMs: options.timeoutMs ?? T_GH_READ,
        signal: options.signal,
        maxOutputBytes: options.maxBytes,
        // Jig reads the account's token and attaches it: this plugin names the account and never sees the token.
        ...(account === undefined ? {} : { credential: { program: "gh" as const, account, host: GITHUB_HOST } }),
    });
    return account === undefined || remote === undefined ? { result } : { result, account, remote };
}

/**
 * Whether the installed gh has `gh api --allow-escape-sequences`. gh 2.97 and later refuse to print a response that is not JSON
 * and holds terminal escape sequences, as every CI log does, unless that flag is given; an older gh does not know the flag
 * and fails on it. gh's own help says which one this is, and it is asked once. An answer that cannot be had (gh would not
 * run, or timed out) is not kept, and counts as "no" for that call.
 */
export async function ghAllowsEscapes(state: GhState, options: GhOptions): Promise<boolean> {
    state.escapes ??= (async () => {
        try {
            const { result } = await gh(["help", "api"], {
                jig: options.jig,
                signal: options.signal,
                timeoutMs: 15_000,
            });
            if (result.code !== 0 || result.timedOut) return undefined;
            return `${result.stdout}\n${result.stderr}`.includes("--allow-escape-sequences");
        } catch {
            return undefined;
        }
    })();
    const answer = await state.escapes;
    if (answer === undefined) state.escapes = undefined;
    return answer === true;
}

/** Removes the user name and password from any URL in `text`, so no credential reaches the model or a message. */
function scrub(text: string): string {
    return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1");
}

/** The first few non-empty lines of gh's complaint, on one line. */
export function summaryOf(text: string, count = 3): string {
    const lines = scrub(text)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    const joined = lines.slice(0, count).join("; ");
    return joined.length > 400 ? `${joined.slice(0, 400)}...` : joined;
}

const SIGN_IN = /gh auth login|not logged in|HTTP 401|bad credentials|authentication required|no oauth token/i;

/**
 * The error of a failed gh call: what was run, and the hint for the usual cause. gh's own first lines of complaint are
 * what a server said, so they stay apart from the message (see failure.ts) and are framed when the result is made.
 */
export function ghFailure(what: string, run: GhRun): Error {
    const { result } = run;
    const said = result.timedOut ? "" : summaryOf(result.stderr || result.stdout);
    const reason = result.timedOut ? ": timed out" : said === "" ? `: exit ${result.code}` : "";
    const hint = SIGN_IN.test(result.stderr) ? " (gh is not signed in: run gh auth login yourself)" : "";
    const used =
        run.account === undefined || run.remote === undefined
            ? undefined
            : { account: run.account, remote: run.remote };
    const missed =
        used !== undefined &&
        /could not resolve to a repository|HTTP 404|\bnot found\b/i.test(`${result.stderr}\n${result.stdout}`);
    const accountHint =
        missed && used !== undefined
            ? ` (used gh account "${used.account}" for ${used.remote}; if that account cannot see it, add a "git.accounts" entry for this remote, or run "gh auth login" for that account)`
            : "";
    const message = `${what} failed${reason}${hint}${accountHint}`;
    return said === "" ? new Error(message) : new CiFailure(message, said);
}

/** The parsed JSON of a successful gh call. Any other outcome is a one-line error naming the call. */
export function ghJson<T>(what: string, run: GhRun): T {
    if (run.result.code !== 0 || run.result.timedOut) throw ghFailure(what, run);
    try {
        return JSON.parse(run.result.stdout) as T;
    } catch {
        throw new Error(`${what} returned output that is not JSON`);
    }
}

// ---- gh api -------------------------------------------------------------------------------------------------------

export interface ApiResponse {
    /** The HTTP status, or 0 when no response came (the network failed, or gh could not start the request). */
    status: number;
    /** Header names in lower case. */
    headers: Record<string, string>;
    body: string;
}

/**
 * Reads the output of `gh api -i`: a status line, the headers, a blank line, then the body. A `304` has no body, and gh
 * then exits with 1 and says `gh: HTTP 304`; any other status from 300 up is the same. The status is therefore taken
 * from the status line, not from the exit code.
 */
export function parseApiOutput(result: RunResult): ApiResponse {
    const head = /^HTTP\/[\d.]+ (\d{3})[^\n]*\r?\n/.exec(result.stdout);
    if (!head) {
        const status = /HTTP (\d{3})/.exec(result.stderr)?.[1];
        return { status: status ? Number(status) : result.code === 0 ? 200 : 0, headers: {}, body: result.stdout };
    }
    const rest = result.stdout.slice(head[0].length);
    const split = rest.search(/\r?\n\r?\n/);
    const headerText = split < 0 ? rest : rest.slice(0, split);
    const body = split < 0 ? "" : rest.slice(split).replace(/^\r?\n\r?\n/, "");
    const headers: Record<string, string> = {};
    for (const line of headerText.split(/\r?\n/)) {
        const colon = line.indexOf(":");
        if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    return { status: Number(head[1]), headers, body };
}

interface ApiGet extends GhOptions {
    /** The ETag of the answer we already hold. GitHub then answers `304` for free when nothing changed. */
    etag?: string | undefined;
}

/** One `GET` with its status and headers. A status of 300 or more is returned, not thrown: the caller decides. */
export async function apiGet(path: string, options: ApiGet): Promise<ApiResponse> {
    const args = ["api", "-i", ...(options.etag ? ["-H", `If-None-Match: ${options.etag}`] : []), path];
    const run = await gh(args, options);
    const response = parseApiOutput(run.result);
    if (response.status === 0) throw ghFailure(`gh api ${path}`, run);
    return response;
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** The JSON of one `GET`. A status outside 200 to 299 is an error. */
export async function apiJson<T>(path: string, options: GhOptions): Promise<T> {
    const response = await apiGet(path, options);
    if (response.status < 200 || response.status > 299) {
        const message = (safeJson(response.body) as { message?: string } | undefined)?.message ?? "";
        const hint = response.status === 401 ? " (gh is not signed in: run gh auth login yourself)" : "";
        throw new CiFailure(`gh api ${path} failed: HTTP ${response.status}${hint}`, message);
    }
    return JSON.parse(response.body) as T;
}

// ---- writes -------------------------------------------------------------------------------------------------------

/**
 * Whether a call that failed may still have reached GitHub: it timed out, or the connection broke or the server
 * answered with a gateway error after the request was sent. The caller then checks once what GitHub holds and never
 * sends the request again, because a second rerun could land twice.
 */
function mayHaveLanded(result: RunResult): boolean {
    if (result.timedOut) return true;
    if (result.code === 0) return false;
    const reasons = new RegExp(
        [
            "timed? ?out|deadline exceeded|connection (?:reset|closed|aborted)|broken pipe|unexpected eof|\\beof\\b",
            "hung up|tls handshake|HTTP 5\\d\\d|\\b50[0-4]\\b",
        ].join("|"),
        "i",
    );
    return reasons.test(result.stderr);
}

export type Sent = { kind: "sent"; result: RunResult; account?: string } | { kind: "lost"; why: string };

/**
 * Runs a gh command that changes something on GitHub. A definite failure throws. When the answer was lost (a timeout, a
 * broken connection, a gateway error, a cancelled call) the request may have landed, so this returns `lost` and the
 * caller checks once; it never runs the command again.
 */
export async function ghWrite(what: string, args: readonly string[], options: GhOptions): Promise<Sent> {
    let run: GhRun;
    try {
        run = await gh(args, { ...options, timeoutMs: options.timeoutMs ?? T_GH_WRITE });
    } catch (error) {
        if (options.signal?.aborted) return { kind: "lost", why: "the call was cancelled" };
        throw error;
    }
    const { result } = run;
    if (result.code === 0 && !result.timedOut) {
        return run.account === undefined ? { kind: "sent", result } : { kind: "sent", result, account: run.account };
    }
    if (options.signal?.aborted || mayHaveLanded(result)) {
        const seconds = Math.round((options.timeoutMs ?? T_GH_WRITE) / 1000);
        return {
            kind: "lost",
            why: result.timedOut
                ? `timed out after ${seconds} s`
                : options.signal?.aborted
                  ? "the call was cancelled"
                  : outsideName(summaryOf(result.stderr), 200),
        };
    }
    throw ghFailure(what, run);
}
