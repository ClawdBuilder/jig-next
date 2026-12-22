// The ten conditions, decided. None is taken from what the agent says: each is read from a result this connector made
// (a test run, an approval) and compared with the repository or the plan as it is now, so a new commit or an edited plan
// ends a result without anyone having to notice. `status` and `advance` read pull requests and the ticket's status now
// (`live`); the holds file is written from the last readings, so it never waits on the network.
import type { JigApi } from "@clawdbuilder/jig-protocol";
import type { WorkflowSettings } from "./config.ts";
import type { Condition, Stage } from "./definition.ts";
import { readPullRequest } from "./forge.ts";
import { fingerprintOf, parsePlan } from "./plan.ts";
import { inspect } from "./repos.ts";
import type { RepoView } from "./repos.ts";
import type { PullRequestReading, ScenarioRecord, TicketStatusReading, WorkflowState } from "./store.ts";
import { readText, ticketFiles } from "./ticket.ts";
import type { TicketFiles } from "./ticket.ts";
import { mergeTicketStatus, readTicketStatus } from "./ticket-status.ts";
import { ago, count, sha256, short } from "./values.ts";

export interface EvidenceInit {
    jig: JigApi;
    settings: WorkflowSettings;
    state: WorkflowState;
    /** The stage whose `scenarios` limit `scenarios-pass`. */
    stage?: Stage;
    /** Read pull requests and the ticket's status now, rather than use the last readings. */
    live: boolean;
    now: () => Date;
    /** The person said yes to the question `advance` asked. */
    approvedNow?: boolean;
    signal?: AbortSignal;
}

/** One repository's part of a repository condition. */
export interface RepoResult {
    root: string;
    ok: boolean;
    /** The commit it was decided at. */
    head?: string;
    line: string;
}

export interface ConditionResult {
    condition: Condition;
    ok: boolean;
    /** What holds, when it does; what is missing and what fixes it, when it does not. One line each. */
    lines: string[];
    /** For a repository condition: each bound repository's part. */
    repos?: RepoResult[];
    /** Only for scenarios in the current stage of an approved plan. Reporting never decides the gate. */
    coverage?: ScenarioCoverage;
}

export interface ScenarioCoverage {
    pending: number[];
    failed: number[];
    changed: number[];
    absent: number[];
    passed: number[];
    waived: number[];
    headMoved: number[];
}

/** The ticket's status as a condition sees it: the reading to go by, and why the latest attempt did not work. */
export interface TicketStatusView {
    /** The last reading, with a read made now laid over it. Absent when none has ever worked. */
    reading?: TicketStatusReading;
    /** Why the latest attempt failed, or why none could be made. */
    error?: string;
    /** The person has no `jira` section. */
    notSetUp?: boolean;
    /** The attempt was made in this call. */
    live: boolean;
}

/** What the conditions are checked against, each read once: the repositories, the pull requests, the ticket's status, the
 *  plan and notes. */
export interface Evidence {
    readonly init: EvidenceInit;
    readonly files: TicketFiles;
    view(root: string): Promise<RepoView>;
    /** A repository's pull request: read now when live, else the last reading. */
    reading(root: string): Promise<PullRequestReading | undefined>;
    /** The readings made now, by repository, for the caller to save. */
    readonly fresh: Map<string, PullRequestReading>;
    /** The ticket's status in the issue tracker: read now when live, else the stored reading. */
    ticketStatus(): Promise<TicketStatusView>;
    /** The reading made now, for the caller to save: undefined when none was made or there is nothing to keep. */
    freshTicketStatus(): TicketStatusReading | undefined;
}

export function evidenceFor(init: EvidenceInit): Evidence {
    const views = new Map<string, Promise<RepoView>>();
    const readings = new Map<string, Promise<PullRequestReading | undefined>>();
    const fresh = new Map<string, PullRequestReading>();
    let status: Promise<TicketStatusView> | undefined;
    let freshStatus: TicketStatusReading | undefined;
    const evidence: Evidence = {
        init,
        files: ticketFiles(init.settings.ticketsDir, init.state.ticket),
        fresh,
        view(root) {
            let view = views.get(root);
            if (view === undefined) {
                view = inspect(init.jig, root, init.signal);
                views.set(root, view);
            }
            return view;
        },
        reading(root) {
            let reading = readings.get(root);
            if (reading === undefined) {
                reading = init.live
                    ? evidence.view(root).then(async (view) => {
                          const read = await readPullRequest(init.jig, view, init.now(), init.signal);
                          fresh.set(root, read);
                          return read;
                      })
                    : Promise.resolve(init.state.pullRequests[root]);
                readings.set(root, reading);
            }
            return reading;
        },
        ticketStatus() {
            status ??= (async (): Promise<TicketStatusView> => {
                const stored = init.state.ticketStatus;
                if (!init.live) {
                    return { ...(stored === undefined ? {} : { reading: stored }), live: false, ...errorOf(stored) };
                }
                const outcome = await readTicketStatus(init.jig, init.state.ticket, init.signal);
                const reading = mergeTicketStatus(stored, outcome, init.now());
                freshStatus = reading;
                return {
                    ...(reading === undefined ? {} : { reading }),
                    live: true,
                    ...(outcome.ok
                        ? {}
                        : { error: outcome.error, ...(outcome.notSetUp === true ? { notSetUp: true } : {}) }),
                };
            })();
            return status;
        },
        freshTicketStatus: () => freshStatus,
    };
    return evidence;
}

/** The failure a stored reading carries, as a view's `error`. */
const errorOf = (stored: TicketStatusReading | undefined): { error?: string } =>
    stored?.error === undefined ? {} : { error: stored.error };

const result = (condition: Condition, ok: boolean, lines: string[], repos?: RepoResult[]): ConditionResult => ({
    condition,
    ok,
    lines,
    ...(repos === undefined ? {} : { repos }),
});

type RepoCheck = (view: RepoView, ev: Evidence) => Promise<{ ok: boolean; line: string }>;

/** A repository condition: each bound repository gives its line, and the condition holds when every one does. */
async function eachRepository(condition: Condition, ev: Evidence, check: RepoCheck): Promise<ConditionResult> {
    const { ticket, repos } = ev.init.state;
    if (repos.length === 0) {
        return result(condition, false, [`no repository is bound to ${ticket}: bind one with workflow bind`], []);
    }
    const parts = await Promise.all(
        repos.map(async (root): Promise<RepoResult> => {
            const view = await ev.view(root);
            if (view.head === undefined) {
                return { root, ok: false, line: `${view.name}: ${view.problem ?? "there is no commit yet"}` };
            }
            const { ok, line } = await check(view, ev);
            return { root, ok, head: view.head, line: `${view.name}: ${line}` };
        }),
    );
    return result(
        condition,
        parts.every((part) => part.ok),
        parts.map((part) => part.line),
        parts,
    );
}

function notesUpdated(ev: Evidence): ConditionResult {
    const notes = readText(ev.files.notes);
    const { notesAtStage, stage } = ev.init.state;
    if (notes === undefined) {
        return result("notes-updated", false, [`notes.md does not exist: write what you learn in ${ev.files.notes}`]);
    }
    const changed = notesAtStage === null ? notes.trim() !== "" : sha256(notes) !== notesAtStage;
    return changed
        ? result("notes-updated", true, [`notes.md changed since the stage ${stage} began`])
        : result("notes-updated", false, [
              `notes.md has not changed since the stage ${stage} began: write what you learned in ${ev.files.notes}`,
          ]);
}

function planApproved(ev: Evidence): ConditionResult {
    const text = readText(ev.files.plan);
    const approved = ev.init.state.planApproved;
    if (text === undefined) {
        return result("plan-approved", false, [
            `plan.md does not exist: write ${ev.files.plan}, then workflow submit_plan`,
        ]);
    }
    if (approved === undefined) {
        return result("plan-approved", false, ["the plan has not been approved: run workflow submit_plan"]);
    }
    const problems = parsePlan(text).problems;
    if (approved.fingerprint !== fingerprintOf(text) || problems.length > 0) {
        return result("plan-approved", false, [
            "plan.md changed since it was approved: run workflow submit_plan again",
        ]);
    }
    return result("plan-approved", true, [`the person approved this plan (${count(approved.scenarios, "scenario")})`]);
}

const testsPassAtHead: RepoCheck = async (view, ev) => {
    const run = ev.init.state.tests[view.root];
    const head = view.head as string;
    if (run === undefined) return { ok: false, line: `no test run at ${short(head)}: run workflow test` };
    if (run.head !== head) {
        return {
            ok: false,
            line: `the last test run was at ${short(run.head)} and HEAD is ${short(head)}: run workflow test`,
        };
    }
    if (!run.clean) {
        return {
            ok: false,
            line: `the tests ran with uncommitted changes, which says nothing about ${short(head)}: commit, then workflow test`,
        };
    }
    if (!run.passed) return { ok: false, line: `the tests ${run.summary}: fix them, commit, and run workflow test` };
    return { ok: true, line: `the tests ${run.summary}` };
};

const reviewDone: RepoCheck = async (view, ev) => {
    const review = ev.init.state.reviews[view.root];
    const head = view.head as string;
    if (review?.head === head) return { ok: true, line: `the person approved the change at ${short(head)}` };
    const was = review === undefined ? "" : ` (the last approval was at ${short(review.head)})`;
    return { ok: false, line: `no approved review at ${short(head)}${was}: run workflow review` };
};

const pullRequestOpen: RepoCheck = async (view, ev) => {
    const seen = await ev.reading(view.root);
    if (seen === undefined || (!ev.init.live && seen.branch !== view.branch)) {
        return { ok: false, line: "the pull request has not been looked up: run workflow status" };
    }
    if (seen.error !== undefined) return { ok: false, line: `cannot read the pull request (${seen.error})` };
    if (seen.pr === undefined) {
        return { ok: false, line: `no pull request for ${seen.branch}: push the branch and open one with pr create` };
    }
    if (seen.pr.state !== "OPEN") {
        return { ok: false, line: `pull request #${seen.pr.number} is ${seen.pr.state.toLowerCase()}, not open` };
    }
    return { ok: true, line: `pull request #${seen.pr.number} is open${seen.pr.isDraft ? " (a draft)" : ""}` };
};

/**
 * The pull request of the branch is merged. Not a condition about HEAD: a new commit does not undo a merge. After a
 * merge the person often leaves the branch, or deletes it, and `gh` finds nothing for the branch they are on now; a merge
 * this connector read earlier, for another branch, then stands.
 */
const pullRequestMerged: RepoCheck = async (view, ev) => {
    const seen = await ev.reading(view.root);
    const earlier = ev.init.state.pullRequests[view.root];
    const left = earlier?.pr?.state === "MERGED" && earlier.branch !== view.branch ? earlier : undefined;
    const reading = seen?.pr?.state === "MERGED" || left === undefined ? seen : left;
    if (reading === undefined || (!ev.init.live && left === undefined && reading.branch !== view.branch)) {
        return { ok: false, line: "the pull request has not been looked up: run workflow status" };
    }
    if (reading.error !== undefined) return { ok: false, line: `cannot read the pull request (${reading.error})` };
    if (reading.pr === undefined) {
        return {
            ok: false,
            line: `no pull request for ${reading.branch}: push the branch and open one with pr create`,
        };
    }
    const { number, state, mergedAt } = reading.pr;
    if (state === "MERGED") {
        const when = mergedAt === undefined ? "" : ` on ${mergedAt.slice(0, 10)}`;
        const elsewhere =
            reading === left ? ` (${reading.branch}; the repository is on ${view.branch ?? "no branch"} now)` : "";
        return { ok: true, line: `pull request #${number} was merged${when}${elsewhere}` };
    }
    return {
        ok: false,
        line: `pull request #${number} is ${state === "CLOSED" ? "closed without a merge" : state.toLowerCase()}, not merged`,
    };
};

const checksPass: RepoCheck = async (view, ev) => {
    const seen = await ev.reading(view.root);
    const head = view.head as string;
    if (seen?.pr === undefined || seen.error !== undefined || seen.pr.state !== "OPEN") {
        return {
            ok: false,
            line: "checks are read from an open pull request, and there is none (see pull-request-open)",
        };
    }
    if (seen.pr.headRefOid !== head) {
        return {
            ok: false,
            line: `the pull request is at ${short(seen.pr.headRefOid)} and HEAD is ${short(head)}: push first`,
        };
    }
    if (!ev.init.live && seen.head !== head) {
        return { ok: false, line: `the checks were not read at ${short(head)}: run workflow status` };
    }
    const checks = seen.checks ?? { pass: 0, fail: 0, pending: 0, skipped: 0, total: 0 };
    const skipped = checks.skipped ?? 0;
    const counted = skipped === 0 ? "" : ` (${checks.pass} passed, ${skipped} skipped)`;
    if (checks.total === 0) return { ok: false, line: "the pull request has no checks yet" };
    if (checks.fail > 0) {
        return {
            ok: false,
            line: `${count(checks.fail, "check")} of ${checks.total} failed${counted}: fix, commit and push`,
        };
    }
    if (checks.pending > 0) {
        return {
            ok: false,
            line: `${checks.pending} of ${checks.total} checks are still running${counted}`,
        };
    }
    if (checks.pass === 0) {
        return { ok: false, line: `no check ran: all ${checks.total} were skipped or neutral` };
    }
    const passed = skipped === 0 ? `all ${checks.total} checks passed` : `${checks.pass} passed, ${skipped} skipped`;
    return { ok: true, line: `${passed} at ${short(head)}` };
};

/**
 * The ticket's tracker says it is done. Only a read that worked counts: when the latest attempt failed (now, or the one
 * the stored reading records), the condition is not met, whatever the earlier reading said. The status category's key is
 * compared, not its name, so Closed, Done and Resolved all count.
 */
async function ticketClosed(ev: Evidence): Promise<ConditionResult> {
    const { ticket } = ev.init.state;
    const now = ev.init.now();
    const view = await ev.ticketStatus();
    const { reading } = view;
    if (view.error !== undefined) {
        const last = reading === undefined ? "" : ` (the last read, ${ago(reading.at, now)}, said ${reading.name})`;
        return result("ticket-closed", false, [`cannot read the status of ${ticket}: ${view.error}${last}`]);
    }
    if (reading === undefined) {
        return result("ticket-closed", false, [`the status of ${ticket} has not been read: run workflow status`]);
    }
    const how = `${reading.name}, read ${ago(reading.at, now)}`;
    return reading.category === "done"
        ? result("ticket-closed", true, [`${ticket} is done in the issue tracker (${how})`])
        : result("ticket-closed", false, [`${ticket} is not done in the issue tracker (${how}): close it there`]);
}

function scenarioSource(recorded: ScenarioRecord, moved: boolean): string {
    const source = recorded.source === undefined ? "source not recorded" : `${recorded.source} reported`;
    const commits = [...new Set(Object.values(recorded.heads ?? {}))];
    const at = commits.length === 0 ? "" : ` at ${commits.map((commit) => short(commit)).join(", ")}`;
    return `${source}${at}${moved ? " (HEAD moved since)" : ""}`;
}

async function headMoved(ev: Evidence, recorded: ScenarioRecord): Promise<boolean> {
    if (recorded.heads === undefined || typeof ev.view !== "function") return false;
    const bound = new Set(ev.init.state.repos);
    for (const [root, head] of Object.entries(recorded.heads)) {
        if (!bound.has(root)) continue;
        const view = await ev.view(root);
        if (view.head !== head) return true;
    }
    return false;
}

async function scenariosPass(ev: Evidence): Promise<ConditionResult> {
    if (!planApproved(ev).ok) {
        return result("scenarios-pass", false, ["the plan must be approved first, so the scenarios are the ones read"]);
    }
    const all = parsePlan(readText(ev.files.plan) ?? "").scenarios;
    const wanted = ev.init.stage?.scenarios;
    const scenarios = wanted === undefined ? all : all.filter((scenario) => wanted.includes(scenario.number));
    const absent = (wanted ?? []).filter((number) => !all.some((scenario) => scenario.number === number));
    const coverage: ScenarioCoverage = {
        pending: [],
        failed: [],
        changed: [],
        absent,
        passed: [],
        waived: [],
        headMoved: [],
    };
    const lines = absent.map((number) => `scenario ${number}: this stage names it, and the plan does not have it`);
    const passed: string[] = [];
    for (const scenario of scenarios) {
        const recorded = ev.init.state.scenarios[String(scenario.number)];
        const at = `scenario ${scenario.number}`;
        if (recorded === undefined) {
            coverage.pending.push(scenario.number);
            lines.push(`${at}: no result yet: run it, then workflow scenario or workflow waive`);
        } else if (recorded.hash !== scenario.hash) {
            coverage.changed.push(scenario.number);
            lines.push(`${at}: its text changed since its result: run it again`);
        } else if (recorded.status === "waived") {
            coverage.waived.push(scenario.number);
            passed.push(`${at}: waived (${recorded.reason ?? ""})`);
        } else {
            const moved = await headMoved(ev, recorded);
            if (moved) coverage.headMoved.push(scenario.number);
            if (recorded.status === "fail") {
                coverage.failed.push(scenario.number);
                lines.push(
                    `${at}: failed, ${scenarioSource(recorded, moved)}: fix the cause and record a pass with evidence`,
                );
            } else {
                coverage.passed.push(scenario.number);
                passed.push(`${at}: passed, ${scenarioSource(recorded, moved)}`);
            }
        }
    }
    if (scenarios.length === 0 && lines.length === 0) lines.push("the plan has no scenarios in this stage's scope");
    const decision =
        lines.length === 0
            ? result("scenarios-pass", true, [`${count(scenarios.length, "scenario")} passed or waived`, ...passed])
            : result("scenarios-pass", false, lines);
    return { ...decision, coverage };
}

function youApprove(ev: Evidence): ConditionResult {
    return ev.init.approvedNow === true
        ? result("you-approve", true, ["the person said yes to moving on"])
        : result("you-approve", false, ["the person is asked when workflow advance runs"]);
}

/** Decides one condition. */
export function evaluate(condition: Condition, ev: Evidence): Promise<ConditionResult> {
    switch (condition) {
        case "notes-updated":
            return Promise.resolve(notesUpdated(ev));
        case "plan-approved":
            return Promise.resolve(planApproved(ev));
        case "tests-pass-at-head":
            return eachRepository(condition, ev, testsPassAtHead);
        case "review-done":
            return eachRepository(condition, ev, reviewDone);
        case "pull-request-open":
            return eachRepository(condition, ev, pullRequestOpen);
        case "checks-pass":
            return eachRepository(condition, ev, checksPass);
        case "pull-request-merged":
            return eachRepository(condition, ev, pullRequestMerged);
        case "ticket-closed":
            return ticketClosed(ev);
        case "scenarios-pass":
            return scenariosPass(ev);
        case "you-approve":
            return Promise.resolve(youApprove(ev));
    }
}

/** Decides several conditions, each once, in order. */
export async function evaluateAll(
    conditions: readonly Condition[],
    ev: Evidence,
): Promise<Map<Condition, ConditionResult>> {
    const results = new Map<Condition, ConditionResult>();
    for (const condition of conditions) {
        if (!results.has(condition)) results.set(condition, await evaluate(condition, ev));
    }
    return results;
}

/** Whether deciding these conditions reads a pull request. */
export function readsPullRequests(conditions: readonly Condition[]): boolean {
    return conditions.some(
        (condition) =>
            condition === "pull-request-open" || condition === "checks-pass" || condition === "pull-request-merged",
    );
}

/** Whether deciding these conditions reads the ticket's status from the issue tracker. */
export function readsTicketStatus(conditions: readonly Condition[]): boolean {
    return conditions.includes("ticket-closed");
}
