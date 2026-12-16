// Environment scrubbing for sandboxed shells: removes exact secret variables, credential-shaped names, `env:` secret
// references, URLs carrying passwords, and host socket/session variables, while keeping explicit user opt-ins
// (`sandbox.env.keep`). Sets session-private temp/cache folders and git safety overrides.
import path from "node:path";
import { collectSecretReferences, isSecretEnvVar } from "@clawdbuilder/jig-policy";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import { isInsideOrEqual } from "./paths.ts";
import type { ScrubbedEnv } from "./types.ts";

/** Credential-shaped variable names scrubbed inside the sandbox unless listed in `sandbox.env.keep`. */
const CREDENTIAL_NAME = /(_|^)(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|PAT)$/i;

/** A URL value with an embedded password (`scheme://user:pass@host`). */
const CREDENTIAL_URL = /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;

/** Host IPC/socket/session variables that could steer a sandboxed process toward host daemons or interop. */
export const HOST_SOCKET_VARS: readonly string[] = Object.freeze([
    "DBUS_SESSION_BUS_ADDRESS",
    "DBUS_SYSTEM_BUS_ADDRESS",
    "SSH_AUTH_SOCK",
    "SSH_AGENT_PID",
    "GPG_AGENT_INFO",
    "XDG_RUNTIME_DIR",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "WSL_INTEROP",
    "OPENCODE_SERVER_PASSWORD",
    "OPENCODE_PASSWORD",
    "ALL_PROXY",
    "all_proxy",
    "DOCKER_HOST",
    "CONTAINER_HOST",
]);

const SOCKET_VAR_SET = new Set(HOST_SOCKET_VARS.map((n) => n.toUpperCase()));
const SOCKET_VAR_PREFIXES: readonly string[] = Object.freeze(["TESTCONTAINERS_"]);

/** Host socket or container runtime variable names, including `TESTCONTAINERS_*`, that a sandbox never keeps. */
export function isHostSocketVar(name: string): boolean {
    const upper = name.toUpperCase();
    return SOCKET_VAR_SET.has(upper) || SOCKET_VAR_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/** Minimum length of a scrubbed value to register with the redactor (shorter strings cause false positives). */
const MIN_REDACT_LENGTH = 8;

export interface ScrubEnvOptions {
    config: LoadedPolicyConfig;
    /** Secret paths (any `PATH` entry inside these is stripped). */
    secretPaths: readonly string[];
    /** Temp folder visible inside the sandbox (`/tmp` on Linux, session tmp dir on macOS). */
    innerTmpDir: string;
    /** Extra variable names to remove (e.g. adapter-specific secrets). */
    extraRemove?: readonly string[];
    /** Extra variables to inject (e.g. `PI_*` session variables or proxy variables). */
    extraSet?: Readonly<Record<string, string>>;
}

function shouldScrub(
    name: string,
    value: string,
    keep: ReadonlySet<string>,
    refVars: ReadonlySet<string>,
    extraRemove: ReadonlySet<string>,
): boolean {
    const upper = name.toUpperCase();
    // Host socket variables are never kept — they are a sandbox escape vector.
    if (isHostSocketVar(name)) return true;
    if (keep.has(name)) return false;
    if (isSecretEnvVar(name) || refVars.has(name) || extraRemove.has(upper)) return true;
    if (CREDENTIAL_NAME.test(name)) return true;
    if (CREDENTIAL_URL.test(value)) return true;
    return false;
}

function cleanPath(rawPath: string, secretPaths: readonly string[]): string {
    if (rawPath === "" || secretPaths.length === 0) return rawPath;
    return rawPath
        .split(path.delimiter)
        .filter((segment) => {
            if (segment === "") return false;
            const resolved = path.resolve(segment);
            return !secretPaths.some((secret) => isInsideOrEqual(resolved, secret));
        })
        .join(path.delimiter);
}

/** Builds a clean child environment for a sandboxed command and returns the scrubbed names and redactable values. */
export function scrubSandboxEnv(baseEnv: NodeJS.ProcessEnv, options: ScrubEnvOptions): ScrubbedEnv {
    const refs = collectSecretReferences([options.config.sections, options.config.sectionDefaults]);
    const refVars = new Set(refs.variables);
    const keep = new Set(options.config.sandbox.env.keep);
    const extraRemove = new Set((options.extraRemove ?? []).map((n) => n.toUpperCase()));

    const env: Record<string, string> = {};
    const unsetSet = new Set<string>(HOST_SOCKET_VARS);
    const redactedSet = new Set<string>();

    for (const [name, value] of Object.entries(baseEnv)) {
        if (value === undefined) continue;
        if (shouldScrub(name, value, keep, refVars, extraRemove)) {
            unsetSet.add(name);
            if (!isHostSocketVar(name) && value.length >= MIN_REDACT_LENGTH) {
                redactedSet.add(value);
            }
            continue;
        }
        env[name] = name === "PATH" ? cleanPath(value, options.secretPaths) : value;
    }

    const cacheRoot = path.posix.join(options.innerTmpDir, ".cache");
    const defaults: Record<string, string> = {
        TMPDIR: options.innerTmpDir,
        TMP: options.innerTmpDir,
        TEMP: options.innerTmpDir,
        XDG_CACHE_HOME: cacheRoot,
        npm_config_cache: path.posix.join(cacheRoot, "npm"),
        npm_config_tmp: options.innerTmpDir,
        GOCACHE: path.posix.join(cacheRoot, "go-build"),
        PIP_CACHE_DIR: path.posix.join(cacheRoot, "pip"),
        YARN_CACHE_FOLDER: path.posix.join(cacheRoot, "yarn"),
        GIT_DISCOVERY_ACROSS_FILESYSTEM: "1",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "branch.autoSetupMerge",
        GIT_CONFIG_VALUE_0: "false",
        GIT_CONFIG_KEY_1: "advice.setUpstreamFailure",
        GIT_CONFIG_VALUE_1: "false",
    };
    for (const [key, value] of Object.entries(defaults)) {
        env[key] = value;
        unsetSet.delete(key);
    }
    for (const [key, value] of Object.entries(options.extraSet ?? {})) {
        env[key] = value;
        unsetSet.delete(key);
    }

    return {
        env,
        unsetNames: [...unsetSet].sort(),
        redactedValues: [...redactedSet],
    };
}
