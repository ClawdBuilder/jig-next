// What `ci watch` and `runtime watch` share: how long a watch may take, and what the agent is told once one is kept. Both
// hand a spec to `jig.watches.start`, which checks it, judges it as a poll with no one to ask, and keeps it outside the
// session. Nothing here waits.
import type { JigApi, StartWatch } from "@clawdbuilder/jig-protocol";
import { MAX_WATCH_MINUTES } from "./ci/settings.ts";
import type { WatchSettings } from "./ci/settings.ts";
import { InputError, shown } from "./values.ts";
import type { Outcome } from "./values.ts";

/** How long a watch goes on, and after how long it is said to be still waiting. Whole minutes. */
export interface WatchTimes {
    timeoutMinutes: number;
    stallMinutes: number;
}

/** One of the two as a call gives it, or undefined when it gives none. */
export function minutesOf(who: string, value: unknown, name: keyof WatchTimes): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_WATCH_MINUTES)
        return value;
    throw new InputError(`${who}: ${name} must be a whole number from 1 to ${MAX_WATCH_MINUTES} (got ${shown(value)})`);
}

/** What the call asks, else what `ops.watch` says. */
export function watchTimes(
    who: string,
    asked: { [Name in keyof WatchTimes]?: number | undefined },
    settings: WatchSettings,
): WatchTimes {
    // The settings may hold a part of a minute.
    const timeoutMinutes = asked.timeoutMinutes ?? Math.ceil(settings.timeoutMinutes);
    if (asked.stallMinutes !== undefined && asked.stallMinutes > timeoutMinutes) {
        throw new InputError(
            `${who}: stallMinutes (${asked.stallMinutes}) must not be more than timeoutMinutes (${timeoutMinutes}), when the watch gives up`,
        );
    }
    return {
        timeoutMinutes,
        stallMinutes: asked.stallMinutes ?? Math.min(Math.ceil(settings.stallMinutes), timeoutMinutes),
    };
}

/** Starts the watch and says where to look: nothing tells the agent when it ends. */
export async function startWatch<Spec>(
    jig: JigApi,
    watch: StartWatch<Spec> & WatchTimes,
    title: string,
    note?: string,
): Promise<Outcome> {
    const id = await jig.watches.start(watch);
    return {
        text: [
            `Started watch ${id}: ${title}. It gives up after ${watch.timeoutMinutes} min.`,
            ...(note === undefined ? [] : [note]),
            "Jig polls it in the background, also after this session ends, and nothing tells you when it ends. Go on with " +
                "other work, and check it with the `jig` tool, action `watches` (or `watch_show` with this id), before you " +
                "say how it went.",
        ].join("\n"),
        facts: { outcome: "started" },
        details: { watch: id, kind: watch.kind },
    };
}
