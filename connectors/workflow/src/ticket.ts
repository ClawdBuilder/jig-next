// A ticket's own folder, `<ticketsDir>/<KEY>/`, where the agent writes `notes.md` and `plan.md`. It is not Jig's state:
// the connector reads these files and keeps what it decided from them in the state folder, which the agent cannot write.
import { InputError } from "@clawdbuilder/jig-runtime";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { planTemplate } from "./plan.ts";
import { quoted, sha256 } from "./values.ts";

/** A ticket key: a project and a number, such as `PROJ-123`. It names folders, so nothing else is accepted. */
export const TICKET_KEY = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const MAX_KEY = 64;
/** Notes and a plan are text a person reads; a file past this is read as too large. */
const MAX_TEXT_BYTES = 1024 * 1024;

export interface TicketFiles {
    dir: string;
    notes: string;
    plan: string;
}

/** The ticket key of a call; an `InputError` when it is not one. */
export function ticketKey(value: unknown): string {
    if (typeof value !== "string" || value.length > MAX_KEY || !TICKET_KEY.test(value)) {
        throw new InputError(`ticket ${quoted(value)} is not a ticket key such as PROJ-123`);
    }
    return value;
}

export function ticketFiles(ticketsDir: string, ticket: string): TicketFiles {
    const dir = path.join(ticketsDir, ticket);
    return { dir, notes: path.join(dir, "notes.md"), plan: path.join(dir, "plan.md") };
}

/** A file's text, or undefined when it does not exist (or cannot be read). */
export function readText(file: string): string | undefined {
    try {
        const text = readFileSync(file, "utf8");
        return text.length > MAX_TEXT_BYTES ? text.slice(0, MAX_TEXT_BYTES) : text;
    } catch {
        return undefined;
    }
}

/** The hash of `notes.md` now, or null when there is none. */
export function notesHash(files: TicketFiles): string | null {
    const text = readText(files.notes);
    return text === undefined ? null : sha256(text);
}

/** Makes the ticket folder and the notes and plan it starts with. A file that is there is never written. */
export function ensureTicketFolder(files: TicketFiles, ticket: string): string[] {
    mkdirSync(files.dir, { recursive: true });
    const made: string[] = [];
    const starts: Array<[string, string]> = [
        [files.notes, `# ${ticket} notes\n\n`],
        [files.plan, planTemplate(ticket)],
    ];
    for (const [file, text] of starts) {
        try {
            writeFileSync(file, text, { flag: "wx" });
            made.push(path.basename(file));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
    }
    return made;
}
