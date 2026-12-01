// The reading pane's files. A ticket's folder is written by the agent, so everything in it is hostile input: a name may
// try to climb out, a file may be a link to a secret, a hard link to one, a FIFO that never ends, or far too large. A
// file is shown only when every check below passes, and the checks are made on the file that was opened, not on its name:
//   - the ticket key and the file name are plain (no "/" in a key, no "..", no hidden part, no NUL), `.md` or `.txt`;
//   - no folder on the way is a link (each is `lstat`ed), and the file is opened with `O_NOFOLLOW`, so a link is refused;
//   - the opened file is a regular file with one link (`nlink === 1`: a hard link to a file elsewhere has two), at most
//     512 KiB, and valid UTF-8;
//   - its real path is inside the real ticket folder, and is the very file that was opened (same device and inode).
import {
    closeSync,
    constants,
    fstatSync,
    lstatSync,
    openSync,
    readdirSync,
    readSync,
    realpathSync,
    statSync,
} from "node:fs";
import path from "node:path";
import type { UiTicketFile, UiTicketFileEntry } from "./types.ts";

export const MAX_TICKET_FILE_BYTES = 512 * 1024;
export const MAX_LISTED_FILES = 100;
/** Folders below the ticket's folder that are listed. */
const MAX_DEPTH = 3;

/** Why a file is not shown. `status` is what the server answers. */
export class UiFileError extends Error {
    public readonly status: 400 | 403 | 404 | 413;
    public constructor(status: 400 | 403 | 404 | 413, message: string) {
        super(message);
        this.name = "UiFileError";
        this.status = status;
    }
}

/** A Jira-style key (`ORDERS-12`), or one plain folder name. */
const TICKET_KEY = /^(?:[A-Z][A-Z0-9]+-\d+|[A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;
/** One part of a file's path: no leading dot, so no `..` and no hidden file. */
const NAME_PART = /^[A-Za-z0-9_][A-Za-z0-9._ -]{0,127}$/;
const TEXT_FILE = /\.(?:md|txt)$/i;

export function isTicketKey(key: unknown): key is string {
    return typeof key === "string" && TICKET_KEY.test(key) && !key.includes("..");
}

/** A path relative to the ticket's folder: parts joined by "/", each plain, the last `.md` or `.txt`. */
export function isTicketFileName(name: unknown): name is string {
    if (typeof name !== "string" || name.length > 512 || name.includes("\0") || name.includes("\\")) return false;
    const parts = name.split("/");
    return (
        parts.length <= MAX_DEPTH + 1 &&
        parts.every((part) => NAME_PART.test(part) && !part.includes("..")) &&
        TEXT_FILE.test(name)
    );
}

function isInside(child: string, parent: string): boolean {
    const relative = path.relative(parent, child);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code;

/** The real ticket folder, after checking that it is a folder and no link. */
function ticketFolder(ticketsDir: string, key: string): { folder: string; real: string } {
    if (!isTicketKey(key)) throw new UiFileError(400, "That is not a ticket key.");
    let root: string;
    try {
        root = realpathSync(ticketsDir);
    } catch {
        throw new UiFileError(404, "The tickets folder is not there.");
    }
    const folder = path.join(root, key);
    try {
        if (!lstatSync(folder).isDirectory()) throw new UiFileError(403, "The ticket's folder is not a plain folder.");
    } catch (error) {
        if (error instanceof UiFileError) throw error;
        throw new UiFileError(404, "The ticket has no folder.");
    }
    const real = realpathSync(folder);
    if (!isInside(real, root)) throw new UiFileError(403, "The ticket's folder is outside the tickets folder.");
    return { folder, real };
}

/** O_NOFOLLOW refuses a link at the last part; O_NONBLOCK keeps a FIFO from waiting for a writer for ever. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * One `.md` or `.txt` file of a ticket's folder, read only when it passes every check in this file's header. Throws a
 * `UiFileError`; never follows a link and never reads more than the limit.
 */
export function readConfinedTextFile(
    ticketsDir: string,
    key: string,
    name: string,
    maxBytes: number = MAX_TICKET_FILE_BYTES,
): UiTicketFile {
    if (!isTicketFileName(name)) throw new UiFileError(400, "Only a .md or .txt file of the ticket's folder is shown.");
    const { folder, real: realFolder } = ticketFolder(ticketsDir, key);
    const parts = name.split("/");
    let at = folder;
    for (const part of parts.slice(0, -1)) {
        at = path.join(at, part);
        try {
            if (!lstatSync(at).isDirectory())
                throw new UiFileError(403, "A folder on the way is a link or not a folder.");
        } catch (error) {
            if (error instanceof UiFileError) throw error;
            throw new UiFileError(404, "No such file.");
        }
    }
    const file = path.join(folder, ...parts);
    let fd: number;
    try {
        fd = openSync(file, OPEN_FLAGS);
    } catch (error) {
        const code = codeOf(error);
        if (code === "ENOENT" || code === "ENOTDIR") throw new UiFileError(404, "No such file.");
        // ELOOP is what O_NOFOLLOW answers for a link.
        throw new UiFileError(403, "The file cannot be opened: it may be a link.");
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) throw new UiFileError(403, "Not a regular file.");
        if (stat.nlink !== 1) throw new UiFileError(403, "The file has more than one link, so it may be another file.");
        if (stat.size > maxBytes)
            throw new UiFileError(413, `The file is larger than ${Math.round(maxBytes / 1024)} KiB.`);
        const real = realpathSync(file);
        const again = statSync(real);
        if (!isInside(real, realFolder) || again.ino !== stat.ino || again.dev !== stat.dev) {
            throw new UiFileError(403, "The file is outside the ticket's folder.");
        }
        // One byte more than the limit, so a file that grew after the check is still refused.
        const buffer = Buffer.alloc(maxBytes + 1);
        let length = 0;
        for (;;) {
            const read = readSync(fd, buffer, length, buffer.length - length, null);
            if (read === 0) break;
            length += read;
            if (length > maxBytes) throw new UiFileError(413, "The file grew past the limit.");
        }
        let content: string;
        try {
            content = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
        } catch {
            throw new UiFileError(403, "The file is not UTF-8 text.");
        }
        return { name, content, size: length, updatedAt: stat.mtime.toISOString() };
    } finally {
        closeSync(fd);
    }
}

/**
 * The `.md` and `.txt` files of a ticket's folder that `readConfinedTextFile` could show, sorted, at most `max`. Links,
 * hidden files and files with more than one link are left out. An absent folder lists nothing.
 */
export function listTicketFiles(
    ticketsDir: string,
    key: string,
    max: number = MAX_LISTED_FILES,
): { files: UiTicketFileEntry[]; more: boolean } {
    let folder: string;
    try {
        folder = ticketFolder(ticketsDir, key).folder;
    } catch {
        return { files: [], more: false };
    }
    const files: UiTicketFileEntry[] = [];
    let more = false;
    const walk = (dir: string, prefix: string, depth: number): void => {
        let names: string[];
        try {
            names = readdirSync(dir).sort();
        } catch {
            return;
        }
        for (const entry of names) {
            if (!NAME_PART.test(entry)) continue;
            const relative = prefix === "" ? entry : `${prefix}/${entry}`;
            let stat: ReturnType<typeof lstatSync>;
            try {
                stat = lstatSync(path.join(dir, entry));
            } catch {
                continue;
            }
            if (stat.isDirectory() && depth < MAX_DEPTH) walk(path.join(dir, entry), relative, depth + 1);
            else if (stat.isFile() && stat.nlink === 1 && isTicketFileName(relative)) {
                if (files.length >= max) {
                    more = true;
                    return;
                }
                files.push({ name: relative, size: stat.size, updatedAt: stat.mtime.toISOString() });
            }
        }
    };
    walk(folder, "", 0);
    return { files, more };
}
