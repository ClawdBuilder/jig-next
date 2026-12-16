// Environment building and trusted-binary checks for outer sandbox sessions. The sandbox gets a clean allow-listed
// environment (no host credentials, sockets, Docker variables or writable-root PATH entries); host services keep theirs.
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import { scrubSandboxEnv } from "./env.ts";
import { isInsideOrEqual } from "./git-discovery.ts";
import type { SandboxRules, ScrubbedEnv } from "./types.ts";

const COPY_NAMES = ["HOME", "USER", "LOGNAME", "LANG", "TZ", "TERM", "COLORTERM"];
const SAFE_PATH_VARS = ["XDG_CONFIG_HOME", "XDG_DATA_HOME"];
const LOCALE = /^LC_[A-Z_]{1,32}$/;

/** Reads the kernel's TIOCSTI switch; undefined when the file is not there or unreadable. */
export function readLegacyTiocsti(): string | undefined {
    try {
        return readFileSync("/proc/sys/dev/tty/legacy_tiocsti", "utf8").trim();
    } catch {
        return undefined;
    }
}

/** Whether `file` sits in a writable root, the session temp dir, a secret or a guarded path. */
function insideSensitive(file: string, rules: SandboxRules): string | undefined {
    if (rules.writableRoots.some((root) => isInsideOrEqual(file, root))) return "inside a writable root";
    if (isInsideOrEqual(file, rules.sessionTmp)) return "inside the session temp folder";
    for (const secret of rules.allSecrets) {
        if (isInsideOrEqual(file, secret) || isInsideOrEqual(secret, file)) return "overlaps a secret path";
    }
    for (const guarded of rules.allGuarded) {
        if (isInsideOrEqual(file, guarded)) return "inside a guarded path";
    }
    return undefined;
}

/** Why a program cannot be trusted to run as the outer session's binary, or undefined. */
export function trustedProgramProblem(program: string, rules: SandboxRules): string | undefined {
    if (!path.isAbsolute(program)) return `${program} is not an absolute path`;
    let real: string;
    let stat: ReturnType<typeof statSync>;
    try {
        real = realpathSync(program);
        stat = statSync(real);
    } catch {
        return `${program} was not found`;
    }
    if (!stat.isFile()) return `${program} is not a file`;
    const sensitive = insideSensitive(real, rules);
    if (sensitive !== undefined) return `${program} is ${sensitive}`;
    if ((stat.mode & 0o002) !== 0) return `${program} can be written by every user`;
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    if (uid !== undefined && stat.uid !== uid && stat.uid !== 0) return `${program} belongs to another user`;
    return undefined;
}

/** Keeps PATH entries that are absolute and outside writable roots, temp and secrets. */
export function cleanSandboxPath(rawPath: string, rules: SandboxRules): string {
    const delimiter = path.delimiter;
    const entries = rawPath.split(delimiter).filter((segment) => {
        if (segment === "" || !path.isAbsolute(segment)) return false;
        const resolved = path.resolve(segment);
        if (rules.writableRoots.some((root) => isInsideOrEqual(resolved, root))) return false;
        if (isInsideOrEqual(resolved, rules.sessionTmp)) return false;
        if (rules.allSecrets.some((secret) => isInsideOrEqual(resolved, secret))) return false;
        if (rules.allGuarded.some((guarded) => isInsideOrEqual(resolved, guarded))) return false;
        return true;
    });
    const unique = [...new Set(entries)];
    return unique.length === 0 ? "/usr/bin:/bin" : unique.join(delimiter);
}

function safeEnvPath(value: string | undefined, rules: SandboxRules): string | undefined {
    if (value === undefined || value === "" || !path.isAbsolute(value)) return undefined;
    const resolved = path.resolve(value);
    if (rules.writableRoots.some((root) => isInsideOrEqual(resolved, root))) return undefined;
    if (isInsideOrEqual(resolved, rules.sessionTmp)) return undefined;
    if (rules.allSecrets.some((secret) => isInsideOrEqual(resolved, secret) || isInsideOrEqual(secret, resolved))) {
        return undefined;
    }
    return value;
}

/** Builds the clean environment handed to the sandboxed agent, separate from the host services' environment. */
export function buildOuterSandboxEnv(input: {
    hostEnv: NodeJS.ProcessEnv;
    config: LoadedPolicyConfig;
    rules: SandboxRules;
    innerTmpDir: string;
    extraSet?: Readonly<Record<string, string>>;
}): ScrubbedEnv {
    const { hostEnv, config, rules } = input;
    const base: NodeJS.ProcessEnv = {};
    for (const name of COPY_NAMES) {
        const value = hostEnv[name];
        if (value !== undefined) base[name] = value;
    }
    for (const [name, value] of Object.entries(hostEnv)) {
        if (LOCALE.test(name) && value !== undefined) base[name] = value;
    }
    if (hostEnv.PATH !== undefined) base.PATH = cleanSandboxPath(hostEnv.PATH, rules);
    for (const name of SAFE_PATH_VARS) {
        const value = safeEnvPath(hostEnv[name], rules);
        if (value !== undefined) base[name] = value;
    }
    for (const name of config.sandbox.env.keep) {
        const value = hostEnv[name];
        if (value !== undefined) base[name] = value;
    }
    const cleaned = scrubSandboxEnv(base, {
        config,
        secretPaths: rules.allSecrets,
        innerTmpDir: input.innerTmpDir,
        extraSet: input.extraSet ?? {},
    });
    cleaned.env.PATH = cleanSandboxPath(cleaned.env.PATH ?? "/usr/bin:/bin", rules);
    return cleaned;
}
