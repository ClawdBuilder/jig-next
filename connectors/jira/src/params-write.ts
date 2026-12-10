// The parts of a write call that take more than a name: a transition by status (`to`, with the statuses it may pass
// through in `via`) and an update by operations (`update`: add or remove one value of a field, leaving the others).
import { InputError } from "./values.ts";

/** A status to reach, and the statuses a transition may pass through to get there. */
export interface TransitionTarget {
    to: string;
    via: string[];
}

/** One change to a field that has several values: put one in, or take one out. */
export interface FieldOp {
    verb: "add" | "remove";
    value: unknown;
}

/** By field name or id. */
export type FieldOps = Record<string, FieldOp[]>;

const MAX_VIA = 5;
const MAX_STATUS = 100;
const MAX_OP_FIELDS = 10;
const MAX_OPS = 20;

const present = (value: unknown): boolean => value !== undefined && value !== null;

function statusName(value: unknown, what: string): string {
    const name = typeof value === "string" ? value.trim() : "";
    if (name === "" || name.length > MAX_STATUS) {
        throw new InputError(`jira transition: ${what} must be a status name of 1 to ${MAX_STATUS} characters`);
    }
    return name;
}

/**
 * What a `transition` call names: a transition (by id or name), or a status to reach with the statuses it may pass
 * through. Exactly one of `transition` and `to`, and `via` only with `to`.
 */
export function transitionParams(
    input: Readonly<Record<string, unknown>>,
    usage: string,
): { transition: string | undefined; target: TransitionTarget | undefined } {
    const fail = (message: string): never => {
        throw new InputError(`jira transition: ${message}. ${usage}`);
    };
    const named = present(input.transition);
    if (named && present(input.to)) return fail("give transition or to, not both");
    if (!named && !present(input.to)) return fail("needs transition, or to (the status to reach)");
    if (named) {
        if (present(input.via)) return fail("via goes with to, the status to reach");
        return { transition: statusName(input.transition, "transition"), target: undefined };
    }
    const to = statusName(input.to, "to");
    const given = present(input.via) ? input.via : [];
    if (!Array.isArray(given) || given.length > MAX_VIA) {
        return fail(`via must be a list of at most ${MAX_VIA} status names`);
    }
    const via = given.map((name) => statusName(name, "via"));
    const lower = via.map((name) => name.toLowerCase());
    if (lower.includes(to.toLowerCase())) return fail("via must not name the status to reach");
    if (new Set(lower).size !== lower.length) return fail("via names a status twice");
    return { transition: undefined, target: { to, via } };
}

/**
 * The `update` parameter of an update: by field, a list of `{ "add": value }` and `{ "remove": value }`. Jira applies each
 * on its own, so adding a label that is there changes nothing and no other label is touched. What a value must be for
 * its field is checked when the plan is built.
 */
export function updateOps(raw: unknown): FieldOps {
    const fail = (message: string): never => {
        throw new InputError(`jira update: ${message}`);
    };
    const shape = 'update must be an object such as {"labels": [{"add": "a"}]}';
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail(shape);
    const entries = Object.entries(raw);
    if (entries.length === 0 || entries.length > MAX_OP_FIELDS) {
        return fail(`update must name 1 to ${MAX_OP_FIELDS} fields`);
    }
    const out: FieldOps = {};
    for (const [field, list] of entries) {
        if (field === "__proto__") return fail("update has a name that is not allowed");
        if (!Array.isArray(list) || list.length === 0 || list.length > MAX_OPS) {
            return fail(
                `update.${field.slice(0, 40)} must be a list of 1 to ${MAX_OPS} operations, such as [{"add": "a"}, {"remove": "b"}]`,
            );
        }
        out[field] = list.map((entry): FieldOp => {
            const keys = typeof entry === "object" && entry !== null ? Object.keys(entry) : [];
            const [verb] = keys;
            if (
                keys.length !== 1 ||
                (verb !== "add" && verb !== "remove") ||
                !present((entry as Record<string, unknown>)[verb])
            ) {
                return fail(
                    `update.${field.slice(0, 40)}: each operation has one key, add or remove, such as {"add": "a"}`,
                );
            }
            return { verb, value: (entry as Record<string, unknown>)[verb] };
        });
    }
    return out;
}
