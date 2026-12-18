// Everything a command is given: the folders, the environment, the clock, the person and the agents. All of it can be
// passed in, so a test runs a command against folders of its own with no real agent and no terminal.
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ConnectUpstream } from "@clawdbuilder/jig-gateway";
import { resolveConfigFile, stateDir } from "@clawdbuilder/jig-policy";
import type { ResolvedConfigFile } from "@clawdbuilder/jig-policy";
import { defaultAdapters } from "./adapters.ts";
import type { RegisteredAdapter } from "./adapters.ts";
import { resolvePackageFile } from "./built-ins.ts";
import type { ResolvePackageFile } from "./built-ins.ts";
import type { Display, Sink } from "./output.ts";

/** The workbench package, as `jig ui` loads it. A type only: naming it loads nothing. */
export type UiModule = typeof import("@clawdbuilder/jig-ui");

export interface CliIo extends Sink {
    /** Whether a person can be asked. */
    readonly isTty: boolean;
    /** Asks a yes or no question. Anything but a clear yes is a no. */
    confirm(question: string): Promise<boolean>;
}

/** How `jig daemon install` reaches systemctl or launchctl. For tests, and to exercise macOS off a Mac. */
export interface ServiceRuntime {
    platform?: NodeJS.Platform;
    uid?: number;
    run?: (
        program: string,
        args: readonly string[],
        timeoutMs: number,
    ) => { status: number | null; stdout?: string; stderr?: string; error?: string };
    readyWaitMs?: number;
    readyPollMs?: number;
    sleep?: (ms: number) => Promise<void>;
    alive?: (pid: number) => boolean;
}

/** Test overrides for `jig run` outer sandbox sessions without weakening production checks. */
export interface OuterRunRuntime {
    readonly platform?: NodeJS.Platform;
    readonly probeFn?: () => Promise<{
        ok: boolean;
        backend: "bwrap" | "seatbelt" | "none";
        program?: string;
        supportsDisableUserns?: boolean;
        reason?: string;
        fix?: string;
    }>;
    readonly readTiocsti?: () => string | undefined;
    readonly allowInsecureLoopback?: boolean;
    readonly captureOutput?: boolean;
    readonly managedDir?: string | null;
    readonly claudeSkillsDir?: string;
    readonly claudeCommand?: string;
    readonly codexCommand?: string;
    readonly mcpBridgePath?: string;
    readonly hookOuterPath?: string;
    readonly nodePath?: string;
}

export interface CliOptions {
    /** Default: this process's environment. */
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    now?: () => Date;
    io?: Partial<CliIo>;
    /** Default: `defaultAdapters()`. */
    adapters?: readonly RegisteredAdapter[];
    /** How `pin` reaches an upstream. Default: starts it and talks over stdio. */
    connectUpstream?: ConnectUpstream;
    /** Ends a long-running command, such as `ui`, which then exits 0. Default: only SIGINT and SIGTERM end it. */
    signal?: AbortSignal;
    /** How a built-in connector's skill is found. Default: Node's resolver, from the CLI's own folder. */
    resolvePackageFile?: ResolvePackageFile;
    /** How `ui` loads the workbench. Default: `import("@clawdbuilder/jig-ui")`. For tests. */
    loadUi?: () => Promise<UiModule>;
    /** The file `daemon start` runs as the daemon. Default: `process.argv[1]`, links resolved. */
    cliEntry?: string;
    /** Where `serve --daemon-child` says it is ready, or why it is not. Default: the IPC channel to its parent. */
    sendToParent?: (message: DaemonChildMessage) => void;
    /** The gateway bundle the workbench tests connections through (`--probe`). Default: beside the bundled CLI. For tests. */
    gatewayEntry?: string;
    /** How `jig daemon install | uninstall` drives the OS service manager. Default: the real systemd or launchd. */
    service?: ServiceRuntime;
    /** Test overrides for `jig run` outer sandbox execution. */
    outerRun?: OuterRunRuntime;
}

/** What a daemon started by `jig daemon start` tells its parent, once. */
export type DaemonChildMessage = { ready: true; origin: string; port: number; pid: number } | { error: string };

export interface CliContext {
    readonly env: NodeJS.ProcessEnv;
    readonly cwd: string;
    readonly home: string;
    readonly now: () => Date;
    readonly io: CliIo;
    readonly adapters: readonly RegisteredAdapter[];
    readonly configFile: ResolvedConfigFile;
    /** The folder of `jig.json`. */
    readonly configDir: string;
    readonly stateDir: string;
    readonly connectUpstream: ConnectUpstream | undefined;
    readonly signal: AbortSignal | undefined;
    readonly resolvePackageFile: ResolvePackageFile;
    readonly loadUi: (() => Promise<UiModule>) | undefined;
    readonly cliEntry: string | undefined;
    readonly sendToParent: ((message: DaemonChildMessage) => void) | undefined;
    readonly gatewayEntry: string | undefined;
    readonly service: ServiceRuntime | undefined;
    readonly outerRun: OuterRunRuntime | undefined;
}

/** Questions go to standard error, so that standard output stays what the command reports. */
async function askAtTerminal(question: string): Promise<boolean> {
    const { createInterface } = await import("node:readline/promises");
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    // Without this a closed input would leave the question waiting for ever.
    const closed = new AbortController();
    terminal.once("close", () => closed.abort());
    try {
        const answer = await terminal.question(`${question} [y/N] `, { signal: closed.signal });
        return /^y(es)?$/i.test(answer.trim());
    } catch {
        return false;
    } finally {
        terminal.close();
    }
}

// Input may be interactive while stdout is redirected. Decide layout separately for each output stream.
function display(stream: NodeJS.WriteStream, env: NodeJS.ProcessEnv): Display | undefined {
    if (!stream.isTTY) return undefined;
    return { width: Math.max(20, stream.columns || 80), color: env.NO_COLOR === undefined && env.TERM !== "dumb" };
}

export function createIo(given: Partial<CliIo> = {}, env: NodeJS.ProcessEnv = process.env): CliIo {
    return {
        outDisplay: given.outDisplay ?? (given.stdout ? undefined : display(process.stdout, env)),
        errDisplay: given.errDisplay ?? (given.stderr ? undefined : display(process.stderr, env)),
        stdout: given.stdout ?? ((text) => void process.stdout.write(text)),
        stderr: given.stderr ?? ((text) => void process.stderr.write(text)),
        isTty: given.isTty ?? (process.stdin.isTTY === true && process.stderr.isTTY === true),
        confirm: given.confirm ?? askAtTerminal,
    };
}

export const expandHome = (path: string, home: string): string =>
    path === "~" || path.startsWith("~/") ? join(home, path.slice(2)) : path;

/** `jig.json` is looked for in `--config-dir`, else as the policy engine does: `$JIG_CONFIG_DIR`, else the XDG folder. */
export function createContext(options: CliOptions, configDirFlag: string | undefined): CliContext {
    const env = options.env ?? process.env;
    const cwd = resolve(options.cwd ?? process.cwd());
    const home = env.HOME || homedir();
    // `--config-dir=~/x` reaches the command with its "~": the shell does not expand it there.
    const explicitDir = configDirFlag === undefined ? undefined : resolve(cwd, expandHome(configDirFlag, home));
    const configFile = resolveConfigFile({ env, ...(explicitDir === undefined ? {} : { explicitDir }) });
    return {
        env,
        cwd,
        home,
        now: options.now ?? (() => new Date()),
        io: createIo(options.io, env),
        adapters: options.adapters ?? defaultAdapters({ env }),
        configFile,
        configDir: configFile.dir,
        stateDir: stateDir(env),
        connectUpstream: options.connectUpstream,
        signal: options.signal,
        resolvePackageFile: options.resolvePackageFile ?? resolvePackageFile,
        loadUi: options.loadUi,
        cliEntry: options.cliEntry,
        sendToParent: options.sendToParent,
        gatewayEntry: options.gatewayEntry,
        service: options.service,
        outerRun: options.outerRun,
    };
}
