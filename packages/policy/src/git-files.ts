// A repository's files as git keeps them: where its git folder is, and what HEAD says. Read directly, so a hook that judges a
// command before it runs needs no `git` program. A worktree's `.git` is a file that points to its own folder.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { realOrResolved } from "./shell-walk.ts";

/** A small file's text, or undefined when it is missing, too large to be one of git's, or unreadable. */
export function readSmall(file: string): string | undefined {
    try {
        return statSync(file).size > 64 * 1024 ? undefined : readFileSync(file, "utf8");
    } catch {
        return undefined;
    }
}

/** The git folder of a work tree: `.git` itself, or the folder a worktree's `.git` file points to. */
export function gitDirOf(repo: string): string | undefined {
    const dotGit = path.join(repo, ".git");
    try {
        if (statSync(dotGit).isDirectory()) return dotGit;
    } catch {
        return undefined;
    }
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readSmall(dotGit) ?? "")?.[1];
    return pointer === undefined ? undefined : path.resolve(repo, pointer);
}

/** The nearest folder at or above `dir` that holds a `.git`, or undefined. */
export function containingRepo(dir: string): string | undefined {
    for (let current = realOrResolved(dir); ; current = path.dirname(current)) {
        if (existsSync(path.join(current, ".git"))) return current;
        if (path.dirname(current) === current) return undefined;
    }
}

/** Whether the repository has a local branch of this name, as a loose ref or a packed one, in its own or the shared folder. */
export function branchExists(repo: string, name: string): boolean {
    const gitDir = gitDirOf(repo);
    if (gitDir === undefined || name.split("/").some((part) => part === "" || part === "." || part === ".."))
        return false;
    const common = readSmall(path.join(gitDir, "commondir"))?.trim();
    const dirs = [gitDir, ...(common === undefined || common === "" ? [] : [path.resolve(gitDir, common)])];
    const ref = `refs/heads/${name}`;
    for (const dir of dirs) {
        if (readSmall(path.join(dir, ...ref.split("/"))) !== undefined) return true;
        if (
            (readSmall(path.join(dir, "packed-refs")) ?? "").split("\n").some((line) => line.trim().endsWith(` ${ref}`))
        )
            return true;
    }
    return false;
}

/**
 * The branch a repository's HEAD is on: its name, `null` for a detached HEAD, or undefined when HEAD cannot be read (so
 * a caller that must know asks). A worktree has its own HEAD in its own git folder.
 */
export function headBranch(repo: string): string | null | undefined {
    const gitDir = gitDirOf(repo);
    if (gitDir === undefined) return undefined;
    const head = readSmall(path.join(gitDir, "HEAD"))?.trim();
    if (head === undefined || head === "") return undefined;
    const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
    if (ref === undefined) return /^[0-9a-f]{40,64}$/.test(head) ? null : undefined;
    return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
}
