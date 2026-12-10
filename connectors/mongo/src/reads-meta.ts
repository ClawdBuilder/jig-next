// The reads that explore: databases, collections, the size of a collection and its indexes. They hold names and numbers
// that an administrator chose, not stored content, so their results are not framed as untrusted documents.
import { fieldPath } from "./access.ts";
import type { Access, Ns } from "./access.ts";
import { toExtended } from "./bson.ts";
import type { Call } from "./params.ts";
import { line, plural } from "./render.ts";
import { isObject } from "./values.ts";
import type { Doc } from "./values.ts";
import { labelOf, nsOf } from "./reads-common.ts";
import type { ReadRun } from "./reads-common.ts";

export function planDatabases(call: Call, access: Access): ReadRun {
    const label = labelOf(call);
    return {
        label,
        async run(backend, signal) {
            const names = (await backend.databases({ maxTimeMS: call.maxTimeMS, signal }))
                .filter((name) => access.namespaceVisible(name))
                .sort();
            return {
                text: [`${label}: ${plural(names.length, "database")}`, ...names].join("\n"),
                details: { count: names.length },
                facts: { returned: names.length },
            };
        },
    };
}

export function planCollections(call: Call, access: Access): ReadRun {
    const db = call.database as string;
    access.namespace(db);
    const label = labelOf(call);
    return {
        label,
        async run(backend, signal) {
            const found = await backend.collections(db, { maxTimeMS: call.maxTimeMS, signal });
            const names = found
                .filter((item) => access.namespaceVisible(db, item.name))
                .sort((a, b) => a.name.localeCompare(b.name));
            return {
                text: [
                    `${label}: ${plural(names.length, "collection")}`,
                    ...names.map((item) => (item.type === "collection" ? item.name : `${item.name} (${item.type})`)),
                ].join("\n"),
                details: { count: names.length },
                facts: { returned: names.length },
            };
        },
    };
}

/** The numbers of a statistics document that are worth reading, and no others. */
function pick(source: unknown, names: readonly string[]): Doc {
    const out: Doc = {};
    if (!isObject(source)) return out;
    for (const name of names) {
        if (source[name] !== undefined) out[name] = toExtended(source[name]);
    }
    return out;
}

export function planStats(call: Call, access: Access): ReadRun {
    const db = call.database as string;
    access.namespace(db, call.collection);
    const label = labelOf(call);
    return {
        label,
        async run(backend, signal) {
            const req = { maxTimeMS: call.maxTimeMS, signal };
            let numbers: Doc;
            if (call.collection === undefined) {
                numbers = pick(await backend.dbStats(db, req), [
                    "collections",
                    "views",
                    "objects",
                    "avgObjSize",
                    "dataSize",
                    "storageSize",
                    "indexes",
                    "indexSize",
                    "totalSize",
                ]);
            } else {
                const stats = await backend.collStats(nsOf(call), req);
                const storage = isObject(stats.storageStats) ? stats.storageStats : stats;
                numbers = pick(storage, [
                    "count",
                    "size",
                    "avgObjSize",
                    "storageSize",
                    "nindexes",
                    "totalIndexSize",
                    "capped",
                ]);
            }
            return { text: `${label}\n${line(numbers)}`, details: { action: "stats" }, facts: {} };
        },
    };
}

const INDEX_OPTIONS = ["unique", "sparse", "expireAfterSeconds", "hidden"] as const;

/** An index's keys as `{status: 1}`, or undefined when one of its fields may not be seen. */
function shownIndex(index: Doc, access: Access, ns: Ns): Doc | undefined {
    const key = isObject(index.key) ? index.key : {};
    const view = access.view([ns]);
    if (Object.keys(key).some((field) => view.visibility(fieldPath(field)) === "no")) return undefined;
    const out: Doc = { name: index.name, key };
    for (const option of INDEX_OPTIONS) if (index[option] !== undefined) out[option] = index[option];
    // The condition of a partial index names fields, so only the fact that there is one is shown.
    if (index.partialFilterExpression !== undefined) out.partial = true;
    return out;
}

export function planIndexes(call: Call, access: Access, usage: boolean): ReadRun {
    const ns = nsOf(call);
    access.namespace(ns.db, ns.coll);
    const label = labelOf(call);
    return {
        label,
        async run(backend, signal) {
            const req = { maxTimeMS: call.maxTimeMS, signal };
            const raw = usage ? await backend.indexStats(ns, req) : await backend.indexes(ns, req);
            const shown: Doc[] = [];
            for (const index of raw) {
                const item = shownIndex(index, access, ns);
                if (item === undefined) continue;
                if (usage && isObject(index.accesses))
                    item.accesses = { ops: index.accesses.ops, since: index.accesses.since };
                shown.push(item);
            }
            const hidden = raw.length - shown.length;
            const note =
                hidden > 0 ? `; ${plural(hidden, "index", "indexes")} on fields that may not be seen not shown` : "";
            return {
                text: [`${label}: ${plural(shown.length, "index", "indexes")}${note}`, ...shown.map(line)].join("\n"),
                details: { count: shown.length },
                facts: { returned: shown.length },
            };
        },
    };
}
