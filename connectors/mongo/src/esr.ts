// The keys an index could have for a query, in equality, sort, range order (ESR), worked out from the caller's own filter
// and sort, or from the `$match` that leads a pipeline and the `$sort` right after it. Only field names are used, never a
// value, and only the names the caller may see. Where the order cannot be worked out honestly (`$or`, `$expr`, `$text`,
// `$where`), there is no hint at all.
import type { Access, Ns } from "./access.ts";
import { isWrapper } from "./ejson.ts";
import { isObject } from "./values.ts";
import type { Doc } from "./values.ts";

export interface Esr {
    equality: string[];
    sort: Array<[string, 1 | -1]>;
    range: string[];
}

/** What a query asks for, as the caller wrote it. */
export interface QueryShape {
    filter?: Doc;
    sort?: Doc;
    pipeline?: readonly Doc[];
}

/** The most keys a hint names: a longer index is rarely the answer. */
const MAX_KEYS = 6;
const RANGE_OPERATORS: ReadonlySet<string> = new Set([
    "$gt",
    "$gte",
    "$lt",
    "$lte",
    "$ne",
    "$nin",
    "$regex",
    "$exists",
    "$type",
]);
/** Top-level operators that make the order of an index impossible to tell from the filter. */
const NO_HINT: ReadonlySet<string> = new Set(["$or", "$nor", "$expr", "$text", "$where"]);

type Kind = "equality" | "range" | undefined;

/** Whether a condition on one field is an equality, a range, or neither (`$elemMatch`, `$size` and the like). */
function kindOf(condition: unknown, sorted: boolean): Kind {
    if (!isObject(condition)) return "equality";
    if (isWrapper(condition)) return "$regularExpression" in condition ? "range" : "equality";
    const operators = Object.keys(condition).filter((key) => key.startsWith("$"));
    // An embedded document compared whole.
    if (operators.length === 0) return "equality";
    if (operators.includes("$eq")) return "equality";
    if (operators.includes("$in")) return sorted ? "range" : "equality";
    return operators.some((operator) => RANGE_OPERATORS.has(operator)) ? "range" : undefined;
}

/** The field conditions of a filter: its top-level keys and the members of a top-level `$and`. Undefined: no hint. */
function conditionsOf(filter: Doc, depth = 0): Array<[string, unknown]> | undefined {
    const found: Array<[string, unknown]> = [];
    for (const [key, value] of Object.entries(filter)) {
        if (NO_HINT.has(key)) return undefined;
        if (key === "$and" && Array.isArray(value) && depth < 4) {
            for (const member of value) {
                const inner = isObject(member) ? conditionsOf(member, depth + 1) : undefined;
                if (inner === undefined) return undefined;
                found.push(...inner);
            }
        } else if (!key.startsWith("$")) {
            found.push([key, value]);
        }
    }
    return found;
}

/** The filter and sort a pipeline leads with. */
function shapeOfPipeline(pipeline: readonly Doc[]): QueryShape {
    const [first, second] = pipeline;
    if (!isObject(first) || !isObject(first.$match)) return {};
    const sort = isObject(second) && isObject(second.$sort) ? second.$sort : undefined;
    return { filter: first.$match, ...(sort === undefined ? {} : { sort }) };
}

/** The ESR keys of a query, or undefined when there is nothing to say or it cannot be said honestly. */
export function esrOf(query: QueryShape, visible: (field: string) => boolean): Esr | undefined {
    const shape = query.pipeline === undefined ? query : shapeOfPipeline(query.pipeline);
    const conditions = conditionsOf(shape.filter ?? {});
    if (conditions === undefined) return undefined;
    const sortKeys = Object.entries(shape.sort ?? {}).filter(
        (entry): entry is [string, 1 | -1] => entry[1] === 1 || entry[1] === -1,
    );
    const sorted = sortKeys.length > 0;
    const equality: string[] = [];
    const range: string[] = [];
    for (const [field, condition] of conditions) {
        const kind = kindOf(condition, sorted);
        if (kind === "equality" && !equality.includes(field)) equality.push(field);
        else if (kind === "range" && !range.includes(field)) range.push(field);
    }
    // A field compared for equality is equality wherever else it appears; a sorted field is placed by the sort.
    const sort = sortKeys.filter(([field]) => !equality.includes(field) && visible(field));
    const esr: Esr = {
        equality: equality.filter(visible),
        sort,
        range: range.filter(
            (field) => !equality.includes(field) && !sort.some(([name]) => name === field) && visible(field),
        ),
    };
    let room = MAX_KEYS;
    const take = <T>(items: T[]): T[] => {
        const kept = items.slice(0, Math.max(room, 0));
        room -= kept.length;
        return kept;
    };
    const bounded: Esr = { equality: take(esr.equality), sort: take(esr.sort), range: take(esr.range) };
    const total = bounded.equality.length + bounded.sort.length + bounded.range.length;
    return total === 0 ? undefined : bounded;
}

/** The hint as one line, with no brace in it: `status 1, createdAt -1, total 1`. */
export function esrLine(esr: Esr): string {
    const keys = [
        ...esr.equality.map((field) => `${field} 1`),
        ...esr.sort.map(([field, direction]) => `${field} ${direction}`),
        ...esr.range.map((field) => `${field} 1`),
    ];
    return `consider an index with keys in equality, sort, range order: ${keys.join(", ")} (check mongo indexes first; create it only in a test environment)`;
}

/** Whether the caller may see a field of `ns`: a hint never names one they may not. */
export function visibleIn(access: Access, ns: Ns): (field: string) => boolean {
    const view = access.view([ns]);
    return (field) =>
        !field.split(".").some((part) => view.nameDenied(part)) && view.visibility(field.split(".")) !== "no";
}
