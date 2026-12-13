// Checking the checkout an agent is to work in. The daemon runs outside any sandbox and holds the control token, and
// `git status` can run programs that a repository's own configuration names (`core.fsmonitor`, `filter.*.clean`). So
// the repository's configuration is read first, with `git config --list`, which runs none of them, and a repository
// that sets one is refused before any other git command runs. Git itself is found outside the repository, runs with
// a small fixed environment, and every call turns the monitor and the hooks off.
import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { defaultProtectedPaths, refusalFromList } from "@clawdbuilder/jig-policy";
import { inside } from "./env.ts";
import { RunRefusal } from "./run-refusal.ts";

/** Flags every git call of the daemon has. */
export const GIT_FIXED = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "color.ui=false"];

export interface GitResult {
    code: number;
    stdout: string;
}
export type GitRunner = (args: readonly string[], cwd: string) => Promise<GitResult>;

/** The first `git` on `PATH` that is an absolute file outside `repo`, by its real path. */
export function resolveGit(searchPath: string | undefined, repo: string): string | undefined {
    for (const entry of (searchPath ?? "").split(path.delimiter)) {
        if (!path.isAbsolute(entry)) continue;
        const candidate = path.join(entry, "git");
        try {
            accessSync(candidate, constants.X_OK);
            const real = realpathSync(candidate);
            if (!inside(real, repo) && !inside(path.resolve(entry), repo)) return real;
        } catch {
            // Not here.
        }
    }
    return undefined;
}

/** Runs one git program with a fixed environment: no `GIT_DIR`, no prompt for a password, a C locale. */
export function gitRunner(git: string, home: string): GitRunner {
    const env = { HOME: home, PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" };
    return (args, cwd) =>
        new Promise((resolve) => {
            execFile(
                git,
                [...args],
                { cwd, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 20_000, windowsHide: true },
                (error, stdout) => {
                    const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
                    resolve({ code, stdout: String(stdout) });
                },
            );
        });
}

export interface CheckRepoInput {
    repo: string;
    home: string;
    /** Folders the checkout may neither be inside nor hold: Jig's state and configuration, the agent's profile, the
     *  secret stores. */
    forbidden: readonly string[];
    git: GitRunner;
    /** Whether uncommitted changes refuse the run. A branch: not when the checkout is on it (a resume's own work). */
    dirty: "refuse" | "allow" | { allowOnBranch: string };
    uid?: number;
}

export interface RepoCheck {
    /** The real top-level folder. */
    repo: string;
    /** The branch checked out; undefined for a detached HEAD. */
    branch?: string;
}

function refuse(message: string): never {
    throw new RunRefusal("repo", message);
}

function realFolder(repo: string, uid: number | undefined): string {
    if (!path.isAbsolute(repo) || repo.length > 4096 || /[\0\r\n]/.test(repo)) {
        refuse("the repository must be an absolute path on one line");
    }
    let real = "";
    try {
        real = realpathSync(repo);
    } catch {
        refuse(`${repo} is not there`);
    }
    const stat = lstatSync(real);
    if (!stat.isDirectory()) refuse(`${repo} is not a folder`);
    if (uid !== undefined && stat.uid !== uid) refuse(`${repo} belongs to another user`);
    if ((stat.mode & 0o002) !== 0) refuse(`${repo} can be written by every user`);
    return real;
}

/** The secret folders of the policy engine's defaults (`~/.ssh`, the pass store, ...): no checkout may hold one. */
export function secretFolders(input: {
    home: string;
    stateDir: string;
    configDir: string;
    env: NodeJS.ProcessEnv;
}): string[] {
    return defaultProtectedPaths(input)
        .filter((entry) => entry.kind === "secret" && path.isAbsolute(entry.path))
        .map((entry) => entry.path);
}

const realOrResolved = (file: string): string => {
    try {
        return realpathSync(file);
    } catch {
        return path.resolve(file);
    }
};

function checkPlace(real: string, home: string, forbidden: readonly string[]): void {
    if (real === path.parse(real).root) refuse("an agent cannot work in the root folder");
    if (real === realOrResolved(home)) refuse("an agent cannot work in the home folder itself");
    for (const folder of forbidden) {
        if (!path.isAbsolute(folder)) continue;
        const other = realOrResolved(folder);
        if (inside(other, real)) refuse(`${real} holds ${other}, which no agent may work in`);
        if (inside(real, other)) refuse(`${real} is inside ${other}, which no agent may work in`);
    }
}

/** Checks the checkout, in this order: the folder, where it is, git's configuration, that it is a top level, and then
 *  (only then) whether it has uncommitted changes. Throws a `RunRefusal`. */
export async function checkRepo(input: CheckRepoInput): Promise<RepoCheck> {
    const uid = input.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
    const real = realFolder(input.repo, uid);
    checkPlace(real, input.home, input.forbidden);
    const listing = await input.git(
        [...GIT_FIXED, "config", "--list", "--null", "--show-origin", "--show-scope"],
        real,
    );
    if (listing.code !== 0) refuse(`git cannot read the configuration of ${real}`);
    const refusal = refusalFromList(listing.stdout, real);
    if (refusal !== undefined) throw new RunRefusal("git-config", refusal);
    const top = await input.git([...GIT_FIXED, "rev-parse", "--show-toplevel"], real);
    if (top.code !== 0) refuse(`${real} is not a git checkout`);
    if (realOrResolved(top.stdout.trim()) !== real) {
        refuse(`${real} is not the top of its checkout (${top.stdout.trim()} is): name that folder`);
    }
    const head = await input.git([...GIT_FIXED, "symbolic-ref", "--short", "-q", "HEAD"], real);
    const branch = head.code === 0 && head.stdout.trim() !== "" ? head.stdout.trim().slice(0, 256) : undefined;
    const { dirty } = input;
    const skip =
        dirty === "allow" || (typeof dirty === "object" && branch !== undefined && branch === dirty.allowOnBranch);
    if (!skip) {
        const status = await input.git(
            ["--no-optional-locks", ...GIT_FIXED, "status", "--porcelain=v1", "-z", "--untracked-files=normal"],
            real,
        );
        if (status.code !== 0) refuse(`git status failed in ${real}`);
        if (status.stdout !== "") {
            throw new RunRefusal(
                "dirty",
                `${real} has uncommitted changes: commit or stash them, or allow a dirty start`,
            );
        }
    }
    return { repo: real, ...(branch === undefined ? {} : { branch }) };
}
