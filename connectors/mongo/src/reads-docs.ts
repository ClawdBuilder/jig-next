// The reads that return documents or values: count, find, distinct and sample.
import { fieldPath, projectionFor } from "./access.ts";
import type { Access } from "./access.ts";
import { checkKey, newCtx } from "./expr.ts";
import { checkFilter } from "./filter.ts";
import type { Call } from "./params.ts";
import { plural, renderDocs } from "./render.ts";
import { enforceIndex } from "./require-index.ts";
import type { PlanOptions } from "./require-index.ts";
import { InputError, isObject } from "./values.ts";
import type { Doc } from "./values.ts";
import {
    labelOf,
    nsOf,
    limitOf,
    checkSort,
    checkProjection,
    emptyFilter,
    SAMPLE_ADVICE,
    STATS_ADVICE,
    checkOf,
    samplePipeline,
    filteredCheck,
} from "./reads-common.ts";
import type { ReadRun } from "./reads-common.ts";

export function planCount(call: Call, access: Access, options?: PlanOptions): ReadRun {
    const ns = nsOf(call);
    access.namespace(ns.db, ns.coll);
    const filter = emptyFilter(call);
    checkFilter(filter, newCtx(access.view([ns])));
    const label = labelOf(call);
    // What `countDocuments` runs: a count with no filter goes through every document.
    const check = checkOf(
        options,
        access,
        call,
        ns,
        { ...ns, pipeline: [{ $match: filter }, { $group: { _id: 1, n: { $sum: 1 } } }] },
        { everything: Object.keys(filter).length === 0, advice: STATS_ADVICE },
    );
    return {
        label,
        async run(backend, signal) {
            if (check !== undefined) await enforceIndex(backend, access, check, signal);
            const count = await backend.count({ ...ns, filter }, { maxTimeMS: call.maxTimeMS, signal });
            return {
                text: `${label}: ${plural(count, "document")} match (exact)`,
                details: { count },
                facts: { matched: count },
            };
        },
    };
}

export function planFind(call: Call, access: Access, options?: PlanOptions): ReadRun {
    const ns = nsOf(call);
    access.namespace(ns.db, ns.coll);
    const view = access.view([ns]);
    const ctx = newCtx(view);
    const filter = emptyFilter(call);
    checkFilter(filter, ctx);
    checkProjection(call.projection, ctx);
    const sort = checkSort(call.sort, ctx);
    // With an allow list this is a projection of allowed fields only, whatever was asked.
    const projection = projectionFor(access, ns, call.projection);
    const limit = limitOf(call);
    const label = labelOf(call);
    const query = {
        ...ns,
        filter,
        limit,
        ...(projection === undefined ? {} : { projection }),
        ...(sort === undefined ? {} : { sort }),
    };
    const check = checkOf(options, access, call, ns, query, {
        ...(Object.keys(filter).length === 0 ? { advice: SAMPLE_ADVICE } : {}),
    });
    return {
        label,
        async run(backend, signal, tag) {
            if (check !== undefined) await enforceIndex(backend, access, check, signal);
            const docs = await backend.find(query, { maxTimeMS: call.maxTimeMS, signal });
            const kept = docs.map((doc) => view.strip(doc));
            return {
                text: renderDocs(label, ["document", "documents"], kept, { limit, tag }),
                details: { count: kept.length, partial: kept.length >= limit },
                facts: { returned: kept.length },
            };
        },
    };
}

export function planDistinct(call: Call, access: Access, options?: PlanOptions): ReadRun {
    const ns = nsOf(call);
    access.namespace(ns.db, ns.coll);
    const view = access.view([ns]);
    const ctx = newCtx(view);
    const filter = emptyFilter(call);
    checkFilter(filter, ctx);
    const field = call.field as string;
    checkKey(ctx, field);
    const path = fieldPath(field);
    if (view.visibility(path) === "partial") throw new InputError(view.reason(path));
    const limit = limitOf(call);
    // An array field is unwound first, so each element counts, as `distinct` does.
    const pipeline: Doc[] = [
        { $match: filter },
        { $unwind: `$${field}` },
        { $group: { _id: `$${field}` } },
        { $sort: { _id: 1 } },
        { $limit: limit },
    ];
    const label = labelOf(call);
    const check = checkOf(options, access, call, ns, { ...ns, pipeline });
    return {
        label,
        async run(backend, signal, tag) {
            if (check !== undefined) await enforceIndex(backend, access, check, signal);
            const rows = await backend.aggregate({ ...ns, pipeline }, { maxTimeMS: call.maxTimeMS, signal });
            const values = rows.map((row) => view.strip(isObject(row) ? row._id : row, path));
            return {
                text: renderDocs(`${label}.${field}`, ["value", "values"], values, { limit, untrusted: "values", tag }),
                details: { count: values.length, partial: values.length >= limit },
                facts: { returned: values.length },
            };
        },
    };
}

/** `$match`, then a random sample, then the projection. */

export function planSample(call: Call, access: Access, options?: PlanOptions): ReadRun {
    const ns = nsOf(call);
    access.namespace(ns.db, ns.coll);
    const view = access.view([ns]);
    const ctx = newCtx(view);
    const filter = emptyFilter(call);
    checkFilter(filter, ctx);
    checkProjection(call.projection, ctx);
    const projection = projectionFor(access, ns, call.projection);
    const size = limitOf(call);
    const pipeline = samplePipeline(filter, projection, size);
    const label = labelOf(call);
    const check = filteredCheck(options, access, call, ns, filter, pipeline);
    return {
        label,
        async run(backend, signal, tag) {
            if (check !== undefined) await enforceIndex(backend, access, check, signal);
            const docs = (await backend.aggregate({ ...ns, pipeline }, { maxTimeMS: call.maxTimeMS, signal })).map(
                (doc) => view.strip(doc),
            );
            return {
                text: renderDocs(label, ["document sampled", "documents sampled"], docs, { tag }),
                details: { count: docs.length },
                facts: { returned: docs.length },
            };
        },
    };
}
