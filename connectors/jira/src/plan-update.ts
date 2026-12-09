// The plan for `update`: set some fields to a value (`fields`), and add or remove single values of fields that hold a list
// (`update`), which leaves the other values alone.
import { getIssue, notFoundAsInvalid } from "./api.ts";
import type { Env } from "./api.ts";
import { convertField, fieldIdOf, isWikiField } from "./fields.ts";
import type { Converted } from "./fields.ts";
import { about } from "./plan.ts";
import type { CallOf, Plan } from "./plan.ts";
import { assigneeValue } from "./plan-fields.ts";
import { opsChange } from "./plan-ops.ts";
import type { OpsChange } from "./plan-ops.ts";
import { pointersIn, stringsIn } from "./pointers.ts";
import type { JiraSettings } from "./settings.ts";
import { comparable, describeValue, InputError, nameOf, obj, oneLine, shortList, str } from "./values.ts";

/** The names `update` may set, as the person configured them, with the friendly names of the same fields. */
function allowedNames(settings: JiraSettings): string {
    const listed = new Set(settings.updateFields.map((name) => name.toLowerCase()));
    const ids = new Set(settings.updateFields.map((name) => fieldIdOf(name, settings.fields)));
    const friendly = Object.entries(settings.fields)
        .filter(([name, id]) => ids.has(id) && !listed.has(name.toLowerCase()))
        .map(([name]) => name);
    return shortList([...settings.updateFields, ...friendly], ", ", 90);
}

interface Change {
    name: string;
    id: string;
    converted: Converted;
    before: unknown;
}

const names = (changes: ReadonlyArray<{ name: string }>): string => changes.map((change) => change.name).join(", ");

/** What a call names, each field once, as an id the person allows `update` to set. */
function namedFields(env: Env, call: CallOf<"update">) {
    const { settings } = env;
    const allowed = new Set(settings.updateFields.map((name) => fieldIdOf(name, settings.fields)));
    const taken = new Set<string>();
    const idOf = (name: string): string => {
        const id = fieldIdOf(name, settings.fields);
        if (id === undefined || !allowed.has(id)) {
            throw new InputError(
                `jira update: "${name.slice(0, 40)}" is not a field that update may set. ` +
                    `Allowed: ${allowedNames(settings)}. Use jira find_field for the id; a company adds it to jira.updateFields`,
            );
        }
        if (taken.has(id)) throw new InputError(`jira update: ${id} is given twice`);
        taken.add(id);
        return id;
    };
    return {
        set: Object.entries(call.fields).map(([name, raw]) => ({ name, id: idOf(name), raw })),
        operate: Object.entries(call.ops).map(([name, ops]) => ({ name, id: idOf(name), ops })),
    };
}

export async function planUpdate(env: Env, call: CallOf<"update">): Promise<Plan> {
    const { settings } = env;
    const { set: wanted, operate } = namedFields(env, call);

    // The current values are read now: the preview shows what changes, and a change in them voids the approval.
    let issue: Awaited<ReturnType<typeof getIssue>>;
    try {
        issue = await getIssue(env, call.key, [
            "summary",
            "status",
            ...wanted.map((e) => e.id),
            ...operate.map((e) => e.id),
        ]);
    } catch (error) {
        throw notFoundAsInvalid(error, call.key);
    }
    const current = obj(issue.fields);

    const changes: Change[] = [];
    for (const { name, id, raw } of wanted) {
        try {
            const converted =
                id === "assignee" ? await assigneeValue(env, { key: call.key }, raw) : convertField(id, raw);
            changes.push({ name, id, converted, before: current[id] });
        } catch (error) {
            throw error instanceof InputError ? new InputError(`jira update: ${error.message}`) : error;
        }
    }
    const operated: OpsChange[] = operate.map(({ name, id, ops }) => {
        try {
            return opsChange(name, id, ops, current[id]);
        } catch (error) {
            const prefixed = error instanceof InputError && !error.message.startsWith("jira update");
            throw prefixed ? new InputError(`jira update: ${error.message}`) : error;
        }
    });
    const body = {
        ...(changes.length === 0 ? {} : { fields: Object.fromEntries(changes.map((c) => [c.id, c.converted.send])) }),
        ...(operated.length === 0 ? {} : { update: Object.fromEntries(operated.map((c) => [c.id, c.send])) }),
    };

    // A text field such as the description is shown as text, the others as `before → after`.
    const asText = (change: Change): boolean => isWikiField(change.id) && typeof change.converted.send === "string";
    const rows = [
        ...changes
            .filter((change) => !asText(change))
            .map((change): [string, string] => [
                change.name,
                `${oneLine(describeValue(change.before), 150)} → ${oneLine(change.converted.shown, 150)}`,
            ]),
        ...operated.map((change): [string, string] => [
            change.name,
            `${oneLine(describeValue(change.before), 150)} → ${oneLine(change.shown, 150)}`,
        ]),
    ];
    const texts = changes.filter(asText).map((change) => ({
        label: `${change.name.charAt(0).toUpperCase()}${change.name.slice(1)}`,
        source: String(change.converted.send),
        replaces: str(change.before),
    }));
    const head = { key: call.key, summary: str(current.summary), status: nameOf(current.status) };
    const touched = [...changes, ...operated];

    return {
        key: call.key,
        shown: {
            summary: `Update ${about(head)}: ${names(touched)}`,
            flags: pointersIn(stringsIn(body), settings.privateNames),
            rows,
            notes: [],
            texts,
        },
        send: { method: "PUT", path: `/issue/${call.key}`, body },
        basis: { before: Object.fromEntries(touched.map((change) => [change.id, comparable(change.before)])) },
        async check() {
            const now = obj(
                (
                    await getIssue(
                        env,
                        call.key,
                        touched.map((change) => change.id),
                    )
                ).fields,
            );
            const applied = [
                ...changes.filter((change) => comparable(now[change.id]) === comparable(change.converted.send)),
                ...operated.filter((change) => change.applied(now[change.id])),
            ];
            if (applied.length === touched.length) {
                return { happened: true, text: `${call.key} holds the new value of ${names(applied)}` };
            }
            if (applied.length === 0) {
                return { happened: false, text: `${call.key} still holds the old value of ${names(touched)}` };
            }
            const left = touched.filter((change) => !new Set<unknown>(applied).has(change));
            return {
                happened: undefined,
                text: `${call.key} holds the new value of ${names(applied)} but not of ${names(left)}`,
            };
        },
        done: () => ({ text: `Updated ${call.key}: ${names(touched)}.`, key: call.key }),
    };
}
