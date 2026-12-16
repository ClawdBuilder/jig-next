// The GitHub Actions adapter: the checks, runs and logs of a repository on GitHub, through `gh`. It was jig-git's `checks`
// tool. Reads are plain; `rerun` changes GitHub and is previewed; the `ops-ci` watch kind polls through `poll` (see
// github-watch.ts).
//
// Pass, fail, pending and skipped are the four words for a check everywhere. A failed job's log is cut to its tail or
// to the lines that contain a search text, capped at 400 lines, scrubbed of anything that looks like a credential and
// framed as outside text.
//
// There is no `trigger`: starting a workflow by hand can deploy, and deploys have their own tool and their own rules.
// The `workflow` of the catalog narrows `runs` to one workflow.
//
// The actions are in github-read.ts (status, runs, run), github-log.ts (log) and github-rerun.ts (rerun); what they
// share is in github-target.ts.
import { WAIT_PARAMETERS, WATCH_PARAMETERS, WATCH_UNTIL } from "./adapter.ts";
import type { ActionTable, CiAdapter, CiContext, CiSystemInfo } from "./adapter.ts";
import { log } from "./github-log.ts";
import { runs, run, status } from "./github-read.ts";
import { rerun } from "./github-rerun.ts";
import { githubTarget } from "./github-target.ts";
import { pollGithub } from "./github-watch.ts";
import type { CiService } from "./services.ts";

export const TABLE: ActionTable = {
    status: { optional: ["number", "branch", "sha", "required_only", ...WAIT_PARAMETERS] },
    watch: { optional: ["number", "branch", "sha", "run_id", ...WATCH_PARAMETERS] },
    runs: { optional: ["branch", "sha", "state", "limit"] },
    run: { required: ["run_id"] },
    log: { optional: ["run_id", "number", "branch", "sha", "job", "tail", "grep"] },
    rerun: { required: ["run_id"], optional: ["failed_only"] },
};

function githubActions(service: CiService, ctx: CiContext): CiAdapter {
    const target = githubTarget(service, ctx);
    return {
        status: (params) => status(target, params),
        runs: (params) => runs(target, params),
        run: (params) => run(target, params),
        log: (params) => log(target, params),
        rerun: (params) => rerun(target, params),
        poll: (spec, previous) => {
            if (spec.system !== "github-actions")
                throw new Error(`a ${spec.system} watch cannot be polled as GitHub Actions`);
            const held = previous !== undefined && "answers" in previous ? previous : undefined;
            return pollGithub(spec, target.slug, held, ctx);
        },
    };
}

export const GITHUB_ACTIONS: CiSystemInfo = {
    system: "github-actions",
    label: "GitHub Actions",
    table: TABLE,
    until: WATCH_UNTIL,
    create: githubActions,
};
