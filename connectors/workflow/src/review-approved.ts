// A review approved in the review page, as evidence for `review-done`. The review connector announces a passkey approval
// as `JIG_EVENTS.reviewApproved`, with the exact commit of each repository the approval vouches for (`covered`). Where a
// workflow binds one of those repositories, its state records the approval at that commit, and the holds file is written
// again, so a hold that waits for `review-done` lifts until HEAD moves.
//
// Anyone in the runtime can publish an event, so the payload's shape is checked, and only a `branch` review counts: a
// review of uncommitted changes vouches for no commit.
import type { JigApi, ReviewApprovedEvent } from "@clawdbuilder/jig-protocol";
import { isObject } from "@clawdbuilder/jig-runtime";
import path from "node:path";
import { placesOf } from "./config.ts";
import { syncHolds } from "./holds.ts";
import { StateMissingError, tickets, updateState } from "./store.ts";
import { workOf } from "./work.ts";

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TICKET = /^[A-Za-z][A-Za-z0-9]*-[0-9]+$/;
const REVIEW_ID = /^[0-9A-Za-z-]{1,64}$/;

/** The commits a payload vouches for, by repository root; undefined when it is not a branch approval to trust. */
export function coveredBy(
    payload: unknown,
): { covered: Array<[string, string]>; ticket?: string; reviewId: string } | undefined {
    if (!isObject(payload)) return undefined;
    const event = payload as Partial<ReviewApprovedEvent>;
    if (event.scope !== "branch" || typeof event.reviewId !== "string" || !REVIEW_ID.test(event.reviewId))
        return undefined;
    if (event.method !== "passkey" && event.method !== "confirm") return undefined;
    if (event.ticket !== undefined && (typeof event.ticket !== "string" || !TICKET.test(event.ticket)))
        return undefined;
    if (!isObject(event.covered)) return undefined;
    const covered = Object.entries(event.covered).filter(
        (entry): entry is [string, string] =>
            path.isAbsolute(entry[0]) && typeof entry[1] === "string" && COMMIT.test(entry[1]),
    );
    if (covered.length === 0) return undefined;
    return { covered, reviewId: event.reviewId, ...(event.ticket === undefined ? {} : { ticket: event.ticket }) };
}

/**
 * Records a branch approval in every workflow that binds a covered repository (only the review's ticket, when it names
 * one), then writes the holds again. Returns the tickets it changed.
 */
export async function recordReviewApproval(jig: JigApi, payload: unknown, now: Date = new Date()): Promise<string[]> {
    const approval = coveredBy(payload);
    if (approval === undefined) return [];
    const { stateDir } = placesOf(jig);
    const at = now.toISOString();
    const changed: string[] = [];
    for (const ticket of tickets(stateDir)) {
        if (approval.ticket !== undefined && ticket !== approval.ticket) continue;
        let touched = false;
        try {
            updateState(stateDir, ticket, (state) => {
                for (const [root, head] of approval.covered) {
                    if (!state.repos.includes(root)) continue;
                    state.reviews[root] = { head, at, summary: `approved in review ${approval.reviewId}` };
                    touched = true;
                }
                return touched ? undefined : false;
            });
        } catch (error) {
            if (error instanceof StateMissingError) continue;
            throw error;
        }
        if (touched) changed.push(ticket);
    }
    if (changed.length > 0) await syncHolds(workOf(jig, approval.covered[0]?.[0] ?? stateDir));
    return changed;
}
