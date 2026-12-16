// The daemon's watches: which there are, when each is polled next, and what a poll's answer does to it. It knows no kind: the
// program that polls (watch-child.ts) checks a spec, judges the read and says what it found, already cleaned. This keeps the
// clock, the caps and the files (watch-store.ts).
//
// A watch is `open` until it ends or is paused. Three failed polls in a row pause it, and one answer that asking again
// would not change (a rule, a locked store, a spec that is no longer right) pauses it at once. A paused watch waits for a
// person: the time it waits is added to when it gives up. Everything is kept in files, so a new daemon goes on with what the
// last one left.
import { randomUUID } from "node:crypto";
import { WATCH_LIMITS } from "@clawdbuilder/jig-protocol";
import type {
    WatchCheckReply,
    WatchEvent,
    WatchInfo,
    WatchPauseCode,
    WatchPolled,
    WatchRecord,
    WatchResult,
} from "@clawdbuilder/jig-protocol";
import type { WatchSettings } from "./config.ts";
import type { ChildAnswer, WatchChild } from "./watch-child.ts";
import { parseWatchId, parseWatchStart } from "./watch-params.ts";
import type { CheckedStart } from "./watch-params.ts";
import { WatchRefusal } from "./watch-refusal.ts";
import { labelsOf, MAX_REASON, ownerOf, pauseReason, shortInfo, stateText, timedOutSummary } from "./watch-record.ts";
import type { WatchStore } from "./watch-store.ts";
import { watchInfo } from "./watches-files.ts";
import type { WatchChangeReply, WatchesStatus } from "./wire.ts";

export interface WatchRunnerTuning {
    /** A kind may ask to be polled sooner or later than its interval, but not outside these. */
    minPollMs: number;
    maxPollMs: number;
    /** The longest it sleeps: a machine that slept, or a clock that was set, is noticed this soon. */
    tickMs: number;
    /** How long past `timeoutAt` a poll that is under way may still say how it went. */
    graceMs: number;
    /** How long a start may take. Under what its client waits, so that no watch is kept that its client gave up on. */
    startMs: number;
}

export const WATCH_RUNNER_DEFAULTS: Readonly<WatchRunnerTuning> = Object.freeze({
    minPollMs: 5000,
    maxPollMs: 60 * 60_000,
    tickMs: 15_000,
    graceMs: 60_000,
    startMs: 25_000,
});
/** Failed polls in a row that pause a watch. */
const MAX_ERRORS = 3;
const MINUTE = 60_000;
/** The wait after a change that could not be written. */
const UNWRITTEN_MS = 1000;

export interface WatchRunnerOptions {
    store: WatchStore;
    child: WatchChild;
    settings: WatchSettings;
    log: (message: string) => void;
    now: () => Date;
    tuning?: Partial<WatchRunnerTuning>;
}

interface Entry {
    record: WatchRecord;
    nextPollMs: number;
    /** The poll under way. An answer to another one is too late, and is dropped. */
    polling?: AbortController;
}

type Change = Partial<Omit<WatchRecord, "version" | "id">>;

export class WatchRunner {
    private readonly options: WatchRunnerOptions;
    private readonly tuning: WatchRunnerTuning;
    /** Those that have not ended. */
    private readonly entries = new Map<string, Entry>();
    /** Starts that are being checked: each has its place, so that two at once cannot take the last one twice. */
    private readonly starting = new Set<string>();
    private timer: ReturnType<typeof setTimeout> | undefined;
    private closed = false;

    constructor(options: WatchRunnerOptions) {
        this.options = options;
        this.tuning = { ...WATCH_RUNNER_DEFAULTS, ...options.tuning };
    }

    private get nowMs(): number {
        return this.options.now().getTime();
    }

    private at(ms = this.nowMs): string {
        return new Date(ms).toISOString();
    }

    private log(id: string, message: string): void {
        this.options.log(`watch ${id}: ${message}`);
    }

    /** Goes on with the watches an earlier daemon left. Call once. */
    load(): void {
        for (const record of this.options.store.all()) {
            if (record.status !== "done") this.entries.set(record.id, { record, nextPollMs: 0 });
        }
        const { open, paused } = this.counts();
        if (open + paused > 0) this.options.log(`${open} open and ${paused} paused watches were left; they go on`);
        this.run();
    }

    /** Whether any watch is polled. */
    hasOpen(): boolean {
        return this.starting.size > 0 || [...this.entries.values()].some(({ record }) => record.status === "open");
    }

    /** The ids of those that have not ended. */
    active(): ReadonlySet<string> {
        return new Set(this.entries.keys());
    }

    status(): WatchesStatus {
        return { ...this.counts(), ...this.options.child.status() };
    }

    private counts(): { open: number; paused: number } {
        const all = [...this.entries.values()];
        const open = all.filter(({ record }) => record.status === "open").length;
        return { open, paused: all.length - open };
    }

    /** Stops polling and ends the program that polls. The watches stay as they are for the next daemon. */
    async close(): Promise<void> {
        this.closed = true;
        clearTimeout(this.timer);
        for (const entry of this.entries.values()) entry.polling?.abort();
        await this.options.child.close();
    }

    // ---- requests --------------------------------------------------------------------------------------------------

    async start(params: Record<string, unknown>): Promise<WatchInfo> {
        this.ensureOpen();
        const asked = parseWatchStart(params);
        const readiness = this.options.child.readiness();
        if (readiness.state !== "ready") {
            throw new WatchRefusal(readiness.state === "gone" ? readiness.code : "child", readiness.message);
        }
        const id = randomUUID();
        const owner = ownerOf(asked.labels);
        this.checkRoom(owner);
        const place = `${id} ${owner ?? ""}`;
        this.starting.add(place);
        try {
            const checked = await this.check(asked);
            this.ensureOpen();
            if (!checked.ok) throw new WatchRefusal(checked.code, checked.message);
            if (Buffer.byteLength(JSON.stringify(checked.spec)) > WATCH_LIMITS.specBytes) {
                throw new WatchRefusal("invalid", "its spec is too large to keep");
            }
            const now = this.nowMs;
            const record: WatchRecord = {
                version: 1,
                id,
                kind: checked.kind,
                plugin: checked.plugin,
                tool: checked.tool,
                environment: checked.environment,
                title: checked.title,
                status: "open",
                startedAt: this.at(now),
                updatedAt: this.at(now),
                timeoutAt: this.at(now + asked.timeoutMinutes * MINUTE),
                ...(asked.stallMinutes === undefined ? {} : { stallAt: this.at(now + asked.stallMinutes * MINUTE) }),
                polls: 0,
                errors: 0,
                intervalMs: Math.round(checked.intervalMs),
                spec: checked.spec,
                ...asked.labels,
            };
            this.options.store.create(record, { at: this.at(now), type: "started" });
            this.entries.set(id, { record, nextPollMs: now });
            this.log(id, `started (${record.kind})`);
            return watchInfo(record);
        } finally {
            this.starting.delete(place);
            this.run();
        }
    }

    stop(params: Record<string, unknown>): WatchChangeReply {
        this.ensureOpen();
        const entry = this.entries.get(parseWatchId(params));
        if (entry === undefined) return { changed: false };
        this.finish(entry, { outcome: "stopped", summary: "stopped before it ended" });
        this.run();
        return { changed: true, watch: shortInfo(entry.record) };
    }

    resume(params: Record<string, unknown>): WatchChangeReply {
        this.ensureOpen();
        const entry = this.entries.get(parseWatchId(params));
        if (entry === undefined) return { changed: false };
        const { record } = entry;
        if (record.status !== "paused" || record.paused === undefined) {
            return { changed: false, watch: shortInfo(record) };
        }
        // Someone did something about it, so the program is tried again too.
        this.options.child.reset();
        const now = this.nowMs;
        const waited = Math.max(0, now - Date.parse(record.paused.at));
        const later = (time: string): string => this.at(Date.parse(time) + waited);
        this.save(
            entry,
            {
                status: "open",
                paused: undefined,
                errors: 0,
                timeoutAt: later(record.timeoutAt),
                ...(record.stallAt === undefined ? {} : { stallAt: later(record.stallAt) }),
            },
            { events: [{ at: this.at(now), type: "resumed" }] },
        );
        entry.nextPollMs = now;
        this.log(record.id, "resumed");
        this.run();
        return { changed: true, watch: shortInfo(entry.record) };
    }

    private ensureOpen(): void {
        if (this.closed) throw new WatchRefusal("stopping", "the daemon is stopping");
    }

    /** Whether one more watch may be kept. The paused ones count: they are resumed without asking again. */
    private checkRoom(owner: string | undefined): void {
        const { maxActive, maxPerTicket } = this.options.settings;
        const starting = [...this.starting].map((place) => place.slice(place.indexOf(" ") + 1));
        const owners = [...[...this.entries.values()].map(({ record }) => ownerOf(record)), ...starting];
        if (owners.length >= maxActive) {
            throw new WatchRefusal(
                "at-capacity",
                `${owners.length} of ${maxActive} watches are kept (daemon.watches.maxActive); stop one, or wait for one to end`,
            );
        }
        const own = owner === undefined ? 0 : owners.filter((one) => one === owner).length;
        if (own >= maxPerTicket) {
            throw new WatchRefusal(
                "at-capacity",
                `this ticket or session has ${own} of its ${maxPerTicket} watches (daemon.watches.maxPerTicket); stop one, or wait for one to end`,
            );
        }
    }

    private async check(asked: CheckedStart): Promise<WatchCheckReply> {
        const given = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<ChildAnswer<WatchCheckReply>>((resolve) => {
            timer = setTimeout(() => {
                given.abort();
                resolve({ type: "lost", message: "the watch program did not check the watch in time" });
            }, this.tuning.startMs);
        });
        const { kind, spec, labels } = asked;
        const answer = await Promise.race([this.options.child.validate({ kind, spec, labels }, given.signal), late]);
        clearTimeout(timer);
        if (answer.type === "reply") return answer.reply;
        if (answer.type === "lost") throw new WatchRefusal("child", answer.message);
        throw new WatchRefusal("child", "the watch program is busy or starting again; try again in a moment");
    }

    // ---- the clock -------------------------------------------------------------------------------------------------

    /** Does what is due, and sleeps until the next thing is. */
    private run(): void {
        if (this.closed) return;
        clearTimeout(this.timer);
        const now = this.nowMs;
        let kept = this.eachOpen((entry) => this.checkTimes(entry, now));
        const readiness = this.options.child.readiness();
        if (readiness.state === "gone" && readiness.code === "child") {
            const reason = `${readiness.message}; see \`jig doctor\``;
            kept = this.eachOpen((entry) => this.pause(entry, "child", reason)) && kept;
        }
        if (readiness.state === "ready") this.pollDue(now);
        this.options.child.settle();
        const next = Math.min(
            this.untilNext(now),
            readiness.state === "wait" ? readiness.untilMs - Date.now() : Number.POSITIVE_INFINITY,
        );
        // What could not be written is not tried again at once.
        const least = kept ? 1 : UNWRITTEN_MS;
        if (![...this.entries.values()].some(({ record }) => record.status === "open")) return;
        this.timer = setTimeout(() => this.run(), Math.max(least, Math.min(next, this.tuning.tickMs)));
        this.timer.unref();
    }

    /** Does something to every open watch. False when the files of one could not be written, which is then as it was. */
    private eachOpen(work: (entry: Entry) => void): boolean {
        let kept = true;
        for (const entry of [...this.entries.values()]) {
            if (entry.record.status !== "open") continue;
            try {
                work(entry);
            } catch (error) {
                kept = false;
                this.log(entry.record.id, `not written: ${(error as NodeJS.ErrnoException).code ?? "error"}`);
            }
        }
        return kept;
    }

    /** How long until a watch is to be polled, gives up or is due its notice. */
    private untilNext(now: number): number {
        let next = Number.POSITIVE_INFINITY;
        for (const { record, nextPollMs, polling } of this.entries.values()) {
            if (record.status !== "open") continue;
            const timeoutMs = Date.parse(record.timeoutAt);
            // One that is due and finds every place taken is polled when an answer comes, which runs this again.
            if (polling === undefined && nextPollMs > now) next = Math.min(next, nextPollMs);
            next = Math.min(next, polling === undefined ? timeoutMs : timeoutMs + this.tuning.graceMs);
            if (record.stallAt !== undefined && record.stalled !== true)
                next = Math.min(next, Date.parse(record.stallAt));
        }
        return next - now;
    }

    private checkTimes(entry: Entry, now: number): void {
        const { record } = entry;
        const timeoutMs = Date.parse(record.timeoutAt);
        // A poll that is under way may know more than that the time is up, so it is waited for.
        if (now >= timeoutMs + (entry.polling === undefined ? 0 : this.tuning.graceMs)) {
            this.giveUp(entry);
            return;
        }
        if (record.stallAt === undefined || record.stalled === true || now < Date.parse(record.stallAt)) return;
        this.save(entry, { stalled: true }, { events: [{ at: this.at(now), type: "stalled" }] });
    }

    private giveUp(entry: Entry): void {
        this.finish(entry, { outcome: "timed-out", summary: timedOutSummary(entry.record) });
    }

    private pollDue(now: number): void {
        const open = [...this.entries.values()].filter(({ record }) => record.status === "open");
        let free =
            this.options.settings.maxConcurrentPolls - open.filter((entry) => entry.polling !== undefined).length;
        const due = open
            .filter((entry) => entry.polling === undefined && entry.nextPollMs <= now)
            .sort((a, b) => a.nextPollMs - b.nextPollMs);
        for (const entry of due) {
            if (free-- <= 0) return;
            void this.poll(entry);
        }
    }

    // ---- one poll --------------------------------------------------------------------------------------------------

    private async poll(entry: Entry): Promise<void> {
        const polling = new AbortController();
        entry.polling = polling;
        const { id, kind, spec } = entry.record;
        try {
            const state = this.options.store.state(id) ?? undefined;
            const labels = labelsOf(entry.record);
            const request = { kind, spec, labels, ...(state === undefined ? {} : { state }) };
            const answer = await this.options.child.poll(id, request, polling.signal);
            // The watch was stopped, or gave up, while this was under way: nothing of it is kept.
            if (this.closed || entry.polling !== polling) return;
            entry.polling = undefined;
            this.take(entry, answer);
        } catch (error) {
            // A full disk, say. The record is as it was, so the same poll is made again.
            if (entry.polling === polling) entry.polling = undefined;
            entry.nextPollMs = this.nowMs + this.delay(entry.record.intervalMs);
            this.log(id, `what its poll gave was not kept: ${(error as NodeJS.ErrnoException).code ?? "error"}`);
        } finally {
            this.run();
        }
    }

    private delay(ms: number): number {
        return Math.min(Math.max(ms, this.tuning.minPollMs), this.tuning.maxPollMs);
    }

    private take(entry: Entry, answer: Awaited<ReturnType<WatchChild["poll"]>>): void {
        const { record } = entry;
        entry.nextPollMs = this.nowMs + this.delay(record.intervalMs);
        if (answer.type === "again") return;
        if (answer.type === "lost") {
            this.failed(entry, answer.message);
            return;
        }
        const { reply } = answer;
        if (reply.ok) {
            this.polled(entry, reply);
            return;
        }
        const { code, message, environment } = reply;
        if (code === "timeout" || code === "failed" || code === "cancelled") {
            this.failed(entry, message, environment);
            return;
        }
        this.pause(entry, code, pauseReason(entry.record.id, code, message), environment);
    }

    private polled(entry: Entry, reply: WatchPolled): void {
        const state = stateText(reply.state);
        if (state === undefined) {
            this.failed(entry, "its saved state is too large", reply.environment);
            return;
        }
        const at = this.at();
        const { update, done, environment, title } = reply;
        const change: Change = {
            environment,
            title,
            polls: entry.record.polls + 1,
            errors: 0,
            lastPollAt: at,
            lastError: undefined,
            ...(update === undefined ? {} : { lastUpdate: { at, summary: update.summary } }),
        };
        const events: WatchEvent[] = update === undefined ? [] : [{ at, type: "update", update }];
        if (done === undefined) {
            this.save(entry, change, { events, state });
            if (reply.nextPollMs !== undefined) entry.nextPollMs = this.nowMs + this.delay(reply.nextPollMs);
        } else this.finish(entry, done, change, events);
    }

    /** A poll that went wrong. It counts as one, and the third in a row pauses the watch. */
    private failed(entry: Entry, message: string, environment?: string): void {
        const at = this.at();
        const said = message.slice(0, MAX_REASON);
        const errors = entry.record.errors + 1;
        const change: Change = {
            polls: entry.record.polls + 1,
            errors,
            lastPollAt: at,
            lastError: said,
            ...(environment === undefined ? {} : { environment }),
        };
        const event: WatchEvent = { at, type: "error", message: said, errors };
        if (errors < MAX_ERRORS) {
            this.save(entry, change, { events: [event] });
            return;
        }
        const reason = pauseReason(entry.record.id, "errors", `${errors} polls in a row failed; the last one: ${said}`);
        this.pause(entry, "errors", reason, environment, change, [event]);
    }

    // ---- changes ---------------------------------------------------------------------------------------------------

    private pause(
        entry: Entry,
        code: WatchPauseCode,
        reason: string,
        environment?: string,
        change: Change = {},
        events: readonly WatchEvent[] = [],
    ): void {
        const at = this.at();
        entry.polling?.abort();
        entry.polling = undefined;
        this.save(
            entry,
            {
                ...change,
                status: "paused",
                paused: { at, code, reason },
                ...(environment === undefined ? {} : { environment }),
            },
            { events: [...events, { at, type: "paused", code, reason }] },
        );
        this.log(entry.record.id, `paused (${code})`);
    }

    private finish(entry: Entry, result: WatchResult, change: Change = {}, events: readonly WatchEvent[] = []): void {
        const at = this.at();
        const { id } = entry.record;
        // Told first that it is over, so that an answer that comes now is too late.
        entry.polling?.abort();
        entry.polling = undefined;
        this.save(
            entry,
            { ...change, status: "done", paused: undefined, endedAt: at, result },
            { events: [...events, { at, type: "done", result }] },
        );
        this.entries.delete(id);
        this.options.store.forget(id);
        this.log(id, `ended (${result.outcome}) after ${entry.record.polls} polls`);
    }

    /** Writes a change, then makes it the watch's record: one that could not be written did not happen. */
    private save(entry: Entry, change: Change, kept: Parameters<WatchStore["save"]>[1]): void {
        const next = { ...entry.record, ...change, updatedAt: this.at() } as WatchRecord;
        this.options.store.save(next, kept);
        entry.record = next;
    }
}
