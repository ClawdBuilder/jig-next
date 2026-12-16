// `ci status` with `waitFor`: polls the status of a run, a pipeline or a build until it has finished, or the time is up.
// This is how a model waits for CI inside one call, five minutes at most. `ci watch` (watch-call.ts) waits longer, in the
// background: it starts a watch of the kind in watch.ts, which is polled outside the session.
//
// A poll is at least 15 seconds after the last one, and longer when the CI system asks for it (GitHub's `X-Poll-Interval`).
// When the next poll would fall after the time limit, the wait ends there instead of polling early, so a wait shorter than
// the pause reads the status once. The wait ends early when the call is stopped or the connector is closed, and a time-out
// is a result and not an error, so the model sees how far the run had got.
import { duration } from "../values.ts";
import type { Outcome } from "../values.ts";
import type { StatusOutcome } from "./adapter.ts";

export const DEFAULT_WAIT_SECONDS = 120;
export const MAX_WAIT_SECONDS = 300;
/** No poll comes sooner than this after the one before it. */
export const MIN_POLL_SECONDS = 15;

/** Waits `ms`, and ends early, with the reason it was stopped for, when the signal is. The default sleep of a wait. */
export function timerSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new Error("aborted"));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", stop);
            resolve();
        }, ms);
        const stop = () => {
            clearTimeout(timer);
            reject(signal?.reason ?? new Error("aborted"));
        };
        signal?.addEventListener("abort", stop, { once: true });
    });
}

/** What a wait needs from outside: the clock, a sleep that a stopped call ends, and a way to say how it is going. */
export interface Waiting {
    now(): number;
    sleep(ms: number, signal: AbortSignal | undefined): Promise<void>;
    progress(text: string): void;
}

/** The error of a wait that was stopped. The run goes on whatever happens to the wait. */
function stopped(last: StatusOutcome | undefined, label: string): Error {
    const seen = last === undefined ? "" : ` (last seen: ${firstLine(last.text)})`;
    return new Error(
        `ci status of ${label}: the wait was stopped${seen}. The run itself is not affected: call status with waitFor to wait again`,
    );
}

function firstLine(text: string): string {
    return text.split("\n")[0] ?? "";
}

/** The seconds to wait before the next poll: the floor, or what the CI system asked for if that is longer. */
function pause(last: StatusOutcome): number {
    return Math.max(MIN_POLL_SECONDS, last.pollSeconds ?? 0);
}

function finish(
    last: StatusOutcome,
    started: number,
    ended: number,
    polls: number,
    timedOut: boolean,
    ask: Ask,
): Outcome {
    const waited = ended - started;
    const seconds = Math.round(waited / 1000);
    const note = timedOut
        ? `ci status of ${ask.label}: still running after waiting ${duration(waited)} (timeoutSec ${ask.timeoutSec}). ` +
          "The run itself goes on: call status with waitFor to keep waiting.\nLast status:"
        : waited > 0
          ? `ci status of ${ask.label}: finished after waiting ${duration(waited)}.`
          : "";
    return {
        text: note === "" ? last.text : `${note}\n${last.text}`,
        facts: { ...last.facts, finished: !timedOut, waitedSec: seconds, polls },
        details: { ...last.details, finished: !timedOut, waitedSec: seconds, polls, timedOut },
    };
}

/** What a wait was asked: whose status, and for how long. */
export interface Ask {
    /** The service, as the messages name it. */
    label: string;
    timeoutSec: number;
}

/** Reads the status now and again, until it says the run has finished or `ask.timeoutSec` seconds have passed. */
export async function waitUntilFinished(
    read: () => Promise<StatusOutcome>,
    ask: Ask,
    signal: AbortSignal,
    deps: Waiting,
): Promise<Outcome> {
    const started = deps.now();
    const deadline = started + ask.timeoutSec * 1000;
    let last: StatusOutcome | undefined;
    for (let polls = 1; ; polls++) {
        const polledAt = deps.now();
        try {
            last = await read();
        } catch (error) {
            // A stopped call surfaces as a failed request. The wait was stopped, and that is what the error says.
            if (signal.aborted) throw stopped(last, ask.label);
            throw error;
        }
        if (last.finished) return finish(last, started, deps.now(), polls, false, ask);
        // The next poll is a pause after this one began. When that is past the limit, there is nothing left to wait for.
        const next = polledAt + pause(last) * 1000;
        if (next > deadline) return finish(last, started, deps.now(), polls, true, ask);
        deps.progress(
            `${firstLine(last.text)} (waited ${duration(deps.now() - started)} of ${duration(ask.timeoutSec * 1000)})`,
        );
        try {
            await deps.sleep(Math.max(0, next - deps.now()), signal);
        } catch (error) {
            if (signal.aborted) throw stopped(last, ask.label);
            throw error;
        }
    }
}
