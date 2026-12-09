// A transition by status: take an issue to the status `to`, through the statuses `via` allows when it cannot get there at
// once. Each step is an ordinary transition, planned from the issue as it is then. Two rules keep it from wandering:
//   - a step only ever leads to `to` or to a `via` status, whatever else the workflow offers;
//   - a `via` status is not entered when the issue has already been in it (so an issue that is past "Open" is not sent
//     back to it), and no status is entered twice in one call.
// An issue already in `to` is left alone: the call succeeds and says so. At most `via.length + 1` steps are taken.
import { getIssue, issueHead, transitionsOf } from "./api.ts";
import type { Env, IssueHead, Transition } from "./api.ts";
import type { TransitionTarget } from "./params-write.ts";
import { about } from "./plan.ts";
import type { Plan } from "./plan.ts";
import { hopPlan } from "./plan-hop.ts";
import { transitionLine } from "./format.ts";
import { arr, InputError, int, obj, shortList, str } from "./values.ts";

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The statuses an issue has been in and left, and whether Jira sent the whole history to say so. */
interface History {
    left: string[];
    complete: boolean;
}

/** What one call has learned and done so far. */
interface Walk {
    /** The statuses the issue was in during this call: none is entered a second time. */
    visited: string[];
    steps: number;
    history?: Promise<History>;
}

async function historyOf(env: Env, key: string): Promise<History> {
    const issue = await getIssue(env, key, ["status"], "changelog");
    const log = obj(issue.changelog);
    const histories = arr(log.histories).map(obj);
    const left = histories.flatMap((entry) =>
        arr(entry.items)
            .map(obj)
            .filter((item) => str(item.field).toLowerCase() === "status" && str(item.fromString) !== "")
            .map((item) => str(item.fromString)),
    );
    return { left, complete: Math.max(int(log.total), histories.length) <= histories.length };
}

/** The one transition that leads to a status, undefined when none does. Several are a mistake the call must settle. */
function leadingTo(transitions: readonly Transition[], status: string, key: string): Transition | undefined {
    const found = transitions.filter((transition) => same(transition.to, status));
    if (found.length > 1) {
        const choices = shortList(found.map(transitionLine), "; ", 80);
        throw new InputError(
            `jira transition: several transitions lead to "${status}" on ${key} (${choices}); name one with transition`,
        );
    }
    return found[0];
}

function alreadyThere(key: string, head: IssueHead): Plan {
    return {
        key,
        shown: {
            summary: `${about(head)} is already in ${head.status}: nothing to change`,
            flags: [],
            rows: [["Status", head.status]],
            notes: [],
            texts: [],
        },
        send: undefined,
        basis: { in: head.status },
        check: async () => ({ happened: true, text: `${key} is in ${head.status}` }),
        done: () => ({ text: `${key} is already in ${head.status}; nothing was changed.`, key }),
    };
}

/** The next step from where the issue is now, or the plan that says there is nothing to do. */
async function step(env: Env, key: string, target: TransitionTarget, walk: Walk): Promise<Plan> {
    const [head, transitions] = await Promise.all([issueHead(env, key), transitionsOf(env, key)]);
    if (same(head.status, target.to)) return alreadyThere(key, head);
    if (walk.steps > target.via.length) {
        throw new InputError(
            `jira transition: ${key} is in ${head.status}, not ${target.to}, after ${walk.steps} steps`,
        );
    }
    walk.visited.push(head.status);
    let chosen = leadingTo(transitions, target.to, key);
    const refused: string[] = [];
    let incomplete = false;
    for (const status of target.via) {
        if (chosen !== undefined) break;
        if (walk.visited.some((seen) => same(seen, status))) continue;
        const hop = leadingTo(transitions, status, key);
        if (hop === undefined) continue;
        walk.history ??= historyOf(env, key);
        const history = await walk.history;
        if (history.left.some((left) => same(left, status))) refused.push(status);
        // A history Jira cut short cannot say that the issue was never there, so the status is not entered.
        else if (!history.complete) incomplete = true;
        else chosen = hop;
    }
    if (chosen === undefined) {
        const available = shortList(transitions.map((transition) => transition.to)) || "none";
        const why = [
            ...(refused.length === 0 ? [] : [`not going back to ${refused.join(", ")}, where it has been`]),
            ...(incomplete ? ["its history is too long to check where it has been"] : []),
        ];
        throw new InputError(
            `jira transition: ${key} cannot reach "${target.to}" from ${head.status}; it can go to: ${available}${why.length === 0 ? "" : ` (${why.join("; ")})`}`,
        );
    }
    const plan = hopPlan(env, key, head, chosen);
    const direct = same(chosen.to, target.to);
    walk.steps += 1;
    return {
        ...plan,
        shown: {
            ...plan.shown,
            summary: direct
                ? plan.shown.summary
                : `Move ${about(head)} from ${head.status} to ${target.to}, by way of ${chosen.to}`,
            rows: [
                ...plan.shown.rows,
                ...(target.via.length === 0 ? [] : ([["May pass through", target.via.join(", ")]] as const)),
            ],
        },
        basis: { ...(plan.basis as object), target },
        after: async () => {
            const next = await step(env, key, target, walk);
            return next.send === undefined ? undefined : next;
        },
    };
}

export function planPath(env: Env, key: string, target: TransitionTarget): Promise<Plan> {
    return step(env, key, target, { visited: [], steps: 0 });
}
