// The daemon's watches as `jig status`, `jig doctor` and `jig watches` see them: files only
// (`@clawdbuilder/jig-daemon/watches-files`), so no socket is opened and none of them needs a daemon.
import { daemonFileStatus } from "@clawdbuilder/jig-daemon/files";
import { readWatchRecords } from "@clawdbuilder/jig-daemon/watches-files";
import type { DoctorLine, WatchInfo, WatchRecord, WatchWake } from "@clawdbuilder/jig-protocol";
import type { CliContext } from "./context.ts";
import { clip, count } from "./output.ts";
import { gatewayEntry } from "./ui-connection-test.ts";

/** How many paused watches `jig doctor` names before it only counts them. */
const NAMED = 5;

export interface WatchCounts {
    open: number;
    paused: number;
}

export function watchCounts(records: readonly WatchRecord[]): WatchCounts {
    const having = (status: WatchRecord["status"]): number => records.filter((one) => one.status === status).length;
    return { open: having("open"), paused: having("paused") };
}

/** One line for `jig status`. */
export function describeWatches({ open, paused }: WatchCounts): string {
    if (open + paused === 0) return "none going";
    return `${open} open${paused === 0 ? "" : `, ${paused} paused (see \`jig watches\`)`}`;
}

/** Why the open watches are not polled now, or undefined. */
export function notPolled(stateDir: string): string | undefined {
    return daemonFileStatus(stateDir).status === "running"
        ? undefined
        : "no Jig daemon runs, so no watch is polled until `jig daemon start`";
}

/** The first line of why a watch is paused: the rest says what to run. */
export const pausedFor = (watch: WatchInfo): string => (watch.paused?.reason ?? "").split("\n")[0] as string;

/** How the wake of a watch's ended run went, in a few words. */
export function wakeText(wake: WatchWake | undefined): string | undefined {
    if (wake === undefined) return undefined;
    const run = wake.runId === undefined ? "" : ` run ${wake.runId.slice(0, 8)}`;
    const why = wake.reason === undefined ? "" : ` (${wake.reason})`;
    switch (wake.status) {
        case "pending":
            return "pending";
        case "waking":
            return "waking";
        case "woken":
            return `woken${run}`;
        case "skipped":
            return `skipped${why}`;
        case "refused":
            return `refused${why}${run}`;
        case "failed":
            return `failed${why}${run}`;
    }
}

/** What `jig doctor` says of the watches. Nothing when none is open or paused: then there is nothing to put right. */
export function watchDoctorLines(ctx: CliContext): DoctorLine[] {
    const records = readWatchRecords(ctx.stateDir);
    const { open, paused } = watchCounts(records);
    if (open + paused === 0) return [];
    const label = "Watches";
    const lines: DoctorLine[] = [];
    for (const watch of records.filter((one) => one.status === "paused").slice(0, NAMED)) {
        lines.push({
            status: "warn",
            label,
            detail: `${clip(watch.title, 80)} is paused: ${clip(pausedFor(watch), 300)}`,
            fix: `Put it right, then run \`jig watches resume ${watch.id.slice(0, 8)}\`, or \`jig watches stop ${watch.id.slice(0, 8)}\``,
        });
    }
    if (paused > NAMED) {
        lines.push({
            status: "warn",
            label,
            detail: `${count(paused - NAMED, "more watch is", "more watches are")} paused`,
            fix: "Run `jig watches --open`",
        });
    }
    const idle = notPolled(ctx.stateDir);
    if (open > 0 && idle !== undefined) {
        lines.push({ status: "warn", label, detail: `${open} open, and ${idle}`, fix: "Run `jig daemon start`" });
    }
    if ((ctx.gatewayEntry ?? gatewayEntry()) === undefined) {
        lines.push({
            status: "warn",
            label,
            detail: "this install has no gateway program (jig-gateway.mjs), so the daemon cannot poll watches",
            fix: "Install Jig's command line again, then run `jig daemon restart`",
        });
    }
    if (lines.length === 0) lines.push({ status: "ok", label, detail: describeWatches({ open, paused }) });
    return lines;
}
