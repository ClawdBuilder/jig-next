// One runtime's review session: the review that is open, its rounds, the local server that shows it, and the wait inside a
// `review start` call. What the person does in the page (comments, an approval, a passkey change, closing the page) wakes
// the wait, which then tells the agent. The record is written after every change, so `status` and the page agree.
import { JIG_EVENTS } from "@clawdbuilder/jig-protocol";
import type { JigApi, ReviewApprovedEvent } from "@clawdbuilder/jig-protocol";
import { passkeysFile, PasskeyStore } from "@clawdbuilder/jig-runtime";
import { createHash, randomBytes } from "node:crypto";
import { ApprovalError, ApprovalService } from "./approval.ts";
import type { PendingPasskey } from "./approval.ts";
import { filesOfDiff, trackedClean } from "./git.ts";
import { HttpError } from "./http.ts";
import { collect, sameCoverage } from "./scope.ts";
import type { Collected, ScopeRequest } from "./scope.ts";
import { ReviewServer } from "./server.ts";
import type { SubmittedComment, SubmitMode } from "./server.ts";
import { ReviewStore } from "./store.ts";
import type { ReviewComment, ReviewRecord, ReviewResolution } from "./types.ts";

/** Opens an address in the person's browser; true when the opener took it. `cwd` is the call's folder, where no opener is
 *  looked for. */
export type Opener = (url: string, cwd: string) => Promise<boolean>;

export type Outcome =
    | { kind: "comments"; comments: ReviewComment[] }
    | { kind: "approved" }
    | { kind: "page-approved" }
    | { kind: "passkey"; change: PendingPasskey }
    | { kind: "page-closed" }
    | { kind: "ended" };

export interface SessionDeps {
    jig: () => JigApi;
    stateDir: string;
    now: () => Date;
    /** How long every open page may stay closed before a waiting `start` says the person closed it. */
    pageGoneMs: number;
}

interface Active {
    record: ReviewRecord;
    /** What the review covers, with its scope decided: collected again when the person approves. */
    request: ScopeRequest;
    coverage: Omit<Collected, "diff">;
}

export interface Round {
    record: ReviewRecord;
    /** A new review, or a new round of the open one. */
    fresh: boolean;
}

export type ResolutionInput = Omit<ReviewResolution, "id" | "commentIds" | "createdAt">;

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export class ReviewSession {
    public readonly store: ReviewStore;
    public readonly approval: ApprovalService;
    private readonly deps: SessionDeps;
    private server: ReviewServer | undefined;
    private active: Active | undefined;
    private wake: (() => void) | undefined;
    private reportedPageApproval: string | undefined;
    private reportedPasskey: string | undefined;
    private hadPage = false;
    private pageGone = false;
    private pageGoneTimer: ReturnType<typeof setTimeout> | undefined;

    public constructor(deps: SessionDeps) {
        this.deps = deps;
        this.store = new ReviewStore(deps.stateDir);
        const passkeys = new PasskeyStore(passkeysFile(deps.stateDir));
        this.approval = new ApprovalService(
            {
                current: () => this.current(),
                approved: (review, fingerprint) => this.approved(review, fingerprint),
                pageApproved: (review) => this.pageApproved(review),
                passkeyPending: () => this.kick(),
                changed: () => this.changed(),
            },
            passkeys,
            () => this.server?.origins() ?? [],
            () => deps.now().getTime(),
        );
    }

    public current(): ReviewRecord | undefined {
        return this.active?.record;
    }

    public openPages(): number {
        return this.server?.openPages() ?? 0;
    }

    // ---- rounds ----------------------------------------------------------------------------------------------------

    /**
     * Makes the round a `start` shows: a new review when none is open or the open one covers something else, a new round
     * when the code moved or the agent answered, and the open round as it is otherwise.
     */
    public round(collected: Collected, request: ScopeRequest): Round {
        const now = this.deps.now().toISOString();
        const hash = sha256(collected.diff);
        const open = this.active;
        if (open !== undefined && sameCoverage(open.coverage, collected) && open.record.status !== "abandoned") {
            const record = open.record;
            // Comments the agent has not seen come first: the round moves on once it has answered them.
            const unreported = record.comments.some((c) => c.status === "submitted" && c.reportedAt === undefined);
            const moved = record.iterations.at(-1)?.diffHash !== hash;
            const answered = record.status === "awaiting-agent";
            if (unreported || (!moved && !answered)) return { record, fresh: false };
            this.addIteration(record, collected, hash, now);
            delete record.approval;
            delete record.approvedAt;
            delete record.covered;
            delete record.pageApprovedAt;
            record.status = "awaiting-review";
            this.save(record);
            // An open tab stays on the same URL. It needs a new event after the answer to show this round.
            this.server?.publish("review-updated");
            return { record, fresh: true };
        }
        if (open !== undefined) this.end(open.record);
        const record: ReviewRecord = {
            id: `${now.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`,
            headSha: "",
            fileScope: collected.scope,
            ...(collected.ticket === undefined ? {} : { ticket: collected.ticket }),
            ...(collected.path === undefined ? {} : { folder: collected.path }),
            repos: [],
            status: "awaiting-review",
            createdAt: now,
            updatedAt: now,
            comments: [],
            resolutions: [],
            iterations: [],
        };
        this.addIteration(record, collected, hash, now);
        const { diff: _diff, ...coverage } = collected;
        this.active = { record, request: { ...request, scope: collected.scope }, coverage };
        this.reportedPageApproval = undefined;
        this.save(record);
        return { record, fresh: true };
    }

    private addIteration(record: ReviewRecord, collected: Collected, hash: string, now: string): void {
        record.repos = collected.repos;
        const many = collected.repos.length > 1;
        const only = collected.repos[0];
        record.headSha = many ? (collected.ticket ?? "workspace") : (only?.head ?? "no commit");
        if (many) record.heads = collected.repos.map((r) => `${r.name}@${r.head?.slice(0, 12) ?? "none"}`).join(", ");
        else delete record.heads;
        record.iterations.push({
            id: record.iterations.length + 1,
            createdAt: now,
            diff: collected.diff,
            diffHash: hash,
            submittedCommentIds: [],
            resolutionIds: [],
        });
    }

    // ---- the server and the page -----------------------------------------------------------------------------------

    /** Starts the server when it is not running, and returns the address to open the review's page at, with a one-time
     *  token. The address goes to the browser opener and nowhere else. */
    public async pageAddress(record: ReviewRecord): Promise<string> {
        if (this.server === undefined) {
            this.server = new ReviewServer(
                {
                    current: () => this.current(),
                    byId: (id) => (id === this.active?.record.id ? this.active.record : this.store.load(id)),
                    list: () => this.store.list(),
                    settings: () => this.store.settings(),
                    updateSettings: (change) => this.store.saveSettings({ ...this.store.settings(), ...change }),
                    submit: (comments, mode) => this.submit(comments, mode),
                    approval: this.approval,
                    pagesChanged: (count) => this.pagesChanged(count),
                },
                () => this.deps.now().getTime(),
            );
        }
        await this.server.start();
        return this.server.bootUrl(`/review/${record.id}/files`);
    }

    private changed(): void {
        this.server?.publish("review-updated");
        this.kick();
    }

    private kick(): void {
        const wake = this.wake;
        this.wake = undefined;
        wake?.();
    }

    private pagesChanged(count: number): void {
        if (this.pageGoneTimer !== undefined) clearTimeout(this.pageGoneTimer);
        this.pageGoneTimer = undefined;
        if (count > 0) {
            this.hadPage = true;
            this.pageGone = false;
            return;
        }
        if (!this.hadPage) return;
        this.pageGoneTimer = setTimeout(() => {
            this.pageGone = true;
            this.kick();
        }, this.deps.pageGoneMs);
        this.pageGoneTimer.unref();
    }

    // ---- what the person does --------------------------------------------------------------------------------------

    private submit(comments: SubmittedComment[], _mode: SubmitMode): void {
        const record = this.active?.record;
        if (record === undefined) throw new HttpError(409, "No review is open.");
        if (record.status === "approved" || record.status === "abandoned") {
            throw new HttpError(409, `This review is ${record.status === "approved" ? "approved" : "closed"}.`);
        }
        if (comments.length === 0) throw new HttpError(400, "There is no comment to send.");
        const now = this.deps.now().toISOString();
        const latest = record.iterations.at(-1);
        for (const comment of comments) {
            const id = `c${record.comments.length + 1}`;
            record.comments.push({ ...comment, id, status: "submitted", createdAt: now, submittedAt: now });
            latest?.submittedCommentIds.push(id);
        }
        // Comments are the person's answer to this round: an earlier "approve without a passkey" no longer stands.
        delete record.pageApprovedAt;
        record.status = "awaiting-agent";
        this.save(record);
        this.kick();
    }

    private pageApproved(review: ReviewRecord): void {
        review.pageApprovedAt = this.deps.now().toISOString();
        this.save(review);
    }

    /** Records a verified passkey approval, works out which commits it vouches for, and announces it. */
    private async approved(review: ReviewRecord, fingerprint: string): Promise<void> {
        const open = this.active;
        if (open === undefined || open.record !== review) throw new ApprovalError(409, "No review is open.");
        const covered = review.fileScope === "branch" ? await this.coveredNow(open) : {};
        const at = this.deps.now().toISOString();
        review.status = "approved";
        review.approval = { method: "passkey", at, fingerprint };
        review.approvedAt = at;
        review.covered = covered;
        delete review.pageApprovedAt;
        this.save(review);
        const event: ReviewApprovedEvent = {
            reviewId: review.id,
            scope: review.fileScope,
            ...(review.ticket === undefined ? {} : { ticket: review.ticket }),
            repos: review.repos.map((repo) => ({ ...repo })),
            covered: { ...covered },
            files: filesOfDiff(review.iterations.at(-1)?.diff ?? ""),
            method: "passkey",
        };
        this.deps.jig().events?.emit(JIG_EVENTS.reviewApproved, event);
        this.changed();
    }

    /**
     * The commits a branch approval vouches for: a repository's HEAD of this round, when the diff collected now is still
     * the one approved, HEAD has not moved, and no tracked change sits beside the commits (one could hide part of them).
     */
    private async coveredNow(open: Active): Promise<Record<string, string>> {
        const record = open.record;
        try {
            const ctx = { jig: this.deps.jig() };
            const now = await collect(ctx, open.request);
            if (sha256(now.diff) !== record.iterations.at(-1)?.diffHash) return {};
            const covered: Record<string, string> = {};
            for (const repo of record.repos) {
                const fresh = now.repos.find((candidate) => candidate.root === repo.root);
                if (repo.head === undefined || fresh?.head !== repo.head) continue;
                if (await trackedClean(ctx, repo.root)) covered[repo.root] = repo.head;
            }
            return covered;
        } catch {
            return {};
        }
    }

    // ---- what the agent does ---------------------------------------------------------------------------------------

    /**
     * Waits until the person does something the agent must hear about, the review ends, or the call is cancelled. What the
     * agent has not heard yet is told at once; otherwise `beforeWaiting` runs once (it opens the page) and the wait begins.
     */
    public async wait(signal: AbortSignal, beforeWaiting?: () => Promise<void>): Promise<Outcome> {
        this.hadPage = this.openPages() > 0;
        this.pageGone = false;
        let ready = beforeWaiting;
        try {
            for (;;) {
                if (signal.aborted) throw signal.reason ?? new Error("review: the call was cancelled");
                const outcome = this.check();
                if (outcome !== undefined) return outcome;
                if (ready !== undefined) {
                    const run = ready;
                    ready = undefined;
                    await run();
                    continue;
                }
                // A waiting tool call needs the server's socket to keep the event loop alive (e.g. while waiting for
                // pageGoneTimer after the last tab closes); once wait() returns, finally unrefs it again.
                this.server?.keepAlive(true);
                await new Promise<void>((resolve) => {
                    const stop = () => resolve();
                    this.wake = () => {
                        signal.removeEventListener("abort", stop);
                        resolve();
                    };
                    signal.addEventListener("abort", stop, { once: true });
                });
            }
        } finally {
            this.wake = undefined;
            this.server?.keepAlive(false);
        }
    }

    /** What the agent has not heard yet, most pressing first. */
    public check(): Outcome | undefined {
        const record = this.active?.record;
        if (record === undefined || record.status === "abandoned") return { kind: "ended" };
        const unreported = record.comments.filter((c) => c.status === "submitted" && c.reportedAt === undefined);
        if (unreported.length > 0) {
            const now = this.deps.now().toISOString();
            for (const comment of unreported) comment.reportedAt = now;
            this.save(record);
            return { kind: "comments", comments: unreported };
        }
        if (record.status === "approved") return { kind: "approved" };
        if (record.pageApprovedAt !== undefined && record.pageApprovedAt !== this.reportedPageApproval) {
            this.reportedPageApproval = record.pageApprovedAt;
            return { kind: "page-approved" };
        }
        const pending = this.approval.pending();
        const key = pending === undefined ? undefined : `${pending.kind}:${pending.fingerprint}:${pending.at}`;
        if (pending !== undefined && key !== this.reportedPasskey) {
            this.reportedPasskey = key;
            return { kind: "passkey", change: pending };
        }
        if (this.pageGone) return { kind: "page-closed" };
        return undefined;
    }

    /** Records the agent's answer to a comment of the open review, and shows it in the page. */
    public resolve(commentId: string, input: ResolutionInput): { resolution: ReviewResolution; open: number } {
        const record = this.active?.record;
        if (record === undefined || record.status === "abandoned") throw new HttpError(409, "No review is open.");
        const comment = record.comments.find((candidate) => candidate.id === commentId);
        if (comment === undefined) {
            const ids = record.comments.map((candidate) => candidate.id).join(", ") || "none";
            throw new HttpError(404, `No comment ${commentId} in this review (comments: ${ids}).`);
        }
        const now = this.deps.now().toISOString();
        const resolution: ReviewResolution = {
            id: `r${record.resolutions.length + 1}`,
            commentIds: [comment.id],
            createdAt: now,
            ...input,
        };
        record.resolutions.push(resolution);
        record.iterations.at(-1)?.resolutionIds.push(resolution.id);
        comment.status = input.kind === "fixed" ? "resolved" : "answered";
        comment.resolutionId = resolution.id;
        this.save(record);
        this.server?.publish("review-updated");
        return { resolution, open: record.comments.filter((c) => c.status === "submitted").length };
    }

    /** Ends the open review (kept as approved when it was), stops the server and wakes any wait. */
    public async close(): Promise<ReviewRecord | undefined> {
        const record = this.active?.record;
        if (record !== undefined) this.end(record);
        this.active = undefined;
        if (this.pageGoneTimer !== undefined) clearTimeout(this.pageGoneTimer);
        this.pageGoneTimer = undefined;
        const server = this.server;
        this.server = undefined;
        await server?.stop();
        this.kick();
        return record;
    }

    private end(record: ReviewRecord): void {
        if (record.status !== "approved") record.status = "abandoned";
        this.save(record);
    }

    private save(record: ReviewRecord): void {
        record.updatedAt = this.deps.now().toISOString();
        this.store.save(record);
    }
}
