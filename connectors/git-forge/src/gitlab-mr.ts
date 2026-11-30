// What every GitLab action works with: the project, the merge request as GitLab's REST API (v4) gives it, the reads of
// the project, and what makes a merge request a draft.
import type { Call } from "./call.ts";
import { bucketOf } from "./checks.ts";
import type { Check } from "./checks.ts";
import type { GitlabHome } from "./forge.ts";
import { glabJson, glabWrite, projectBase, withQuery } from "./gitlab.ts";
import type { GlabRequest } from "./gitlab.ts";
import { checkBranch, checkNumber } from "./names.ts";
import { resolveRepo } from "./repo.ts";
import type { Repo } from "./repo.ts";
import { currentBranch } from "./run.ts";
import type { Sent } from "./sent.ts";

/** The project, the repository to run glab in, and the call. */
export interface Gl {
    home: GitlabHome;
    repo: Repo;
    call: Call;
}

export async function glOf(params: { repo?: string }, call: Call, home: GitlabHome): Promise<Gl> {
    return { home, repo: await resolveRepo(params.repo, call.cwd, call.jig, call.signal), call };
}

/** Where a write goes, as a person reads it: the folder, and the host and project origin names. */
export const placeOf = ({ repo, home }: Gl): string => `${repo.name} (${home.host}/${home.path})`;

export interface GlUser {
    id?: number;
    username?: string;
    name?: string;
}

export interface Mr {
    iid: number;
    title: string;
    /** `opened`, `closed`, `locked` or `merged`. */
    state: string;
    draft?: boolean;
    author?: GlUser | null;
    source_branch: string;
    target_branch: string;
    /** The head of the source branch. */
    sha?: string | null;
    merge_status?: string;
    detailed_merge_status?: string;
    has_conflicts?: boolean;
    labels?: string[];
    reviewers?: GlUser[];
    web_url?: string;
    description?: string | null;
    head_pipeline?: { id: number; status: string } | null;
    merge_when_pipeline_succeeds?: boolean;
    /** The project the source branch is in, and the one the request is made to: different for a fork. */
    source_project_id?: number;
    target_project_id?: number;
}

/** A GET on the project, as JSON. `endpoint` is relative to the project, such as `merge_requests/42`. */
export function get<T>(gl: Gl, what: string, endpoint: string): Promise<T> {
    return glabJson<T>(gl.call, gl.home, what, `${projectBase(gl.home)}/${endpoint}`, gl.repo.root);
}

/** A GET outside the project, such as a user. */
export function getGlobal<T>(gl: Gl, what: string, endpoint: string): Promise<T> {
    return glabJson<T>(gl.call, gl.home, what, endpoint, gl.repo.root);
}

/** A write on the project, sent once. `endpoint` is relative to the project. */
export function send(gl: Gl, request: GlabRequest, hints?: Readonly<Record<number, string>>): Promise<Sent> {
    const endpoint = `${projectBase(gl.home)}/${request.endpoint}`;
    const options = { cwd: gl.repo.root, signal: gl.call.signal, ...(hints === undefined ? {} : { hints }) };
    return glabWrite(gl.call, gl.home, { ...request, endpoint }, options);
}

export function getMr(gl: Gl, iid: number): Promise<Mr> {
    return get<Mr>(gl, "glab api (merge request)", `merge_requests/${iid}`);
}

/** A merge request from a branch of this project, not from a fork whose branch has the same name. */
const fromThisProject = (mr: Pick<Mr, "source_project_id" | "target_project_id">): boolean =>
    mr.source_project_id === undefined ||
    mr.target_project_id === undefined ||
    mr.source_project_id === mr.target_project_id;

/** The newest merge request whose source branch is `branch`, in one state or in any. */
async function mrFor(gl: Gl, branch: string, state: "opened" | "all"): Promise<Mr | undefined> {
    const query = { source_branch: branch, state, per_page: 5, order_by: "updated_at", sort: "desc" };
    const rows = await get<Mr[]>(gl, "glab api (merge requests)", withQuery("merge_requests", query));
    return rows.find((row) => row.source_branch === branch && fromThisProject(row));
}

export const openMrFor = (gl: Gl, branch: string): Promise<Mr | undefined> => mrFor(gl, branch, "opened");

/** The merge request a call means: its number, a source branch, or the branch that is checked out. */
export async function mrNumber(gl: Gl, params: { number?: number; branch?: string }): Promise<number> {
    if (params.number !== undefined) return checkNumber(params.number);
    const { jig, signal } = gl.call;
    const branch =
        params.branch !== undefined ? checkBranch(params.branch) : await currentBranch(jig, gl.repo.root, signal);
    if (!branch) throw new Error(`HEAD is detached in ${gl.repo.name}; pass number or branch`);
    // Else the newest of any state, as gh shows for a branch whose pull request was merged.
    const found = (await openMrFor(gl, branch)) ?? (await mrFor(gl, branch, "all"));
    if (!found) {
        throw new Error(`no merge request for ${branch} in ${gl.repo.name}: pass number, or open one with pr create`);
    }
    return found.iid;
}

/** The prefix that makes a merge request a draft: GitLab keeps the state in the title. */
const DRAFT_PREFIX = /^\s*(?:\[draft\]|\(draft\)|draft:|draft\s+-\s+)\s*/i;

export const isDraft = (mr: Pick<Mr, "draft" | "title">): boolean => mr.draft === true || DRAFT_PREFIX.test(mr.title);

/** `Draft: ` before a title makes a merge request a draft; GitLab has no flag to send. */
export const asDraft = (title: string): string => (DRAFT_PREFIX.test(title) ? title : `Draft: ${title}`);

/** The title without the prefix that makes a merge request a draft. */
export function plainTitle(title: string): string {
    let rest = title;
    while (DRAFT_PREFIX.test(rest)) rest = rest.replace(DRAFT_PREFIX, "");
    return rest;
}

// ---- checks -------------------------------------------------------------------------------------------------------

interface GlJob {
    name: string;
    status: string;
    allow_failure?: boolean;
}

export const JOB_LIMIT = 100;

const UNFINISHED = new Set([
    "created",
    "pending",
    "running",
    "preparing",
    "scheduled",
    "manual",
    "waiting_for_resource",
    "waiting_for_callback",
]);

/** A job's status as a conclusion. A job that may fail does not fail the pipeline, so it does not fail here. */
function conclusionOf(job: GlJob): string {
    if (UNFINISHED.has(job.status)) return "";
    if (job.status === "success" || job.status === "skipped") return job.status;
    if (job.status === "canceled" || job.status === "canceling") return "cancelled";
    // A status nobody knows is not a pass.
    return job.status === "failed" && job.allow_failure === true ? "neutral" : "failure";
}

function jobCheck(job: GlJob): Check {
    const conclusion = conclusionOf(job);
    return { name: job.name, bucket: bucketOf(conclusion === "" ? "pending" : "completed", conclusion) };
}

/** The jobs of the merge request's latest pipeline as checks; undefined when it has no pipeline. */
export async function checksOf(gl: Gl, mr: Mr): Promise<{ checks: Check[]; more: boolean } | undefined> {
    if (!mr.head_pipeline) return undefined;
    const endpoint = withQuery(`pipelines/${mr.head_pipeline.id}/jobs`, { per_page: JOB_LIMIT });
    const jobs = await get<GlJob[]>(gl, "glab api (pipeline jobs)", endpoint);
    return { checks: jobs.map(jobCheck), more: jobs.length >= JOB_LIMIT };
}
