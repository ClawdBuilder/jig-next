// What is protected without any configuration: Jig's own configuration and state, credential folders, the stores an
// environment variable moves, and everything that runs later outside a sandbox. Nothing here knows an agent: the paths
// only one agent has (its logins, its settings, the code it loads) come in as `extraPaths`.
import { readdirSync } from "node:fs";
import path from "node:path";
import { flavour } from "./path-forms.ts";
import { configDir as configDirOf, configFile } from "./paths.ts";
import { coversHome, expandProtected, guardedEntry, mergeProtected, protectedEntry } from "./protected-paths.ts";
import { secretEntry } from "./protected-paths.ts";
import type { PathContext, ProtectedKind, ProtectedPath } from "./protected-paths.ts";
import { projectFoldersBelowHome, runsLaterPaths } from "./runs-later.ts";
import type { RunsLaterPath } from "./runs-later.ts";

export interface DefaultProtectedInput extends PathContext {
    home: string;
    /** The working folder: its project files, and the repositories in and below it, are guarded where they run later. */
    cwd?: string;
    /** Jig's state folder. Missing or empty: the entries inside it are left out. */
    stateDir?: string;
    /** The folder of `jig.json`. Default: what `env` names, else `<home>/.config/jig`. Empty: left out. */
    configDir?: string;
    /** Where the variables that name Jig's folder or move a credential store are read from. */
    env?: Readonly<Record<string, string | undefined>>;
    /** The folders `secrets.pass` binds `pass` to, as written (absolute, or starting with `~/`). */
    pass?: { storeDir?: string | undefined; gnupgHome?: string | undefined };
    /** Files a `file:` secret reference reads: secret, so no file tool reads them. */
    secretFiles?: readonly string[];
    /** More to protect, such as the configuration files that were extended. A string is a guarded path (absolute, or
     *  starting with `~/`). */
    extraPaths?: readonly (string | ProtectedPath)[];
    /** The agent's name, for the advice in a message. Default: `the agent`. */
    agentName?: string;
}

/** Inside the home folder. */
const HOME_SECRETS = [
    ".ssh",
    ".gnupg",
    ".password-store",
    ".aws",
    ".kube",
    ".azure",
    ".config/gcloud",
    ".config/gh",
    ".config/glab-cli",
    ".postman",
    ".docker/config.json",
    ".netrc",
    ".git-credentials",
    ".npmrc",
    ".pypirc",
];

/** Where `gh`, `glab` and `gcloud` keep their files when `XDG_CONFIG_HOME` points elsewhere, and on Windows. */
const XDG_SECRETS = ["gh", "glab-cli", "gcloud"];
const APPDATA_SECRETS = ["GitHub CLI", "glab-cli", "gcloud"];

/** The variables that move a credential store away from its usual place, and what each one names. A `list` is split on
 *  the platform's path delimiter. `inside` is the one file of the named folder that holds credentials. */
const MOVED_BY_ENV: ReadonlyArray<{ variable: string; list?: true; inside?: string }> = [
    { variable: "PASSWORD_STORE_DIR" },
    { variable: "GNUPGHOME" },
    { variable: "AWS_CONFIG_FILE" },
    { variable: "AWS_SHARED_CREDENTIALS_FILE" },
    { variable: "KUBECONFIG", list: true },
    { variable: "GH_CONFIG_DIR" },
    { variable: "GLAB_CONFIG_DIR" },
    { variable: "CLOUDSDK_CONFIG" },
    { variable: "DOCKER_CONFIG", inside: "config.json" },
];

/** In the state folder: written by Jig alone. A write there could change what Jig trusts, or lift a workflow's hold.
 *  `runs` is the daemon's list of runs: a forged entry could have it reattach to, and later signal, any process. */
const STATE_GUARDED = [
    "agent-sessions",
    "setup-list.json",
    "company-sections.json",
    "connectors",
    "connector-pins",
    "workflows",
    "workflow-holds.json",
    "review",
    "approvals",
    "runs",
    "settings-history",
];
/** In the state folder: the masking keys would let a reader confirm a masked value, and a preview page holds text that
 *  was never masked. `jig-core` writes today's keys to `mask`; `mask-keys` is protected with it. `daemon` holds the
 *  daemon's control socket and token: hiding the folder is what keeps a sandboxed shell from connecting, since the agent
 *  runs as the same user. A watch's saved state in `watches` is a connector's own and never masked. `run-streams` holds
 *  what each agent the daemon started wrote and was given (its whole transcript, its prompt), never masked: one ticket's
 *  agent must not read another's. */
const STATE_SECRETS = ["mask", "mask-keys", "previews", "daemon", "watches", "run-streams"];

/** Secret state folders a long-lived process makes later (the daemon), while sandboxed commands may already be running.
 *  A sandbox hides a folder only if it is there when the sandbox is built, so these are made before it is. */
const STATE_SECRETS_MADE_EARLY = ["daemon", "watches", "run-streams"];

/** The state folders to make before a sandbox is built. None for an empty or relative state folder: a relative one
 *  would be made in the working folder. */
export function earlyStateSecretFolders(stateDir: string, platform?: NodeJS.Platform): string[] {
    const pathApi = flavour(platform);
    if (stateDir === "" || !pathApi.isAbsolute(stateDir)) return [];
    return STATE_SECRETS_MADE_EARLY.filter((name) => STATE_SECRETS.includes(name)).map((name) =>
        pathApi.join(stateDir, name),
    );
}

/** Jig's protected state. The rest of the state folder stays readable: a spill file is the rest of a result. */
export function stateFolderPaths(input: {
    stateDir: string;
    home: string;
    platform?: NodeJS.Platform;
}): ProtectedPath[] {
    if (input.stateDir === "") return [];
    const pathApi = flavour(input.platform);
    const make = (name: string, kind: ProtectedKind) =>
        protectedEntry(pathApi.join(input.stateDir, name), kind, "default", input.home, input.platform);
    return [
        ...STATE_SECRETS.map((name) => make(name, "secret")),
        ...STATE_GUARDED.map((name) => make(name, "guarded")),
    ];
}

/** The folders configuration binds `pass` to, and the stores that the environment moves. A value that is empty or
 *  relative, or would protect the whole home folder, is passed over. */
function movedStores(input: DefaultProtectedInput): ProtectedPath[] {
    const { home, platform } = input;
    const pathApi = flavour(platform);
    const out: ProtectedPath[] = [];
    const add = (target: string, note: string): void => {
        if (!coversHome(target, home, platform)) out.push(secretEntry(target, note, home, platform));
    };
    // The bound folders first: when `secrets.pass` and the environment name one folder, the entry says `secrets.pass`.
    for (const key of ["storeDir", "gnupgHome"] as const) {
        const text = input.pass?.[key];
        const named = text === undefined ? undefined : expandProtected(text, home, platform);
        if (named !== undefined) add(named, `from secrets.pass.${key}`);
    }
    for (const { variable, list, inside } of MOVED_BY_ENV) {
        const value = input.env?.[variable];
        if (value === undefined || value === "") continue;
        for (const text of list === true ? value.split(pathApi.delimiter) : [value]) {
            const named = expandProtected(text, home, platform);
            if (named === undefined) continue;
            add(inside === undefined ? named : pathApi.join(named, inside), `from ${variable}`);
        }
    }
    return out;
}

function secretDefaults(input: DefaultProtectedInput): ProtectedPath[] {
    const { home, platform } = input;
    const pathApi = flavour(platform);
    const make = (absolute: string) => protectedEntry(absolute, "secret", "default", home, platform);
    const out: ProtectedPath[] = [];
    if (home !== "") for (const name of HOME_SECRETS) out.push(make(pathApi.join(home, ...name.split("/"))));
    for (const file of input.secretFiles ?? []) out.push(make(file));
    const xdg = input.env?.XDG_CONFIG_HOME;
    if (xdg !== undefined && pathApi.isAbsolute(xdg)) {
        for (const name of XDG_SECRETS) out.push(make(pathApi.join(xdg, name)));
    }
    const appData = input.env?.APPDATA;
    if (pathApi === path.win32 && appData !== undefined && pathApi.isAbsolute(appData)) {
        for (const name of APPDATA_SECRETS) out.push(make(pathApi.join(appData, name)));
    }
    out.push(...movedStores(input));
    return out;
}

/** The canonical folder of `jig.json`, with its default under the home folder that was given. */
function canonicalConfigDir(input: DefaultProtectedInput): string {
    if (input.configDir !== undefined) return input.configDir;
    const env = input.env ?? {};
    const named = [env.JIG_CONFIG_DIR, env.JIG_HOME].some((value) => (value?.trim() ?? "") !== "");
    if (named || path.isAbsolute(env.XDG_CONFIG_HOME ?? "")) return configDirOf({ ...env });
    return input.home === "" ? "" : flavour(input.platform).join(input.home, ".config", "jig");
}

/** The folders at or below the working folder (two levels, through packages) that hold a `.git`. */
function repositoriesIn(cwd: string, platform: NodeJS.Platform | undefined): string[] {
    const pathApi = flavour(platform);
    const repos: string[] = [];
    const consider = (folder: string, depth: number): void => {
        try {
            const names = readdirSync(folder);
            if (names.includes(".git")) repos.push(folder);
            if (depth >= 2) return;
            for (const name of names) {
                if (name.startsWith(".")) continue;
                const child = pathApi.join(folder, name);
                try {
                    if (!readdirSync(child).some((inner) => inner === "package.json" || inner === ".git")) continue;
                    consider(child, depth + 1);
                } catch {
                    // Not a folder.
                }
            }
        } catch {
            // Not readable.
        }
    };
    consider(cwd, 0);
    return repos;
}

function runsLater(input: DefaultProtectedInput): ProtectedPath[] {
    const { home, cwd, platform } = input;
    const agent = input.agentName ?? "the agent";
    const advice = `Ask the person to allow this, or to make the change themselves outside ${agent}.`;
    const hasCwd = cwd !== undefined && cwd !== "";
    const folders = hasCwd ? projectFoldersBelowHome(cwd, home, platform) : [];
    const mac = (platform ?? process.platform) === "darwin";
    const system = platform === undefined ? {} : { platform };
    const inHome = home === "" ? [] : runsLaterPaths("home", { home, folders: [], ...system });
    const items: RunsLaterPath[] = [
        ...inHome.filter((item) => mac || !item.path.includes("/Library/LaunchAgents")),
        ...runsLaterPaths("project", { home, folders, ...system }),
        ...runsLaterPaths("repository", {
            home,
            folders: hasCwd ? repositoriesIn(cwd, platform) : [],
            ...system,
        }),
    ];
    return items.map((item) => ({
        ...guardedEntry(item.path, "it runs later outside the sandbox", home, platform),
        advice,
        ...(item.ask === true ? { ask: true } : {}),
    }));
}

function extra(input: DefaultProtectedInput): ProtectedPath[] {
    const out: ProtectedPath[] = [];
    for (const item of input.extraPaths ?? []) {
        if (typeof item !== "string") {
            out.push(item);
            continue;
        }
        const absolute = expandProtected(item, input.home, input.platform);
        if (absolute !== undefined) {
            out.push(protectedEntry(absolute, "guarded", "default", input.home, input.platform));
        }
    }
    return out;
}

/** What is protected without any configuration, plus what the caller adds. */
export function defaultProtectedPaths(input: DefaultProtectedInput): ProtectedPath[] {
    const dir = canonicalConfigDir(input);
    const config =
        dir === "" ? [] : [protectedEntry(configFile(dir), "guarded", "default", input.home, input.platform)];
    const state = stateFolderPaths({
        stateDir: input.stateDir ?? "",
        home: input.home,
        ...(input.platform === undefined ? {} : { platform: input.platform }),
    });
    return mergeProtected(
        [...secretDefaults(input), ...config, ...runsLater(input), ...state],
        extra(input),
        input.platform,
    );
}
