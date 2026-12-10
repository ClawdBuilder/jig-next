// From a call's input to the plans of every request it sends, the same way in classify, preview and execute, so that what
// Jig decided about and what the person approved is what is sent. Planning is where invalid input is found, and every such
// finding is an InputError: Jig blocks the call without asking.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { loadCatalog } from "./catalog.ts";
import type { CollectionCache } from "./catalog.ts";
import { settingsOf } from "./config.ts";
import type { ApiSettings } from "./config.ts";
import { fingerprintOfAll, READ_METHODS } from "./engine/plan.ts";
import type { Plan } from "./engine/plan.ts";
import { InputError, NotConfiguredError, shortList } from "./engine/values.ts";
import { notSetUpMessage } from "./messages.ts";
import { pathOf } from "./model.ts";
import type { SavedRequest } from "./model.ts";
import type { Call } from "./params.ts";
import { planCall, planRequest } from "./planning.ts";
import type { PlanContext } from "./planning.ts";
import { effectOf } from "./show.ts";

/** The section as Jig loaded it, with `~/` read as the runtime's home. Read on every call, so a configuration change
 *  applies. */
export function requiredSettings(jig: JigApi): ApiSettings {
    const settings = settingsOf(jig.config.section("api"), { home: jig.home ?? "", stateDir: jig.stateDir });
    // There but failing its check: say what is wrong, not that it is missing.
    if (settings === undefined) throw new NotConfiguredError(notSetUpMessage(jig.config.problems("api")[0]));
    return settings;
}

export function contextOf(jig: JigApi, cache: CollectionCache): PlanContext {
    const settings = requiredSettings(jig);
    return { settings, catalog: loadCatalog(settings, cache), kindOf: (name) => jig.environments.kindOf(name) };
}

/** The plans a `run`, `run_folder` or `call` makes, and what to call them. */
export interface Prepared {
    plans: Plan[];
    /** The action, which is the call's own (`run`, `run_folder` or `call`): never a name from a collection's files. */
    action: "run" | "run_folder" | "call";
    effect: "read" | "write";
    environment: string;
    /** `orders:Reports/Search`, the request or folder the call names, for the record. */
    target: string;
    /** `Orders/Smoke` for a folder; undefined for one request. */
    folder?: string;
    /** What classify pins and execute compares: the effect and the fingerprint of every plan. */
    pin: string;
}

/**
 * Whether a saved request counts as a read in the environment it runs in, by the same rule `list` and `show` print. An entry
 * in `api.reads` makes a write method a read outside production only: in production only GET, HEAD and OPTIONS are reads,
 * so a POST there is a write and Jig's floor denies it. `api.reads` can never talk a production write past the floor.
 */
function readsHere(ctx: PlanContext, request: SavedRequest, jigEnvironment: string): boolean {
    return effectOf(ctx.settings, request, ctx.kindOf(jigEnvironment)) === "reads";
}

const pinOf = (effect: string, plans: readonly Plan[]): string => `${effect}:${fingerprintOfAll(plans)}`;

/** Plans every request the call sends. Throws an InputError for anything invalid. */
export function prepare(ctx: PlanContext, call: Extract<Call, { action: "run" | "run_folder" | "call" }>): Prepared {
    if (call.action === "call") {
        const plan = planCall(ctx, {
            environment: call.environment,
            collection: call.collection,
            method: call.method,
            url: call.url,
            body: call.body,
            headers: call.headers,
            timeoutSec: call.timeoutSec,
        });
        // Only the method decides an ad-hoc call: an entry in `reads` cannot turn every call into a read.
        const effect = READ_METHODS.has(plan.method) ? "read" : "write";
        return {
            plans: [plan],
            action: "call",
            effect,
            environment: plan.jigEnvironment,
            target: `${plan.method} ${new URL(plan.url).host}`,
            pin: pinOf(effect, [plan]),
        };
    }
    if (call.action === "run") {
        const request = ctx.catalog.request(call.request, call.collection, call.folder);
        const plan = planRequest(ctx, request, call);
        const effect = readsHere(ctx, request, plan.jigEnvironment) ? "read" : "write";
        return {
            plans: [plan],
            action: "run",
            effect,
            environment: plan.jigEnvironment,
            target: `${request.collection}:${pathOf(request)}`,
            pin: pinOf(effect, [plan]),
        };
    }
    const found = ctx.catalog.folder(call.folder, call.collection);
    // The values are for the whole folder: each request gets the ones it uses, and each value must be used by one of them.
    const given = Object.entries(call.variables ?? {});
    const uses = [
        ...new Set(found.requests.flatMap((request) => request.variables.filter((name) => !name.startsWith("$")))),
    ];
    const unused = given.find(([name]) => !uses.includes(name));
    if (unused !== undefined) {
        const list = shortList(uses, ", ", 70);
        throw new InputError(
            `${JSON.stringify(unused[0])} is not a variable of any request in ${found.folder}; they use ${list}`,
        );
    }
    const plans = found.requests.map((request) =>
        planRequest(ctx, request, {
            ...call,
            variables: Object.fromEntries(given.filter(([name]) => request.variables.includes(name))),
        }),
    );
    const first = plans[0] as Plan;
    // A folder is as strict as its strictest request, in the environment they all run in: one write makes it a write.
    const writes = found.requests.some((request) => !readsHere(ctx, request, first.jigEnvironment));
    const effect = writes ? "write" : "read";
    return {
        plans,
        action: "run_folder",
        effect,
        environment: first.jigEnvironment,
        target: `${found.collection.name}:${found.folder}`,
        folder: found.folder,
        pin: pinOf(effect, plans),
    };
}
