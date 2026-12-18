// Reading the workflow connector's files without loading the connector, which would bring in the runtime: each ticket's
// `<stateDir>/workflows/<KEY>/workflow.json` (the protocol's `WorkflowStateFile`), and the stage names of a workflow's
// definition. Only reading is here, and only what `jig ui` shows. A file that is not what it should be is a problem to
// show, never an error: the connector keeps writing it, and judges it when it reads it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type {
    WorkflowMove,
    WorkflowPullRequestReading,
    WorkflowReviewResult,
    WorkflowScenarioResult,
    WorkflowStateFile,
    WorkflowTestResult,
    WorkflowTicketStatus,
} from "@clawdbuilder/jig-protocol";
import { isRecord } from "./settings.ts";

export const WORKFLOWS_DIR = "workflows";
export const STATE_FILE = "workflow.json";
const MAX_STATE_BYTES = 1024 * 1024;
const MAX_DEFINITION_BYTES = 64 * 1024;
const MAX_LINE = 200;
const WORKFLOW_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const STAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export type StateReading = { state: WorkflowStateFile } | { problem: string } | undefined;

const str = (value: unknown): value is string => typeof value === "string";

function entries<T>(raw: unknown, keep: (value: Record<string, unknown>) => T | undefined): Record<string, T> {
    const out: Record<string, T> = {};
    if (!isRecord(raw)) return out;
    for (const [key, value] of Object.entries(raw)) {
        const kept = isRecord(value) ? keep(value) : undefined;
        if (kept !== undefined) out[key] = kept;
    }
    return out;
}

const testOf = (raw: Record<string, unknown>): WorkflowTestResult | undefined =>
    str(raw.head) && typeof raw.passed === "boolean" && str(raw.command) && str(raw.ranAt)
        ? {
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
          }
        : undefined;

const reviewOf = (raw: Record<string, unknown>): WorkflowReviewResult | undefined =>
    str(raw.head) && str(raw.at)
        ? { head: raw.head, at: raw.at, ...(str(raw.branch) ? { branch: raw.branch } : {}) }
        : undefined;

const SCENARIO_SOURCES: readonly string[] = ["agent", "person", "tool"];
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function headsOf(raw: unknown): Record<string, string> | undefined {
    if (!isRecord(raw)) return undefined;
    const heads: Record<string, string> = {};
    for (const [root, head] of Object.entries(raw)) {
        if (root !== "" && str(head) && COMMIT.test(head)) heads[root] = head;
    }
    return heads;
}

const scenarioOf = (raw: Record<string, unknown>): WorkflowScenarioResult | undefined => {
    if ((raw.status !== "pass" && raw.status !== "fail" && raw.status !== "waived") || !str(raw.hash) || !str(raw.at))
        return undefined;
    const source =
        str(raw.source) && SCENARIO_SOURCES.includes(raw.source)
            ? (raw.source as NonNullable<WorkflowScenarioResult["source"]>)
            : undefined;
    const heads = headsOf(raw.heads);
    return {
        status: raw.status,
        hash: raw.hash,
        at: raw.at,
        ...(str(raw.evidence) && raw.evidence.length <= 2000 ? { evidence: raw.evidence } : {}),
        ...(str(raw.reason) && raw.reason.length <= 500 ? { reason: raw.reason } : {}),
        ...(source === undefined ? {} : { source }),
        ...(heads === undefined ? {} : { heads }),
    };
};

function checksOf(raw: unknown): WorkflowPullRequestReading["checks"] {
    if (!isRecord(raw)) return undefined;
    const { pass, fail, pending, total, skipped } = raw;
    const counts = [pass, fail, pending, total].every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0);
    const skip =
        skipped === undefined
            ? undefined
            : typeof skipped === "number" && Number.isInteger(skipped) && skipped >= 0
              ? skipped
              : null;
    if (!counts || skip === null) return undefined;
    return {
        pass: pass as number,
        fail: fail as number,
        pending: pending as number,
        ...(skip === undefined ? {} : { skipped: skip }),
        total: total as number,
    };
}

/** A line of text a tracker gave: short, one line, not empty. It reaches the page, so what is not that is dropped. */
const lineOf = (value: unknown): value is string =>
    str(value) && value !== "" && value.length <= MAX_LINE && !/[\u0000-\u001f\u007f]/.test(value);

const ticketStatusOf = (raw: unknown): WorkflowTicketStatus | undefined =>
    isRecord(raw) && str(raw.at) && lineOf(raw.name) && lineOf(raw.category)
        ? { at: raw.at, name: raw.name, category: raw.category, ...(lineOf(raw.error) ? { error: raw.error } : {}) }
        : undefined;

function readingOf(raw: Record<string, unknown>): WorkflowPullRequestReading | undefined {
    if (!str(raw.at) || !str(raw.branch) || !str(raw.head)) return undefined;
    const { pr } = raw;
    const checks = checksOf(raw.checks);
    const fine = isRecord(pr) && typeof pr.number === "number" && str(pr.state) && str(pr.url) && str(pr.headRefOid);
    return {
        at: raw.at,
        branch: raw.branch,
        head: raw.head,
        ...(fine
            ? {
                  pr: {
                      number: pr.number as number,
                      state: pr.state as string,
                      isDraft: pr.isDraft === true,
                      url: pr.url as string,
                      headRefOid: pr.headRefOid as string,
                      ...(str(pr.mergedAt) ? { mergedAt: pr.mergedAt } : {}),
                  },
              }
            : {}),
        ...(checks === undefined ? {} : { checks }),
        ...(str(raw.error) ? { error: raw.error } : {}),
    };
}

const moveOf = (move: unknown): WorkflowMove[] =>
    isRecord(move) && str(move.at) && str(move.to) && ["start", "advance", "back"].includes(String(move.via))
        ? [{ at: move.at, via: move.via as WorkflowMove["via"], from: str(move.from) ? move.from : null, to: move.to }]
        : [];

/** The state in a file's JSON, or why it is not one. */
export function parseWorkflowState(raw: unknown, ticket: string): WorkflowStateFile | string {
    if (!isRecord(raw)) return "not a JSON object";
    if (raw.version !== 1) return "a version this reader does not know";
    for (const key of ["workflow", "startedAt", "stage", "stageSince"] as const) {
        if (!str(raw[key])) return `${key} is missing`;
    }
    if (raw.ticket !== ticket) return "it names another ticket";
    const plan = raw.planApproved;
    const ticketStatus = ticketStatusOf(raw.ticketStatus);
    return {
        version: 1,
        ticket,
        workflow: raw.workflow as string,
        startedAt: raw.startedAt as string,
        stage: raw.stage as string,
        stageSince: raw.stageSince as string,
        notesAtStage: str(raw.notesAtStage) ? raw.notesAtStage : null,
        repos: Array.isArray(raw.repos) ? raw.repos.filter((repo) => str(repo) && path.isAbsolute(repo)) : [],
        ...(isRecord(plan) && str(plan.fingerprint) && str(plan.at) && typeof plan.scenarios === "number"
            ? { planApproved: { fingerprint: plan.fingerprint, at: plan.at, scenarios: plan.scenarios } }
            : {}),
        tests: entries(raw.tests, testOf),
        reviews: entries(raw.reviews, reviewOf),
        scenarios: entries(raw.scenarios, scenarioOf),
        pullRequests: entries(raw.pullRequests, readingOf),
        ...(ticketStatus === undefined ? {} : { ticketStatus }),
        history: Array.isArray(raw.history) ? raw.history.flatMap(moveOf) : [],
    };
}

export function workflowStateFile(stateDir: string, ticket: string): string {
    return path.join(stateDir, WORKFLOWS_DIR, ticket, STATE_FILE);
}

/** A ticket's workflow state: undefined when there is none. */
export function readWorkflowState(stateDir: string, ticket: string): StateReading {
    const file = workflowStateFile(stateDir, ticket);
    let raw: unknown;
    try {
        const stat = statSync(file);
        if (!stat.isFile()) return { problem: "the workflow state is not a file" };
        if (stat.size > MAX_STATE_BYTES) return { problem: "the workflow state is larger than it can be" };
        raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        return { problem: "the workflow state cannot be read" };
    }
    const state = parseWorkflowState(raw, ticket);
    return typeof state === "string" ? { problem: `the workflow state is not valid: ${state}` } : { state };
}

/** The tickets that have a folder under `<stateDir>/workflows`, sorted. */
export function workflowTickets(stateDir: string): string[] {
    try {
        return readdirSync(path.join(stateDir, WORKFLOWS_DIR))
            .filter((name) => !name.startsWith("."))
            .sort();
    } catch {
        return [];
    }
}

/**
 * The stage ids of a workflow, in order, from `<name>.json` in the workflow folders (a later folder's file wins, as the
 * connector reads them). Empty when no definition can be read: the page then shows the stages the history went through.
 */
export function workflowStages(folders: readonly string[], name: string): string[] {
    if (!WORKFLOW_NAME.test(name)) return [];
    let stages: string[] = [];
    for (const folder of folders) {
        const file = path.join(folder, `${name}.json`);
        try {
            const stat = statSync(file);
            if (!stat.isFile() || stat.size > MAX_DEFINITION_BYTES) continue;
            const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
            if (!isRecord(raw) || !Array.isArray(raw.stages)) continue;
            const ids = raw.stages.flatMap((stage) =>
                isRecord(stage) && str(stage.id) && STAGE_ID.test(stage.id) ? [stage.id] : [],
            );
            if (ids.length > 0) stages = ids;
        } catch {
            // No file here, or not one this reader can use: the next folder may have it.
        }
    }
    return stages;
}
