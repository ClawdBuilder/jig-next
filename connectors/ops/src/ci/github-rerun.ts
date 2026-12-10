// `ci rerun` of GitHub Actions: the plan of a rerun, and its one send. The fingerprint of the plan names where the request
// goes (the host) and who sends it (the gh account `git.accounts` picks for the repository), as well as the run and its
// attempt, so a change of account between the preview and the send is a changed preview.
import { outsideName } from "../framing.ts";
import { digest } from "../values.ts";
import type { Params, Plan } from "./adapter.ts";
import { accountOf, GITHUB_HOST, gh, ghJson, ghWrite } from "./gh.ts";
import { afterLostReply } from "./lost.ts";
import { need } from "./github-target.ts";
import type { GithubTarget } from "./github-target.ts";

export async function rerun(t: GithubTarget, params: Params): Promise<Plan> {
    const { jig, signal, slug, flags, service } = t;
    const id = need(params.run_id, "run_id", "ci rerun");
    const failedOnly = params.failed_only !== false;
    // The signal is for the first look. The look after a lost reply must run even when the call was cancelled.
    const viewed = async (stop?: AbortSignal) =>
        ghJson<{ name: string; status: string; attempt: number; headBranch: string }>(
            "gh run view",
            await gh(["run", "view", String(id), "--json", "name,status,attempt,headBranch", ...flags], {
                jig,
                signal: stop,
            }),
        );
    const found = await viewed(signal);
    if (found.status !== "completed") {
        throw new Error(`run ${id} is ${found.status}; a run can be rerun once it has completed`);
    }
    return {
        preview: {
            summary:
                `rerun ${failedOnly ? "the failed jobs" : "all jobs"} of run ${id} ` +
                `(${outsideName(found.name)}, ${outsideName(found.headBranch)}) in ${slug}`,
            fingerprint: digest(
                "ci rerun",
                service.name,
                GITHUB_HOST,
                accountOf(jig, slug) ?? null,
                slug,
                id,
                found.attempt,
                failedOnly,
            ),
        },
        send: async () => {
            const what = failedOnly ? "the failed jobs of " : "";
            const done = `Started a rerun of ${what}run #${id} (${outsideName(found.name)}) in ${slug}.`;
            const sent = await ghWrite(
                "gh run rerun",
                ["run", "rerun", String(id), ...(failedOnly ? ["--failed"] : []), ...flags],
                { jig, signal, slug },
            );
            if (sent.kind === "sent") return { text: done, facts: { outcome: "started" }, details: { run: id } };
            return afterLostReply("gh run rerun", sent.why, "GitHub", async () =>
                (await viewed()).attempt > found.attempt ? done : undefined,
            );
        },
    };
}
