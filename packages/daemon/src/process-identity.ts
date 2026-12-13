// Which process a pid is. A pid alone is not enough to signal: after the agent ends, a reboot or a wrap-around, the same
// number can be another program. So a run keeps the pid with the process's start time and the boot it belongs to, and
// the daemon signals only when all three still match. Both are opaque strings, compared, never parsed.
//
// Server only: `runs-files.ts` must not load this, since it may start a program on macOS.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { RunProcess } from "@clawdbuilder/jig-protocol";

export type IdentityReader = (pid: number) => RunProcess | undefined;

/** The state and start time (field 22, in clock ticks since boot) from `/proc/<pid>/stat`. The command name in field 2
 *  may hold spaces and parentheses, so the fields are counted after its last `)`. */
export function statFields(stat: string): { state: string; startTime: string } | undefined {
    const close = stat.lastIndexOf(")");
    if (close < 0) return undefined;
    const fields = stat
        .slice(close + 1)
        .trim()
        .split(/\s+/);
    const state = fields[0];
    const startTime = fields[19];
    if (state === undefined || startTime === undefined || !/^\d+$/.test(startTime)) return undefined;
    return { state, startTime };
}

function readText(file: string): string | undefined {
    try {
        return readFileSync(file, "utf8");
    } catch {
        return undefined;
    }
}

let macBoot: string | undefined;

/** A program with a fixed locale, time zone and search path, so its output does not depend on the person's. */
function fixed(file: string, args: string[]): string | undefined {
    try {
        return execFileSync(file, args, {
            encoding: "utf8",
            env: { LC_ALL: "C", TZ: "UTC", PATH: "/bin:/usr/bin:/usr/sbin" },
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 5000,
        }).trim();
    } catch {
        return undefined;
    }
}

function linuxIdentity(pid: number): RunProcess | undefined {
    const stat = readText(`/proc/${pid}/stat`);
    const fields = stat === undefined ? undefined : statFields(stat);
    // A zombie has ended: only its exit status is left for its parent to collect.
    if (fields === undefined || fields.state === "Z" || fields.state === "X") return undefined;
    const bootId = readText("/proc/sys/kernel/random/boot_id")?.trim();
    if (bootId === undefined || bootId === "") return undefined;
    return { pid, startTime: fields.startTime, bootId };
}

function macIdentity(pid: number): RunProcess | undefined {
    const startTime = fixed("/bin/ps", ["-o", "lstart=", "-p", String(pid)]);
    if (startTime === undefined || startTime === "") return undefined;
    macBoot ??= fixed("/usr/sbin/sysctl", ["-n", "kern.boottime"]);
    if (macBoot === undefined || macBoot === "") return undefined;
    return { pid, startTime: startTime.slice(0, 64), bootId: macBoot.slice(0, 64) };
}

/** The process now behind `pid`, or undefined when there is none (or it has ended, or this system cannot say). */
export function readProcessIdentity(pid: number, platform: NodeJS.Platform = process.platform): RunProcess | undefined {
    if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
    if (platform === "linux") return linuxIdentity(pid);
    if (platform === "darwin") return macIdentity(pid);
    return undefined;
}

/** Whether `now` is the process that was recorded. An identity that could not be read when it was recorded matches
 *  nothing, so it is never signalled. */
export function sameProcess(recorded: RunProcess, now: RunProcess | undefined): boolean {
    return (
        now !== undefined &&
        recorded.startTime !== "" &&
        recorded.bootId !== "" &&
        now.pid === recorded.pid &&
        now.startTime === recorded.startTime &&
        now.bootId === recorded.bootId
    );
}
