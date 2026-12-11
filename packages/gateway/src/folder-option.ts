// A folder named on a command line. Shared by the gateway's two modes.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** The folder an option names. Blank, or a `${...}` placeholder that a client's launcher left as it was, means not set:
 *  resolving either would read `jig.json` from the working folder, which an agent can write. `~` is the home folder. */
export function folderOption(value: string | undefined): string | undefined {
    const text = value?.trim() ?? "";
    if (text === "" || /^\$\{[^}]*\}$/.test(text)) return undefined;
    return resolve(text === "~" || text.startsWith("~/") ? join(homedir(), text.slice(2)) : text);
}
