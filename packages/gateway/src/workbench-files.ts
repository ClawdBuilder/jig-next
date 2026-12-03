// Reading what another program wrote into the approvals folder, without trusting it. A file is read only when it is a plain
// file of this user's that nobody else can write and that is no bigger than the reader allows; it is opened without
// following a link and without waiting on a pipe, and what was read is what was checked (the check is on the open file).
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import type { Stats } from "node:fs";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `notReady`: another link to the file exists. `jig ui` writes an answer under a temporary name, links it to its final name
 *  and then removes the temporary one, so for a moment the file has two names; it is read once it has one. */
export type Read = { text: string } | { missing: true } | { notReady: true } | { refused: string };

/** Why a file or folder is not this user's alone, or undefined when it is. */
function notPrivate(stat: Stats): string | undefined {
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return "belongs to another user";
    if ((stat.mode & 0o022) !== 0) return "can be written by other users";
    return undefined;
}

/** The text of a plain file, or why it was not read. A file that is not there is `missing`, not refused. */
export function readPlainFile(file: string, maxBytes: number): Read {
    let fd: number | undefined;
    try {
        if (lstatSync(file).isSymbolicLink()) return { refused: "is a link" };
        fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        const stat = fstatSync(fd);
        if (!stat.isFile()) return { refused: "is not a plain file" };
        const why = notPrivate(stat);
        if (why !== undefined) return { refused: why };
        if (stat.size > maxBytes) return { refused: "is too big" };
        if (stat.nlink > 1) return { notReady: true };
        const bytes = Buffer.alloc(stat.size);
        let got = 0;
        while (got < bytes.length) {
            const read = readSync(fd, bytes, got, bytes.length - got, got);
            if (read === 0) break;
            got += read;
        }
        return { text: bytes.subarray(0, got).toString("utf8") };
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? { missing: true } : { refused: "cannot be read" };
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}

/** Whether `folder` is a folder of this user's (not a link to one) that nobody else can write. */
export function isPrivateFolder(folder: string): boolean {
    try {
        const stat = lstatSync(folder);
        return stat.isDirectory() && notPrivate(stat) === undefined;
    } catch {
        return false;
    }
}

/** Whether a process with this id runs. One that this user may not signal still runs. */
export function isAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EPERM";
    }
}
