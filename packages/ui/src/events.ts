// The live stream: `GET /api/events` as `text/event-stream`, read by the page with `fetch` (not `EventSource`, which
// cannot send the `Authorization` header). There is no file watcher: while at least one page listens, the source's
// revision is read every poll, and an `update` event names the sections whose fingerprint changed. With no page
// listening there is no timer at all, and no timer ever keeps the process alive.
import type { ServerResponse } from "node:http";
import { SECURITY_HEADERS } from "./http.ts";
import type { UiRevision, UiSection, UiSource } from "./types.ts";

export const DEFAULT_POLL_MS = 1500;
const HEARTBEAT_MS = 15_000;
const SECTIONS: readonly UiSection[] = ["tickets", "trace", "status"];

export class EventHub {
    private readonly listeners = new Set<ServerResponse>();
    private readonly source: UiSource;
    private readonly pollMs: number;
    private poll: ReturnType<typeof setInterval> | undefined;
    private heartbeat: ReturnType<typeof setInterval> | undefined;
    private last: UiRevision | undefined;
    private busy = false;

    public constructor(source: UiSource, pollMs: number = DEFAULT_POLL_MS) {
        this.source = source;
        this.pollMs = pollMs;
    }

    public count(): number {
        return this.listeners.size;
    }

    /** Whether the poll timer runs: only while a page listens. */
    public polling(): boolean {
        return this.poll !== undefined;
    }

    public add(res: ServerResponse): void {
        res.writeHead(200, {
            ...SECURITY_HEADERS,
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
        });
        res.write("event: connected\ndata: {}\n\n");
        this.listeners.add(res);
        res.on("close", () => this.remove(res));
        if (this.poll === undefined) this.startTimers();
    }

    /** Ends every stream and stops the timers. */
    public close(): void {
        for (const res of this.listeners) res.end();
        this.listeners.clear();
        this.stopTimers();
    }

    private remove(res: ServerResponse): void {
        this.listeners.delete(res);
        if (this.listeners.size === 0) this.stopTimers();
    }

    private startTimers(): void {
        // The baseline is read at once, so a change in the first interval is not missed.
        void this.tick();
        this.poll = setInterval(() => void this.tick(), this.pollMs);
        this.poll.unref();
        this.heartbeat = setInterval(() => this.broadcast(": heartbeat\n\n"), HEARTBEAT_MS);
        this.heartbeat.unref();
    }

    private stopTimers(): void {
        if (this.poll !== undefined) clearInterval(this.poll);
        if (this.heartbeat !== undefined) clearInterval(this.heartbeat);
        this.poll = undefined;
        this.heartbeat = undefined;
        this.last = undefined;
    }

    private broadcast(text: string): void {
        for (const res of this.listeners) res.write(text);
    }

    private async tick(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        try {
            const next = await this.source.revision();
            if (this.poll === undefined && this.listeners.size === 0) return;
            const before = this.last;
            this.last = next;
            if (before === undefined) return;
            const sections = SECTIONS.filter((section) => before[section] !== next[section]);
            if (sections.length > 0) this.broadcast(`event: update\ndata: ${JSON.stringify({ sections })}\n\n`);
        } catch {
            // A revision that cannot be read now is read again at the next poll.
        } finally {
            this.busy = false;
        }
    }
}
