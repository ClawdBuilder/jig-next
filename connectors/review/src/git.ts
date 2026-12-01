// One repository's git state and the diff a review shows. Git runs through the Jig API (`exec.git`): from an argument list,
// with hooks, fsmonitor and prompts off, and refused in a repository whose own `.git/config` would run a command.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { RefusedError } from "@clawdbuilder/jig-runtime";
import { realpathSync } from "node:fs";
import path from "node:path";
import type { ReviewFileScope } from "./types.ts";

const QUICK_MS = 10_000;
const DIFF_MS = 60_000;
/** A diff a person can read in a page. Past this the review is refused rather than cut. */
export const MAX_DIFF_BYTES = 8 * 1024 * 1024;
/** Where a branch left its mainline: the first of these that exists. */
const MAINLINES = ["origin/develop", "origin/main", "origin/master", "develop", "main", "master"];
export const MAINLINE_BRANCHES: ReadonlySet<string> = new Set(["main", "master", "develop", "trunk"]);

export interface GitContext {
    jig: JigApi;
    signal?: AbortSignal;
}

async function git(ctx: GitContext, repo: string, args: readonly string[], timeoutMs = QUICK_MS) {
    const result = await ctx.jig.exec.git(repo, args, {
        timeoutMs,
        maxOutputBytes: MAX_DIFF_BYTES + 1,
        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    });
    if (result.timedOut) throw new RefusedError(`review: git ${args[0] ?? ""} timed out in ${repo}`);
    return result;
}

/** The real top folder of the repository that holds `folder`; a `RefusedError` when it is in none. */
export async function repoRoot(ctx: GitContext, folder: string): Promise<string> {
    const result = await git(ctx, folder, ["rev-parse", "--show-toplevel"]);
    const top = result.stdout.trim();
    if (result.code !== 0 || top === "") throw new RefusedError(`review: ${folder} is not in a git repository`);
    try {
        return realpathSync(top);
    } catch {
        return path.resolve(top);
    }
}

/** The full commit of HEAD, or undefined in a repository with no commit. */
export async function headOf(ctx: GitContext, root: string): Promise<string | undefined> {
    const result = await git(ctx, root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    const head = result.stdout.trim();
    return result.code === 0 && /^[0-9a-f]{40,64}$/.test(head) ? head : undefined;
}

/** The branch HEAD is on, or undefined when it is detached. */
export async function branchOf(ctx: GitContext, root: string): Promise<string | undefined> {
    const result = await git(ctx, root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    return result.code === 0 && result.stdout.trim() !== "" ? result.stdout.trim() : undefined;
}

/** Whether the tracked files, staged or not, are as HEAD has them. Untracked files cannot hide a commit's change. */
export async function trackedClean(ctx: GitContext, root: string): Promise<boolean> {
    const result = await git(ctx, root, ["diff", "--quiet", "HEAD", "--"]);
    return result.code === 0;
}

/** Where the current branch left its mainline: the merge base with develop, main or master (remote first). */
export async function branchBase(ctx: GitContext, root: string): Promise<string> {
    for (const ref of MAINLINES) {
        const exists = await git(ctx, root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
        if (exists.code !== 0) continue;
        const base = await git(ctx, root, ["merge-base", "HEAD", ref]);
        if (base.code === 0 && base.stdout.trim() !== "") return base.stdout.trim();
    }
    throw new RefusedError(
        `review: ${path.basename(root)} has no develop, main or master branch to compare with: use scope staged or unstaged`,
    );
}

/** File names from a command run with `-z`: separated by NUL, so a name with a space is whole. */
async function names(ctx: GitContext, root: string, args: readonly string[]): Promise<string[]> {
    const result = await git(ctx, root, args);
    if (result.code !== 0) throw new RefusedError(`review: git could not list the changes in ${root}`);
    return result.stdout.split("\0").filter((name) => name.length > 0);
}

export interface DiffRequest {
    root: string;
    scope: ReviewFileScope;
    /** Shown before each path, so files of several repositories stay apart; "" for one repository. */
    prefix: string;
    /** Limits the diff to this path inside the repository. */
    limit?: string;
}

/** The unified diff of one repository for a scope: tracked changes, then untracked files as added files. */
export async function diffOf(ctx: GitContext, request: DiffRequest): Promise<string> {
    const { root, scope } = request;
    const spec = request.limit === undefined ? [] : [request.limit];
    const prefixes = [`--src-prefix=a/${request.prefix}`, `--dst-prefix=b/${request.prefix}`];
    const base = ["diff", "--no-ext-diff", "--no-color", "--find-renames", "-U3", ...prefixes];
    let tracked: string[];
    if (scope === "staged") {
        // Before the first commit there is no HEAD to compare the index with.
        const against = (await headOf(ctx, root)) === undefined ? [] : ["HEAD"];
        tracked = [...base, "--cached", ...against, "--", ...spec];
    } else if (scope === "unstaged") tracked = [...base, "--", ...spec];
    else tracked = [...base, await branchBase(ctx, root), "--", ...spec];
    const result = await git(ctx, root, tracked, DIFF_MS);
    if (result.code !== 0) throw new RefusedError(`review: git could not make the diff in ${root}`);
    const parts = [result.stdout];
    if (scope !== "staged") {
        const untracked = await names(ctx, root, ["ls-files", "-z", "--others", "--exclude-standard", "--", ...spec]);
        for (const file of untracked) {
            const added = await git(ctx, root, [...base, "--no-index", "--", "/dev/null", file], DIFF_MS);
            // git exits 1 when the two differ, which an added file always does.
            if (added.code !== 0 && added.code !== 1) throw new RefusedError(`review: git could not show ${file}`);
            // The page finds a file's path in its headers; /dev/null would name no file.
            parts.push(added.stdout.replaceAll("--- /dev/null", `--- a/${request.prefix}${file}`));
        }
    }
    const diff = parts.filter((part) => part.trim() !== "").join("\n");
    if (Buffer.byteLength(diff) > MAX_DIFF_BYTES) {
        throw new RefusedError(
            `review: the diff of ${path.basename(root)} is larger than ${MAX_DIFF_BYTES / 1024 / 1024} MiB: limit it with path`,
        );
    }
    return diff;
}

/** The paths a diff changes, in order, each once: the new path of every `diff --git` header. */
export function filesOfDiff(diff: string): string[] {
    const files: string[] = [];
    for (const line of diff.split("\n")) {
        const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
        if (match?.[2] !== undefined && !files.includes(match[2])) files.push(match[2]);
    }
    return files;
}
