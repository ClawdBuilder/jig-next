// The actions that only read. Each is planned first, with nothing sent: the call is checked against the access lists and the
// request to the backend is built. `run` then sends that request, and shapes the answer: denied fields are taken out of it,
// and what is left is written as lines for the model.
import { CREDENTIAL_WORDS, SYSTEM_DATABASES } from "./access.ts";
import type { Access } from "./access.ts";
import type { Call } from "./params.ts";
import type { PlanOptions } from "./require-index.ts";
import { InputError } from "./values.ts";
import { labelOf } from "./reads-common.ts";
import type { ReadRun } from "./reads-common.ts";
import { planCollections, planDatabases, planIndexes, planStats } from "./reads-meta.ts";
import { planCount, planDistinct, planFind, planSample } from "./reads-docs.ts";
import { planExplain, planSchema } from "./reads-shape.ts";

export { labelOf, limitOf, nsOf } from "./reads-common.ts";
export type { ReadRun, Rendered } from "./reads-common.ts";
export { planAggregateRead } from "./reads-shape.ts";

function planAccess(call: Call, access: Access, options?: PlanOptions): ReadRun {
    const label = labelOf(call);
    const summary = access.summary;
    return {
        label,
        async run() {
            const lines = [label];
            if (summary.mode === "allow") {
                lines.push("allow list: only these collections and fields are readable");
                for (const entry of summary.allow) {
                    lines.push(
                        `${entry.collection}: ${entry.fields.length === 0 ? "(no fields)" : entry.fields.join(", ")}`,
                    );
                }
            } else {
                lines.push(
                    "deny list: these names are refused; every other name is allowed, except the always-denied ones",
                );
                if (summary.databases.length > 0) lines.push(`databases: ${summary.databases.join(", ")}`);
                if (summary.collections.length > 0) lines.push(`collections: ${summary.collections.join(", ")}`);
                if (summary.fields.length > 0) lines.push(`fields: ${summary.fields.join(", ")}`);
            }
            lines.push(
                "always denied: " +
                    `${[...SYSTEM_DATABASES].sort().join(", ")} (system databases), system.* collections, ` +
                    `field names that look like credentials (${CREDENTIAL_WORDS})`,
            );
            if (options?.requireIndex === true) {
                lines.push("index check: on; a read whose plan scans a whole collection is refused");
            } else if (options?.indexCheckOff === true) {
                lines.push(
                    "index check: OFF for this production connection (requireIndex: false in jig.json); reads here may scan whole collections",
                );
            }
            return {
                text: lines.join("\n"),
                details: { mode: summary.mode, collections: summary.mode === "allow" ? summary.collections.length : 0 },
                facts: { returned: summary.mode === "allow" ? summary.collections.length : 0 },
            };
        },
    };
}

export function planRead(call: Call, access: Access, options?: PlanOptions): ReadRun {
    switch (call.action) {
        case "access":
            return planAccess(call, access, options);
        case "databases":
            return planDatabases(call, access);
        case "collections":
            return planCollections(call, access);
        case "schema":
            return planSchema(call, access, options);
        case "stats":
            return planStats(call, access);
        case "indexes":
            return planIndexes(call, access, false);
        case "index_stats":
            return planIndexes(call, access, true);
        case "explain":
            return planExplain(call, access, options);
        case "count":
            return planCount(call, access, options);
        case "find":
            return planFind(call, access, options);
        case "distinct":
            return planDistinct(call, access, options);
        case "sample":
            return planSample(call, access, options);
        default:
            throw new InputError(`mongo ${call.action} is not a read`);
    }
}
