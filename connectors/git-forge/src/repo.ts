// Which repository a call means. The workspace is the call's working folder, or, when that folder is inside a
// repository, the folder that holds the repository. A call names a repository by its folder name in the workspace, by
// `owner/name` when one folder there has that origin, or by an absolute path inside a work tree. Without a name, a call
// means the repository of the working folder. Nothing is remembered between calls.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import { InputError } from "@clawdbuilder/jig-runtime";
import fs from "node:fs";
import path from "node:path";
import { gitTry, scrub } from "./run.ts";

export interface Repo {
    /** The real path of the work tree's root. */
    root: string;
    /** The folder name in the workspace, or the absolute path for a repository elsewhere. */
    name: string;
}

/** A folder name in the workspace. */
const DIR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** How a call looks things up: its working folder, its Jig API and its signal. */
interface Lookup {
    cwd: string;
    jig: JigApi;
    signal: AbortSignal | undefined;
}

function realDirectory(dir: string): string | undefined {
    try {
        const real = fs.realpathSync(dir);
        return fs.statSync(real).isDirectory() ? real : undefined;
    } catch {
        return undefined;
    }
}

/** The root of the work tree that contains `dir`, or undefined when none does. */
async function topLevel(dir: string, { jig, signal }: Lookup): Promise<string | undefined> {
    if (realDirectory(dir) === undefined) return undefined;
    const out = (await gitTry(jig, dir, ["rev-parse", "--show-toplevel"], { signal }))?.trim();
    return out ? realDirectory(out) : undefined;
}

/** The folder that holds the repositories a call can name, given the root of the working folder's own, if any. */
function workspaceOf(here: string | undefined, cwd: string): string {
    const folder = here === undefined ? cwd : path.dirname(here);
    return realDirectory(folder) ?? folder;
}

/** The one folder of the workspace whose origin is `owner/name`. */
async function byOrigin(slug: string, workspace: string, look: Lookup): Promise<Repo> {
    const matches: string[] = [];
    let names: string[] = [];
    try {
        names = fs.readdirSync(workspace);
    } catch {
        // The workspace itself could not be listed.
    }
    for (const name of names.filter((entry) => !entry.startsWith("."))) {
        try {
            const candidate = path.join(workspace, name);
            const root = await topLevel(candidate, look);
            if (root === undefined || root !== realDirectory(candidate)) continue;
            const remote = parseRemote(await originUrl({ root, name }, look.jig, look.signal));
            if (remote?.slug === slug) matches.push(name);
        } catch {
            // Not a repository a call may use.
        }
    }
    const [first] = matches;
    if (matches.length === 1 && first !== undefined) return { root: path.join(workspace, first), name: first };
    throw new InputError(
        matches.length === 0
            ? `repo "${slug.slice(0, 80)}": no folder in ${workspace} has that origin`
            : `repo "${slug.slice(0, 80)}" matches several folders: ${matches.slice(0, 10).join(", ")}; use one name`,
    );
}

/** The repository below `wanted`, or below the working folder when the workspace has no such folder. */
async function named(input: string, workspace: string, look: Lookup): Promise<Repo> {
    const byName = !path.isAbsolute(input);
    if (!byName && input.split("/").includes("..")) {
        throw new InputError(`repo path must not contain "..": ${input.slice(0, 120)}`);
    }
    const real = byName
        ? (realDirectory(path.join(workspace, input)) ?? realDirectory(path.join(look.cwd, input)))
        : realDirectory(input);
    if (real === undefined) {
        throw new InputError(
            byName
                ? `repo "${input}" not found in ${workspace} or ${look.cwd}`
                : `repo path ${input.slice(0, 120)} is not an existing directory`,
        );
    }
    const root = await topLevel(real, look);
    if (root === undefined) throw new InputError(`"${input.slice(0, 120)}" is not inside a git work tree`);
    if (!byName) return { root, name: root };
    // A name is a folder in the workspace or below the working folder, and a link must not carry it elsewhere.
    const cwd = realDirectory(look.cwd) ?? look.cwd;
    const inside = (parent: string): boolean =>
        real === parent || real.startsWith(parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`);
    if (!inside(workspace) && !inside(cwd)) {
        throw new InputError(`repo "${input}" resolves outside ${workspace} and ${cwd}`);
    }
    if (root !== real) throw new InputError(`"${input}" in ${workspace} is not the root of a git repository`);
    return { root, name: input };
}

/**
 * The repository a call means. `input` is a folder name in the workspace, an `owner/name`, or an absolute path inside a
 * work tree. Without it, the repository that holds `cwd`.
 */
export async function resolveRepo(
    input: string | undefined,
    cwd: string,
    jig: JigApi,
    signal?: AbortSignal,
): Promise<Repo> {
    if (!path.isAbsolute(cwd)) throw new InputError("the working folder must be an absolute path");
    const look: Lookup = { cwd, jig, signal };
    const here = await topLevel(cwd, look);
    if (input === undefined || input === "") {
        if (here !== undefined) return { root: here, name: path.basename(here) };
        throw new InputError(
            `repo is required: the working folder is not inside a git repository. Name a folder in ${workspaceOf(here, cwd)} or give an absolute path`,
        );
    }
    if (input.includes("\0") || input.length > 1000) throw new InputError("repo is not a valid name or path");
    const workspace = workspaceOf(here, cwd);
    if (path.isAbsolute(input) || DIR_NAME.test(input)) return named(input, workspace, look);
    if (/^[^/\s]+\/[^/\s]+$/.test(input)) return byOrigin(input, workspace, look);
    throw new InputError(
        `repo "${input.slice(0, 80)}" must be a folder name in ${workspace}, an owner/name whose origin matches one folder, or an absolute path inside a git work tree`,
    );
}

// ---- the remote ----------------------------------------------------------------------------------------------------

export interface Remote {
    host: string;
    owner: string;
    name: string;
    /** `owner/name`. */
    slug: string;
    /** The `gh` account `git.accounts` gives this remote, when one is configured. */
    account?: string;
}

const SCHEME = String.raw`(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|git:\/\/|[^@/\s]+@)([^/:\s]+)(?::\d+)?[/:]`;
const REMOTE = new RegExp(`^${SCHEME}([A-Za-z0-9_.-]+)\\/([A-Za-z0-9_.-]+?)(?:\\.git)?\\/?$`);
const REMOTE_PATH = new RegExp(`^${SCHEME}([^\\s?#]+?)(?:\\.git)?\\/?$`);

/** The host, owner and name in a remote URL: https, ssh, git or scp-style (`git@host:owner/name`). */
export function parseRemote(url: string | undefined): Remote | undefined {
    const match = url ? REMOTE.exec(url.trim()) : null;
    if (!match) return undefined;
    const [, host, owner, name] = match as unknown as [string, string, string, string];
    return { host, owner, name, slug: `${owner}/${name}` };
}

const PATH_PART = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
/** GitLab allows a project in a subgroup of a subgroup, up to twenty parts. */
const MAX_PATH_PARTS = 20;

/**
 * The host and the full path of a remote URL, with any number of groups. A path part that could be read as an option or
 * as a step up (`.`, `..`, `-x`) is refused, so the path is safe to put in a request.
 */
export function parseRemotePath(url: string | undefined): { host: string; path: string } | undefined {
    const match = url ? REMOTE_PATH.exec(url.trim()) : null;
    if (!match) return undefined;
    const [, host, full] = match as unknown as [string, string, string];
    const parts = full.split("/");
    if (parts.length < 2 || parts.length > MAX_PATH_PARTS || !parts.every((part) => PATH_PART.test(part))) {
        return undefined;
    }
    return { host, path: parts.join("/") };
}

/**
 * origin's URL as the repository's configuration holds it, with any embedded credentials removed. `git remote get-url`
 * is not used: it applies `insteadOf` rules, and the URL a person set says which service the repository is on.
 */
export async function originUrl(repo: Repo, jig: JigApi, signal?: AbortSignal): Promise<string | undefined> {
    const out = await gitTry(jig, repo.root, ["config", "--get", "remote.origin.url"], { signal });
    return out === undefined ? undefined : scrub(out.trim());
}
