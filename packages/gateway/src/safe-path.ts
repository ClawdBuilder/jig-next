// `PATH` for the programs the gateway starts: the browser opener, which is given the address that answers a question, and
// upstream servers, which are given secrets. The agent can write its working folder, and tools such as `npx` put a
// folder of it first on `PATH`, so a program planted there must never be found. Relative entries are left out too.
import { realpathSync } from "node:fs";
import path from "node:path";

function realOf(folder: string): string {
    try {
        return realpathSync(folder);
    } catch {
        return path.resolve(folder);
    }
}

function currentFolder(): string[] {
    try {
        return [process.cwd()];
    } catch {
        return [];
    }
}

/** The entries of `value` that are absolute and outside every folder the agent works in: `agentFolders` and this
 *  process's own. The root folder is nobody's working folder. */
export function safeSearchPath(value: string | undefined, agentFolders: readonly string[] = []): string {
    const writable = [...agentFolders, ...currentFolder()]
        .map(realOf)
        .filter((folder) => folder !== path.parse(folder).root);
    return (value ?? "")
        .split(path.delimiter)
        .filter((entry) => {
            if (!path.isAbsolute(entry)) return false;
            const real = realOf(entry);
            return !writable.some((folder) => real === folder || real.startsWith(folder + path.sep));
        })
        .join(path.delimiter);
}
