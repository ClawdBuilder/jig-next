// Cap: a result whose text is very long is cut for the model, and the whole text goes to a spill file in the state folder
// that the model can read on demand. The cut keeps the model's context small; the spill file keeps nothing lost.
//
// A caller caps last, after redaction and masking, so the spill file holds only what the model could have seen.
import { createPrivateFile, privateDirIn, removeIfEmpty, removeOldFiles } from "@clawdbuilder/jig-policy";
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** A result with more text than this is cut. */
export const CAP_CHARS = 50_000;
/** How much of the text the model still gets. */
export const HEAD_CHARS = 8_000;

/** One block of a result, in terms no agent owns. */
export type ContentBlock = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface CapOptions {
    /** The state folder: spill files go under its `spill/` folder. */
    stateDir: string;
    sessionId: string;
    toolCallId: string;
    /** The most text characters that pass uncut. Default 50 000. The head that is shown is never longer than this. */
    maxChars?: number;
}

export interface Capped {
    content: ContentBlock[];
    /** The spill file, or undefined when it could not be written. */
    spill?: string;
}

/** The text blocks of a result, in one string. */
export function textOf(content: readonly ContentBlock[]): string {
    return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

/** A single safe file name for an id that came from outside: no folder separators, no dots-only names. */
function safeName(id: string): string {
    const clean = id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
    return /^\.*$/.test(clean) ? "_" : clean;
}

/** Cuts at a character boundary: not between the two halves of a surrogate pair. */
function head(text: string, length: number): string {
    const cut = text.slice(0, length);
    const last = cut.charCodeAt(cut.length - 1);
    return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Returns the capped content, or undefined when the result is short enough. The full text goes to
 *  `<state>/spill/<session>/<tool call id>.txt`; an id such as `call_1/2` becomes `call_1_2`. */
export function capResult(blocks: readonly ContentBlock[], options: CapOptions): Capped | undefined {
    const maxChars = options.maxChars ?? CAP_CHARS;
    const full = textOf(blocks);
    if (full.length <= maxChars) return undefined;

    const shown = head(full, Math.min(HEAD_CHARS, maxChars));
    const images = blocks.filter((block) => block.type !== "text");
    const spill = writeSpill(options, full);
    const cut = `Output cut: ${full.length} characters in total, the first ${shown.length} shown.`;
    const note =
        spill === undefined ? `[${cut} The full text could not be saved.]` : `[${cut} The full text is in ${spill}.]`;
    return {
        content: [{ type: "text", text: `${shown}\n\n${note}` }, ...images],
        ...(spill === undefined ? {} : { spill }),
    };
}

/** Writes the full text to a new private file. A second call with the same id gets a numbered name, so nothing is
 *  overwritten. Returns undefined when the file cannot be written. */
function writeSpill(options: CapOptions, text: string): string | undefined {
    try {
        // An unset folder must not turn into a spill file in whatever folder the process happens to run in.
        if (options.stateDir === "") return undefined;
        const dir = privateDirIn(options.stateDir, "spill", safeName(options.sessionId));
        const base = safeName(options.toolCallId);
        for (let attempt = 1; attempt < 100; attempt++) {
            const file = join(dir, attempt === 1 ? `${base}.txt` : `${base}-${attempt}.txt`);
            try {
                createPrivateFile(file, text);
                return file;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            }
        }
    } catch {
        // The result is still cut for the model; only the full copy is missing.
    }
    return undefined;
}

/** Deletes spill files older than `retentionDays`, and the session folders they leave empty. Returns how many files. */
export function cleanupSpills(stateDir: string, retentionDays: number, now: number = Date.now()): number {
    const root = join(stateDir, "spill");
    let sessions: string[];
    try {
        sessions = readdirSync(root);
    } catch {
        return 0;
    }
    let deleted = 0;
    for (const session of sessions) {
        const dir = join(root, session);
        deleted += removeOldFiles(dir, retentionDays, now);
        removeIfEmpty(dir);
    }
    return deleted;
}
