// Files a program reads as code or configuration: a kubeconfig (which can run a command of its choosing to sign in), a Helm
// chart (whose templates run at install) and a values file. One the agent could have written would let the agent decide
// what runs with the person's cluster credentials, so such a file is refused, whatever the catalog says.
import { realpathSync } from "node:fs";
import path from "node:path";
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { writableFolders } from "@clawdbuilder/jig-runtime";
import { InputError } from "./values.ts";

/** The path with its links followed as far as they exist: a file that is not there yet is judged by its folder. */
function realOf(file: string): string {
    try {
        return realpathSync(file);
    } catch {
        const parent = path.dirname(file);
        return parent === file ? file : path.join(realOf(parent), path.basename(file));
    }
}

const inside = (folder: string, file: string): boolean => {
    const relative = path.relative(folder, file);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/**
 * Why `file` may not be handed to a program, or undefined when it may: it is relative (it would be read from whatever
 * folder the program runs in), or it lies in a folder the agent can write: the working folder of this process or of the
 * call, or any place the sandbox lets the agent's shell write.
 */
export function untrustedFile(jig: JigApi, file: string, cwd: string | undefined): string | undefined {
    if (!path.isAbsolute(file)) return "is not an absolute path";
    const real = realOf(file);
    const writable = writableFolders(cwd, { ...(cwd === undefined ? {} : { cwd }) }).find((folder) =>
        inside(folder, real),
    );
    if (writable !== undefined) return `is inside ${writable}, a folder the agent can write`;
    if (jig.sandbox.canWrite?.(real) === true) return "is in a place the sandbox lets the agent write";
    return undefined;
}

/** Refuses a file a program must not read, as invalid input that names `what` and what to do. */
export function checkFile(jig: JigApi, file: string, cwd: string | undefined, what: string): void {
    const why = untrustedFile(jig, file, cwd);
    if (why !== undefined) {
        throw new InputError(
            `${what} ${JSON.stringify(file.slice(0, 200))} ${why}: a program reads it as code or configuration, so it ` +
                "must be an absolute path outside every folder the agent can write. Move it and fix the ops catalog",
        );
    }
}
