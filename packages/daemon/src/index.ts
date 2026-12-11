// `@clawdbuilder/jig-daemon`: the daemon behind `jig serve`. The CLI loads this with `import()` in `serve` and `daemon`
// only. `./client` talks to a running daemon; `./files` reads its files without a socket, for the light commands.
export { DEFAULT_SPILL_DAYS, isPort, parseDaemonSection } from "./config.ts";
export type { DaemonSettings } from "./config.ts";
export { scrubDaemonEnv, daemonSearchPath } from "./env.ts";
export {
    DAEMON_DIR,
    DAEMON_PROTOCOL,
    daemonFileStatus,
    daemonPaths,
    pidAlive,
    readDaemonLock,
    readDaemonState,
    socketPathProblem,
} from "./files.ts";
export type { DaemonFileStatus, DaemonLock, DaemonPaths, DaemonState } from "./files.ts";
export { acquireLock, daemonDirProblem, DaemonFolderError, ensureDaemonDir } from "./lock.ts";
export type { HeldLock, LockResult } from "./lock.ts";
export { LOG_CAP_BYTES, openLogFd, rotateLogIfFull } from "./log.ts";
export { cleanupApprovals, cleanupPresence, cleanupSpillFiles, runMaintenance, SPILL_DIRS } from "./maintenance.ts";
export type { MaintenanceOptions } from "./maintenance.ts";
export { DaemonStartError, startDaemon } from "./serve.ts";
export type { DaemonStartErrorCode, RunningDaemon, StartDaemonOptions, StopReason, UiModule } from "./serve.ts";
export type { HelloReply, MaintenanceReport, MintReply, StatusReply } from "./wire.ts";
