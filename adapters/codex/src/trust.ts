// Trust checks for programs and profile folders: absolute paths, owned by this user or root, not writable by other users,
// and outside the session folder. Used by the outer session builder and the headless launcher's preflight.
import { realpathSync, statSync } from "node:fs";
import path from "node:path";

export interface TrustInput {
    readonly uid: number | undefined;
    readonly sessionRootReal: string;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function isInside(child: string, parent: string): boolean {
    const relative = path.relative(parent, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function canonical(file: string): string {
    try {
        return realpathSync(file);
    } catch {
        return path.resolve(file);
    }
}

export function trustedProgram(fileRaw: string, label: string, input: TrustInput): string {
    if (!path.isAbsolute(fileRaw)) {
        throw new Error(`${label} ${fileRaw} is not an absolute path; relative paths are refused`);
    }
    let real: string;
    let stat: ReturnType<typeof statSync>;
    try {
        real = realpathSync(fileRaw);
        stat = statSync(real);
    } catch (error) {
        throw new Error(`${label} ${fileRaw} was not found: ${messageOf(error)}`);
    }
    if (!stat.isFile()) throw new Error(`${label} ${fileRaw} is not a file`);
    if ((stat.mode & 0o002) !== 0) throw new Error(`${label} ${real} is world-writable`);
    if (input.uid !== undefined && stat.uid !== input.uid && stat.uid !== 0) {
        throw new Error(`${label} ${real} belongs to another user`);
    }
    if (isInside(real, input.sessionRootReal)) {
        throw new Error(`${label} ${real} is inside the session folder`);
    }
    return real;
}

/** The first trusted program of that name on PATH, or the explicit path checked the same way. */
export function resolveTrustedProgram(
    name: string,
    explicit: string | undefined,
    env: NodeJS.ProcessEnv,
    label: string,
    input: TrustInput,
): { file?: string; problem?: string } {
    if (explicit !== undefined) {
        try {
            return { file: trustedProgram(explicit, label, input) };
        } catch (error) {
            return { problem: messageOf(error) };
        }
    }
    let lastProblem: string | undefined;
    for (const folder of (env.PATH ?? "").split(path.delimiter)) {
        if (folder === "" || !path.isAbsolute(folder)) continue;
        const candidate = path.join(folder, name);
        try {
            if (!statSync(candidate).isFile()) continue;
        } catch {
            continue;
        }
        try {
            return { file: trustedProgram(candidate, label, input) };
        } catch (error) {
            lastProblem = messageOf(error);
        }
    }
    return {
        problem: lastProblem ?? `${name} was not found on the trusted PATH; set agents.${name}.command in jig.json`,
    };
}

export function trustedDirectory(
    dirRaw: string,
    label: string,
    input: TrustInput,
): { real: string; ownedByUser: boolean } {
    if (!path.isAbsolute(dirRaw)) {
        throw new Error(`${label} ${dirRaw} is not an absolute path`);
    }
    let real: string;
    let stat: ReturnType<typeof statSync>;
    try {
        real = realpathSync(dirRaw);
        stat = statSync(real);
    } catch (error) {
        throw new Error(`${label} ${dirRaw} is not a folder: ${messageOf(error)}`);
    }
    if (!stat.isDirectory()) throw new Error(`${label} ${dirRaw} is not a folder`);
    if (input.uid !== undefined && stat.uid !== input.uid && stat.uid !== 0) {
        throw new Error(`${label} ${real} belongs to another user`);
    }
    if ((stat.mode & 0o022) !== 0) {
        throw new Error(`${label} ${real} can be changed by other users`);
    }
    if (isInside(real, input.sessionRootReal)) {
        throw new Error(`${label} ${real} is inside the session folder`);
    }
    return { real, ownedByUser: input.uid === undefined || stat.uid === input.uid };
}
