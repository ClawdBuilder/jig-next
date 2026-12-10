// The reads that describe a query or a collection, and the aggregation that reads: explain, schema and aggregate.
import { plainLine } from "@clawdbuilder/jig-runtime";
import { projectionFor, stripCredentials } from "./access.ts";
import type { Access, Ns } from "./access.ts";
import type { Backend } from "./backend.ts";
import { isLeaf, toExtended, typeName } from "./bson.ts";
import { newCtx } from "./expr.ts";
import { diagnose, diagnosisFacts, diagnosisLines } from "./explain.ts";
import { visibleIn } from "./esr.ts";
import { checkFilter } from "./filter.ts";
import type { Call } from "./params.ts";
import { checkPipeline } from "./pipeline.ts";
import type { CheckedPipeline } from "./pipeline.ts";
import { framed, plural, renderDocs } from "./render.ts";
import { enforceIndex } from "./require-index.ts";
import type { IndexCheck, PlanOptions } from "./require-index.ts";
import { InputError, isObject } from "./values.ts";
import type { Doc } from "./values.ts";
import {
    labelOf,
    nsOf,
    limitOf,
    checkSort,
    checkProjection,
    emptyFilter,
    PLANNER_ADVICE,
    checkOf,
    samplePipeline,
    filteredCheck,
} from "./reads-common.ts";
import type { ReadRun } from "./reads-common.ts";

export function planExplain(call: Call, access: Access, options?: PlanOptions): ReadRun {
    const ns = nsOf(call);
    access.namespace(ns.db, ns.coll);
    const ctx = newCtx(access.view([ns]));
    const verbosity = call.verbosity ?? "executionStats";
    const label = labelOf(call);
    let asked: IndexCheck["query"];
    if (call.pipeline !== undefined) {
        const checked = checkPipeline(call.pipeline, ns, access);
        if (checked.output !== undefined)
            throw new InputError(`explain a pipeline without its ${checked.output.stage} stage`);
        asked = { ...ns, pipeline: checked.stages };
    } else {
        checkFilter(emptyFilter(call), ctx);
        checkProjection(call.projection, ctx);
        const projection = projectionFor(access, ns, call.projection);
        const sort = checkSort(call.sort, ctx);
        asked = {
            ...ns,
            filter: emptyFilter(call),
            limit: limitOf(call),
            ...(projection === undefined ? {} : { projection }),
            ...(sort === undefined ? {} : { sort }),
        };
    }
    const query: Parameters<Backend["explain"]>[0] = { ...asked, verbosity };
    // The hint is worked out from what the caller wrote, not from the stages Jig added for an allow list.
    const shape =
        call.pipeline !== undefined
            ? { pipeline: call.pipeline }
            : { filter: emptyFilter(call), ...(call.sort === undefined ? {} : { sort: call.sort }) };
    // At executionStats the server runs the query, so it is checked like the read it would be. At queryPlanner nothing runs.
    const check =
        verbosity === "executionStats"
            ? checkOf(options, access, call, ns, asked, { advice: PLANNER_ADVICE })
            : undefined;
    return {
        label,
        async run(backend, signal) {
            if (check !== undefined) await enforceIndex(backend, access, check, signal);
            const explained = await backend.explain(query, { maxTimeMS: call.maxTimeMS, signal });
            const diagnosis = diagnose(toExtended(explained) as Doc, shape, visibleIn(access, ns));
            return {
                text: [`${label} (${verbosity})`, ...diagnosisLines(diagnosis)].join("\n"),
                details: { action: "explain", verbosity },
                facts: diagnosisFacts(diagnosis),
            };
        },
    };
}

// ---- schema ------------------------------------------------------------------------------------------------------------

const MAX_SCHEMA_PATHS = 300;

interface Seen {
    types: Map<string, number>;
    documents: number;
}

/** Records the types of every field of a document, under dotted paths with `[]` for array elements. */
function collect(value: unknown, path: string, into: Map<string, Seen>, inDocument: Set<string>, depth = 0): void {
    if (depth > 20) return;
    if (path !== "") {
        const seen = into.get(path) ?? { types: new Map(), documents: 0 };
        const type = typeName(value);
        seen.types.set(type, (seen.types.get(type) ?? 0) + 1);
        if (!inDocument.has(path)) {
            inDocument.add(path);
            seen.documents++;
        }
        into.set(path, seen);
    }
    if (Array.isArray(value)) {
        for (const item of value) collect(item, `${path}[]`, into, inDocument, depth + 1);
    } else if (!isLeaf(value) && isObject(value)) {
        for (const [key, item] of Object.entries(value))
            collect(item, path === "" ? key : `${path}.${key}`, into, inDocument, depth + 1);
    }
}

export function planSchema(call: Call, access: Access, options?: PlanOptions): ReadRun {
    const ns = nsOf(call);
    access.namespace(ns.db, ns.coll);
    const view = access.view([ns]);
    const filter = emptyFilter(call);
    checkFilter(filter, newCtx(view));
    const size = limitOf(call);
    const pipeline = samplePipeline(filter, projectionFor(access, ns, undefined), size);
    const label = labelOf(call);
    const check = filteredCheck(options, access, call, ns, filter, pipeline);
    return {
        label,
        async run(backend, signal, tag) {
            if (check !== undefined) await enforceIndex(backend, access, check, signal);
            const docs = (
                await backend.aggregate({ ...ns, pipeline, typed: true }, { maxTimeMS: call.maxTimeMS, signal })
            ).map((doc) => view.strip(doc));
            const seen = new Map<string, Seen>();
            for (const doc of docs) collect(doc, "", seen, new Set());
            const paths = [...seen.entries()].sort(([a], [b]) => a.localeCompare(b));
            const rows = paths.slice(0, MAX_SCHEMA_PATHS).map(([path, item]) => {
                const types = [...item.types.entries()]
                    .sort((a, b) => b[1] - a[1])
                    .map(([type]) => type)
                    .join("|");
                // A field name is the database's: on one line, so it cannot start a line, or a marker, of its own.
                return `${plainLine(path)}: ${types} (in ${item.documents} of ${docs.length})`;
            });
            const more = paths.length > rows.length ? [`...and ${paths.length - rows.length} more fields`] : [];
            return {
                text: [
                    `${label}: ${plural(paths.length, "field")} in a sample of ${plural(docs.length, "document")}`,
                    // A field's name is the database's content too.
                    ...framed(rows, "field paths", tag),
                    ...more,
                ].join("\n"),
                details: { fields: paths.length, sampled: docs.length },
                facts: { returned: docs.length },
            };
        },
    };
}

// ---- aggregation -------------------------------------------------------------------------------------------------------

/** A pipeline that reads. The limit is a stage of its own at the end, so the result can say when it was reached. */
export function planAggregateRead(
    call: Call,
    ns: Ns,
    checked: CheckedPipeline,
    access: Access,
    options?: PlanOptions,
): ReadRun {
    const limit = limitOf(call);
    const pipeline: Doc[] = [...checked.stages, { $limit: limit }];
    const view = access.view(access.mode === "deny" ? checked.reads : [ns]);
    const label = labelOf(call);
    const check = checkOf(options, access, call, ns, { ...ns, pipeline });
    return {
        label,
        async run(backend, signal, tag) {
            if (check !== undefined) await enforceIndex(backend, access, check, signal);
            const rows = await backend.aggregate({ ...ns, pipeline }, { maxTimeMS: call.maxTimeMS, signal });
            // With an allow list the stages were limited to listed fields, and the output has the names the pipeline gave it.
            const docs = access.mode === "deny" ? rows.map((row) => view.strip(row)) : rows.map(stripCredentials);
            return {
                text: renderDocs(label, ["document", "documents"], docs, { limit, tag }),
                details: { count: docs.length, partial: docs.length >= limit },
                facts: { returned: docs.length },
            };
        },
    };
}

/** Plans a call that only reads, other than an aggregation. `options.requireIndex` makes the reads that scan a collection refuse. */
