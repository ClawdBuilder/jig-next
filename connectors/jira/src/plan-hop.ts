// The plan for one transition that has been chosen: what the person is shown, the request, and how to tell afterwards
// whether it happened.
import type { Env, IssueHead, Transition } from "./api.ts";
import { issueHead } from "./api.ts";
import { about } from "./plan.ts";
import type { Plan } from "./plan.ts";

export function hopPlan(env: Env, key: string, head: IssueHead, chosen: Transition): Plan {
    return {
        key,
        shown: {
            summary: `Move ${about(head)} from ${head.status} to ${chosen.to} (transition "${chosen.name}")`,
            flags: [],
            rows: [
                ["From", head.status],
                ["To", chosen.to],
                ["Transition", `${chosen.name} [${chosen.id}]`],
            ],
            notes: [],
            texts: [],
        },
        send: { method: "POST", path: `/issue/${key}/transitions`, body: { transition: { id: chosen.id } } },
        basis: { from: head.status, to: chosen.to, name: chosen.name },
        async check() {
            const now = await issueHead(env, key);
            if (head.status === chosen.to) {
                const text = `${key} was already in ${now.status} before, so its status cannot tell`;
                return { happened: undefined, text };
            }
            if (now.status === chosen.to) return { happened: true, text: `${key} is now in ${now.status}` };
            if (now.status === head.status) return { happened: false, text: `${key} is still in ${now.status}` };
            return {
                happened: undefined,
                text: `${key} is now in ${now.status}, which is neither ${head.status} nor ${chosen.to}`,
            };
        },
        done: () => ({
            text: `${key} moved from ${head.status} to ${chosen.to} (transition "${chosen.name}").`,
            key,
        }),
    };
}
