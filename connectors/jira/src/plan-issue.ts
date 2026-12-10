// The plan for the write that moves an issue to another status.
import { issueHead, transitionsOf } from "./api.ts";
import type { Env, Transition } from "./api.ts";
import { transitionLine } from "./format.ts";
import type { CallOf, Plan } from "./plan.ts";
import { hopPlan } from "./plan-hop.ts";
import { planPath } from "./plan-path.ts";
import { InputError, shortList } from "./values.ts";

/**
 * The transition a call means: the one with that id, else the one whose name matches exactly (case apart). Otherwise an
 * InputError says what there is to choose from.
 */
export function pickTransition(transitions: Transition[], wanted: string, key: string): Transition {
    const byId = /^\d+$/.test(wanted) ? transitions.filter((transition) => transition.id === wanted) : [];
    const exact = transitions.filter((transition) => transition.name === wanted);
    const loose = transitions.filter((transition) => transition.name.toLowerCase() === wanted.toLowerCase());
    const matches = byId.length > 0 ? byId : exact.length > 0 ? exact : loose;
    const [only] = matches;
    if (matches.length === 1 && only !== undefined) return only;
    if (matches.length > 1) {
        const choices = shortList(matches.map(transitionLine), "; ", 80);
        throw new InputError(
            `jira transition: "${wanted}" matches several transitions on ${key} (${choices}); pass the id`,
        );
    }
    // A model often names the status it wants. Say which transition leads there, but do not pick it: the call must name one.
    const leading = transitions.filter((transition) => transition.to.toLowerCase() === wanted.toLowerCase());
    const [lead] = leading;
    if (leading.length === 1 && lead !== undefined) {
        throw new InputError(
            `jira transition: ${key} has no transition named "${wanted}", which is a status; ` +
                `the transition "${lead.name}" leads to it`,
        );
    }
    const names = shortList(transitions.map((transition) => transition.name)) || "none";
    throw new InputError(`jira transition: ${key} has no transition named "${wanted}"; available: ${names}`);
}

export async function planTransition(env: Env, call: CallOf<"transition">): Promise<Plan> {
    if (call.target !== undefined) return planPath(env, call.key, call.target);
    if (call.transition === undefined) throw new InputError("jira transition: needs transition, or to");
    const [head, transitions] = await Promise.all([issueHead(env, call.key), transitionsOf(env, call.key)]);
    return hopPlan(env, call.key, head, pickTransition(transitions, call.transition, call.key));
}
