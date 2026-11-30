// `pr merge` on GitHub. The merge is pinned to the head commit the person saw: GitHub refuses it when the head moved.
import { InputError } from "@clawdbuilder/jig-runtime";
import type { Call, Planned } from "./call.ts";
import { afterwards, digest } from "./call.ts";
import { describeChecks } from "./checks.ts";
import { ghOptions, ghTarget, ghWrite } from "./github.ts";
import type { GhTarget } from "./github.ts";
import { checkNumber } from "./names.ts";
import { checksOfPr, viewPr } from "./pr-read.ts";
import type { PrDetail } from "./pr-read.ts";
import { placeOf } from "./pr-write-basic.ts";
import { resolveRepo } from "./repo.ts";
import { afterLostReply } from "./sent.ts";
import { lines } from "./text.ts";

const METHODS = ["merge", "squash", "rebase"] as const;
export type Method = (typeof METHODS)[number];

export function checkMethod(value: unknown): Method {
    if (!METHODS.includes(value as Method)) throw new InputError("method is required: merge, squash or rebase");
    return value as Method;
}

export interface MergeParams {
    repo?: string;
    number?: number;
    method?: string;
    auto?: boolean;
}

/** The pull request, when it can be merged now. The merge is pinned to its head, so it must say what that is. */
async function mergeable(target: GhTarget, number: number, call: Call): Promise<PrDetail> {
    const pr = await viewPr(target, String(number), call);
    const state = pr.state ?? "OPEN";
    if (state !== "OPEN") throw new InputError(`pull request ${number} is ${state.toLowerCase()}, not open`);
    if (pr.isDraft) throw new InputError(`pull request ${number} is a draft; mark it ready for review first`);
    if (pr.mergeable === "CONFLICTING") {
        throw new InputError(
            `pull request ${number} conflicts with ${pr.baseRefName}; resolve the conflicts on ${pr.headRefName} first`,
        );
    }
    if (!/^[0-9a-f]{7,64}$/i.test(pr.headRefOid ?? "")) {
        throw new InputError(
            `GitHub did not say which commit pull request ${number} is at, so the merge cannot be pinned`,
        );
    }
    return pr;
}

async function mergeLanded(target: GhTarget, number: number, auto: boolean, call: Call): Promise<boolean> {
    const now = await viewPr(target, String(number), afterwards(call), "state,autoMergeRequest");
    if (!auto) return now.state === "MERGED";
    return now.autoMergeRequest !== null && now.autoMergeRequest !== undefined;
}

export async function planMerge(params: MergeParams, call: Call): Promise<Planned> {
    const number = checkNumber(params.number);
    const method = checkMethod(params.method);
    const auto = params.auto === true;
    const repo = await resolveRepo(params.repo, call.cwd, call.jig, call.signal);
    const target = await ghTarget(repo, call);
    const pr = await mergeable(target, number, call);
    const head = pr.headRefOid;
    const short = head.slice(0, 7);
    const what = auto ? `turn on auto-merge (${method}) for` : `${method}-merge`;
    return {
        preview: {
            summary: `${what} pull request ${number} into ${pr.baseRefName} in ${placeOf(target)}: ${pr.title} (head ${short})`,
            body: lines(
                pr.title,
                `From ${pr.headRefName} at ${short} into ${pr.baseRefName}, by ${method}.`,
                `Checks: ${describeChecks(checksOfPr(pr))}. Review: ${pr.reviewDecision || "none"}.`,
                `It merges only while the head is still ${short}.`,
            ),
            format: "text",
            fingerprint: digest("pr merge", target.id, number, pr.title, method, head, pr.baseRefName, auto),
        },
        run: async () => {
            const done = auto
                ? `Auto-merge is on for pull request #${number} (${method}) in ${repo.name}: it merges when its requirements are met.`
                : `Merged pull request #${number} into ${pr.baseRefName} (${method}) at ${short} in ${repo.name}.`;
            // --match-head-commit makes GitHub refuse when the head is no longer the commit that was shown.
            const args = [
                ...["pr", "merge", String(number), `--${method}`, "--match-head-commit", head],
                ...(auto ? ["--auto"] : []),
                ...target.flags,
            ];
            const sent = await ghWrite(call, "gh pr merge", args, ghOptions(target, call));
            if (sent.kind === "sent") return { text: done, facts: { pr: number }, data: { number, head, method } };
            return afterLostReply("gh pr merge", sent.why, async () =>
                (await mergeLanded(target, number, auto, call)) ? done : undefined,
            );
        },
    };
}
