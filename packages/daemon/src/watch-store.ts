// Writes the watches: one folder each in `<stateDir>/watches/` (watches-files.ts says what is in it). The daemon lock makes
// this process the only writer.
//
// The order of a change is fixed: the events, then the kind's state, then `watch.json`. A crash in between repeats an
// update at the next poll, since the state that remembers it was not kept. The other order would lose one for good.
import { mkdirSync, unlinkSync } from "node:fs";
import { appendPrivateLine, privateDirIn, removeIfEmpty, replacePrivateFile } from "@clawdbuilder/jig-policy";
import type { WatchEvent, WatchRecord } from "@clawdbuilder/jig-protocol";
import { readPrivateText } from "./files.ts";
import { MAX_EVENTS_BYTES, readWatchRecords, readWatchState, watchFiles, WATCHES_DIR } from "./watches-files.ts";

/** The most events kept of a watch. Past this, or past `MAX_EVENTS_BYTES`, the older ones go, but never the first. */
export const MAX_EVENTS = 500;
/** How much is left after that, so that it is not done again for every event. */
const KEPT_SHARE = 0.75;

export interface WatchChange {
    events?: readonly WatchEvent[];
    /** The kind's state as JSON text (`stateText` of watch-record.ts). Left out: what is there stays. */
    state?: string;
}

function removeQuietly(file: string): void {
    try {
        unlinkSync(file);
    } catch {
        // Not there.
    }
}

/** Deletes a watch's own files and its folder, which stays when something else is in it. `watch.json` goes last, so that a
 *  removal that was cut short is found and finished. */
export function removeWatch(stateDir: string, id: string): void {
    const files = watchFiles(stateDir, id);
    for (const file of [files.events, files.state, files.record]) removeQuietly(file);
    removeIfEmpty(files.dir);
}

interface EventCount {
    lines: number;
    bytes: number;
    /** A crash cut the last line: the next one starts on a line of its own. */
    cut: boolean;
}

export class WatchStore {
    private readonly stateDir: string;
    private readonly counts = new Map<string, EventCount>();

    constructor(stateDir: string) {
        this.stateDir = stateDir;
        privateDirIn(stateDir, WATCHES_DIR);
    }

    /** Every valid watch there is. */
    all(): WatchRecord[] {
        return readWatchRecords(this.stateDir);
    }

    state(id: string): unknown {
        return readWatchState(this.stateDir, id);
    }

    /** Keeps a new watch. Throws when its folder is already there. */
    create(record: WatchRecord, event: WatchEvent): void {
        mkdirSync(watchFiles(this.stateDir, record.id).dir, { mode: 0o700 });
        this.save(record, { events: [event] });
    }

    save(record: WatchRecord, change: WatchChange = {}): void {
        const files = watchFiles(this.stateDir, record.id);
        for (const event of change.events ?? []) this.append(record.id, files.events, event);
        if (change.state !== undefined) replacePrivateFile(files.state, `{"version":1,"state":${change.state}}\n`);
        replacePrivateFile(files.record, `${JSON.stringify(record, null, 4)}\n`);
    }

    /** A watch that ended is not polled again: its state, which nothing cleaned, goes. */
    forget(id: string): void {
        this.counts.delete(id);
        removeQuietly(watchFiles(this.stateDir, id).state);
    }

    private append(id: string, file: string, event: WatchEvent): void {
        const count = this.counts.get(id) ?? this.countOf(file);
        this.counts.set(id, count);
        const line = `${JSON.stringify(event)}\n`;
        const bytes = Buffer.byteLength(line);
        if (count.lines + 1 > MAX_EVENTS || count.bytes + bytes > MAX_EVENTS_BYTES) this.shorten(file, count);
        appendPrivateLine(file, count.cut ? `\n${line}` : line);
        count.lines += 1;
        count.bytes += bytes + (count.cut ? 1 : 0);
        count.cut = false;
    }

    private countOf(file: string): EventCount {
        const text = readPrivateText(file, MAX_EVENTS_BYTES * 2) ?? "";
        return {
            lines: text.split("\n").length - 1,
            bytes: Buffer.byteLength(text),
            cut: text !== "" && !text.endsWith("\n"),
        };
    }

    /** Keeps the first event and the newest ones. */
    private shorten(file: string, count: EventCount): void {
        const [first = "", ...rest] = (readPrivateText(file, MAX_EVENTS_BYTES * 2) ?? "")
            .split("\n")
            .filter((line) => line !== "");
        const kept: string[] = [];
        let bytes = Buffer.byteLength(first) + 1;
        for (const line of rest.reverse()) {
            const size = Buffer.byteLength(line) + 1;
            if (kept.length + 2 > MAX_EVENTS * KEPT_SHARE || bytes + size > MAX_EVENTS_BYTES * KEPT_SHARE) break;
            kept.push(line);
            bytes += size;
        }
        const text = `${[first, ...kept.reverse()].join("\n")}\n`;
        replacePrivateFile(file, text);
        count.lines = kept.length + 1;
        count.bytes = Buffer.byteLength(text);
        count.cut = false;
    }
}
