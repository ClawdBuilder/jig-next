// Temporary folders for the scripts' tests, removed when the test process ends.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";

const made: string[] = [];
after(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

export function temporary(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "jig-scripts-test-"));
    made.push(dir);
    return dir;
}

/** Writes a file under `root`, making its folders. */
export function put(root: string, relative: string, content: string): string {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
}

export const REPOSITORY = path.resolve(import.meta.dirname, "../..");
