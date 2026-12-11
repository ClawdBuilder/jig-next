// The daemon's log, `<stateDir>/daemon/daemon.log` (0600), with one older file, `daemon.log.1`. It is moved aside at
// start when it is over its cap and whenever it grows past it, so the two together never hold much more than 2 MiB. Every
// line goes through the redactor first, with the control token registered, and a boot address loses its token: what
// would open the workbench is never written down.
import { closeSync, constants, fstatSync, openSync, renameSync, writeSync } from "node:fs";
import { createRedactor } from "@clawdbuilder/jig-policy";
import { daemonPaths } from "./files.ts";

export const LOG_CAP_BYTES = 1024 * 1024;
const LINE_MAX = 4000;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/g;

export interface DaemonLog {
    write(message: string): void;
    /** Never logged, in any of its forms. */
    secret(value: string): void;
    close(): void;
}

function openLog(file: string): number {
    return openSync(
        file,
        constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
        0o600,
    );
}

/** Moves `daemon.log` to `daemon.log.1` when it is over the cap. */
export function rotateLogIfFull(stateDir: string, cap = LOG_CAP_BYTES): void {
    const { log, oldLog } = daemonPaths(stateDir);
    let fd: number;
    try {
        fd = openSync(log, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch {
        return;
    }
    let size: number;
    try {
        size = fstatSync(fd).size;
    } finally {
        closeSync(fd);
    }
    if (size > cap) renameSync(log, oldLog);
}

/** The log a detached daemon's stdout and stderr go to, opened for appending. */
export function openLogFd(stateDir: string): number {
    rotateLogIfFull(stateDir);
    return openLog(daemonPaths(stateDir).log);
}

/** Text that is safe to keep: the token of a boot address taken out, control characters and length cut. */
export function plainLine(text: string): string {
    const cleaned = text
        .replace(/#t=[A-Za-z0-9_-]+/g, "#t=[REDACTED]")
        .replace(/\n/g, " | ")
        .replace(CONTROL, " ");
    return cleaned.length > LINE_MAX ? `${cleaned.slice(0, LINE_MAX)}…` : cleaned;
}

export function createDaemonLog(stateDir: string, now: () => Date = () => new Date(), cap = LOG_CAP_BYTES): DaemonLog {
    const { log } = daemonPaths(stateDir);
    const redactor = createRedactor();
    rotateLogIfFull(stateDir, cap);
    let fd: number | undefined = openLog(log);
    let size = fstatSync(fd).size;
    return {
        write(message) {
            if (fd === undefined) return;
            const line = `${now().toISOString()} [${process.pid}] ${plainLine(redactor.text(message))}\n`;
            try {
                if (size + Buffer.byteLength(line) > cap) {
                    closeSync(fd);
                    fd = undefined;
                    rotateLogIfFull(stateDir, 0);
                    fd = openLog(log);
                    size = 0;
                }
                writeSync(fd, line);
                size += Buffer.byteLength(line);
            } catch {
                // A log that cannot be written never stops the daemon.
            }
        },
        secret(value) {
            redactor.register(value);
        },
        close() {
            if (fd !== undefined) closeSync(fd);
            fd = undefined;
        },
    };
}
