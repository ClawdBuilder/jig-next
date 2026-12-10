// What the actions of the GitHub Actions adapter share: the repository the call is about, the way gh is asked about it, and
// what gh prints for a run. The actions themselves are in github-read.ts (status, runs, run), github-log.ts (log) and
// github-rerun.ts (rerun).
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { InputError } from "../values.ts";
import type { CiContext } from "./adapter.ts";
import { apiJson, gh, ghJson } from "./gh.ts";
import type { GithubState } from "./github-checks.ts";
import type { CiService } from "./services.ts";

export interface GithubTarget {
    service: CiService;
    /** `owner/name`, from the catalog. */
    slug: string;
    jig: JigApi;
    signal: AbortSignal | undefined;
    /** The flags that name the repository on every gh command. */
    flags: readonly string[];
    /** The workflow file whose runs `runs` lists, when the catalog names one. */
    workflow: string | undefined;
    ctx: CiContext;
    /** What this call's reads of a commit learned (ETags, the wait GitHub asks for), so a wait's later polls ask for less. */
    held: GithubState;
}

export function githubTarget(service: CiService, ctx: CiContext): GithubTarget {
    return {
        service,
        slug: service.repo as string,
        jig: ctx.jig,
        signal: ctx.signal,
        flags: ["-R", service.repo as string],
        workflow: service.ci.system === "github-actions" ? service.ci.workflow : undefined,
        ctx,
        held: { answers: {}, polls: 0 },
    };
}

/** A run, as `gh run list` prints it. */
export interface RunRow {
    databaseId: number;
    name: string;
    workflowName?: string;
    displayTitle?: string;
    status: string;
    conclusion: string;
    headBranch: string;
    headSha: string;
    event: string;
    createdAt: string;
    url: string;
}

export interface Job {
    databaseId: number;
    name: string;
    status: string;
    conclusion: string;
    url: string;
    steps?: { name: string; status: string; conclusion: string; number: number }[];
}

export interface RunDetail extends RunRow {
    jobs: Job[];
}

export const RUN_FIELDS = "databaseId,name,workflowName,status,conclusion,headBranch,headSha,event,createdAt,url,jobs";

/** A run, a job or a step in a word: its conclusion once it has ended, its status before. */
export function outcomeOf(row: { status: string; conclusion: string }): string {
    return row.status === "completed" ? row.conclusion || "completed" : row.status;
}

export function need<T>(value: T | undefined, name: string, who: string): T {
    if (value === undefined) throw new InputError(`${who} needs ${name}`);
    return value;
}

/** The default branch of the repository. */
export async function defaultBranch(target: GithubTarget): Promise<string> {
    const { jig, signal, slug } = target;
    const found = (await apiJson<{ default_branch?: string }>(`repos/${slug}`, { jig, signal, slug })).default_branch;
    if (!found) throw new Error(`GitHub did not say which branch is the default of ${slug}`);
    return found;
}

export async function viewRun(target: GithubTarget, id: number, fields: string): Promise<RunDetail> {
    const { jig, signal, slug, flags } = target;
    return ghJson<RunDetail>(
        "gh run view",
        await gh(["run", "view", String(id), "--json", fields, ...flags], { jig, signal, slug }),
    );
}
