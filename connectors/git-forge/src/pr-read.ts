// Pull requests on GitHub, read only: view and list. Output is bounded plain text.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned } from "./call.ts";
import { readOnly } from "./call.ts";
import { checksLine, fromRollup } from "./checks.ts";
import type { RollupItem } from "./checks.ts";
import { ghJson, ghOptions, ghTarget } from "./github.ts";
import type { GhTarget } from "./github.ts";
import { checkBranch, checkCount, checkLine, checkNumber } from "./names.ts";
import { resolveRepo } from "./repo.ts";
import type { Repo } from "./repo.ts";
import { currentBranch } from "./run.ts";
import { clip, plural } from "./text.ts";

const VIEW_FIELDS =
    "number,title,state,isDraft,author,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,url,body,labels,reviewRequests,autoMergeRequest";
const BODY_CHARS = 6000;

export interface PrDetail {
    number: number;
    title: string;
    state: string;
    isDraft: boolean;
    author?: { login?: string };
    baseRefName: string;
    headRefName: string;
    headRefOid: string;
    mergeable: string;
    reviewDecision: string;
    statusCheckRollup: RollupItem[] | null;
    url: string;
    body: string | null;
    labels?: { name: string }[];
    reviewRequests?: { login?: string; name?: string; slug?: string }[];
    autoMergeRequest?: { mergeMethod?: string } | null;
}

/** The pull request a call means: its number, a head branch, or the branch that is checked out. */
export async function selectorFor(
    repo: Repo,
    params: { number?: number; branch?: string },
    call: Call,
): Promise<string> {
    if (params.number !== undefined) return String(checkNumber(params.number));
    if (params.branch !== undefined) return checkBranch(params.branch);
    const branch = await currentBranch(call.jig, repo.root, call.signal);
    if (!branch) throw new Error(`HEAD is detached in ${repo.name}; pass number or branch`);
    return branch;
}

export function viewPr(target: GhTarget, selector: string, call: Call, fields = VIEW_FIELDS): Promise<PrDetail> {
    const args = ["pr", "view", selector, "--json", fields, ...target.flags];
    return ghJson<PrDetail>(call, "gh pr view", args, ghOptions(target, call));
}

export const checksOfPr = (pr: Pick<PrDetail, "statusCheckRollup">) => (pr.statusCheckRollup ?? []).map(fromRollup);

function formatPr(repo: Repo, pr: PrDetail): string {
    const flags = [pr.state.toLowerCase(), pr.isDraft ? "draft" : ""].filter(Boolean).join(", ");
    const body = (pr.body ?? "").trim();
    const more = body.length > BODY_CHARS ? `\n(${body.length - BODY_CHARS} more characters)` : "";
    const reviewers = (pr.reviewRequests ?? [])
        .map((request) => request.login ?? request.name ?? request.slug ?? "")
        .filter(Boolean);
    const auto = pr.autoMergeRequest;
    return [
        `PR #${pr.number} ${pr.title} [${flags}]${pr.author?.login ? ` by @${pr.author.login}` : ""} in ${repo.name}`,
        `${pr.headRefName} -> ${pr.baseRefName} at ${pr.headRefOid.slice(0, 7)}; mergeable: ${pr.mergeable || "UNKNOWN"}; review: ${pr.reviewDecision || "none"}`,
        checksLine(checksOfPr(pr)),
        (pr.labels ?? []).length > 0 ? `labels: ${(pr.labels ?? []).map((label) => label.name).join(", ")}` : "",
        reviewers.length > 0 ? `review requested from: ${reviewers.join(", ")}` : "",
        auto ? `auto-merge on (${(auto.mergeMethod ?? "merge").toLowerCase()})` : "",
        pr.url,
        body ? `\n${clip(body, BODY_CHARS)}${more}` : "",
    ]
        .filter((line) => line !== "")
        .join("\n");
}

export function planView(params: { repo?: string; number?: number; branch?: string }, call: Call): Planned {
    return readOnly(`pr view ${params.number ?? params.branch ?? "here"} in ${params.repo ?? "here"}`, async () => {
        const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
        const pr = await viewPr(await ghTarget(repo, call), await selectorFor(repo, params, call), call);
        return {
            text: formatPr(repo, pr),
            facts: { pr: pr.number },
            data: { number: pr.number, head: pr.headRefOid, state: pr.state },
        };
    });
}

interface PrRow {
    number: number;
    title: string;
    state: string;
    isDraft: boolean;
    headRefName: string;
    baseRefName: string;
    author?: { login?: string };
}

export interface ListParams {
    repo?: string;
    state?: string;
    author?: string;
    branch?: string;
    limit?: number;
}

const STATES = ["open", "closed", "merged", "all"] as const;

/** The state a list asks for. Checked here too: not every host holds a call to the tool's schema. */
export function checkState(value: unknown = "open"): (typeof STATES)[number] {
    const state = STATES.find((known) => known === value);
    if (state === undefined) throw new InputError("pr list: state must be one of open, closed, merged, all");
    return state;
}

export function planList(params: ListParams, call: Call): Planned {
    const state = checkState(params.state);
    const author = params.author === undefined ? undefined : checkLine(params.author, "author");
    const head = params.branch === undefined ? undefined : checkBranch(params.branch);
    const limit = checkCount(params.limit, 50);
    return readOnly(`pr list in ${params.repo ?? "here"}`, async () => {
        const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
        const target = await ghTarget(repo, call);
        const args = [
            "pr",
            "list",
            "--state",
            state,
            "--limit",
            String(limit),
            "--json",
            "number,title,state,isDraft,headRefName,baseRefName,url,author",
            ...(author ? [`--author=${author}`] : []),
            ...(head ? ["--head", head] : []),
            ...target.flags,
        ];
        const rows = await ghJson<PrRow[]>(call, "gh pr list", args, ghOptions(target, call));
        if (rows.length === 0) return { text: `No pull requests match in ${repo.name}.` };
        const listed = rows.map(
            (row) =>
                `#${row.number} ${row.state.toLowerCase()}${row.isDraft ? " draft" : ""} ${row.headRefName} -> ${row.baseRefName}  ${clip(row.title, 100)}${row.author?.login ? `  @${row.author.login}` : ""}`,
        );
        return {
            text: `${repo.name}: ${plural(rows.length, "pull request")}\n${listed.join("\n")}`,
            data: { numbers: rows.map((row) => row.number) },
        };
    });
}
