// The lines the `api` tool says about itself: an action it does not have, a settings field it does not know, a preview whose
// world moved, and a section that is missing or fails its check. None of them names an agent or a command of one.
import { oneLine } from "@clawdbuilder/jig-runtime";

/** A refusal made before a call runs is shown cut at this many characters, so a longer line loses its end. */
const REFUSAL_CUT = 200;
const BEFORE_REFUSAL = "api cannot run with this input: ";
const CONTROL_RUNS = /[\x00-\x1f\x7f]+/g;

/** The one refusal for an action the tool does not have, ending in a Usage line that lists the valid actions. */
export function unknownAction(action: unknown, actions: readonly string[]): string {
    const listed = [...actions];
    while (listed.length > 1 && listed.join(", ").length > 100) listed.pop();
    const suffix = listed.length < actions.length ? ", ..." : "";
    return `api: unknown action ${JSON.stringify(String(action).slice(0, 40))}. Usage: api <action> (${listed.join(", ")}${suffix})`;
}

/** The sentence for a preview whose world changed before the request was sent. */
export function previewChanged(label: string): string {
    return `${label}: changed since the preview. Nothing was sent; run it again to see the new preview.`;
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
    return `${path}.${key}: unknown field.${hint} Valid keys: ${valid.join(", ")}`;
}

/**
 * The line for a call while the `api` section is missing, or there and failing its check. `problem` is the first message
 * of that check, cut to fit; what to do is never cut. The model reads it and repeats it to the person.
 */
export function notSetUpMessage(problem: string | undefined): string {
    const wrong = oneLine((problem ?? "").replace(CONTROL_RUNS, " "), Number.MAX_SAFE_INTEGER);
    if (wrong === "") {
        return 'api is not set up: ask the person to add an "api" section with "collections" to jig.json (see the api README)';
    }
    const head = "api's settings have a problem: ";
    const tail = "; ask the person to fix the api section of jig.json";
    const room = REFUSAL_CUT - BEFORE_REFUSAL.length - head.length - tail.length;
    return `${head}${oneLine(wrong, Math.max(room, 1))}${tail}`;
}
