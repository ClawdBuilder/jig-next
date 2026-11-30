// Merge requests on GitLab, read only: view and list. Output is bounded plain text in the shape the GitHub actions give.
import type { Call, Planned } from "./call.ts";
import { readOnly } from "./call.ts";
import { checksLine } from "./checks.ts";
import type { GitlabHome } from "./forge.ts";
import { withQuery } from "./gitlab.ts";
import { checksOf, get, getMr, glOf, isDraft, JOB_LIMIT, mrNumber, plainTitle } from "./gitlab-mr.ts";
import type { Gl, Mr } from "./gitlab-mr.ts";
import { checkBranch, checkCount, checkLine } from "./names.ts";
import { checkState } from "./pr-read.ts";
import type { ListParams } from "./pr-read.ts";
import { clip, plural } from "./text.ts";

const BODY_CHARS = 6000;

function formatChecks(rollup: Awaited<ReturnType<typeof checksOf>>): string {
    if (!rollup) return "checks: none (no pipeline)";
    const cut = rollup.more ? ` (only the first ${JOB_LIMIT} jobs are read)` : "";
    return `${checksLine(rollup.checks)}${cut}`;
}

function formatMr(gl: Gl, mr: Mr, rollup: Awaited<ReturnType<typeof checksOf>>): string {
    const flags = [mr.state, isDraft(mr) ? "draft" : ""].filter(Boolean).join(", ");
    const body = (mr.description ?? "").trim();
    const more = body.length > BODY_CHARS ? `\n(${body.length - BODY_CHARS} more characters)` : "";
    const reviewers = (mr.reviewers ?? []).map((user) => user.username ?? user.name ?? "").filter(Boolean);
    const status = mr.has_conflicts ? "conflict" : (mr.detailed_merge_status ?? mr.merge_status ?? "unknown");
    const pipeline = mr.head_pipeline ? `; pipeline #${mr.head_pipeline.id} ${mr.head_pipeline.status}` : "";
    return [
        `MR !${mr.iid} ${mr.title} [${flags}]${mr.author?.username ? ` by @${mr.author.username}` : ""} in ${gl.repo.name}`,
        `${mr.source_branch} -> ${mr.target_branch} at ${(mr.sha ?? "").slice(0, 7)}; merge status: ${status}${pipeline}`,
        formatChecks(rollup),
        (mr.labels ?? []).length > 0 ? `labels: ${(mr.labels ?? []).join(", ")}` : "",
        reviewers.length > 0 ? `review requested from: ${reviewers.join(", ")}` : "",
        mr.merge_when_pipeline_succeeds ? "auto-merge on (when the pipeline succeeds)" : "",
        mr.web_url ?? "",
        body ? `\n${clip(body, BODY_CHARS)}${more}` : "",
    ]
        .filter((line) => line !== "")
        .join("\n");
}

export function planView(
    params: { repo?: string; number?: number; branch?: string },
    call: Call,
    home: GitlabHome,
): Planned {
    return readOnly(`pr view ${params.number ?? params.branch ?? "here"} in ${params.repo ?? "here"}`, async () => {
        const gl = await glOf(params, call, home);
        const mr = await getMr(gl, await mrNumber(gl, params));
        return {
            text: formatMr(gl, mr, await checksOf(gl, mr)),
            facts: { pr: mr.iid },
            data: { number: mr.iid, head: mr.sha, state: mr.state },
        };
    });
}

const STATES = { open: "opened", closed: "closed", merged: "merged", all: "all" } as const;

export function planList(params: ListParams, call: Call, home: GitlabHome): Planned {
    const state = STATES[checkState(params.state)];
    const author = params.author === undefined ? undefined : checkLine(params.author, "author").replace(/^@/, "");
    const mine = params.author === "@me";
    const source = params.branch === undefined ? undefined : checkBranch(params.branch);
    const limit = checkCount(params.limit, 50);
    return readOnly(`pr list in ${params.repo ?? "here"}`, async () => {
        const gl = await glOf(params, call, home);
        const query = {
            state,
            per_page: limit,
            order_by: "updated_at",
            sort: "desc",
            ...(mine ? { scope: "created_by_me" } : { author_username: author }),
            source_branch: source,
        };
        const rows = await get<Mr[]>(gl, "glab api (merge requests)", withQuery("merge_requests", query));
        if (rows.length === 0) return { text: `No merge requests match in ${gl.repo.name}.` };
        const listed = rows.map(
            (row) =>
                `!${row.iid} ${row.state}${isDraft(row) ? " draft" : ""} ${row.source_branch} -> ${row.target_branch}  ${clip(plainTitle(row.title), 100)}${row.author?.username ? `  @${row.author.username}` : ""}`,
        );
        return {
            text: `${gl.repo.name}: ${plural(rows.length, "merge request")}\n${listed.join("\n")}`,
            data: { numbers: rows.map((row) => row.iid) },
        };
    });
}
