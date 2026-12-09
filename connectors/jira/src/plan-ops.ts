// Updating a field that holds several values by adding or removing one, as Jira's own `update` verbs do: the other values
// stay, and adding a value that is there changes nothing. That is what lets an automatic step add a label without
// reading the labels first or taking one away.
import { checkJson } from "./fields.ts";
import type { FieldOp } from "./params-write.ts";
import { arr, comparable, describeValue, InputError } from "./values.ts";

/** Fields that take one value: they are set with `fields`, and add or remove has no meaning for them. */
const SINGLE_VALUED = new Set(["summary", "description", "priority", "assignee", "parent", "environment"]);

/** One field's operations, ready to send, with how to tell afterwards whether they took effect. */
export interface OpsChange {
    name: string;
    id: string;
    before: unknown;
    /** The operations as Jira takes them in `update`: `{ "add": value }`. */
    send: Array<Record<string, unknown>>;
    shown: string;
    /** Whether a value of the field read now has every operation in it. */
    applied(now: unknown): boolean;
}

/** The value Jira expects inside `add` or `remove`, from what the call gave. */
function opValue(id: string, raw: unknown): unknown {
    if (id === "labels") {
        const label = typeof raw === "string" ? raw.trim() : "";
        if (label === "" || label.length > 255 || /\s/.test(label)) {
            throw new InputError("labels: each is a label of 1 to 255 characters with no space");
        }
        return label;
    }
    if (id === "components" || id === "fixVersions") {
        if (typeof raw === "string" && raw.trim() !== "") return { name: raw.trim() };
        checkJson(id, raw);
        return raw;
    }
    checkJson(id, raw);
    return raw;
}

export function opsChange(name: string, id: string, ops: readonly FieldOp[], before: unknown): OpsChange {
    if (SINGLE_VALUED.has(id)) {
        throw new InputError(
            `jira update: ${name} holds one value, so set it in fields. add and remove are for labels, components, ` +
                "fixVersions and fields that hold a list",
        );
    }
    const wanted = ops.map((op) => ({ verb: op.verb, value: opValue(id, op.value) }));
    return {
        name,
        id,
        before,
        send: wanted.map((op) => ({ [op.verb]: op.value })),
        shown: wanted.map((op) => `${op.verb} ${describeValue(op.value)}`).join(", "),
        applied(now) {
            const have = arr(now).map(comparable);
            return wanted.every((op) => have.includes(comparable(op.value)) === (op.verb === "add"));
        },
    };
}
