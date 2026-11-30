// What `pr view` says about the checks of a pull request or merge request, in one line. Each check falls in one of four
// buckets. A check that is still running is never a pass, and a cancelled one is a failure.

type Bucket = "pass" | "fail" | "pending" | "skipped";

export interface Check {
    name: string;
    bucket: Bucket;
}

const FAILED = new Set([
    "failure",
    "timed_out",
    "cancelled",
    "canceled",
    "action_required",
    "startup_failure",
    "stale",
    "error",
]);
const PASSED = new Set(["success", "neutral", "passed"]);
const WAITING = new Set(["", "pending", "expected", "queued", "in_progress", "waiting"]);

/** One check as pass, fail, pending or skipped, from a status and a conclusion. */
export function bucketOf(status: string | undefined, conclusion: string | undefined): Bucket {
    const outcome = (conclusion ?? "").toLowerCase();
    const state = (status ?? "").toLowerCase();
    if (state !== "" && state !== "completed") return "pending";
    if (WAITING.has(outcome)) return "pending";
    if (outcome === "skipped" || outcome === "skipping") return "skipped";
    if (FAILED.has(outcome)) return "fail";
    return PASSED.has(outcome) ? "pass" : "fail";
}

export interface RollupItem {
    __typename?: string;
    name?: string;
    context?: string;
    status?: string;
    conclusion?: string;
    state?: string;
}

/** An item of `statusCheckRollup` in `gh pr view --json`: a check run or a commit status. */
export function fromRollup(item: RollupItem): Check {
    const isStatus = item.__typename === "StatusContext" || (item.context !== undefined && item.name === undefined);
    return {
        name: item.name ?? item.context ?? "check",
        bucket: isStatus
            ? bucketOf("completed", item.state === "PENDING" ? "pending" : item.state)
            : bucketOf(item.status, item.conclusion),
    };
}

/** `2 pass, 0 fail, 1 pending, 0 skipped`. */
export function describeChecks(checks: readonly Check[]): string {
    const counts: Record<Bucket, number> = { pass: 0, fail: 0, pending: 0, skipped: 0 };
    for (const check of checks) counts[check.bucket]++;
    return `${counts.pass} pass, ${counts.fail} fail, ${counts.pending} pending, ${counts.skipped} skipped`;
}

/** The roll-up line with the names of the first failing checks. */
export function checksLine(checks: readonly Check[]): string {
    const failing = checks.filter((check) => check.bucket === "fail").map((check) => check.name);
    const named = failing.length > 0 ? `; failing: ${failing.slice(0, 5).join(", ")}` : "";
    return `checks: ${describeChecks(checks)}${named}`;
}
