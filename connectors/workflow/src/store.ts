// A ticket's workflow state: one file, `<stateDir>/workflows/<KEY>/workflow.json`, written by this connector alone and
// guarded from the agent's file tools. It holds the stage and each piece of evidence with the commit or the text it is
// about, so a result stops counting when either changes. The workflow's definition is not copied: the name points at it.
import { createPrivateFile, privateDirIn, replacePrivateFile } from "@clawdbuilder/jig-policy";
import { isObject } from "@clawdbuilder/jig-runtime";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { acquireFileLock } from "./lock.ts";

export const WORKFLOWS_DIR = "workflows";
export const STATE_FILE = "workflow.json";
export const HISTORY_DIR = "workflow-history";
const MAX_STATE_BYTES = 1024 * 1024;
const MAX_HISTORY = 200;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export interface TestRecord {
    /** The full commit HEAD was at when the run began. */
    head: string;
    passed: boolean;
    exitCode: number | null;
    command: string;
    ranAt: string;
    /** One line: how it ended, and where it ran. */
    summary: string;
    /** The tree had no changes, tracked or untracked, when the run began. */
    clean: boolean;
    sandboxed: boolean;
    /** Lines in the output Jig kept from the run (the tail of a long one); 0 when it printed nothing. Absent in older
     *  records. */
    outputLines?: number;
    /** The JDK a Gradle build was given, or why it was left alone. */
    java?: string;
}

/** A person's approval of a repository's change, at the exact commit they were shown. */
export interface ReviewRecord {
    head: string;
    branch?: string;
    at: string;
    /** Where the approval came from, when it was not `workflow review`: the review page's approval. */
    summary?: string;
}

/** Where a scenario result came from. */
export type ScenarioSource = "agent" | "person" | "tool";

export interface ScenarioRecord {
    status: "pass" | "fail" | "waived";
    /** The hash of the scenario's text when it was recorded: an edited scenario needs a new result. */
    hash: string;
    /** For a pass: what was observed. */
    evidence?: string;
    /** For a waiver: the person's reason. */
    reason?: string;
    at: string;
    /** The path that recorded the result, set by Jig; absent in older records. */
    source?: ScenarioSource;
    /** Each bound repository's HEAD when the result was recorded; absent in older records. */
    heads?: Record<string, string>;
}

/** The last reading of a repository's pull request. */
export interface PullRequestReading {
    at: string;
    branch: string;
    /** The local HEAD when it was read. */
    head: string;
    pr?: { number: number; state: string; isDraft: boolean; url: string; headRefOid: string; mergedAt?: string };
    checks?: { pass: number; fail: number; pending: number; skipped?: number; total: number };
    /** Why there is no reading, when there is none. */
    error?: string;
}

/**
 * The ticket's status as the issue tracker last said it. `name` and `category` are from the last read that worked, `at` is
 * when; a read that fails keeps them and sets `error`, so the workbench can still show them with their age. The category's
 * key is what a condition compares: status names differ by site, categories do not.
 */
export interface TicketStatusReading {
    at: string;
    name: string;
    category: string;
    error?: string;
}

/** One call a stage's `onStart` made, and how it ended. `text` is one short line the runtime had already cleaned. */
export interface OnStartResult {
    tool: string;
    action: string;
    outcome: "ran" | "refused" | "declined" | "failed" | "skipped";
    text: string;
}

/** What the calls of a stage's `onStart` came to, the last time a ticket entered it. */
export interface OnStartRun {
    stage: string;
    at: string;
    results: OnStartResult[];
}

export interface Move {
    at: string;
    via: "start" | "advance" | "back";
    from: string | null;
    to: string;
}

export interface WorkflowState {
    version: 1;
    ticket: string;
    workflow: string;
    startedAt: string;
    stage: string;
    stageSince: string;
    /** The SHA-256 of `notes.md` when the stage began; null when there was none. */
    notesAtStage: string | null;
    /** The real paths of the bound repositories. */
    repos: string[];
    planApproved?: { fingerprint: string; at: string; scenarios: number };
    tests: Record<string, TestRecord>;
    reviews: Record<string, ReviewRecord>;
    scenarios: Record<string, ScenarioRecord>;
    pullRequests: Record<string, PullRequestReading>;
    /** Absent until a read has worked, and in files written before this field. */
    ticketStatus?: TicketStatusReading;
    /** Absent until a stage with `onStart` calls has been entered, and in files written before this field. */
    onStart?: OnStartRun;
    history: Move[];
}

export type ReadState =
    | { kind: "none" }
    | { kind: "state"; state: WorkflowState }
    | { kind: "invalid"; problem: string; file: string };

export function ticketDir(stateDir: string, ticket: string): string {
    return path.join(stateDir, WORKFLOWS_DIR, ticket);
}

export function statePath(stateDir: string, ticket: string): string {
    return path.join(ticketDir(stateDir, ticket), STATE_FILE);
}

export function newState(input: {
    ticket: string;
    workflow: string;
    stage: string;
    notes: string | null;
    now: Date;
}): WorkflowState {
    const at = input.now.toISOString();
    return {
        version: 1,
        ticket: input.ticket,
        workflow: input.workflow,
        startedAt: at,
        stage: input.stage,
        stageSince: at,
        notesAtStage: input.notes,
        repos: [],
        tests: {},
        reviews: {},
        scenarios: {},
        pullRequests: {},
        history: [{ at, via: "start", from: null, to: input.stage }],
    };
}

// ---- reading ------------------------------------------------------------------------------------------------------

const str = (value: unknown): value is string => typeof value === "string";
const commit = (value: unknown): value is string => str(value) && COMMIT.test(value);

/** The entries of a record whose value `keep` reads; the others are dropped. */
function entries<T>(raw: unknown, keep: (value: Record<string, unknown>) => T | undefined): Record<string, T> {
    const out: Record<string, T> = {};
    if (!isObject(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
        const kept = isObject(value) ? keep(value) : undefined;
        if (kept !== undefined) out[key] = kept;
    }
    return out;
}

function testOf(raw: Record<string, unknown>): TestRecord | undefined {
    if (!commit(raw.head) || typeof raw.passed !== "boolean" || !str(raw.command) || !str(raw.ranAt)) return undefined;
    return {
        head: raw.head,
        passed: raw.passed,
        exitCode: typeof raw.exitCode === "number" ? raw.exitCode : null,
        command: raw.command,
        ranAt: raw.ranAt,
        summary: str(raw.summary) ? raw.summary : "",
        clean: raw.clean === true,
        sandboxed: raw.sandboxed === true,
        ...(typeof raw.outputLines === "number" && Number.isInteger(raw.outputLines) && raw.outputLines >= 0
            ? { outputLines: raw.outputLines }
            : {}),
        ...(str(raw.java) ? { java: raw.java } : {}),
    };
}

function reviewOf(raw: Record<string, unknown>): ReviewRecord | undefined {
    if (!commit(raw.head) || !str(raw.at)) return undefined;
    return {
        head: raw.head,
        at: raw.at,
        ...(str(raw.branch) ? { branch: raw.branch } : {}),
        ...(str(raw.summary) ? { summary: raw.summary } : {}),
    };
}

const SCENARIO_SOURCES: readonly string[] = ["agent", "person", "tool"];

function headsOf(raw: unknown): Record<string, string> | undefined {
    if (!isObject(raw)) return undefined;
    const heads: Record<string, string> = {};
    for (const [root, head] of Object.entries(raw)) {
        if (root !== "" && commit(head)) heads[root] = head;
    }
    return heads;
}

function scenarioOf(raw: Record<string, unknown>): ScenarioRecord | undefined {
    if (!["pass", "fail", "waived"].includes(String(raw.status)) || !str(raw.hash) || !str(raw.at)) return undefined;
    const source =
        str(raw.source) && SCENARIO_SOURCES.includes(raw.source) ? (raw.source as ScenarioSource) : undefined;
    const heads = headsOf(raw.heads);
    return {
        status: raw.status as ScenarioRecord["status"],
        hash: raw.hash,
        at: raw.at,
        ...(str(raw.evidence) ? { evidence: raw.evidence } : {}),
        ...(str(raw.reason) ? { reason: raw.reason } : {}),
        ...(source === undefined ? {} : { source }),
        ...(heads === undefined ? {} : { heads }),
    };
}

function countsOf(raw: unknown): PullRequestReading["checks"] {
    if (!isObject(raw)) return undefined;
    const { pass, fail, pending, total, skipped } = raw;
    const numbers = [pass, fail, pending, total].every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0);
    if (!numbers) return undefined;
    const skip =
        skipped === undefined
            ? undefined
            : typeof skipped === "number" && Number.isInteger(skipped) && skipped >= 0
              ? skipped
              : null;
    if (skip === null) return undefined;
    return {
        pass: pass as number,
        fail: fail as number,
        pending: pending as number,
        ...(skip === undefined ? {} : { skipped: skip }),
        total: total as number,
    };
}

/** What a tracker's text field may hold: it reaches the workbench and a message, so it is one short line. */
const MAX_STATUS_TEXT = 200;
const shortText = (value: unknown): value is string =>
    str(value) && value !== "" && value.length <= MAX_STATUS_TEXT && !/[\u0000-\u001f\u007f]/.test(value);

function ticketStatusOf(raw: unknown): TicketStatusReading | undefined {
    if (!isObject(raw) || !str(raw.at) || !shortText(raw.name) || !shortText(raw.category)) return undefined;
    return {
        at: raw.at,
        name: raw.name,
        category: raw.category,
        ...(shortText(raw.error) ? { error: raw.error } : {}),
    };
}

const OUTCOMES: readonly string[] = ["ran", "refused", "declined", "failed", "skipped"];

function onStartOf(raw: unknown): OnStartRun | undefined {
    if (!isObject(raw) || !shortText(raw.stage) || !str(raw.at) || !Array.isArray(raw.results)) return undefined;
    const results = raw.results.flatMap((entry): OnStartResult[] =>
        isObject(entry) &&
        shortText(entry.tool) &&
        shortText(entry.action) &&
        OUTCOMES.includes(String(entry.outcome)) &&
        str(entry.text) &&
        entry.text.length <= MAX_STATUS_TEXT
            ? [
                  {
                      tool: entry.tool,
                      action: entry.action,
                      outcome: entry.outcome as OnStartResult["outcome"],
                      text: entry.text,
                  },
              ]
            : [],
    );
    return { stage: raw.stage, at: raw.at, results };
}

function readingOf(raw: Record<string, unknown>): PullRequestReading | undefined {
    if (!str(raw.at) || !str(raw.branch) || !str(raw.head)) return undefined;
    const { pr } = raw;
    const checks = countsOf(raw.checks);
    return {
        at: raw.at,
        branch: raw.branch,
        head: raw.head,
        ...(isObject(pr) && typeof pr.number === "number" && str(pr.state) && str(pr.url) && str(pr.headRefOid)
            ? {
                  pr: {
                      number: pr.number,
                      state: pr.state,
                      isDraft: pr.isDraft === true,
                      url: pr.url,
                      headRefOid: pr.headRefOid,
                      ...(str(pr.mergedAt) ? { mergedAt: pr.mergedAt } : {}),
                  },
              }
            : {}),
        ...(checks === undefined ? {} : { checks }),
        ...(str(raw.error) ? { error: raw.error } : {}),
    };
}

/** The state, or why it is not one. A malformed entry of a collection is dropped and the rest kept. */
function normalize(raw: unknown, ticket: string): WorkflowState | string {
    if (!isObject(raw)) return "not a JSON object";
    if (raw.version !== 1) return `version ${JSON.stringify(raw.version)} is not one this connector reads`;
    for (const key of ["workflow", "startedAt", "stage", "stageSince"] as const) {
        if (!str(raw[key])) return `${key} is missing`;
    }
    if (raw.ticket !== ticket) return `it is the state of ${JSON.stringify(raw.ticket)}, not ${ticket}`;
    const plan = raw.planApproved;
    const status = ticketStatusOf(raw.ticketStatus);
    const onStart = onStartOf(raw.onStart);
    return {
        version: 1,
        ticket,
        workflow: raw.workflow as string,
        startedAt: raw.startedAt as string,
        stage: raw.stage as string,
        stageSince: raw.stageSince as string,
        notesAtStage: str(raw.notesAtStage) ? raw.notesAtStage : null,
        repos: Array.isArray(raw.repos) ? raw.repos.filter((repo) => str(repo) && path.isAbsolute(repo)) : [],
        ...(isObject(plan) && str(plan.fingerprint) && str(plan.at) && typeof plan.scenarios === "number"
            ? { planApproved: { fingerprint: plan.fingerprint, at: plan.at, scenarios: plan.scenarios } }
            : {}),
        tests: entries(raw.tests, testOf),
        reviews: entries(raw.reviews, reviewOf),
        scenarios: entries(raw.scenarios, scenarioOf),
        pullRequests: entries(raw.pullRequests, readingOf),
        ...(status === undefined ? {} : { ticketStatus: status }),
        ...(onStart === undefined ? {} : { onStart }),
        history: Array.isArray(raw.history)
            ? raw.history.flatMap((move): Move[] =>
                  isObject(move) &&
                  str(move.at) &&
                  str(move.to) &&
                  ["start", "advance", "back"].includes(String(move.via))
                      ? [
                            {
                                at: move.at,
                                via: move.via as Move["via"],
                                from: str(move.from) ? move.from : null,
                                to: move.to,
                            },
                        ]
                      : [],
              )
            : [],
    };
}

export function readState(stateDir: string, ticket: string): ReadState {
    const file = statePath(stateDir, ticket);
    let raw: unknown;
    try {
        if (statSync(file).size > MAX_STATE_BYTES)
            return { kind: "invalid", file, problem: "it is larger than it can be" };
        raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
        return { kind: "invalid", file, problem: `it cannot be read (${(error as Error).message.split("\n")[0]})` };
    }
    const state = normalize(raw, ticket);
    return typeof state === "string" ? { kind: "invalid", file, problem: state } : { kind: "state", state };
}

/** The tickets that have a state file, sorted. */
export function tickets(stateDir: string): string[] {
    try {
        return readdirSync(path.join(stateDir, WORKFLOWS_DIR))
            .filter((name) => !name.startsWith("."))
            .sort();
    } catch {
        return [];
    }
}

// ---- writing ------------------------------------------------------------------------------------------------------

/** Thrown by `updateState` when the ticket has no valid state to change. */
export class StateMissingError extends Error {}

export function stateLockPath(stateDir: string, ticket: string): string {
    return path.join(ticketDir(stateDir, ticket), ".lock");
}

/** Runs a short synchronous change under the ticket's lock. Nothing inside may await. */
export function withStateLock<T>(stateDir: string, ticket: string, run: () => T): T {
    privateDirIn(stateDir, WORKFLOWS_DIR, ticket);
    const lock = acquireFileLock(stateLockPath(stateDir, ticket), `the workflow state of ${ticket}`);
    try {
        return run();
    } finally {
        lock.release();
    }
}

/**
 * Changes the state as it is on disk now, under the ticket's lock. `change` returning false skips the write. Throws
 * `StateMissingError` when there is no valid state; callers that must not overwrite newer data reread inside `change`.
 */
export function updateState(
    stateDir: string,
    ticket: string,
    change: (state: WorkflowState) => boolean | void,
): WorkflowState {
    let directory = false;
    try {
        directory = statSync(ticketDir(stateDir, ticket)).isDirectory();
    } catch {
        // No ticket folder yet: there is no state to change.
    }
    if (!directory) {
        throw new StateMissingError(`the workflow state of ${ticket} changed while the call ran; call it again`);
    }
    return withStateLock(stateDir, ticket, () => {
        const read = readState(stateDir, ticket);
        if (read.kind !== "state") {
            throw new StateMissingError(`the workflow state of ${ticket} changed while the call ran; call it again`);
        }
        if (change(read.state) !== false) writeState(stateDir, read.state);
        return read.state;
    });
}

/** Writes the state through a temporary file and a rename, private: a crash leaves the old state or the new. */
export function writeState(stateDir: string, state: WorkflowState): void {
    privateDirIn(stateDir, WORKFLOWS_DIR, state.ticket);
    const trimmed = { ...state, history: state.history.slice(-MAX_HISTORY) };
    replacePrivateFile(statePath(stateDir, state.ticket), `${JSON.stringify(trimmed, null, 2)}\n`);
}

/** Keeps the state that is being replaced, as it was on disk, in the ticket's history folder. Returns the file. */
export function archiveState(stateDir: string, ticket: string, now: Date): string {
    const folder = privateDirIn(stateDir, WORKFLOWS_DIR, ticket, HISTORY_DIR);
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const file = path.join(folder, `${stamp}.json`);
    createPrivateFile(file, readFileSync(statePath(stateDir, ticket), "utf8"));
    return file;
}

/** What replacing a state would set aside, as short phrases, for the question and the refusal. */
export function whatIsKept(state: WorkflowState): string[] {
    const kept = [`the stage (${state.stage})`];
    if (state.planApproved !== undefined) kept.push("the plan approval");
    const counts: Array<[number, string]> = [
        [state.repos.length, "bound repository"],
        [Object.keys(state.tests).length, "test result"],
        [Object.keys(state.reviews).length, "review"],
        [Object.keys(state.scenarios).length, "scenario result"],
    ];
    for (const [n, what] of counts) if (n > 0) kept.push(`${n} ${what}${n === 1 ? "" : "s"}`);
    return kept;
}
