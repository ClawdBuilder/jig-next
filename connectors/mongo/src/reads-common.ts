// What every read shares: the result's shape, the label of a call, the checks of a sort and a projection, and the index
// check a read gets where the environment requires one.
import type { Access, Ns } from "./access.ts";
import type { Backend } from "./backend.ts";
import { checkKey } from "./expr.ts";
import type { Ctx } from "./expr.ts";
import { DEFAULT_LIMIT, placeOf } from "./params.ts";
import type { Call } from "./params.ts";
import { indexCheckFor } from "./require-index.ts";
import type { IndexCheck, PlanOptions } from "./require-index.ts";
import { InputError } from "./values.ts";
import type { Doc } from "./values.ts";
import type { Facts } from "@clawdbuilder/jig-protocol";

/** What a read hands back: the text for the model, a few details for the result, and the numbers for the record. */
export interface Rendered {
    text: string;
    details: Doc;
    facts: Facts;
}

export interface ReadRun {
    /** `mongo find staging orders.orders`: the start of every line this call prints. */
    label: string;
    /** `tag` is the tag of the markers around the database's content: a new one for every call. */
    run(backend: Backend, signal: AbortSignal, tag: string): Promise<Rendered>;
}

/** The environment's name and what a call acts on, as the lines of a result start. */
export function labelOf(call: Call): string {
    const target = [call.database, call.collection].filter((part) => part !== undefined).join(".");
    return `mongo ${call.action} ${placeOf(call)}${target === "" ? "" : ` ${target}`}`;
}

export const nsOf = (call: Call): Ns => ({ db: call.database as string, coll: call.collection as string });

/** The `limit` of a read: the one given, or the default. */
export const limitOf = (call: Call): number => call.limit ?? DEFAULT_LIMIT;

export function checkSort(sort: Doc | undefined, ctx: Ctx): Doc | undefined {
    if (sort === undefined) return undefined;
    const entries = Object.entries(sort);
    if (entries.length === 0 || entries.length > 8)
        throw new InputError('sort takes 1 to 8 fields, such as {"createdAt": -1}');
    for (const [key, direction] of entries) {
        if (direction !== 1 && direction !== -1) throw new InputError(`sort: ${JSON.stringify(key)} must be 1 or -1`);
        checkKey(ctx, key);
    }
    return sort;
}

/** A projection of fields to keep or drop. A computed field is for `aggregate`. */
export function checkProjection(projection: Doc | undefined, ctx: Ctx): void {
    if (projection === undefined) return;
    for (const [key, flag] of Object.entries(projection)) {
        if (flag !== 0 && flag !== 1 && flag !== true && flag !== false)
            throw new InputError(`projection: ${JSON.stringify(key)} must be 1 or 0; computed fields need aggregate`);
        checkKey(ctx, key);
    }
}

export const emptyFilter = (call: Call): Doc => call.filter ?? {};

// ---- query plans -------------------------------------------------------------------------------------------------------

export const SAMPLE_ADVICE = "To see what the documents look like, use sample.";
export const STATS_ADVICE = "For the size of the collection, use stats.";
export const PLANNER_ADVICE = "explain with verbosity queryPlanner shows the plan without running the query.";

/** The index check of one read, or undefined when this call needs none (see require-index.ts). */
export function checkOf(
    options: PlanOptions | undefined,
    access: Access,
    call: Call,
    ns: Ns,
    query: IndexCheck["query"],
    more: Pick<IndexCheck, "everything" | "advice"> = {},
): IndexCheck | undefined {
    return indexCheckFor(options, access, {
        ns,
        label: labelOf(call),
        environment: call.environment,
        maxTimeMS: call.maxTimeMS,
        query,
        ...more,
    });
}

export function samplePipeline(filter: Doc, projection: Doc | undefined, size: number): Doc[] {
    return [
        ...(Object.keys(filter).length === 0 ? [] : [{ $match: filter }]),
        { $sample: { size } },
        ...(projection === undefined ? [] : [{ $project: projection }]),
    ];
}

/** A random sample reads a bounded number of documents, so it is checked only when it starts from a filter that could scan. */
export const filteredCheck = (
    options: PlanOptions | undefined,
    access: Access,
    call: Call,
    ns: Ns,
    filter: Doc,
    pipeline: Doc[],
): IndexCheck | undefined =>
    Object.keys(filter).length === 0 ? undefined : checkOf(options, access, call, ns, { ...ns, pipeline });
