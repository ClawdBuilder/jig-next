// The lines the `mongo` tool says about itself: an action it does not have, a preview whose world moved, and a section
// that is missing or fails its check. None names an agent or a command of one.
import { oneLine } from "@clawdbuilder/jig-runtime";

/** A refusal made before a call runs is shown cut at this many characters, so a longer line loses its end. */
const REFUSAL_CUT = 200;

/** The refusal for an action the tool does not have, ending in a usage line that lists the valid actions. */
export function unknownAction(action: unknown, actions: readonly string[]): string {
    let listed = [...actions];
    while (listed.length > 1 && listed.join(", ").length > 100) listed = listed.slice(0, -1);
    const suffix = listed.length < actions.length ? ", ..." : "";
    return `mongo: unknown action ${JSON.stringify(String(action).slice(0, 40))}. Usage: mongo <action> (${listed.join(", ")}${suffix})`;
}

/** The sentence for a write whose world changed between the preview and the call. `detail` says what moved. */
export function previewChanged(label: string, detail?: string): string {
    return `${label}: changed since the preview${detail === undefined ? "" : ` (${detail})`}. Nothing was changed; run it again to see the new preview.`;
}

/**
 * The line for a call while the `mongo` section is missing, or there and failing its check. `problem` is the first message
 * of that check, cut to fit; what to do is never cut. The model reads it and repeats it to the person.
 */
export function notSetUpMessage(problem: string | undefined): string {
    const wrong = oneLine((problem ?? "").replace(/[\u0000-\u001f\u007f]+/g, " "), Number.MAX_SAFE_INTEGER);
    if (wrong === "") {
        return 'mongo is not set up: ask the person to add a "mongo" section with "connections" to jig.json (see the mongo README)';
    }
    const head = "mongo's settings have a problem: ";
    const tail = "; ask the person to fix the mongo section of jig.json";
    return `${head}${oneLine(wrong, Math.max(REFUSAL_CUT - head.length - tail.length, 1))}${tail}`;
}
