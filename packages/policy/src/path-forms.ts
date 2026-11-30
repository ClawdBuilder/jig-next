// How a path is read before it is matched: `~` expanded, a relative path started from the call's folder, `..` folded away
// and every symlink on the way followed, so a link in a project that points into a credential folder is caught.
import { lstatSync, readlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function flavour(platform: NodeJS.Platform | undefined): typeof path.posix {
    return (platform ?? process.platform) === "win32" ? path.win32 : path.posix;
}

const UNICODE_SPACES = /[\u{a0}\u{2000}-\u{200a}\u{202f}\u{205f}\u{3000}]/gu;

/** Git Bash, MSYS, Cygwin and WSL drive paths in a form native Windows accepts. */
function windowsShellPath(text: string): string {
    if (!text.startsWith("/") || text.startsWith("//") || text.includes("\\")) return text;
    const match = text.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (match === null) return text;
    return `${match[1]?.toUpperCase()}:\\${match[2]?.replaceAll("/", "\\") ?? ""}`;
}

/** One reading of a path. `folded` has its `..` folded away, as a tool does before it opens a file; `unfolded` keeps
 *  them, for the system's own reading of a `..` that follows a link. */
export interface PathReading {
    folded: string;
    unfolded: string;
}

function lexical(text: string, cwd: string, home: string, platform: NodeJS.Platform | undefined): PathReading {
    const pathApi = flavour(platform);
    let read = pathApi === path.win32 ? windowsShellPath(text) : text;
    if (read === "~") read = home;
    else if (read.startsWith("~/") || (pathApi === path.win32 && read.startsWith("~\\"))) {
        read = pathApi.join(home, read.slice(2));
    }
    if (read.startsWith("file://")) read = fileURLToPath(read);
    const absolute = pathApi.isAbsolute(read);
    return {
        folded: absolute ? pathApi.resolve(read) : pathApi.resolve(cwd, read),
        unfolded: absolute ? read : `${cwd}${pathApi.sep}${read}`,
    };
}

/**
 * Every way a tool may read one path: as agents that tidy a path read it (unusual spaces made plain, a leading `@`
 * dropped), and as written. Which one a given agent opens is not known here, so every reading is checked; the tidied
 * one is first. Throws for a `file:` address that is not a path.
 */
export function readingsOf(
    raw: string,
    cwd: string,
    home: string,
    platform: NodeJS.Platform | undefined,
): PathReading[] {
    const spaced = raw.replace(UNICODE_SPACES, " ");
    const tidied = spaced.startsWith("@") ? spaced.slice(1) : spaced;
    return [...new Set([tidied, raw])].map((text) => lexical(text, cwd, home, platform));
}

/** Most links followed before a path is given up on. Linux stops at 40. */
const MAX_LINKS = 40;

/**
 * The path with every symlink followed, including links whose target does not exist (a write through a dangling link
 * creates the target). The nearest existing ancestor is resolved; components that do not exist are kept as written: they
 * are what a write would create.
 */
export function followLinks(absolute: string, platform: NodeJS.Platform | undefined): string {
    const pathApi = flavour(platform);
    const root = pathApi.parse(absolute).root;
    let pending = absolute.slice(root.length).split(/[\\/]+/);
    let current = root;
    let links = 0;
    while (pending.length > 0) {
        const part = pending.shift() as string;
        if (part === "" || part === ".") continue;
        if (part === "..") {
            current = pathApi.dirname(current);
            continue;
        }
        const next = pathApi.join(current, part);
        let isLink = false;
        try {
            isLink = lstatSync(next).isSymbolicLink();
        } catch {
            // Not there (or cannot be looked at): the rest is what a write would create, so it stays as written.
            return pathApi.resolve(next, ...pending);
        }
        if (!isLink) {
            current = next;
            continue;
        }
        if (++links > MAX_LINKS) return pathApi.resolve(next, ...pending);
        let target: string;
        try {
            target = readlinkSync(next);
        } catch {
            return pathApi.resolve(next, ...pending);
        }
        if (pathApi.isAbsolute(target)) {
            current = pathApi.parse(target).root;
            pending = [...target.slice(current.length).split(/[\\/]+/), ...pending];
        } else {
            pending = [...target.split(/[\\/]+/), ...pending];
        }
    }
    return current;
}

/** The form paths are compared in: lower case on systems that ignore case, with accents in one fixed form. */
export function comparable(absolute: string, platform: NodeJS.Platform | undefined): string {
    const system = platform ?? process.platform;
    return system === "win32" || system === "darwin" ? absolute.normalize("NFC").toLowerCase() : absolute;
}

export function isInside(child: string, parent: string, sep: string): boolean {
    return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/** Every form a path can be reached by: as written once folded, and with its links followed. The followed form of
 *  `folded` is last unless `unfolded` differs. */
export function formsOf(folded: string, platform: NodeJS.Platform | undefined, unfolded: string = folded): string[] {
    const forms = new Set([comparable(folded, platform)]);
    forms.add(comparable(followLinks(folded, platform), platform));
    if (unfolded !== folded) forms.add(comparable(followLinks(unfolded, platform), platform));
    return [...forms];
}
