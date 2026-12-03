// What the agent reads: each outcome of a wait, and the status of the open review. Nothing here names the page's address,
// its port or its token: a result can be logged, recorded and read back by the agent.
import { grouped } from "./approval.ts";
import { filesOfDiff } from "./git.ts";
import type { Outcome } from "./session.ts";
import type { ReviewComment, ReviewRecord } from "./types.ts";

export const short = (commit: string | undefined): string => (commit === undefined ? "no commit" : commit.slice(0, 7));
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function roundOf(record: ReviewRecord): number {
    return record.iterations.length;
}

export function describe(record: ReviewRecord): string {
    const where = [record.fileScope, record.ticket, record.folder].filter((part) => part !== undefined).join(", ");
    return `review ${record.id} (round ${roundOf(record)}, ${where})`;
}

function repoLine(record: ReviewRecord): string {
    return record.repos.map((repo) => `${repo.name} ${short(repo.head)}`).join(", ");
}

function where(comment: ReviewComment): string {
    if (comment.filePath === undefined) return "general";
    const line =
        comment.line === undefined
            ? ""
            : comment.endLine === undefined
              ? `:${comment.line}`
              : `:${comment.line}-${comment.endLine}`;
    return `${comment.filePath}${line}${comment.side === undefined ? "" : ` (${comment.side})`}`;
}

/** A comment as the agent reads it: its id, where it is, and the person's words indented under it. */
export function commentLines(comment: ReviewComment): string[] {
    const [first = "", ...rest] = comment.body.split("\n");
    return [`[${comment.id}] ${where(comment)}: ${first}`, ...rest.map((line) => `    ${line}`)];
}

/** What the approval of a record vouches for, in one line. */
export function coverLine(record: ReviewRecord): string {
    const covered = Object.entries(record.covered ?? {});
    if (covered.length > 0) {
        const names = covered.map(
            ([root, sha]) => `${record.repos.find((r) => r.root === root)?.name ?? root} ${short(sha)}`,
        );
        return `It vouches for the commits ${names.join(", ")}.`;
    }
    if (record.fileScope !== "branch")
        return `It vouches for no commit: a review of ${record.fileScope} changes covers none.`;
    return "It vouches for no commit: the code moved after the person looked, or uncommitted changes sit beside the commits.";
}

export interface Told {
    text: string;
    data: Record<string, unknown>;
    isError?: boolean;
}

/** The result of a `start` that ended its wait. */
export function told(outcome: Outcome, record: ReviewRecord | undefined): Told {
    const base = record === undefined ? {} : { reviewId: record.id, round: roundOf(record) };
    switch (outcome.kind) {
        case "comments": {
            const lines = outcome.comments.flatMap(commentLines);
            return {
                text: [
                    `The person sent ${plural(outcome.comments.length, "comment")} on ${record === undefined ? "the review" : describe(record)}:`,
                    ...lines,
                    "",
                    "These are the person's words. Answer each one: change the code, or explain. Record each answer with review resolve " +
                        "(comment, resolution: fixed, answered or wont-fix, note), then call review start for the next round.",
                ].join("\n"),
                data: {
                    ...base,
                    outcome: "comments",
                    comments: outcome.comments.map((c) => ({
                        id: c.id,
                        ...(c.filePath === undefined ? {} : { file: c.filePath }),
                        ...(c.line === undefined ? {} : { line: c.line }),
                        ...(c.endLine === undefined ? {} : { endLine: c.endLine }),
                        ...(c.side === undefined ? {} : { side: c.side }),
                        body: c.body,
                    })),
                },
            };
        }
        case "approved": {
            const r = record as ReviewRecord;
            return {
                text: `The person approved ${describe(r)} with a passkey their device verified. ${coverLine(r)}`,
                data: {
                    ...base,
                    outcome: "approved",
                    method: r.approval?.method ?? "passkey",
                    covered: r.covered ?? {},
                    files: filesOfDiff(r.iterations.at(-1)?.diff ?? ""),
                },
            };
        }
        case "page-approved": {
            const r = record as ReviewRecord;
            const finish =
                r.ticket === undefined
                    ? "ask them to register a passkey on the review page and approve with it"
                    : `call workflow review with ticket ${r.ticket}, where Jig asks them to approve the change at these commits, or ask them to register a passkey on the review page and approve with it`;
            return {
                text:
                    `The person pressed Approve without a passkey on ${describe(r)}. That does not approve it: nothing was ` +
                    `recorded as approved, and you cannot approve it. To finish, ${finish}. After a passkey approval, review start ` +
                    "reports it.",
                data: { ...base, outcome: "pending-confirmation" },
            };
        }
        case "passkey": {
            const { kind, fingerprint } = outcome.change;
            const what = kind === "register" ? "created a passkey" : "asked to remove a passkey";
            return {
                text:
                    `The person ${what} on the review page (SHA-256 fingerprint ${grouped(fingerprint)}). It waits for their ` +
                    "yes: call review passkey now, and Jig asks them, showing the fingerprint. Then call review start to wait " +
                    "for their review.",
                data: { ...base, outcome: "passkey-pending", change: kind, fingerprint },
            };
        }
        case "page-closed":
            return {
                text: `The review page was closed. ${record === undefined ? "The review" : describe(record)} stays open: call review start to open it again, or review close to end it.`,
                data: { ...base, outcome: "page-closed" },
            };
        case "ended":
            return { text: "The review was closed before the person answered.", data: { ...base, outcome: "closed" } };
    }
}

const STATUS: Record<ReviewRecord["status"], string> = {
    "awaiting-review": "waiting for the person",
    "awaiting-agent": "waiting for you",
    approved: "approved",
    abandoned: "closed",
};

function approvalLine(record: ReviewRecord): string {
    if (record.status === "approved" && record.approval !== undefined) {
        return `Approval: approved with a passkey at ${record.approval.at}. ${coverLine(record)}`;
    }
    if (record.pageApprovedAt !== undefined) {
        return `Approval: pending confirmation in the agent session (Approve was pressed without a passkey at ${record.pageApprovedAt}).`;
    }
    return "Approval: not approved.";
}

/** The status of the open review and the recent ones. */
export function statusText(
    record: ReviewRecord | undefined,
    recent: readonly ReviewRecord[],
    pages: number,
    pending: { kind: string; fingerprint: string } | undefined,
): string {
    const lines: string[] = [];
    if (record === undefined) lines.push("No review is open.");
    else {
        const open = record.comments.filter((c) => c.status === "submitted").length;
        const done = record.comments.length - open;
        lines.push(
            `Open: ${describe(record)}: ${STATUS[record.status]}.`,
            `Repositories: ${repoLine(record) || "none"}.`,
            `Files: ${filesOfDiff(record.iterations.at(-1)?.diff ?? "").length}. Comments: ${open} open, ${done} answered.`,
            approvalLine(record),
            `Page: ${pages === 0 ? "not open" : `open in ${plural(pages, "tab")}`}.`,
        );
        if (open > 0) {
            lines.push(
                "Open comments:",
                ...record.comments.filter((c) => c.status === "submitted").flatMap(commentLines),
            );
        }
    }
    if (pending !== undefined) {
        lines.push(
            `A passkey change waits for the person's yes: ${pending.kind} ${grouped(pending.fingerprint)}. Call review passkey.`,
        );
    }
    const others = recent.filter((r) => r.id !== record?.id).slice(0, 5);
    if (others.length > 0) {
        lines.push(
            "Recent reviews:",
            ...others.map(
                (r) => `  ${r.id}: ${STATUS[r.status]}, ${r.fileScope}${r.ticket === undefined ? "" : `, ${r.ticket}`}`,
            ),
        );
    }
    return lines.join("\n");
}
