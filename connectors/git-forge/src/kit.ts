// Small pure helpers for the connector's two action-based tools: the action table and its checks, the one sentence for a
// preview that went stale, and the one error for a field a settings section does not have.
import { InputError } from "@clawdbuilder/jig-runtime";

export interface ActionSpec {
    /** A few words for the tool's action list. */
    summary: string;
    /** Parameters the action needs. */
    required?: readonly string[];
    /** Parameters the action also accepts. */
    optional?: readonly string[];
}

export type ActionTable = Readonly<Record<string, ActionSpec>>;

/** `Usage: pr comment {number, body, repo?}`: required names bare, optional ones marked with `?`. */
function usageLine(tool: string, action: string, spec: ActionSpec): string {
    const names = [...(spec.required ?? []), ...(spec.optional ?? []).map((name) => `${name}?`)];
    return `Usage: ${tool} ${action} {${names.join(", ")}}`;
}

/** The refusal for an action a tool does not have, with the actions it has. */
export function unknownAction(tool: string, action: unknown, actions: readonly string[]): string {
    let listed = [...actions];
    while (listed.length > 1 && listed.join(", ").length > 100) listed = listed.slice(0, -1);
    const suffix = listed.length < actions.length ? ", ..." : "";
    const given = JSON.stringify(String(action).slice(0, 40));
    return `${tool}: unknown action ${given}. Usage: ${tool} <action> (${listed.join(", ")}${suffix})`;
}

/**
 * Refuses a call whose parameters do not fit its action, and returns the action. A parameter whose value is `undefined`
 * counts as absent. Every message ends with the usage line, so the model can correct the call at once.
 */
export function checkParams(tool: string, table: ActionTable, params: object): string {
    const input = params as Record<string, unknown>;
    const action = input.action;
    if (typeof action !== "string" || !Object.hasOwn(table, action)) {
        throw new InputError(unknownAction(tool, action, Object.keys(table)));
    }
    const spec = table[action] as ActionSpec;
    const usage = usageLine(tool, action, spec);
    const accepted = new Set(["action", ...(spec.required ?? []), ...(spec.optional ?? [])]);
    for (const [name, value] of Object.entries(input)) {
        if (value !== undefined && !accepted.has(name)) {
            throw new InputError(`${tool} ${action} does not use ${name}. ${usage}`);
        }
    }
    const missing = (spec.required ?? []).filter((name) => input[name] === undefined);
    if (missing.length > 0) throw new InputError(`${tool} ${action} needs ${missing.join(", ")}. ${usage}`);
    return action;
}

/** One line per action with its summary, in table order, for the `action` parameter's description. */
export function describeActions(table: ActionTable): string {
    return Object.entries(table)
        .map(([action, spec]) => `- ${action}: ${spec.summary}`)
        .join("\n");
}

/** The one sentence for a preview whose world changed before the write was sent. */
export function previewChanged(label: string): string {
    return `${label}: changed since the preview. Nothing was changed; run it again to see the new preview.`;
}

function editDistance(a: string, b: string): number {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let previous = row[0] as number;
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const current = row[j] as number;
            const changed = previous + (a[i - 1] === b[j - 1] ? 0 : 1);
            row[j] = Math.min(current + 1, (row[j - 1] as number) + 1, changed);
            previous = current;
        }
    }
    return row[b.length] as number;
}

/** `<path>.<key>: unknown field`, with the closest spelling when one is within two edits, and the valid keys. */
export function unknownField(path: string, key: string, valid: readonly string[]): string {
    let near: string | undefined;
    let best = 3;
    for (const name of valid) {
        const distance = editDistance(key.toLowerCase(), name.toLowerCase());
        if (distance < best) {
            near = name;
            best = distance;
        }
    }
    const hint = near === undefined ? "" : ` Did you mean "${near}"?`;
    const at = path === "" ? key : `${path}.${key}`;
    return `${at}: unknown field.${hint} Valid keys: ${valid.join(", ")}`;
}
