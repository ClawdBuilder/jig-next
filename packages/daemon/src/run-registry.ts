// The daemon's runs: one in memory, each persisted whole to `<stateDir>/runs/<runId>.json` at every change. The daemon
// lock makes this process the only writer, so the map is the truth and the files are its copy for a restart and for the
// light readers. Exclusivity is a check of the map under one async lock: no lock files, which would be a second truth
// that goes stale. Not covered: an agent a person started by hand on the same ticket or checkout, which Jig cannot see.
import { privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { ticketLockId } from "@clawdbuilder/jig-protocol";
import type { ActorRef, RunRecord, RunWake, TicketRef } from "@clawdbuilder/jig-protocol";
import { RunRefusal } from "./run-refusal.ts";
import { isActiveRun, newestFirst, readRunRecords, RUNS_DIR, runRecordFile } from "./runs-files.ts";

/** Runs one task at a time, in the order they came. */
export class Mutex {
    private tail: Promise<unknown> = Promise.resolve();

    run<T>(task: () => Promise<T> | T): Promise<T> {
        const result = this.tail.then(task);
        this.tail = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    }
}

export interface Reservation {
    runId: string;
    agent: string;
    ticket: TicketRef;
    repo: string;
    profile: Readonly<Record<string, string>>;
    startedBy: ActorRef;
    branch?: string;
    resumedFrom?: string;
    wake?: RunWake;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
/** What a change may set: everything but the identity. */
export type RunPatch = Partial<Omit<Mutable<RunRecord>, "version" | "runId" | "createdAt" | "ticket" | "ticketLock">>;

export class RunRegistry {
    readonly mutex = new Mutex();
    private readonly runs = new Map<string, RunRecord>();
    private readonly stateDir: string;
    private readonly maxConcurrent: number;
    private readonly now: () => Date;

    constructor(stateDir: string, maxConcurrent: number, now: () => Date) {
        this.stateDir = stateDir;
        this.maxConcurrent = maxConcurrent;
        this.now = now;
    }

    /** Reads what an earlier daemon left. Returns the runs that had not ended. */
    load(): RunRecord[] {
        privateDirIn(this.stateDir, RUNS_DIR);
        for (const record of readRunRecords(this.stateDir)) this.runs.set(record.runId, record);
        return this.active();
    }

    get(runId: string): RunRecord | undefined {
        return this.runs.get(runId);
    }

    /** Every run, newest first. */
    all(): RunRecord[] {
        return [...this.runs.values()].sort(newestFirst);
    }

    active(): RunRecord[] {
        return this.all().filter(isActiveRun);
    }

    /** Why a run on this ticket in this checkout cannot start now, or undefined. */
    busy(ticket: TicketRef, repo: string): RunRefusal | undefined {
        const lock = ticketLockId(ticket);
        const active = this.active();
        const sameTicket = active.find((run) => run.ticketLock === lock);
        if (sameTicket !== undefined) {
            return new RunRefusal("ticket-busy", `ticket ${ticket.key} already has a run (${sameTicket.runId})`);
        }
        const sameRepo = active.find((run) => run.repo === repo);
        if (sameRepo !== undefined) {
            return new RunRefusal(
                "repo-busy",
                `${repo} already has a run (${sameRepo.runId}, ticket ${sameRepo.ticket.key}): use a worktree of its own`,
            );
        }
        if (active.length >= this.maxConcurrent) {
            return new RunRefusal(
                "at-capacity",
                `${active.length} of ${this.maxConcurrent} runs are going (daemon.runs.maxConcurrent); stop one or wait`,
            );
        }
        return undefined;
    }

    /** Takes the ticket and the checkout for a new run, which starts as `starting`. Call it under `mutex`. */
    reserve(input: Reservation): RunRecord {
        const problem = this.busy(input.ticket, input.repo);
        if (problem !== undefined) throw problem;
        const at = this.now().toISOString();
        const record: RunRecord = {
            version: 1,
            runId: input.runId,
            agent: input.agent,
            ticket: input.ticket,
            ticketLock: ticketLockId(input.ticket),
            repo: input.repo,
            profile: { ...input.profile },
            status: "starting",
            createdAt: at,
            updatedAt: at,
            startedBy: input.startedBy,
            ...(input.branch === undefined ? {} : { branch: input.branch }),
            ...(input.resumedFrom === undefined ? {} : { resumedFrom: input.resumedFrom }),
            ...(input.wake === undefined ? {} : { wake: input.wake }),
        };
        this.persist(record);
        return record;
    }

    /** Changes a run that has not ended, and writes it. An ended run never changes again: it is returned as it is. */
    update(runId: string, patch: RunPatch): RunRecord | undefined {
        const current = this.runs.get(runId);
        if (current === undefined || !isActiveRun(current)) return current;
        const next = { ...current, ...patch, updatedAt: this.now().toISOString() } as RunRecord;
        this.persist(next);
        return next;
    }

    private persist(record: RunRecord): void {
        replacePrivateFile(runRecordFile(this.stateDir, record.runId), `${JSON.stringify(record, null, 4)}\n`);
        this.runs.set(record.runId, record);
    }
}
