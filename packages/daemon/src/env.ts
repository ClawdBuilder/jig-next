// The environment a detached daemon starts with. A daemon outlives the shell that started it and holds the user's
// secrets, so whatever started it (maybe an agent's shell) must not hand it code to run: no `NODE_OPTIONS`, no
// `LD_PRELOAD` or `DYLD_*`, no `BROWSER`, and no `PATH` folder the agent could write to. What passes is a short list
// of names, and a `PATH` of absolute folders outside the folder the start was run from.
import path from "node:path";

/** Names that pass as they are. */
const KEEP = new Set([
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "TZ",
    // The person's own temporary folder and login shell, which the agents the daemon starts are given (run-env.ts).
    "TMPDIR",
    "SHELL",
    "PASSWORD_STORE_DIR",
    "GNUPGHOME",
    "SSH_AUTH_SOCK",
    // What the browser opener needs to reach the person's desktop, and to know it runs under WSL.
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
    "WSL_DISTRO_NAME",
    "WSL_INTEROP",
]);
/** Prefixes that pass. */
const KEEP_PREFIXES = ["LC_", "XDG_", "JIG_"];
/** Never passed, whatever else is decided: each makes a process run code it was not asked to. */
const NEVER = /^(?:NODE_|LD_|DYLD_|BROWSER$|GPG_TTY$)/;

/** True when `child` is `folder` or inside it. */
export function inside(child: string, folder: string): boolean {
    const relative = path.relative(folder, child);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The `PATH` entries that are absolute and outside `cwd`, once each and in order. */
export function daemonSearchPath(value: string | undefined, cwd: string): string {
    const seen = new Set<string>();
    const start = path.resolve(cwd);
    const root = path.parse(start).root;
    const kept: string[] = [];
    for (const entry of (value ?? "").split(path.delimiter)) {
        if (!path.isAbsolute(entry)) continue;
        const resolved = path.resolve(entry);
        if (start !== root && inside(resolved, start)) continue;
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        kept.push(resolved);
    }
    return kept.join(path.delimiter);
}

/** The environment of a detached daemon, from the one `jig daemon start` was run with in `cwd`. */
export function scrubDaemonEnv(env: NodeJS.ProcessEnv, cwd: string): NodeJS.ProcessEnv {
    const clean: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(env)) {
        if (value === undefined || NEVER.test(name)) continue;
        if (KEEP.has(name) || KEEP_PREFIXES.some((prefix) => name.startsWith(prefix))) clean[name] = value;
    }
    const searchPath = daemonSearchPath(env.PATH, cwd);
    if (searchPath !== "") clean.PATH = searchPath;
    return clean;
}
