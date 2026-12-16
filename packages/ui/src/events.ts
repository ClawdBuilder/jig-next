// The live stream: `GET /api/events` as `text/event-stream`, read by the page with `fetch` (not `EventSource`, which
// cannot send the `Authorization` header). There is no file watcher: while at least one page listens, the source's
// revision is read every poll, and an `update` event names the sections whose fingerprint changed. The approvals are
// read about once a second, since a question that waits for the person should not wait for the next poll. With no page
// listening there is no timer at all, and no timer ever keeps the process alive.
import type { ServerResponse } from "node:http";
import { SECURITY_HEADERS } from "./http.ts";
import type { UiRevision, UiSource, UiSourceSection } from "./types.ts";

export const DEFAULT_POLL_MS = 1500;
/** How often the approvals' fingerprint is read, at most. */
export const APPROVALS_POLL_MS = 1000;
const HEARTBEAT_MS = 15_000;
const SECTIONS: readonly UiSourceSection[] = ["tickets", "trace", "status", "runs"];

export class EventHub {
    private readonly listeners = new Set<ServerResponse>();
    private readonly source: UiSource;
    private readonly pollMs: number;
    /** The fingerprint of the approvals, when this workbench has them. A cheap read of a few files. */
    private readonly approvals: (() => string) | undefined;
    private poll: ReturnType<typeof setInterval> | undefined;
    private approvalsPoll: ReturnType<typeof setInterval> | undefined;
    private heartbeat: ReturnType<typeof setInterval> | undefined;
    private last: UiRevision | undefined;
    private lastApprovals: string | undefined;
    private busy = false;

    public constructor(source: UiSource, pollMs: number = DEFAULT_POLL_MS, approvals?: () => string) {
        this.source = source;
        this.pollMs = pollMs;
        this.approvals = approvals;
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
        if (this.approvals !== undefined) {
            this.tickApprovals();
            this.approvalsPoll = setInterval(() => this.tickApprovals(), Math.min(this.pollMs, APPROVALS_POLL_MS));
            this.approvalsPoll.unref();
        }
        this.heartbeat = setInterval(() => this.broadcast(": heartbeat\n\n"), HEARTBEAT_MS);
        this.heartbeat.unref();
    }

    private stopTimers(): void {
        if (this.poll !== undefined) clearInterval(this.poll);
        if (this.approvalsPoll !== undefined) clearInterval(this.approvalsPoll);
        if (this.heartbeat !== undefined) clearInterval(this.heartbeat);
        this.poll = undefined;
        this.approvalsPoll = undefined;
        this.heartbeat = undefined;
        this.last = undefined;
        this.lastApprovals = undefined;
    }

    private broadcast(text: string): void {
        for (const res of this.listeners) res.write(text);
    }

    private tickApprovals(): void {
        if (this.approvals === undefined) return;
        try {
            const next = this.approvals();
            const before = this.lastApprovals;
            this.lastApprovals = next;
            if (before !== undefined && before !== next) {
                this.broadcast(`event: update\ndata: ${JSON.stringify({ sections: ["approvals"] })}\n\n`);
            }
        } catch {
            // A fingerprint that cannot be read now is read again at the next poll.
        }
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
