// Writing the masking key so that it survives a crash: the bytes reach the disk before the name points at them. A file that
// was only linked into place can otherwise come back empty after a power cut or a killed virtual machine.
import { closeSync, fchmodSync, fsyncSync, openSync, writeSync } from "node:fs";

/** Error codes a folder sync may give on a file system or platform that cannot sync a folder. They are ignored. */
const NO_FOLDER_SYNC: ReadonlySet<string> = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EISDIR", "EPERM", "EACCES"]);

/** Creates a new file with `data` and syncs it to disk before closing it. Fails with `EEXIST` when the file exists. */
export function createFileDurably(file: string, data: Uint8Array, mode = 0o600): void {
    const fd = openSync(file, "wx", mode);
    try {
        fchmodSync(fd, mode);
        let written = 0;
        while (written < data.length) written += writeSync(fd, data, written, data.length - written);
        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
}

/** Syncs a folder, so a name just created or renamed in it survives a crash. Best effort where it cannot be done. */
export function syncFolder(dir: string): void {
    let fd: number | undefined;
    try {
        fd = openSync(dir, "r");
        fsyncSync(fd);
    } catch (error) {
        if (!NO_FOLDER_SYNC.has(String((error as NodeJS.ErrnoException).code))) throw error;
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}
