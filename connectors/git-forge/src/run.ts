// git, through Jig. Jig starts git from an argument list with hooks, `core.fsmonitor` and prompts off, refuses a
// repository whose `.git/config` would run a command, and passes on the person's ssh agent. This file only adds what a
// tool wants on top: one-line failures, default timeouts and credentials taken out of every address.
import type { JigApi, RunResult } from "@clawdbuilder/jig-protocol";

const T_LOCAL = 30_000;
export const T_NETWORK = 60_000;
export const T_PUSH = 120_000;

interface GitOptions {
    signal?: AbortSignal | undefined;
    timeoutMs?: number;
}

export function git(jig: JigApi, repo: string, args: readonly string[], options: GitOptions = {}): Promise<RunResult> {
    return jig.exec.git(repo, args, {
        timeoutMs: options.timeoutMs ?? T_LOCAL,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
}

/** Removes the user name and password from any URL in `text`, so no credential reaches the model or a message. */
export function scrub(text: string): string {
    return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s"']+@/gi, "$1");
}

/** The first few non-empty lines of a program's complaint, on one line. */
export function summaryOf(text: string, count = 3): string {
    const joined = scrub(text)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, count)
        .join("; ");
    return joined.length > 400 ? `${joined.slice(0, 400)}...` : joined;
}

/** git's standard output. A failure becomes a one-line error that names the subcommand. */
export async function gitOut(
    jig: JigApi,
    repo: string,
    args: readonly string[],
    options: GitOptions = {},
): Promise<string> {
    const result = await git(jig, repo, args, options);
    if (result.code === 0 && !result.timedOut) return result.stdout;
    const sub = args.find((arg) => !arg.startsWith("-") && !arg.includes("=")) ?? "command";
    if (result.timedOut) throw new Error(`git ${sub} timed out`);
    throw new Error(`git ${sub} failed: ${summaryOf(result.stderr || result.stdout) || `exit ${result.code}`}`);
}

/**
 * git's standard output when the command succeeded, else undefined. For questions whose answer may be "no". A refusal
 * from Jig (a `.git/config` that would run a command) is not a "no": it is thrown, so the model is told.
 */
export async function gitTry(
    jig: JigApi,
    repo: string,
    args: readonly string[],
    options: GitOptions = {},
): Promise<string | undefined> {
    const result = await git(jig, repo, args, options);
    return result.code === 0 && !result.timedOut ? result.stdout : undefined;
}

export async function revParse(
    jig: JigApi,
    repo: string,
    ref: string,
    signal?: AbortSignal,
): Promise<string | undefined> {
    const out = await gitTry(jig, repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { signal });
    return out?.trim() || undefined;
}

/** The checked-out branch, or undefined on a detached HEAD. */
export async function currentBranch(jig: JigApi, repo: string, signal?: AbortSignal): Promise<string | undefined> {
    const out = await gitTry(jig, repo, ["branch", "--show-current"], { signal });
    return out?.trim() || undefined;
}

/**
 * Whether a call that failed may still have reached the remote: it timed out, or the connection broke or the server
 * answered with a gateway error after the request was sent. The caller then checks once what the remote holds and never
 * sends the request again, because a second push or comment could land twice.
 */
export function mayHaveLanded(result: RunResult): boolean {
    if (result.timedOut) return true;
    if (result.code === 0) return false;
    return /timed? ?out|deadline exceeded|connection (?:reset|closed|aborted)|broken pipe|unexpected eof|\beof\b|hung up|tls handshake|HTTP 5\d\d|\b50[0-4]\b/i.test(
        result.stderr,
    );
}
