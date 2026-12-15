// Merge request files and unified diff on GitLab, through `glab api projects/:id/merge_requests/:iid/diffs`. Read only.
import type { Call, Planned } from "./call.ts";
import { readOnly } from "./call.ts";
import { formatDiff, formatFiles } from "./diff-format.ts";
import type { ChangedFile, ChangeStatus } from "./diff-format.ts";
import type { GitlabHome } from "./forge.ts";
import { glabPages, projectBase, withQuery } from "./gitlab.ts";
import { glOf, mrNumber } from "./gitlab-mr.ts";
import { checkBranch, checkNumber, checkPath } from "./names.ts";
import type { DiffParams } from "./pr-diff.ts";

const PER_PAGE = 100;
const MAX_PAGES = 5;
const MAX_FILES = PER_PAGE * MAX_PAGES;

interface GlDiff {
    old_path?: string;
    new_path?: string;
    new_file?: boolean;
    renamed_file?: boolean;
    deleted_file?: boolean;
    too_large?: boolean;
    collapsed?: boolean;
    diff?: string;
}

function statusOf(raw: GlDiff): ChangeStatus {
    if (raw.deleted_file === true) return "removed";
    if (raw.new_file === true) return "added";
    if (raw.renamed_file === true) return "renamed";
    return "modified";
}

function countDiffLines(diff: string): { additions: number; deletions: number } {
    let additions = 0;
    let deletions = 0;
    for (const line of diff.split("\n")) {
        if (line.startsWith("+") && !line.startsWith("+++ ")) additions++;
        else if (line.startsWith("-") && !line.startsWith("--- ")) deletions++;
    }
    return { additions, deletions };
}

function toChangedFile(raw: GlDiff): ChangedFile {
    const filePath = raw.new_path || raw.old_path || "";
    const previousPath = raw.old_path && raw.old_path !== filePath ? raw.old_path : undefined;
    const status = statusOf(raw);
    const patch = typeof raw.diff === "string" && raw.diff !== "" ? raw.diff : undefined;
    const counts = patch === undefined ? undefined : countDiffLines(patch);
    const omittedReason =
        raw.too_large === true
            ? "diff too large"
            : raw.collapsed === true
              ? "collapsed by GitLab"
              : status === "renamed"
                ? "renamed without content changes"
                : "binary file or no text diff";
    return {
        path: filePath,
        ...(previousPath === undefined ? {} : { previousPath }),
        status,
        ...(counts === undefined ? {} : counts),
        ...(patch === undefined ? { omittedReason } : { patch }),
    };
}

async function fetchDiffs(
    params: { repo?: string; number?: number; branch?: string },
    call: Call,
    home: GitlabHome,
): Promise<{ repoName: string; number: number; files: ChangedFile[]; more: boolean }> {
    const gl = await glOf(params, call, home);
    const iid = await mrNumber(gl, params);
    const endpoint = `${projectBase(gl.home)}/${withQuery(`merge_requests/${iid}/diffs`, { per_page: PER_PAGE })}`;
    const { items, more } = await glabPages<GlDiff>(
        call,
        gl.home,
        "glab api (merge request diffs)",
        endpoint,
        MAX_PAGES,
        gl.repo.root,
    );
    const files = items.filter((row) => Boolean(row?.new_path || row?.old_path)).map(toChangedFile);
    return { repoName: gl.repo.name, number: iid, files, more };
}

function validateTargetParams(params: { number?: number; branch?: string }): { number?: number; branch?: string } {
    return {
        ...(params.number === undefined ? {} : { number: checkNumber(params.number) }),
        ...(params.branch === undefined ? {} : { branch: checkBranch(params.branch) }),
    };
}

export function planFiles(
    params: { repo?: string; number?: number; branch?: string },
    call: Call,
    home: GitlabHome,
): Planned {
    const checked = validateTargetParams(params);
    return readOnly(`pr files ${checked.number ?? checked.branch ?? "here"} in ${params.repo ?? "here"}`, async () => {
        const { repoName, number, files, more } = await fetchDiffs({ ...params, ...checked }, call, home);
        return formatFiles({ heading: `MR !${number}`, number, repoName, forge: "GitLab" }, files, more, MAX_FILES);
    });
}

export function planDiff(params: DiffParams, call: Call, home: GitlabHome): Planned {
    const checked = validateTargetParams(params);
    const filterPath = params.path === undefined ? undefined : checkPath(params.path);
    return readOnly(`pr diff ${checked.number ?? checked.branch ?? "here"} in ${params.repo ?? "here"}`, async () => {
        const { repoName, number, files, more } = await fetchDiffs({ ...params, ...checked }, call, home);
        return formatDiff(
            { heading: `MR !${number}`, number, repoName, forge: "GitLab" },
            files,
            more,
            MAX_FILES,
            filterPath,
        );
    });
}
