// Two lines about `jig.json` that the `logs` section needs: a field it does not have, and a section that is not there
// or fails its check. Neither names an agent or a command of one.
import { oneLine } from "@clawdbuilder/jig-runtime";
import { CONTROL_RUNS } from "./values.ts";

/** A refusal made before a call runs is shown cut at this many characters, so a longer line loses its end. */
const REFUSAL_CUT = 200;
const BEFORE_REFUSAL = "logs cannot run with this input: ";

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
 * The line for a call while the `logs` section is missing, or there and failing its check. `problem` is the first
 * message of that check, cut to fit; what to do is never cut. The model reads it and repeats it to the person.
 */
export function notSetUpMessage(problem: string | undefined): string {
    const wrong = oneLine((problem ?? "").replace(CONTROL_RUNS, " "), Number.MAX_SAFE_INTEGER);
    if (wrong === "") {
        return 'logs is not set up: ask the person to add a "logs" section with "backend" and "environments" to jig.json';
    }
    const head = "logs's settings have a problem: ";
    const tail = "; ask the person to fix the logs section of jig.json";
    const room = REFUSAL_CUT - BEFORE_REFUSAL.length - head.length - tail.length;
    return `${head}${oneLine(wrong, Math.max(room, 1))}${tail}`;
}
