// `pr merge` on GitLab. The merge is pinned to the head commit the person saw: GitLab answers 409 when the head moved.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned, Reply } from "./call.ts";
import { afterwards, digest } from "./call.ts";
import { describeChecks } from "./checks.ts";
import type { GitlabHome } from "./forge.ts";
import { answerOf } from "./gitlab.ts";
import { checksOf, getMr, glOf, isDraft, placeOf, send } from "./gitlab-mr.ts";
import type { Gl, Mr } from "./gitlab-mr.ts";
import { checkNumber } from "./names.ts";
import { checkMethod } from "./pr-merge.ts";
import type { MergeParams, Method } from "./pr-merge.ts";
import { afterLostReply } from "./sent.ts";
import { lines } from "./text.ts";

const MERGE_HINTS: Readonly<Record<number, string>> = {
    405: "GitLab will not merge it now: a pipeline, an approval or an open thread is still required; pr view shows its merge status",
    409: "the head moved since you looked, so its sha no longer matches; run pr merge again to see the new preview",
    422: "GitLab could not merge the branch: a conflict, or the target moved",
};

/** The merge request and its head, when it can be merged now. */
async function mergeable(gl: Gl, number: number): Promise<Mr & { sha: string }> {
    const mr = await getMr(gl, number);
    if (mr.state !== "opened") throw new InputError(`merge request ${number} is ${mr.state}, not open`);
    if (isDraft(mr)) throw new InputError(`merge request ${number} is a draft; mark it ready for review first`);
    if (mr.has_conflicts === true || mr.detailed_merge_status === "conflict") {
        throw new InputError(
            `merge request ${number} conflicts with ${mr.target_branch}; resolve the conflicts on ${mr.source_branch} first`,
        );
    }
    // The merge is pinned to this commit. Without one there is nothing to pin it to, and it must not run unpinned.
    if (!/^[0-9a-f]{7,64}$/i.test(mr.sha ?? "")) {
        throw new InputError(
            `GitLab did not say which commit merge request ${number} is at, so the merge cannot be pinned`,
        );
    }
    return mr as Mr & { sha: string };
}

interface Merge {
    gl: Gl;
    number: number;
    method: Method;
    auto: boolean;
    head: string;
    target: string;
}

async function sendMerge({ gl, number, method, auto, head, target }: Merge): Promise<Reply> {
    const done = auto
        ? `Auto-merge is on for merge request !${number} (${method}) in ${gl.repo.name}: it merges when its pipeline succeeds.`
        : `Merged merge request !${number} into ${target} (${method}) at ${head.slice(0, 7)} in ${gl.repo.name}.`;
    const result = { facts: { pr: number }, data: { number, head, method } };
    const what = "glab api (merge)";
    // `sha` makes GitLab refuse (409) when the head is no longer the commit that was shown.
    const body = { sha: head, squash: method === "squash", ...(auto ? { auto_merge: true } : {}) };
    const endpoint = `merge_requests/${number}/merge`;
    const sent = await send(gl, { what, method: "PUT", endpoint, body }, MERGE_HINTS);
    if (sent.kind === "lost") {
        const look = async () => {
            const now = await getMr({ ...gl, call: afterwards(gl.call) }, number);
            const landed = now.state === "merged" || (auto && now.merge_when_pipeline_succeeds === true);
            return landed ? done : undefined;
        };
        return afterLostReply(what, sent.why, look, "GitLab");
    }
    const answer = answerOf<Mr>(sent);
    if (!auto && answer?.state !== undefined && answer.state !== "merged") {
        const waiting = answer.merge_when_pipeline_succeeds ? " and set to merge when its pipeline succeeds" : "";
        return {
            text: `GitLab accepted the merge of !${number} in ${gl.repo.name}, but it shows ${answer.state}${waiting}; pr view shows where it stands.`,
            ...result,
        };
    }
    return { text: done, ...result };
}

export async function planMerge(params: MergeParams, call: Call, home: GitlabHome): Promise<Planned> {
    const number = checkNumber(params.number);
    const method = checkMethod(params.method);
    if (method === "rebase") {
        throw new InputError(
            `pr merge: GitLab does not rebase as part of a merge; the project's merge method (fast-forward or semi-linear) decides. Ask the person to run glab mr rebase ${number}, then merge`,
        );
    }
    const auto = params.auto === true;
    const gl = await glOf(params, call, home);
    const mr = await mergeable(gl, number);
    const head = mr.sha;
    const short = head.slice(0, 7);
    const rollup = await checksOf(gl, mr);
    const what = auto ? `turn on auto-merge (${method}) for` : `${method}-merge`;
    const seen = [home.host, home.path, number, mr.title, method, head, mr.target_branch, auto];
    return {
        preview: {
            summary: `${what} merge request ${number} into ${mr.target_branch} in ${placeOf(gl)}: ${mr.title} (head ${short})`,
            body: lines(
                mr.title,
                `From ${mr.source_branch} at ${short} into ${mr.target_branch}, by ${method}.`,
                `Checks: ${rollup ? describeChecks(rollup.checks) : "no pipeline"}. Merge status: ${mr.detailed_merge_status ?? mr.merge_status ?? "unknown"}.`,
                `It merges only while the head is still ${short}.`,
            ),
            format: "text",
            fingerprint: digest("mr merge", ...seen),
        },
        run: () => sendMerge({ gl, number, method, auto, head, target: mr.target_branch }),
    };
}
