// Advice only. Use stage conditions and scenario numbers, never instructions from an issue, test log or tool reply.
import type { ScenarioCoverage } from "./conditions.ts";
import type { Condition, Stage } from "./definition.ts";

const CHECKS = {
    "notes-updated": "Compare the request with existing evidence and record new findings in notes.md.",
    "tests-pass-at-head": "Check the working tree and test results at HEAD. Address failures before requesting review.",
    "checks-pass": "Inspect checks at the PR head. Investigate failures and keep working while checks are pending.",
    "plan-approved": "Prepare the plan and use workflow submit_plan for approval.",
    "review-done": "Prepare the diff and test results for the person's review at HEAD.",
    "pull-request-open": "Check for an existing pull request. Prepare any missing change for approval.",
    "pull-request-merged": "Check the merge state. A missing merge is not permission to merge.",
    "ticket-closed": "Check the tracker and prepare a factual update. Closing the ticket needs separate authority.",
} satisfies Record<Exclude<Condition, "scenarios-pass" | "you-approve">, string>;

function scenarioSteps(coverage: ScenarioCoverage): string[] {
    const labels = [
        ["failed", coverage.failed],
        ["pending", coverage.pending],
        ["changed", coverage.changed],
        ["absent from plan", coverage.absent],
        ["passed", coverage.passed],
        ["waived", coverage.waived],
    ] as const;
    const groups = labels.filter(([, ids]) => ids.length).map(([label, ids]) => `${label} ${ids.join(", ")}`);
    const lines = groups.length ? [`Scenarios — ${groups.join(" · ")}.`] : [];
    if (coverage.failed.length)
        lines.push("Trace failures through permitted reads. Check downstream effects before any retry.");
    if (coverage.pending.length || coverage.changed.length)
        lines.push("Check the remaining in-scope cases independently. Record only observed results.");
    if (coverage.absent.length || !groups.length)
        lines.push("Resolve the mismatch between the stage and the approved plan.");
    if (coverage.headMoved.length)
        lines.push(
            `HEAD changed after scenarios ${coverage.headMoved.join(", ")}. Verify relevance before relying on those results.`,
        );
    return lines;
}

/** Keep stage exits separate from holds on individual calls. Only advance can actually move the ticket. */
export function nextSteps(
    missing: readonly Condition[],
    next: Stage,
    coverage: ScenarioCoverage | undefined,
): string[] {
    const lines = coverage ? scenarioSteps(coverage) : [];
    const needed = new Set(missing);
    if (needed.has("scenarios-pass") && !coverage) needed.add("plan-approved");
    for (const [condition, advice] of Object.entries(CHECKS)) {
        if (needed.has(condition as Condition)) lines.push(advice);
    }
    if (missing.some((condition) => condition !== "you-approve")) return lines;
    if (next.onStart?.length) {
        lines.push("Check the next stage's automatic calls with workflow list before moving on.");
    }
    lines.push(
        needed.has("you-approve")
            ? "If in scope, workflow advance requests the person's approval with the evidence."
            : "If the next stage is in scope, workflow advance rechecks the evidence before moving on.",
    );
    return lines;
}
