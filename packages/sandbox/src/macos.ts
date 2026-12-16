// macOS Seatbelt (`sandbox-exec`) backend: `(deny default)` with minimal allow-list, `-D` parameter passing (no SBPL
// string interpolation), canonicalized paths (`/private/tmp`, `/private/var`), and last-match-wins layering.
// Note: Seatbelt runtime behavior must be verified on macOS CI (`sandbox-macos`).
import type { SandboxNetworkSetting } from "@clawdbuilder/jig-policy";
import { validateExtraBinds } from "./extra-binds.ts";
import { effectiveNetworkMode } from "./mode.ts";
import { canonicalPath } from "./paths.ts";
import type { SandboxRules } from "./types.ts";

export interface MacosWrapOptions {
    rules: SandboxRules;
    mode: SandboxNetworkSetting;
    command?: string;
    innerShell?: string;
    /** Program and arguments to run directly instead of `innerShell -c command`. */
    argv?: readonly string[];
    /** Localhost proxy port on macOS when `mode === "filtered"`. */
    proxyPort?: number;
    /** Localhost host LLM auth proxy port, allowed in every network mode. */
    llmPort?: number;
    /** Host Unix socket path of the one-shot MCP gateway. */
    mcpSocket?: string;
    /** Host Unix socket path of the hook broker. */
    hookSocket?: string;
    /** Extra writable binds (such as an agent profile), validated against the sandbox floor. */
    extraWritable?: readonly string[];
    /** Extra read-only binds inside writable roots. */
    extraReadOnly?: readonly string[];
    /** Ignored on macOS (Seatbelt has no `--new-session` concept); kept for option symmetry with Linux. */
    newSession?: boolean;
}

export interface SeatbeltExtras {
    mcpSocket?: string;
    llmPort?: number;
    hookSocket?: string;
    extraWritable?: readonly string[];
    extraReadOnly?: readonly string[];
}

/** Safe mach services needed for basic POSIX/Node/git/compiler tools, excluding LaunchServices, Apple Events, and DNS. */
const BASE_MACH_SERVICES = [
    "com.apple.system.opendirectoryd.libinfo",
    "com.apple.system.logger",
    "com.apple.logd",
    "com.apple.FSEvents",
    "com.apple.CoreServices.coreservicesd",
    "com.apple.SecurityServer",
];

/** Builds the Seatbelt SBPL profile and `-D NAME=value` parameter map. */
export function buildMacosSeatbeltProfile(
    rules: SandboxRules,
    modeSetting: SandboxNetworkSetting,
    proxyPort?: number,
    extras?: SeatbeltExtras,
): { profile: string; params: Record<string, string> } {
    validateExtraBinds({
        rules,
        ...(extras?.extraWritable === undefined ? {} : { extraWritable: extras.extraWritable }),
        ...(extras?.extraReadOnly === undefined ? {} : { extraReadOnly: extras.extraReadOnly }),
    });
    const mode = effectiveNetworkMode(modeSetting);
    const params: Record<string, string> = {};
    const lines: string[] = [
        "(version 1)",
        "(deny default)",
        "(deny lsopen)",
        "(allow process-fork)",
        "(allow process-exec)",
        "(allow signal (target same-sandbox))",
        // What ordinary tools need and nothing outside reaches through: their own processes' info (ps, node), POSIX
        // semaphores (Python multiprocessing), reading preferences, and terminals of their own.
        "(allow process-info* (target same-sandbox))",
        "(allow ipc-posix-sem)",
        "(allow user-preference-read)",
        "(allow pseudo-tty)",
        '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx") (regex #"^/dev/ttys[0-9]+$"))',
        '(allow file-ioctl (literal "/dev/tty"))',
        "(allow sysctl-read)",
        "(allow file-read*)",
        // Minimal mach-lookup allow-list; DNS daemon is only allowed in `open` mode.
        "(allow mach-lookup",
        ...BASE_MACH_SERVICES.map((svc) => `  (global-name "${svc}")`),
        ...(mode === "open" ? ['  (global-name "com.apple.dnssd.service")'] : []),
        ")",
        // Writes: deny all first, then allow safe devices, session tmp, and validated roots.
        "(deny file-write*)",
        '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (literal "/dev/urandom"))',
    ];

    params.TMP = canonicalPath(rules.sessionTmp);
    lines.push('(allow file-write* (subpath (param "TMP")))');

    rules.writableRoots.forEach((root, index) => {
        const key = `ROOT_${index}`;
        params[key] = canonicalPath(root);
        lines.push(`(allow file-write* (subpath (param "${key}")))`);
    });
    (extras?.extraWritable ?? []).forEach((root, index) => {
        const key = `EXTRA_W_${index}`;
        params[key] = canonicalPath(root);
        lines.push(`(allow file-write* (subpath (param "${key}")))`);
    });

    // Last matching rule wins in SBPL: block renaming/unlinking ancestor directories of existing guarded paths
    // (defeats `mv .git .gitold` bypass) while keeping normal writes inside them (e.g. `.git/index`, `.git/HEAD`).
    rules.ancestorBinds.forEach((ancestor, index) => {
        const key = `ANC_${index}`;
        params[key] = canonicalPath(ancestor);
        lines.push(`(deny file-write-unlink (literal (param "${key}")))`);
    });
    (extras?.extraReadOnly ?? []).forEach((root, index) => {
        const key = `EXTRA_RO_${index}`;
        params[key] = canonicalPath(root);
        lines.push(`(deny file-write* (subpath (param "${key}")))`);
    });

    // Deny guarded writes after allowing roots.
    rules.allGuarded.forEach((guarded, index) => {
        const key = `GUARD_${index}`;
        params[key] = canonicalPath(guarded);
        lines.push(`(deny file-write* (subpath (param "${key}")))`);
    });

    // Secrets ALWAYS LAST: deny both read and write.
    rules.allSecrets.forEach((secret, index) => {
        const key = `SECRET_${index}`;
        params[key] = canonicalPath(secret);
        lines.push(`(deny file-read* file-write* (subpath (param "${key}")))`);
    });

    // Network rules. The host LLM proxy port is allowed after the mode's network rule in every mode.
    if (mode === "open") {
        lines.push("(allow network*)");
    } else if (mode === "filtered" && proxyPort !== undefined && Number.isInteger(proxyPort) && proxyPort > 0) {
        lines.push("(deny network*)");
        lines.push(`(allow network-outbound (remote ip "localhost:${proxyPort}"))`);
    } else {
        lines.push("(deny network*)");
    }
    if (extras?.llmPort !== undefined && Number.isInteger(extras.llmPort) && extras.llmPort > 0) {
        lines.push(`(allow network-outbound (remote ip "localhost:${extras.llmPort}"))`);
    }

    if (extras?.mcpSocket !== undefined && extras.mcpSocket !== "") {
        params.MCP_SOCK = canonicalPath(extras.mcpSocket);
        lines.push('(allow network-outbound (remote unix-socket (literal (param "MCP_SOCK"))))');
    }
    if (extras?.hookSocket !== undefined && extras.hookSocket !== "") {
        params.HOOK_SOCK = canonicalPath(extras.hookSocket);
        lines.push('(allow network-outbound (remote unix-socket (literal (param "HOOK_SOCK"))))');
    }

    // A Unix socket in a secret folder, such as the daemon's control socket: Seatbelt judges `connect()` and `bind()` on
    // one as network operations, which the file denials above do not cover, and `open` mode allows every network
    // operation. After the network rules, so that nothing allows it again.
    rules.allSecrets.forEach((_secret, index) => {
        const key = `SECRET_${index}`;
        lines.push(`(deny network-outbound (remote unix-socket (subpath (param "${key}"))))`);
        lines.push(`(deny network-bind (local unix-socket (subpath (param "${key}"))))`);
    });

    return { profile: `${lines.join("\n")}\n`, params };
}

/** Builds the complete `sandbox-exec` argv array (excluding `/usr/bin/sandbox-exec`). */
export function buildMacosSandboxArgs(options: MacosWrapOptions): string[] {
    if (options.argv === undefined && (options.innerShell === undefined || options.command === undefined)) {
        throw new Error("buildMacosSandboxArgs needs argv or innerShell and command");
    }
    if (options.argv !== undefined && options.argv.length === 0) {
        throw new Error("buildMacosSandboxArgs needs at least one argv element");
    }
    const { profile, params } = buildMacosSeatbeltProfile(options.rules, options.mode, options.proxyPort, {
        ...(options.mcpSocket === undefined ? {} : { mcpSocket: options.mcpSocket }),
        ...(options.llmPort === undefined ? {} : { llmPort: options.llmPort }),
        ...(options.hookSocket === undefined ? {} : { hookSocket: options.hookSocket }),
        ...(options.extraWritable === undefined ? {} : { extraWritable: options.extraWritable }),
        ...(options.extraReadOnly === undefined ? {} : { extraReadOnly: options.extraReadOnly }),
    });
    const args: string[] = [];
    for (const [key, value] of Object.entries(params)) {
        if (value.includes("\0")) throw new Error(`sandbox-exec parameter ${key} contains NUL`);
        args.push("-D", `${key}=${value}`);
    }
    const finalArgv = options.argv ?? [options.innerShell as string, "-c", options.command as string];
    args.push("-p", profile, "--", ...finalArgv);
    return args;
}
