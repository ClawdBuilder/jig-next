// Reading and replacing the files setup works on. They are the person's own, so a file is replaced whole, keeps its
// permissions, and a link (as a dotfiles folder makes) stays a link.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

/** The text of a file, or undefined when there is none. Any other failure throws. */
export function readTextIfAny(file: string): string | undefined {
    try {
        return readFileSync(file, "utf8");
    } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
    }
}

function existing(file: string): { target: string; mode: number } {
    try {
        const target = realpathSync(file);
        return { target, mode: statSync(target).mode & 0o777 };
    } catch (error) {
        if (!isMissing(error)) throw error;
        return { target: file, mode: 0o600 };
    }
}

/** Writes a new file private, and replaces an existing one with the permissions it has. */
export function writeWhole(file: string, text: string): void {
    const { target, mode } = existing(file);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const temporary = `${target}.${randomBytes(4).toString("hex")}.tmp`;
    try {
        writeFileSync(temporary, text, { flag: "wx", mode });
        chmodSync(temporary, mode);
        renameSync(temporary, target);
    } finally {
        rmSync(temporary, { force: true });
    }
}
