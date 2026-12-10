// `ci log` of GitHub Actions: the log of a failed job of a run, cut to its tail or to the lines that contain a search text.
// A log is text that the code under test wrote, so it reaches the model scrubbed and framed (see logs.ts).
import { outsideName } from "../framing.ts";
import type { Outcome } from "../values.ts";
import type { Params } from "./adapter.ts";
import { gh, ghJson } from "./gh.ts";
import { jobLog } from "./github-checks.ts";
import { defaultBranch, outcomeOf, RUN_FIELDS, viewRun } from "./github-target.ts";
import type { GithubTarget, RunRow } from "./github-target.ts";
import { logResult, selectLog } from "./logs.ts";

/** The run whose log is wanted: the one named, else the newest failed run of the pull request, branch or commit. */
async function runToRead(t: GithubTarget, params: Params): Promise<number> {
    const { jig, signal, slug, flags } = t;
    if (params.run_id !== undefined) return params.run_id;
    let filters: string[];
    if (params.number !== undefined) {
        const pr = ghJson<{ headRefOid: string }>(
            "gh pr view",
            await gh(["pr", "view", String(params.number), "--json", "headRefOid", ...flags], { jig, signal, slug }),
        );
        filters = ["--commit", pr.headRefOid];
    } else if (params.sha !== undefined) {
        filters = ["--commit", params.sha];
    } else {
        filters = ["--branch", params.branch ?? (await defaultBranch(t))];
    }
    const rows = ghJson<RunRow[]>(
        "gh run list",
        await gh(["run", "list", "--status", "failure", "--limit", "1", "--json", "databaseId", ...filters, ...flags], {
            jig,
            signal,
        }),
    );
    const found = rows[0];
    if (!found) throw new Error("no failed run found for that pull request, branch or commit; pass run_id");
    return found.databaseId;
}

export async function log(t: GithubTarget, params: Params): Promise<Outcome> {
    const { jig, signal, slug, ctx } = t;
    const id = await runToRead(t, params);
    const detail = await viewRun(t, id, RUN_FIELDS);
    const failed = detail.jobs.filter(
        (job) => job.conclusion === "failure" || job.conclusion === "timed_out" || job.conclusion === "cancelled",
    );
    const wanted = params.job;
    const job =
        wanted === undefined
            ? failed[0]
            : (detail.jobs.find((candidate) => String(candidate.databaseId) === wanted || candidate.name === wanted) ??
              detail.jobs.find((candidate) => candidate.name.toLowerCase().includes(wanted.toLowerCase())));
    if (!job) {
        const names = detail.jobs.map((candidate) => `${outsideName(candidate.name)} (${outcomeOf(candidate)})`);
        throw new Error(
            wanted === undefined
                ? `run ${id} has no failed job; its jobs: ${names.join(", ")}`
                : `run ${id} has no job called ${wanted}; its jobs: ${names.join(", ")}`,
        );
    }
    const raw = await jobLog(slug, job.databaseId, { jig, signal, slug }, ctx.gh);
    const picked = selectLog(raw, { tail: params.tail, grep: params.grep });
    const head = `Run #${id}, job ${outsideName(job.name)} (${outcomeOf(job)}): ${picked.note}`;
    return { text: logResult(head, picked, ctx.tag), facts: {}, details: { job: job.databaseId } };
}
