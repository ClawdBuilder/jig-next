// The daemon as `jig status` and `jig doctor` report it: from its files in the state folder only, with
// `@clawdbuilder/jig-daemon/files` (`node:fs` and `process.kill(pid, 0)`). No socket is opened and no network module
// loaded, so these commands stay light.
import { daemonFileStatus, parseDaemonSection } from "@clawdbuilder/jig-daemon/files";
import type { LoadedPolicyConfig } from "@clawdbuilder/jig-policy";
import type { DoctorLine } from "@clawdbuilder/jig-protocol";
import { mergedSection } from "./settings.ts";
import { CLI_VERSION } from "./version.ts";

export interface DaemonSummary {
    status: "running" | "starting" | "stale" | "none";
    pid?: number;
    origin?: string;
    port?: number;
    startedAt?: string;
    cliVersion?: string;
    configDir?: string;
}

export function daemonSummary(stateDir: string): DaemonSummary {
    const found = daemonFileStatus(stateDir);
    if (found.status === "running") {
        const { pid, origin, port, startedAt, cliVersion, configDir } = found.state;
        return { status: "running", pid, origin, port, startedAt, cliVersion, configDir };
    }
    if (found.status === "starting") return { status: "starting", pid: found.lock.pid };
    if (found.status === "stale")
        return found.pid === undefined ? { status: "stale" } : { status: "stale", pid: found.pid };
    return { status: "none" };
}

/** One line for `jig status`. */
export function describeDaemon(summary: DaemonSummary): string {
    switch (summary.status) {
        case "running":
            return `running (pid ${summary.pid}, ${summary.origin}, jig ${summary.cliVersion}, since ${summary.startedAt})`;
        case "starting":
            return `starting (pid ${summary.pid})`;
        case "stale":
            return `not running (a daemon${summary.pid === undefined ? "" : ` (pid ${summary.pid})`} left its files; the next start replaces them)`;
        default:
            return "not running";
    }
}

/** What `jig doctor` says of the daemon: its settings' problems, and how it runs when it does. Nothing when no daemon
 *  runs and its settings are fine: a daemon is optional. */
export function daemonDoctorLines(jig: LoadedPolicyConfig, stateDir: string): DoctorLine[] {
    const lines: DoctorLine[] = [];
    const { problems } = parseDaemonSection(mergedSection(jig, "daemon"));
    for (const problem of problems) {
        lines.push({
            status: "error",
            label: "Daemon settings",
            detail: problem,
            fix: "Fix the daemon section of jig.json; until then `jig serve` does not start",
        });
    }
    const summary = daemonSummary(stateDir);
    if (summary.status === "running" && summary.cliVersion !== CLI_VERSION) {
        lines.push({
            status: "warn",
            label: "Daemon",
            detail: `the running daemon (pid ${summary.pid}) is jig ${summary.cliVersion}; this is jig ${CLI_VERSION}`,
            fix: "Run `jig daemon restart`",
        });
    } else if (summary.status !== "none") {
        lines.push({
            status: summary.status === "running" ? "ok" : "info",
            label: "Daemon",
            detail: describeDaemon(summary),
        });
    }
    return lines;
}
