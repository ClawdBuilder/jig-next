// The reads of the GitHub Actions adapter: the checks of a pull request, a branch or a commit (`status`), the list of runs
// (`runs`) and one run with its jobs and artifacts (`run`). Every name in them comes from GitHub, and any pusher can
// choose a workflow, a job or a branch name, so each is shown as one plain line.
import { outsideName } from "../framing.ts";
import { InputError, plural } from "../values.ts";
import type { Params, StatusOutcome } from "./adapter.ts";
import type { Outcome } from "../values.ts";
import { apiJson, gh, ghFailure, ghJson } from "./gh.ts";
import { checksOf, compactDefaultBranch, requester, requiredNames } from "./github-checks.ts";
import { defaultBranch, outcomeOf, RUN_FIELDS, viewRun } from "./github-target.ts";
import type { GithubTarget, RunRow } from "./github-target.ts";
import { count, describeCounts, fromGhRow, listChecks } from "./model.ts";
import type { Check } from "./model.ts";

/** The states `runs` can filter by: GitHub's. */
const STATES = [
    "queued",
    "in_progress",
    "completed",
    "success",
    "failure",
    "cancelled",
    "skipped",
    "timed_out",
    "action_required",
    "neutral",
    "stale",
    "waiting",
    "requested",
    "pending",
    "startup_failure",
];

/** The checks of a pull request, which gh knows how to judge: it says which are required. */
async function pullChecks(t: GithubTarget, number: number, required: boolean): Promise<Check[]> {
    const { jig, signal, slug, flags } = t;
    const run = await gh(
        [
            "pr",
            "checks",
            String(number),
            "--json",
            "name,state,bucket,link,workflow",
            ...(required ? ["--required"] : []),
            ...flags,
        ],
        { jig, signal, slug },
    );
    // gh exits non-zero when checks fail or are pending, and still prints the JSON.
    const { result } = run;
    if (result.stdout.trim().startsWith("[")) {
        return ghJson<Parameters<typeof fromGhRow>[0][]>("gh pr checks", {
            ...run,
            result: { ...result, code: 0 },
        }).map(fromGhRow);
    }
    if (result.code === 0 || /no (required )?checks/i.test(result.stderr)) return [];
    throw ghFailure("gh pr checks", run);
}

/** The checks of a commit, read with the ETags this call already holds, and the note when nothing is required. */
async function commitChecks(
    t: GithubTarget,
    ref: string,
    required: boolean,
): Promise<{ checks: Check[]; note: string }> {
    const { jig, signal, slug, held } = t;
    const get = requester(held, signal ?? new AbortController().signal, slug, jig);
    let checks = await checksOf(get, slug, ref);
    if (!required) return { checks, note: "" };
    const base = (await get(`repos/${slug}`, compactDefaultBranch)).value || (await defaultBranch(t));
    const names = await requiredNames(get, slug, base, held);
    if (names.length === 0) {
        return { checks, note: "\nNo required checks are configured for the default branch, so all checks are shown." };
    }
    checks = checks.filter((check) => names.includes(check.name));
    return { checks, note: "" };
}

export async function status(t: GithubTarget, params: Params): Promise<StatusOutcome> {
    const targets = [params.number, params.branch, params.sha].filter((value) => value !== undefined);
    if (targets.length > 1) throw new InputError("ci status takes one of number, branch or sha");
    const required = params.required_only === true;
    let label: string;
    let checks: Check[];
    let note = "";
    if (params.number !== undefined) {
        label = `pull request ${params.number}`;
        checks = await pullChecks(t, params.number, required);
    } else {
        const ref = params.sha ?? params.branch ?? (await defaultBranch(t));
        label = params.sha ? `commit ${params.sha.slice(0, 7)}` : `branch ${outsideName(ref)}`;
        ({ checks, note } = await commitChecks(t, ref, required));
    }
    const counts = count(checks);
    const head = `${label}${required ? " (required checks)" : ""}: ${describeCounts(counts)}`;
    // A check that nobody has reported yet is not a finished one: a commit just pushed has none for a few seconds.
    const wait = {
        finished: checks.length > 0 && counts.pending === 0,
        ...(t.held.pollSeconds === undefined ? {} : { pollSeconds: t.held.pollSeconds }),
    };
    const facts = { ...counts };
    if (checks.length === 0) return { text: `${head}; no checks reported.${note}`, facts, details: {}, ...wait };
    return { text: `${head}\n${listChecks(checks)}${note}`, facts, details: {}, ...wait };
}

export async function runs(t: GithubTarget, params: Params): Promise<Outcome> {
    const { jig, signal, slug, flags, workflow } = t;
    if (params.state !== undefined && !STATES.includes(params.state)) {
        throw new InputError(`ci runs: state must be one of ${STATES.join(", ")}`);
    }
    const limit = Math.max(1, Math.min(50, Math.trunc(params.limit ?? 20)));
    const filters = [
        ...(params.branch === undefined ? [] : ["--branch", params.branch]),
        ...(params.sha === undefined ? [] : ["--commit", params.sha]),
        ...(params.state === undefined ? [] : ["--status", params.state]),
        ...(workflow === undefined ? [] : ["--workflow", workflow]),
    ];
    const fields = "databaseId,name,workflowName,displayTitle,status,conclusion,headBranch,headSha,event,createdAt,url";
    const args = ["run", "list", "--limit", String(limit), "--json", fields, ...filters, ...flags];
    const rows = ghJson<RunRow[]>("gh run list", await gh(args, { jig, signal, slug }));
    if (rows.length === 0) return { text: `No workflow runs match in ${slug}.`, facts: {}, details: { ids: [] } };
    const lines = rows.map(
        (row) =>
            `#${row.databaseId} ${outcomeOf(row).padEnd(10)} ${outsideName(row.workflowName || row.name)}  ` +
            `${outsideName(row.headBranch)} ${row.headSha.slice(0, 7)}  ${row.event}  ${row.createdAt.slice(0, 16)}`,
    );
    return {
        text: `${slug}: ${plural(rows.length, "run")}\n${lines.join("\n")}`,
        facts: {},
        details: { ids: rows.map((row) => row.databaseId) },
    };
}

/** The artifacts of a run, as lines. A run's artifacts are part of what it is, so `run` shows them. */
async function artifactLines(t: GithubTarget, id: number): Promise<string[]> {
    const { jig, signal, slug } = t;
    try {
        const list = await apiJson<{
            total_count: number;
            artifacts: { name: string; size_in_bytes: number; expired: boolean; created_at: string }[];
        }>(`repos/${slug}/actions/runs/${id}/artifacts?per_page=100`, { jig, signal, slug });
        if (list.artifacts.length === 0) return ["Artifacts: none"];
        return [
            `Artifacts: ${plural(list.total_count, "artifact")}`,
            ...list.artifacts.map(
                (artifact) =>
                    `    ${outsideName(artifact.name)}  ${(artifact.size_in_bytes / 1024).toFixed(0)} KiB  ` +
                    `${artifact.created_at.slice(0, 16)}${artifact.expired ? "  expired" : ""}`,
            ),
        ];
    } catch (error) {
        return [`Artifacts: could not be listed (${outsideName((error as Error).message, 200)})`];
    }
}

export async function run(t: GithubTarget, params: Params): Promise<Outcome> {
    const id = params.run_id as number;
    const detail = await viewRun(t, id, RUN_FIELDS);
    const out = [
        `Run #${detail.databaseId} ${outsideName(detail.workflowName || detail.name)}: ${outcomeOf(detail)}`,
        `${outsideName(detail.headBranch)} at ${detail.headSha.slice(0, 7)}, ${detail.event}; ${detail.url}`,
    ];
    for (const job of detail.jobs) {
        out.push(`${outcomeOf(job).padEnd(10)} ${outsideName(job.name)} (job ${job.databaseId})`);
        // Steps are listed for a job that did not pass: that is where the failure is.
        if (job.conclusion !== "success" && job.conclusion !== "skipped") {
            for (const step of job.steps ?? []) {
                if (step.conclusion !== "success" && step.conclusion !== "skipped") {
                    out.push(`    step ${step.number} ${outsideName(step.name)}: ${outcomeOf(step)}`);
                }
            }
        }
    }
    out.push(...(await artifactLines(t, id)));
    return { text: out.join("\n"), facts: {}, details: { jobs: detail.jobs.map((job) => job.databaseId) } };
}
