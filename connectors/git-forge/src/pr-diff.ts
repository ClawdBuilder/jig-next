// Pull request files and unified diff on GitHub, through `gh api repos/{owner}/{name}/pulls/{number}/files`. Read only.
import type { Call, Planned } from "./call.ts";
import { readOnly } from "./call.ts";
import { formatDiff, formatFiles } from "./diff-format.ts";
import type { ChangedFile, ChangeStatus } from "./diff-format.ts";
import { ghJson, ghOptions, ghTarget } from "./github.ts";
import type { GhTarget } from "./github.ts";
import { checkBranch, checkNumber, checkPath } from "./names.ts";
import { selectorFor, viewPr } from "./pr-read.ts";
import { resolveRepo } from "./repo.ts";

const PER_PAGE = 100;
const MAX_PAGES = 5;
const MAX_FILES = PER_PAGE * MAX_PAGES;

interface GhPrFile {
    filename: string;
    previous_filename?: string;
    status?: string;
    additions?: number;
    deletions?: number;
    patch?: string;
}

export interface DiffParams {
    repo?: string;
    number?: number;
    branch?: string;
    path?: string;
}

const KNOWN_STATUS = new Set<ChangeStatus>(["added", "removed", "modified", "renamed", "copied", "changed"]);

function statusOf(raw: string | undefined): ChangeStatus {
    return raw !== undefined && KNOWN_STATUS.has(raw as ChangeStatus) ? (raw as ChangeStatus) : "modified";
}

function toChangedFile(raw: GhPrFile): ChangedFile {
    const status = statusOf(raw.status);
    const additions = typeof raw.additions === "number" ? raw.additions : undefined;
    const deletions = typeof raw.deletions === "number" ? raw.deletions : undefined;
    const patch = typeof raw.patch === "string" && raw.patch !== "" ? raw.patch : undefined;
    const omittedReason =
        patch !== undefined
            ? undefined
            : status === "renamed" && (additions ?? 0) === 0 && (deletions ?? 0) === 0
              ? "renamed without content changes"
              : (status === "added" || status === "removed") && additions === 0 && deletions === 0
                ? "no content changes"
                : "binary file or patch too large";
    return {
        path: raw.filename,
        ...(raw.previous_filename === undefined ? {} : { previousPath: raw.previous_filename }),
        status,
        ...(additions === undefined ? {} : { additions }),
        ...(deletions === undefined ? {} : { deletions }),
        ...(patch === undefined ? { omittedReason } : { patch }),
    };
}

async function fetchFiles(
    target: GhTarget,
    number: number,
    call: Call,
): Promise<{ files: ChangedFile[]; more: boolean }> {
    const remote = target.remote;
    if (remote === undefined) {
        throw new Error(`origin of ${target.repo.name} is not a GitHub repository, so GitHub cannot be asked about it`);
    }
    const owner = encodeURIComponent(remote.owner);
    const name = encodeURIComponent(remote.name);
    const options = ghOptions(target, call);
    const files: ChangedFile[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
        const endpoint = `repos/${owner}/${name}/pulls/${number}/files?per_page=${PER_PAGE}&page=${page}`;
        const rows = await ghJson<GhPrFile[]>(call, "gh api (pull request files)", ["api", endpoint], options);
        if (!Array.isArray(rows)) throw new Error("gh api (pull request files) returned output that is not a list");
        for (const row of rows) if (typeof row?.filename === "string") files.push(toChangedFile(row));
        if (rows.length < PER_PAGE) return { files, more: false };
    }
    return { files, more: true };
}

function validateTargetParams(params: { number?: number; branch?: string }): { number?: number; branch?: string } {
    return {
        ...(params.number === undefined ? {} : { number: checkNumber(params.number) }),
        ...(params.branch === undefined ? {} : { branch: checkBranch(params.branch) }),
    };
}

async function resolveNumber(
    params: { repo?: string; number?: number; branch?: string },
    call: Call,
): Promise<{ repoName: string; target: GhTarget; number: number }> {
    const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
    const target = await ghTarget(repo, call);
    if (target.remote === undefined) {
        throw new Error(`origin of ${repo.name} is not a GitHub repository, so GitHub cannot be asked about it`);
    }
    const number =
        params.number ?? (await viewPr(target, await selectorFor(repo, params, call), call, "number")).number;
    return { repoName: repo.name, target, number };
}

export function planFiles(params: { repo?: string; number?: number; branch?: string }, call: Call): Planned {
    const checked = validateTargetParams(params);
    return readOnly(`pr files ${checked.number ?? checked.branch ?? "here"} in ${params.repo ?? "here"}`, async () => {
        const { repoName, target, number } = await resolveNumber({ ...params, ...checked }, call);
        const { files, more } = await fetchFiles(target, number, call);
        return formatFiles({ heading: `PR #${number}`, number, repoName, forge: "GitHub" }, files, more, MAX_FILES);
    });
}

export function planDiff(params: DiffParams, call: Call): Planned {
    const checked = validateTargetParams(params);
    const filterPath = params.path === undefined ? undefined : checkPath(params.path);
    return readOnly(`pr diff ${checked.number ?? checked.branch ?? "here"} in ${params.repo ?? "here"}`, async () => {
        const { repoName, target, number } = await resolveNumber({ ...params, ...checked }, call);
        const { files, more } = await fetchFiles(target, number, call);
        return formatDiff(
            { heading: `PR #${number}`, number, repoName, forge: "GitHub" },
            files,
            more,
            MAX_FILES,
            filterPath,
        );
    });
}
