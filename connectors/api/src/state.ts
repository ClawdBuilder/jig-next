// Where the connector keeps what it fetches: below Jig's state folder, in `api/`. The runtime says where its state folder is
// (`JigApi.stateDir`); nothing here reads the environment or the home folder, so a copy is always where that runtime keeps
// its state, and Jig guards it from the agent's file tools.
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** The folder of the connector's own files below `stateDir`, with `parts` below it. Nothing is created. */
export function apiStateDir(stateDir: string, ...parts: string[]): string {
    return join(stateDir, "api", ...parts);
}

/** Creates `api/` and the folders of `parts` below it, each with mode 0700 (tightened when it existed): what is kept
 *  describes the person's collections, so it is private to them. The state folder above belongs to Jig, so its mode is
 *  left alone. Returns the innermost folder. */
export function makePrivateDir(stateDir: string, ...parts: string[]): string {
    let dir = join(stateDir, "api");
    for (const part of [undefined, ...parts]) {
        if (part !== undefined) dir = join(dir, part);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        chmodSync(dir, 0o700);
    }
    return dir;
}
