// A repository as the conditions see it: its HEAD, its checked-out branch, whether its tree is clean, and where origin
// is. Every fact comes from git through Jig's `exec.git` (hooks off, a repository whose configuration would run a command
// refused). Also here: which repository `bind` means, and the worktree it can make for the work's branch.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { errorMessage, InputError } from "@clawdbuilder/jig-runtime";
import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { firstLine, quoted } from "./values.ts";

export interface Remote {
    host: string;
    /** `owner/name`, or longer where groups nest, without `.git`. */
    path: string;
    /** Whether origin's address uses SSH (`user@host:path` or `ssh://`), where `host` may be an `~/.ssh/config` alias. */
    ssh?: boolean;
}

export interface RepoView {
    /** The real path of the work tree's root. */
    root: string;
    /** The folder's name. */
    name: string;
    /** Where origin is, when it has a host. */
    origin?: Remote;
    /** The repository's name as origin gives it (`orders-api`), so a worktree folder still answers to it. */
    remoteName?: string;
    /** The full commit HEAD is at. Absent when there is no commit, or HEAD cannot be read. */
    head?: string;
    /** The checked-out branch. Absent when HEAD is detached. */
    branch?: string;
    /** No changes, tracked or untracked. Absent when it cannot be told. */
    clean?: boolean;
    /** Why a fact is missing, when one is. */
    problem?: string;
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const PART = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const GIT_TIMEOUT_MS = 30_000;

/** The host and path of a remote address in any of git's forms with a host: https, ssh, git, or `user@host:path`. */
export function parseRemote(url: string | undefined): Remote | undefined {
    if (url === undefined) return undefined;
    const trimmed = url.trim();
    const match =
        /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|git:\/\/|[^@/\s]+@)([^/:\s]+)(?::\d+)?[/:]([^\s?#]+?)(?:\.git)?\/?$/.exec(
            trimmed,
        );
    const parts = match?.[2]?.split("/") ?? [];
    if (match === null || parts.length < 2 || parts.length > 20 || !parts.every((part) => PART.test(part))) {
        return undefined;
    }
    const ssh =
        /^ssh:\/\//i.test(trimmed) ||
        (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && /^[^@/\s]+@[^/:\s]+:/.test(trimmed));
    return { host: (match[1] as string).toLowerCase(), path: parts.join("/"), ...(ssh ? { ssh: true } : {}) };
}

export type GitAnswer = { ok: true; out: string } | { ok: false; why: string };

/** A git command in a repository, as an answer: what it printed, or why it failed in one line. Never throws. */
export async function git(
    jig: JigApi,
    root: string,
    args: readonly string[],
    signal?: AbortSignal,
): Promise<GitAnswer> {
    try {
        const result = await jig.exec.git(root, args, {
            timeoutMs: GIT_TIMEOUT_MS,
            ...(signal === undefined ? {} : { signal }),
        });
        if (result.code !== 0 || result.timedOut) {
            return { ok: false, why: firstLine(result.stderr) || `git ${args[0]} exited ${result.code}` };
        }
        return { ok: true, out: result.stdout.trim() };
    } catch (error) {
        return { ok: false, why: firstLine(errorMessage(error)) };
    }
}

/** Reads a repository. Never throws: what cannot be read is left out, and `problem` says why. */
export async function inspect(jig: JigApi, root: string, signal?: AbortSignal): Promise<RepoView> {
    const view: RepoView = { root, name: path.basename(root) };
    const [head, branch, status, origin] = await Promise.all([
        git(jig, root, ["rev-parse", "--verify", "--quiet", "HEAD"], signal),
        git(jig, root, ["symbolic-ref", "--short", "-q", "HEAD"], signal),
        git(jig, root, ["status", "--porcelain"], signal),
        git(jig, root, ["remote", "get-url", "origin"], signal),
    ]);
    if (head.ok && COMMIT.test(head.out)) view.head = head.out;
    else view.problem = head.ok || head.why === "" || /exited 1$/.test(head.why) ? "there is no commit yet" : head.why;
    if (branch.ok && branch.out !== "") view.branch = branch.out;
    if (status.ok) view.clean = status.out === "";
    const remote = origin.ok ? parseRemote(origin.out) : undefined;
    if (remote !== undefined) {
        view.origin = remote;
        view.remoteName = remote.path.split("/").at(-1);
    }
    return view;
}

/** The nearest folder at or above `dir` that holds a `.git`. */
function containingRepo(dir: string): string | undefined {
    for (let current = dir; ; current = path.dirname(current)) {
        if (existsSync(path.join(current, ".git"))) return current;
        if (path.dirname(current) === current) return undefined;
    }
}

function isFolder(dir: string): boolean {
    try {
        return statSync(dir).isDirectory();
    } catch {
        return false;
    }
}

/**
 * The folder `repo` names: an absolute path, one from the home folder, one from the call's folder, or a folder name in
 * the workspace (the folder that holds the working folder's repository). Without `repo`, the call's folder.
 */
export function namedFolder(repo: string | undefined, cwd: string, home: string): string {
    if (repo === undefined || repo === "") return cwd;
    if (repo === "~" || repo.startsWith("~/")) return path.join(home, repo.slice(1));
    if (path.isAbsolute(repo)) return repo;
    const near = path.resolve(cwd, repo);
    if (isFolder(near)) return near;
    const here = containingRepo(cwd);
    return path.join(here === undefined ? cwd : path.dirname(here), repo);
}

/** The real root of the work tree that holds `dir`; an `InputError` when there is none. */
export async function toplevel(jig: JigApi, dir: string, signal?: AbortSignal): Promise<string> {
    if (!isFolder(dir)) throw new InputError(`${quoted(dir, 200)} is not a folder`);
    const answer = await git(jig, dir, ["rev-parse", "--show-toplevel"], signal);
    if (!answer.ok || answer.out === "") {
        throw new InputError(`${quoted(dir, 200)} is not in a git work tree${answer.ok ? "" : ` (${answer.why})`}`);
    }
    return realpathSync(answer.out);
}

/**
 * A worktree for the work's branch beside `root`, named `<repo>-<ticket>`: the branch is made from HEAD when it does not
 * exist. A worktree already there on that branch is used as it is. Returns its real root.
 */
export async function worktreeFor(
    jig: JigApi,
    root: string,
    branch: string,
    ticket: string,
    signal?: AbortSignal,
): Promise<string> {
    const valid = await git(jig, root, ["check-ref-format", "--branch", branch], signal);
    if (!valid.ok) throw new InputError(`${quoted(branch)} is not a branch name git accepts`);
    const target = path.join(path.dirname(root), `${path.basename(root)}-${ticket}`);
    if (existsSync(target)) {
        const there = await git(jig, target, ["symbolic-ref", "--short", "-q", "HEAD"], signal);
        if (there.ok && there.out === branch) return realpathSync(target);
        throw new InputError(
            `${target} already exists and is not a worktree on ${branch}: move it, or bind it as it is`,
        );
    }
    const exists = await git(jig, root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], signal);
    const args = exists.ok ? ["worktree", "add", target, branch] : ["worktree", "add", "-b", branch, target, "HEAD"];
    const added = await git(jig, root, args, signal);
    if (!added.ok) throw new Error(`git could not add the worktree ${target}: ${added.why}`);
    return realpathSync(target);
}
