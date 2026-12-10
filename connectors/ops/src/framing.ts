// Text from outside as the model reads it: a CI log, a check's name, a pod's events, a health body, what helm or kubectl
// printed, a CI server's reason, a pin file's line. All of it is cut to a budget first and then framed between two markers
// that carry a tag the outside cannot know (see untrusted.ts in the runtime), so nothing it says can pass for the tool's
// own words or end the frame early. Each result makes one tag and uses it for every frame it holds.
import { framed, newTag, plainLine, untrustedLines } from "@clawdbuilder/jig-runtime";

export { newTag };

/** How much outside text one frame may hold: lines, characters per line, and UTF-8 bytes in all. */
export interface Budget {
    lines: number;
    lineChars: number;
    bytes: number;
}

/** A CI log, a failure excerpt, or a pod's log. */
export const LOG_BUDGET: Budget = { lines: 400, lineChars: 500, bytes: 32 * 1024 };
/** What helm or kubectl printed. */
export const OUTPUT_BUDGET: Budget = { lines: 400, lineChars: 500, bytes: 32 * 1024 };
/** The events of a workload or its pods. */
export const EVENTS_BUDGET: Budget = { lines: 50, lineChars: 300, bytes: 16 * 1024 };
/** A health body, read over HTTP or inside a pod. */
export const BODY_BUDGET: Budget = { lines: 100, lineChars: 500, bytes: 4096 };
/** The reason a CI server or a cluster gave for refusing. */
export const REASON_BUDGET: Budget = { lines: 10, lineChars: 300, bytes: 2048 };
/** A check, job, stage or workflow name, or an annotation, shown on one line. */
export const NAME_CHARS = 120;

const ELLIPSIS = "…";

function cutLine(line: string, max: number): string {
    return line.length <= max ? line : `${line.slice(0, Math.max(0, max - 1))}${ELLIPSIS}`;
}

/** A name from outside on one line: line breaks and control characters made harmless, at most `max` characters. */
export function outsideName(text: string, max = NAME_CHARS): string {
    return cutLine(plainLine(text), max);
}

/**
 * Outside text as lines within a budget. `keep` says which end matters: the head of a body, or the tail of a log, where a
 * failure is. `cut` is true when anything was left out or shortened.
 */
export function budgeted(
    text: string,
    budget: Budget,
    keep: "head" | "tail" = "head",
): { lines: string[]; cut: boolean } {
    const all = untrustedLines(text);
    if (all.length > 0 && all[all.length - 1] === "") all.pop();
    let cut = all.length > budget.lines;
    const picked = keep === "tail" ? all.slice(-budget.lines) : all.slice(0, budget.lines);
    const lines = picked.map((line) => {
        const short = cutLine(line, budget.lineChars);
        if (short !== line) cut = true;
        return short;
    });
    // The byte budget, from the end that matters.
    const order = keep === "tail" ? [...lines].reverse() : lines;
    const kept: string[] = [];
    let used = 0;
    for (const line of order) {
        const size = Buffer.byteLength(line, "utf8") + 1;
        if (used + size > budget.bytes) {
            cut = true;
            break;
        }
        kept.push(line);
        used += size;
    }
    return { lines: keep === "tail" ? kept.reverse() : kept, cut };
}

/**
 * Outside text, cut to its budget and framed: the line that says whose it is, the markers, and a note under the frame
 * when something was left out. `what` names the text in the markers ("ci log"), `whose` says where it came from
 * ("the output of the CI job, read from the CI server").
 */
export function frame(
    text: string,
    what: string,
    whose: string,
    budget: Budget,
    options: { keep?: "head" | "tail"; tag?: string } = {},
): string {
    const keep = options.keep ?? "head";
    const { lines, cut } = budgeted(text, budget, keep);
    const out = framed(lines, what, whose, options.tag ?? newTag());
    if (cut)
        out.push(`[cut to ${keep === "tail" ? "the last" : "the first"} ${lines.length} lines that fit the limit]`);
    return out.join("\n");
}
