// What a review covers: which repositories (a ticket's bound ones, the one `repo` names, or the one the call's folder is
// in), which scope of changes, and the path it is limited to. A ticket's repositories are read from the workflow state,
// `<stateDir>/workflows/<TICKET>/workflow.json`, which the workflow connector writes; this connector only reads it.
import { isObject, RefusedError } from "@clawdbuilder/jig-runtime";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { branchOf, diffOf, headOf, MAINLINE_BRANCHES, repoRoot } from "./git.ts";
import type { GitContext } from "./git.ts";
import type { ReviewFileScope, ReviewRepo } from "./types.ts";

export const SCOPES: readonly ReviewFileScope[] = ["branch", "staged", "unstaged"];

export interface ScopeRequest {
    scope?: ReviewFileScope;
    repo?: string;
    path?: string;
    ticket?: string;
    cwd: string;
    stateDir: string;
}

/** What a round shows: the repositories with their HEAD now, and the diff of them all. */
export interface Collected {
    scope: ReviewFileScope;
    ticket?: string;
    path?: string;
    repos: ReviewRepo[];
    diff: string;
}

/** The roots bound to a ticket by the workflow connector. */
export function ticketRepos(stateDir: string, ticket: string): string[] {
    const file = path.join(stateDir, "workflows", ticket, "workflow.json");
    if (!existsSync(file)) {
        throw new RefusedError(
            `review: ${ticket} has no workflow: start it and bind its repositories with the workflow tool`,
        );
    }
    let raw: unknown;
    try {
        raw = JSON.parse(readFileSync(file, "utf8"));
    } catch {
        throw new RefusedError(`review: the workflow state of ${ticket} cannot be read`);
    }
    const repos = isObject(raw) && Array.isArray(raw.repos) ? raw.repos : [];
    const roots = repos.filter((repo): repo is string => typeof repo === "string" && path.isAbsolute(repo));
    if (roots.length === 0)
        throw new RefusedError(`review: no repository is bound to ${ticket}: bind one with workflow bind`);
    return roots;
}

/** How each repository is named in the review: its folder name, or its whole path when two share a name. */
export function namesFor(roots: readonly string[]): ReviewRepo[] {
    const used = new Set<string>();
    return roots.map((root) => {
        let name = path.basename(root) || "root";
        if (used.has(name)) name = root.split(path.sep).join("/").replace(/^\/+/, "");
        used.add(name);
        return { root, name };
    });
}

/** The path a review is limited to, relative to each repository: nothing that leaves it. */
function cleanPath(limit: string | undefined): string | undefined {
    if (limit === undefined) return undefined;
    const normal = path.posix.normalize(limit.split(path.sep).join("/")).replace(/\/+$/, "");
    if (normal === "" || normal === ".") return undefined;
    if (path.posix.isAbsolute(normal) || normal === ".." || normal.startsWith("../")) {
        throw new RefusedError("review: path must be a path inside the repository, such as src/orders");
    }
    return normal;
}

/** The repositories a request covers, before any diff is made. */
async function rootsOf(ctx: GitContext, request: ScopeRequest): Promise<string[]> {
    if (request.ticket !== undefined) {
        const bound = ticketRepos(request.stateDir, request.ticket);
        if (request.repo === undefined) return bound;
        const wanted = path.resolve(request.cwd, request.repo);
        const chosen = bound.filter((root) => path.basename(root) === request.repo || root === wanted);
        if (chosen.length === 0) {
            throw new RefusedError(
                `review: ${request.repo} is not bound to ${request.ticket}; bound: ${bound.map((root) => path.basename(root)).join(", ")}`,
            );
        }
        return chosen;
    }
    return [await repoRoot(ctx, request.repo === undefined ? request.cwd : path.resolve(request.cwd, request.repo))];
}

/** `branch` for a ticket or on a feature branch; otherwise the unstaged changes of the working tree. */
async function defaultScope(
    ctx: GitContext,
    request: ScopeRequest,
    roots: readonly string[],
): Promise<ReviewFileScope> {
    if (request.ticket !== undefined) return "branch";
    const branch = await branchOf(ctx, roots[0] as string);
    return branch !== undefined && !MAINLINE_BRANCHES.has(branch) ? "branch" : "unstaged";
}

/** The repositories, their HEADs and the diff of a request, as they are now. */
export async function collect(ctx: GitContext, request: ScopeRequest): Promise<Collected> {
    const limit = cleanPath(request.path);
    const roots = await rootsOf(ctx, request);
    const scope = request.scope ?? (await defaultScope(ctx, request, roots));
    const named = namesFor(roots);
    const many = named.length > 1;
    const repos: ReviewRepo[] = [];
    const diffs: string[] = [];
    for (const repo of named) {
        const head = await headOf(ctx, repo.root);
        repos.push(head === undefined ? repo : { ...repo, head });
        const diff = await diffOf(ctx, {
            root: repo.root,
            scope,
            prefix: many ? `${repo.name}/` : "",
            ...(limit === undefined ? {} : { limit }),
        });
        if (diff.trim() !== "") diffs.push(diff);
    }
    return {
        scope,
        repos,
        diff: diffs.join("\n"),
        ...(request.ticket === undefined ? {} : { ticket: request.ticket }),
        ...(limit === undefined ? {} : { path: limit }),
    };
}

/** Two requests cover the same thing: the same repositories, scope, ticket and path. */
export function sameCoverage(a: Omit<Collected, "diff">, b: Omit<Collected, "diff">): boolean {
    const roots = (c: Omit<Collected, "diff">) => c.repos.map((repo) => repo.root).join("\n");
    return a.scope === b.scope && a.ticket === b.ticket && a.path === b.path && roots(a) === roots(b);
}
