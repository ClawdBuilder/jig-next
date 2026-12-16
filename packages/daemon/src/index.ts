// `@clawdbuilder/jig-daemon`: the daemon behind `jig serve`. The CLI loads this with `import()` in `serve` and `daemon`
// only. `./client` talks to a running daemon; `./files` reads its files without a socket, for the light commands, and
// `./runs-files` and `./watches-files` read its run records and its watches the same way. `./watch-client` is what a gateway
// hands its runtime to start watches with.
export {
    DEFAULT_NOTIFICATION_SETTINGS,
    DEFAULT_RUN_SETTINGS,
    DEFAULT_SPILL_DAYS,
    DEFAULT_WATCH_SETTINGS,
    isPort,
    notificationSettingsOf,
    parseDaemonSection,
    runSettingsOf,
    watchSettingsOf,
} from "./config.ts";
export type {
    DaemonSettings,
    NotificationSettings,
    RunSettings,
    WatchSettings,
    WatchWakeOutcome,
    WatchWakeSettings,
} from "./config.ts";
export { scrubDaemonEnv, daemonSearchPath } from "./env.ts";
export {
    DAEMON_DIR,
    DAEMON_PROTOCOL,
    daemonFileStatus,
    daemonPaths,
    openWorkbench,
    pidAlive,
    readDaemonLock,
    readDaemonState,
    socketPathProblem,
} from "./files.ts";
export type { DaemonFileStatus, DaemonLock, DaemonPaths, DaemonState } from "./files.ts";
export { acquireLock, daemonDirProblem, DaemonFolderError, ensureDaemonDir } from "./lock.ts";
export type { HeldLock, LockResult } from "./lock.ts";
export { LOG_CAP_BYTES, openLogFd, rotateLogIfFull } from "./log.ts";
export {
    cleanupApprovals,
    cleanupPresence,
    cleanupRunStreams,
    cleanupSpillFiles,
    cleanupWatches,
    runMaintenance,
    SPILL_DIRS,
} from "./maintenance.ts";
export type { MaintenanceOptions } from "./maintenance.ts";
export { readProcessIdentity, sameProcess } from "./process-identity.ts";
export type { IdentityReader } from "./process-identity.ts";
export { AGENT_ENV_ADDITIONS, buildRunEnv } from "./run-env.ts";
export type { RunHostTuning } from "./run-host.ts";
export { MAX_PROMPT_BYTES } from "./run-params.ts";
export { RunRefusal } from "./run-refusal.ts";
export type { RunRefusalCode } from "./run-refusal.ts";
export {
    isActiveRun,
    parseRunRecord,
    readRunRecord,
    readRunRecords,
    RUN_STREAMS_DIR,
    runRecordFile,
    RUNS_DIR,
    runStreamFiles,
} from "./runs-files.ts";
export type { RunStreamFiles } from "./runs-files.ts";
export { DesktopNotifier, desktopCommand, runNotification, watchNotification } from "./notify.ts";
export type {
    DaemonNotification,
    DesktopNotifierOptions,
    NotificationMessage,
    NotificationSink,
    NotificationSpawn,
    RunNotification,
    WatchNotification,
} from "./notify.ts";
export { wakePrompt, WatchWakeCoordinator } from "./watch-wake.ts";
export type { WatchWakeOptions } from "./watch-wake.ts";
export { DaemonStartError, startDaemon } from "./serve.ts";
export type { DaemonStartErrorCode, RunningDaemon, StartDaemonOptions, StopReason, UiModule } from "./serve.ts";
export { buildWatchEnv } from "./watch-child.ts";
export type { WatchChildTuning } from "./watch-child.ts";
export type { WatchRefusalCode } from "./watch-refusal.ts";
export type { WatchRunnerTuning } from "./watch-runner.ts";
export type {
    HelloReply,
    MaintenanceReport,
    MintReply,
    RunListEntry,
    RunListReply,
    RunResumeParams,
    RunStartParams,
    StatusReply,
    WatchChangeReply,
    WatchesStatus,
    WatchStartParams,
} from "./wire.ts";
