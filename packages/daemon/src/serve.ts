// `jig serve`: one daemon per state folder. It takes the lock, hosts the workbench on 127.0.0.1 for as long as it runs
// (on a port the system picks unless one is asked for, and never another one silently), answers the control socket,
// starts and watches agents through the launchers its caller hands in (run-host.ts), and tidies the state folder once
// at start and then every hour. The agents it started are watched again before it says it is ready, and are never
// stopped by its own stop: they outlive it. It stops on request (the socket's `stop`, a signal the
// caller turns into `stop()`) and then removes what it made: the workbench's presence note, `state.json`, the socket,
// the token, and the lock last, so that no second daemon can start before the first one is gone.
//
// Everything it will ever load is loaded at start: an `npm i -g` of a new version replaces the bundle's chunks under a
// running daemon, and a chunk it loaded only later would then be missing.
import { randomBytes } from "node:crypto";
import { unlinkSync } from "node:fs";
import { createPrivateFile, privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { WATCH_PROTOCOL } from "@clawdbuilder/jig-protocol";
import type { AgentLauncher } from "@clawdbuilder/jig-protocol";
import type { UiOptions, UiServer } from "@clawdbuilder/jig-ui";
import { connectDaemon, DaemonClientError } from "./client.ts";
import { isPort, notificationSettingsOf, runSettingsOf, watchSettingsOf } from "./config.ts";
import type { DaemonSettings } from "./config.ts";
import { ControlError, listenControl } from "./control.ts";
import type { ControlServer } from "./control.ts";
import { DAEMON_PROTOCOL, daemonPaths, openWorkbench, pidAlive, socketPathProblem } from "./files.ts";
import type { DaemonState } from "./files.ts";
import { acquireLock, DaemonFolderError } from "./lock.ts";
import type { DaemonLock } from "./files.ts";
import { createDaemonLog } from "./log.ts";
import type { DaemonLog } from "./log.ts";
import { MAINTENANCE_EVERY_MS, runMaintenance } from "./maintenance.ts";
import { DesktopNotifier, runNotification, watchNotification } from "./notify.ts";
import type { DaemonNotification, NotificationSink } from "./notify.ts";
import { RunHost } from "./run-host.ts";
import type { RunHostTuning } from "./run-host.ts";
import { listRuns } from "./run-outcome.ts";
import { RunRefusal } from "./run-refusal.ts";
import { RunRegistry } from "./run-registry.ts";
import { RUN_STREAMS_DIR } from "./runs-files.ts";
import { WatchChild } from "./watch-child.ts";
import type { WatchChildTuning } from "./watch-child.ts";
import { WatchRefusal } from "./watch-refusal.ts";
import { WatchRunner } from "./watch-runner.ts";
import type { WatchRunnerTuning } from "./watch-runner.ts";
import { WatchStore } from "./watch-store.ts";
import { WatchWakeCoordinator } from "./watch-wake.ts";
import { DAEMON_METHODS } from "./wire.ts";
import type { HelloReply, MaintenanceReport, MintReply, StatusReply } from "./wire.ts";

export type UiModule = typeof import("@clawdbuilder/jig-ui");

export type DaemonStartErrorCode =
    | "unsupported"
    | "socket-path"
    | "port"
    | "folder"
    | "running"
    | "starting"
    | "not-answering"
    | "workbench-open"
    | "port-in-use"
    | "lock-lost";

export class DaemonStartError extends Error {
    readonly code: DaemonStartErrorCode;

    constructor(code: DaemonStartErrorCode, message: string) {
        super(message);
        this.name = "DaemonStartError";
        this.code = code;
    }
}

export interface StartDaemonOptions {
    stateDir: string;
    /** The folder of the `jig.json` the workbench shows: a client that reads another refuses to attach. */
    configDir: string;
    cliVersion: string;
    settings: DaemonSettings;
    /** The workbench's port; wins over `settings.port`. Default: one the system picks. */
    port?: number;
    loadUi: () => Promise<UiModule>;
    /** The workbench's view of Jig, built once the UI is loaded. */
    source: (ui: UiModule) => UiOptions["source"];
    /** Opens an address in the person's browser. Default: the UI's opener with this process's environment. */
    openUrl?: (ui: UiModule, url: string) => Promise<boolean>;
    /** More modules to load at start. */
    preload?: () => Promise<unknown>;
    /** The agents the daemon can start, by name. None: `runs.start` says there is no launcher. */
    launchers?: Readonly<Record<string, AgentLauncher>>;
    /** How runs are watched; for tests. */
    runHost?: RunHostTuning;
    /** The gateway bundle (`jig-gateway.mjs`), which is started with `--watch` to poll watches. The daemon loads no connector
     *  itself. None: `watches.start` says this install has none. */
    watchEntry?: string;
    /** How watches are polled; for tests. */
    watches?: { runner?: Partial<WatchRunnerTuning>; child?: Partial<WatchChildTuning> };
    /** Where enabled desktop notifications go. Default: the platform's own; tests inject one. */
    notify?: NotificationSink;
    now?: () => Date;
    platform?: NodeJS.Platform;
    alive?: (pid: number) => boolean;
}

export type StopReason = "control" | "signal" | "error";

export interface RunningDaemon {
    readonly state: DaemonState;
    /** Resolves once the daemon has stopped and its files are gone. */
    readonly stopped: Promise<StopReason>;
    stop(reason?: StopReason): Promise<void>;
}

function removeQuietly(file: string): void {
    try {
        unlinkSync(file);
    } catch {
        // Not there.
    }
}

/** Why the lock is held, as a person reads it. Its holder is never signalled. */
async function heldError(stateDir: string, holder: DaemonLock | undefined): Promise<DaemonStartError> {
    if (holder === undefined)
        return new DaemonStartError("starting", "another Jig daemon is starting in this state folder");
    try {
        const client = await connectDaemon(stateDir, { timeoutMs: 1000 });
        return new DaemonStartError(
            "running",
            `a Jig daemon already runs for this state folder (pid ${client.hello.pid}, ${client.hello.origin})`,
        );
    } catch (error) {
        if (error instanceof DaemonClientError && error.code === "starting") {
            return new DaemonStartError(
                "starting",
                `a Jig daemon (pid ${holder.pid}) is starting in this state folder`,
            );
        }
        return new DaemonStartError(
            "not-answering",
            `process ${holder.pid} holds the daemon lock and does not answer. If it is a stuck Jig daemon, run \`jig-v2 daemon stop --force\``,
        );
    }
}

export { openWorkbench } from "./files.ts";

function portInUse(error: unknown): boolean {
    return (error as NodeJS.ErrnoException | undefined)?.code === "EADDRINUSE";
}

/** Starts the daemon. Throws a `DaemonStartError` for what a person can fix, after removing what it made. */
export async function startDaemon(options: StartDaemonOptions): Promise<RunningDaemon> {
    const platform = options.platform ?? process.platform;
    if (platform === "win32") {
        throw new DaemonStartError("unsupported", "the Jig daemon does not run on Windows yet; use `jig-v2 ui`");
    }
    const now = options.now ?? (() => new Date());
    const alive = options.alive ?? pidAlive;
    const paths = daemonPaths(options.stateDir);
    const tooLong = socketPathProblem(paths.socket, platform);
    if (tooLong !== undefined) throw new DaemonStartError("socket-path", tooLong);
    const port = options.port ?? options.settings.port ?? 0;
    if (!isPort(port)) throw new DaemonStartError("port", `the workbench port must be from 0 to 65535, not ${port}`);

    let taken: ReturnType<typeof acquireLock>;
    try {
        taken = acquireLock(options.stateDir, { now, alive });
    } catch (error) {
        if (error instanceof DaemonFolderError) throw new DaemonStartError("folder", error.message);
        throw error;
    }
    if (!taken.acquired) throw await heldError(options.stateDir, taken.holder);
    const lock = taken.lock;
    let log: DaemonLog;
    try {
        log = createDaemonLog(options.stateDir, now);
    } catch (error) {
        lock.release();
        throw error;
    }
    const parts: Parts = {};

    const teardown = async (why: string): Promise<void> => {
        if (parts.timer !== undefined) clearInterval(parts.timer);
        parts.wake?.close();
        parts.notify?.close?.();
        // The agents go on running; only the watching stops.
        parts.host?.close();
        const watches = parts.watches?.close();
        await parts.control?.close().catch(() => {});
        await parts.server?.close().catch((error: Error) => log.write(`the workbench did not close: ${error.message}`));
        // The watches stay in their files; the program that polls them does not outlive this one.
        await watches;
        for (const file of [paths.state, paths.socket, paths.token]) removeQuietly(file);
        log.write(`stopped (${why})`);
        log.close();
        lock.release();
    };

    try {
        return await run(options, { now, alive, port, log, lock, parts, teardown });
    } catch (error) {
        log.write(`did not start: ${(error as Error).message}`);
        await teardown("start failed");
        throw error;
    }
}

interface Parts {
    server?: UiServer;
    control?: ControlServer;
    timer?: ReturnType<typeof setInterval>;
    host?: RunHost;
    watches?: WatchRunner;
    wake?: WatchWakeCoordinator;
    notify?: NotificationSink;
}

interface Started {
    now: () => Date;
    alive: (pid: number) => boolean;
    port: number;
    log: DaemonLog;
    lock: { stillMine(): boolean; nonce: string };
    parts: Parts;
    teardown: (why: string) => Promise<void>;
}

/** A run's or a watch's refusal as the socket answers it. */
async function refusing<T>(work: () => T | Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        if (error instanceof RunRefusal) throw new ControlError("run-refused", error.message, error.code);
        if (error instanceof WatchRefusal) throw new ControlError("watch-refused", error.message, error.code);
        throw error;
    }
}

/** The runs an earlier daemon left, watched again before this one is ready. */
function startRuns(
    options: StartDaemonOptions,
    log: DaemonLog,
    now: () => Date,
    deliver?: (event: DaemonNotification) => void,
): { registry: RunRegistry; host: RunHost } {
    const settings = runSettingsOf(options.settings);
    privateDirIn(options.stateDir, RUN_STREAMS_DIR);
    const registry = new RunRegistry(options.stateDir, settings.maxConcurrent, now);
    registry.load();
    const host = new RunHost({
        ...options.runHost,
        stateDir: options.stateDir,
        configDir: options.configDir,
        settings,
        launchers: options.launchers ?? {},
        registry,
        log: (message) => log.write(message),
        now,
        onEnded: (record) => {
            const event = runNotification(record);
            if (event !== undefined) deliver?.(event);
        },
    });
    host.reattach();
    return { registry, host };
}

/** The watches an earlier daemon left, gone on with. */
function startWatches(
    options: StartDaemonOptions,
    log: DaemonLog,
    now: () => Date,
    store: WatchStore,
    deliver?: (event: DaemonNotification) => void,
    wake?: WatchWakeCoordinator,
): WatchRunner {
    const write = (message: string): void => log.write(message);
    const child = new WatchChild({
        entry: options.watchEntry,
        stateDir: options.stateDir,
        configDir: options.configDir,
        env: options.runHost?.env ?? process.env,
        startCwd: options.runHost?.startCwd ?? process.cwd(),
        log: write,
        wanted: () => runner.hasOpen(),
        ...(options.watches?.child === undefined ? {} : { tuning: options.watches.child }),
    });
    const runner = new WatchRunner({
        store,
        child,
        settings: watchSettingsOf(options.settings),
        log: write,
        now,
        ...(options.watches?.runner === undefined ? {} : { tuning: options.watches.runner }),
        onNotice: (kind, record) => {
            const event = watchNotification(kind, record);
            if (event !== undefined) deliver?.(event);
            if (kind === "ended" && record.wake?.status === "pending") void wake?.attempt(record.id);
        },
        wakeIntent: wake === undefined ? undefined : (record, result) => wake.intent(record, result),
    });
    return runner;
}

async function run(options: StartDaemonOptions, started: Started): Promise<RunningDaemon> {
    const { now, alive, port, log, lock, parts } = started;
    const paths = daemonPaths(options.stateDir);
    log.write(`starting jig ${options.cliVersion} (protocol ${DAEMON_PROTOCOL}) for ${options.stateDir}`);
    let registryRef: RunRegistry | undefined;
    const notifications: NotificationSink | undefined = notificationSettingsOf(options.settings).enabled
        ? (options.notify ??
          new DesktopNotifier({
              platform: options.platform ?? process.platform,
              env: options.runHost?.env ?? process.env,
              agentFolders: () => [
                  options.runHost?.startCwd ?? process.cwd(),
                  ...(registryRef?.all() ?? []).map((run) => run.repo),
              ],
              log: (message) => log.write(message),
          }))
        : undefined;
    parts.notify = notifications;
    const deliver = (event: DaemonNotification): void => notifications?.notify(event);
    const ui = await options.loadUi();
    await options.preload?.();
    // Only the lock's holder touches these, so what is there is a dead daemon's.
    for (const file of [paths.socket, paths.state, paths.token]) removeQuietly(file);
    const open = openWorkbench(options.stateDir, alive);
    if (open !== undefined) {
        throw new DaemonStartError(
            "workbench-open",
            `a \`jig-v2 ui\` (pid ${open.pid}) is open${open.origin === "" ? "" : ` at ${open.origin}`}; close it first, then start the daemon`,
        );
    }
    const { registry, host } = startRuns(options, log, now, deliver);
    registryRef = registry;
    parts.host = host;
    const store = new WatchStore(options.stateDir);
    const wake = new WatchWakeCoordinator({
        host,
        registry,
        store,
        wake: watchSettingsOf(options.settings).wake,
        log: (message) => log.write(message),
        now,
    });
    parts.wake = wake;
    const watches = startWatches(options, log, now, store, deliver, wake);
    parts.watches = watches;
    const token = randomBytes(32).toString("base64url");
    log.secret(token);
    createPrivateFile(paths.token, token);
    const openUrl = options.openUrl ?? ((module: UiModule, url: string) => module.openBrowserUrl(url));
    let server: UiServer;
    try {
        server = await ui.startUi({
            source: options.source(ui),
            approvals: { stateDir: options.stateDir },
            port,
            open: false,
            opener: (url) => openUrl(ui, url),
        });
    } catch (error) {
        // Only the workbench's port is a port: the control socket's own failures are not "in use" ones.
        if (portInUse(error)) {
            throw new DaemonStartError(
                "port-in-use",
                `port ${port} on 127.0.0.1 is in use. Choose another with --port or daemon.port, or set neither for a port the system picks`,
            );
        }
        throw error;
    }
    parts.server = server;
    const startedAt = now();
    const state: DaemonState = {
        version: 1,
        pid: process.pid,
        nonce: lock.nonce,
        origin: server.origin,
        port: server.port,
        stateDir: options.stateDir,
        configDir: options.configDir,
        cliVersion: options.cliVersion,
        protocol: DAEMON_PROTOCOL,
        startedAt: startedAt.toISOString(),
    };
    let stopping: Promise<void> | undefined;
    let resolveStopped: (reason: StopReason) => void = () => {};
    const stopped = new Promise<StopReason>((resolve) => {
        resolveStopped = resolve;
    });
    const stop = (reason: StopReason = "signal"): Promise<void> => {
        stopping ??= started.teardown(reason).then(() => resolveStopped(reason));
        return stopping;
    };
    let lastReport: MaintenanceReport | undefined;
    const hello = (): HelloReply => {
        const { version: _version, ...rest } = state;
        return { ...rest, methods: [...DAEMON_METHODS], watchProtocol: WATCH_PROTOCOL };
    };
    const accepting = (): void => {
        if (stopping !== undefined) throw new ControlError("stopping", "the daemon is stopping");
    };
    parts.control = await listenControl(
        paths.socket,
        token,
        {
            hello,
            status: (): StatusReply => ({
                ...hello(),
                uptimeMs: now().getTime() - startedAt.getTime(),
                listeners: server.listeners(),
                ...(lastReport === undefined ? {} : { maintenance: lastReport }),
                runs: { active: registry.active().length, total: registry.all().length },
                watches: watches.status(),
            }),
            stop: () => {
                if (stopping !== undefined) throw new ControlError("stopping", "the daemon is stopping");
                setImmediate(() => void stop("control"));
                return { stopping: true };
            },
            "mint-boot-url": async (params): Promise<MintReply> => {
                if (stopping !== undefined) throw new ControlError("stopping", "the daemon is stopping");
                const url = server.bootUrl();
                const opened = params.open === true ? await openUrl(ui, url) : false;
                log.write(`a boot address was made${opened ? " and opened" : ""}`);
                return { origin: server.origin, url, opened };
            },
            "runs.start": (params) => {
                accepting();
                return refusing(() => host.start(params));
            },
            "runs.resume": (params) => {
                accepting();
                return refusing(() => host.resume(params));
            },
            "runs.list": (params) => refusing(() => listRuns(registry.all(), params)),
            "runs.get": (params) => refusing(() => host.get(params)),
            "runs.stop": (params) => refusing(() => host.stop(params)),
            "watches.start": (params) => refusing(() => watches.start(params)),
            "watches.stop": (params) => refusing(() => watches.stop(params)),
            "watches.resume": (params) => refusing(() => watches.resume(params)),
        },
        (message) => log.write(message),
    );
    // Two starters can both believe they hold the lock only if a takeover raced; the one whose lock is gone stops here.
    if (!lock.stillMine())
        throw new DaemonStartError("lock-lost", "another Jig daemon took the lock while this one started");
    replacePrivateFile(paths.state, `${JSON.stringify(state, null, 4)}\n`);
    log.write(`ready: workbench at ${server.origin}`);
    // Only now: a start that is refused after this point has polled nothing.
    watches.load();
    void wake.recover().catch(() => log.write("wake recovery failed"));
    const tidy = (): void => {
        lastReport = runMaintenance({
            stateDir: options.stateDir,
            settings: options.settings,
            now,
            alive,
            ownPid: process.pid,
            activeRuns: () => new Set(registry.active().map((run) => run.runId)),
            activeWatches: () => watches.active(),
        });
        const { spills, questions, answers, presence, records, streams, watches: ended, problems } = lastReport;
        log.write(
            `tidied: ${spills} spill files, ${questions} questions, ${answers} answers, ${presence} presence notes, ${streams ?? 0} run output files, ${ended ?? 0} watches${records === undefined ? "" : `, ${records} record files`}${problems.length === 0 ? "" : `; problems: ${problems.join("; ")}`}`,
        );
    };
    tidy();
    parts.timer = setInterval(tidy, MAINTENANCE_EVERY_MS);
    parts.timer.unref();
    return { state, stopped, stop };
}
