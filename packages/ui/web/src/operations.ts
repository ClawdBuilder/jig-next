// Agent operations: the runs the Jig daemon recorded, grouped by the active ticket they belong to, with the ticket's own
// facts and recorded evidence beside them. Plain functions over the workbench's answers, so operations.test.ts checks
// them in Node. Only facts the workbench already has are used: a resume link is shown as a continuation, never read as a
// manager or worker relationship, and a missing value stays missing.
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiRepoStatus, UiRun, UiRuns, UiTicket, UiTickets } from "../../src/types.ts";
import { baseName, formatAgo, formatSince, shortCommit } from "./format.ts";
import type { Loaded } from "./hooks.ts";
import { checksOf, mismatchOf, questionsInside, scenarioCells } from "./model.ts";
import type { Tone } from "./model.ts";
import { STATE_WORD, agentName, endingOf, isGoing, stateTone } from "./runs.ts";

/** How a source stands when the view looks at it: no data yet, failed, stale, ready or reading again. */
export type SourceStatus = "loading" | "unavailable" | "stale" | "ready" | "refreshing";

/** What the Operations view can show, by the facts that need a look or the state of the runs. */
export type OpsFilter = "all" | "attention" | "running" | "finished" | "failed" | "stopped";

export interface OperationsFilters {
  filter: OpsFilter;
  query: string;
}

export const EMPTY_OPERATIONS_FILTERS: OperationsFilters = { filter: "all", query: "" };

/** One record the person reads: an approval waiting, a hold, a workflow problem, or one piece of recorded evidence. */
export interface OpsFact {
  id: string;
  label: string;
  text: string;
  tone: Tone;
  /** True when this fact asks the person or the agent to act: a failure, a wait, a disagreement. */
  attention: boolean;
}

export type OpsGroupKind = "ticket" | "unlinked" | "without-ticket-state";

/** One ticket's runs and the ticket's facts, or the one home for runs whose ticket is not in the active list. */
export interface OpsGroup {
  id: string;
  kind: OpsGroupKind;
  ticket?: UiTicket;
  title: string;
  runs: UiRun[];
  facts: OpsFact[];
  needsAttention: boolean;
}

export interface OperationsModel {
  groups: OpsGroup[];
  /** Waiting approval questions whose folder did not match any active ticket's repositories. */
  unmatchedApprovals: number;
}

export interface OperationsInput {
  runs: UiRuns | undefined;
  tickets: UiTickets | undefined;
  waiting: readonly WorkbenchQuestion[];
  now?: number;
}

/** The status of one loaded source; a failed refresh with previous data is stale, never silently fresh. */
export function sourceStatusOf<T>(loaded: Loaded<T>): SourceStatus {
  if (loaded.data === undefined) return loaded.error !== undefined ? "unavailable" : loaded.loading ? "loading" : "unavailable";
  if (loaded.error !== undefined) return "stale";
  return loaded.loading ? "refreshing" : "ready";
}

/** A run that needs a look: it failed, or it stopped for a reason that was not a person's stop. */
export function runNeedsAttention(run: Pick<UiRun, "state" | "reason">): boolean {
  return stateTone(run) !== "quiet";
}

/** The one-sentence outcome of an ended run, with the daemon's short code; nothing while it goes. */
export function runOutcomeText(run: Pick<UiRun, "state" | "reason">): string | undefined {
  const ending = endingOf(run);
  if (ending === undefined) return undefined;
  return ending.code === undefined ? ending.words : `${ending.words} (${ending.code})`;
}

const shortId = (id: string): string => id.slice(0, 8);
const timeOf = (iso: string | undefined): number => {
  const ms = iso === undefined ? Number.NaN : Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
};
const agoOrMissing = (iso: string | undefined, now: number): string => {
  const text = formatAgo(iso, now);
  return text === "–" ? "time not recorded" : text;
};

/** The muted line under a run: who, which id, checkout, branch, times and what it continues. Missing values stay missing. */
export function runSublineOf(run: UiRun, now: number = Date.now()): string {
  const parts: string[] = [];
  parts.push(run.agent.trim() === "" ? "agent not recorded" : agentName(run.agent));
  parts.push(run.id.trim() === "" ? "run id not recorded" : `run ${shortId(run.id)}`);
  parts.push(run.checkout.trim() === "" ? "checkout not recorded" : `checkout ${baseName(run.checkout)}`);
  if (run.branch !== undefined && run.branch.trim() !== "") parts.push(`branch ${run.branch}`);
  if (run.state === "starting") parts.push(`created ${agoOrMissing(run.createdAt, now)}`);
  else parts.push(`started ${agoOrMissing(run.startedAt ?? run.createdAt, now)}`);
  if (run.endedAt !== undefined) parts.push(`ended ${agoOrMissing(run.endedAt, now)}`);
  if (run.resumedFrom !== undefined && run.resumedFrom.trim() !== "") parts.push(`continues ${shortId(run.resumedFrom)}`);
  return parts.join(" · ");
}

/** The ticket's workflow in words for its Operations group heading. */
export function ticketMetaOf(ticket: UiTicket, now: number = Date.now()): string {
  const workflow = ticket.workflow;
  if (workflow === undefined) return "no workflow";
  return `${workflow.name} · ${workflow.stage} stage, for ${formatSince(workflow.stageSince, now)}`;
}

export interface RunCounts {
  total: number;
  going: number;
  attention: number;
  finished: number;
  failed: number;
  stopped: number;
}

export function runCounts(runs: readonly UiRun[]): RunCounts {
  return {
    total: runs.length,
    going: runs.filter((run) => isGoing(run.state)).length,
    attention: runs.filter(runNeedsAttention).length,
    finished: runs.filter((run) => run.state === "finished").length,
    failed: runs.filter((run) => run.state === "failed").length,
    stopped: runs.filter((run) => run.state === "stopped").length,
  };
}

/** The line under the Operations title: the runs, what needs attention, what goes, what finished and approvals waiting. */
export function opsMetaOf(runs: UiRuns | undefined, waitingCount: number, approvalsUnavailable: boolean): string {
  const parts: string[] = [];
  if (runs === undefined) {
    parts.push("Agent runs and ticket evidence");
  } else if (runs.runs.length === 0) {
    parts.push("No agent runs recorded");
  } else {
    const counts = runCounts(runs.runs);
    parts.push(`${runs.runs.length}${runs.more ? "+" : ""} ${runs.runs.length === 1 && !runs.more ? "run" : "runs"}`);
    parts.push(
      counts.attention > 0
        ? `${counts.attention} ${counts.attention === 1 ? "run needs" : "runs need"} attention`
        : "no run needs attention",
    );
    if (counts.going > 0) parts.push(`${counts.going} running`);
    if (counts.finished > 0) parts.push(`${counts.finished} finished`);
    if (counts.stopped > 0) parts.push(`${counts.stopped} stopped`);
  }
  if (waitingCount > 0) parts.push(`${waitingCount} ${waitingCount === 1 ? "approval" : "approvals"} waiting`);
  if (approvalsUnavailable) parts.push("approvals unavailable");
  return parts.join(" · ");
}

const code = (value: string): string => `\`${value}\``;

function repoFacts(repo: UiRepoStatus, index: number, now: number): OpsFact[] {
  const facts: OpsFact[] = [];
  const name = repo.name.trim() === "" ? "repository not named" : repo.name;
  const head = (value: string): string => (shortCommit(value).trim() === "" ? "–" : shortCommit(value));
  if (repo.tests === undefined) {
    facts.push({ id: `repo-${index}-tests`, label: "Tests", text: `${code(name)} tests not run`, tone: "quiet", attention: false });
  } else {
    const passed = repo.tests.passed;
    facts.push({
      id: `repo-${index}-tests`,
      label: "Tests",
      text: `${code(name)} tests ${passed ? "passed" : "failed"} at ${code(head(repo.tests.head))}, ${formatAgo(repo.tests.ranAt, now)}`,
      tone: passed ? "quiet" : "deny",
      attention: !passed,
    });
  }
  if (repo.review === undefined) {
    facts.push({ id: `repo-${index}-review`, label: "Review", text: `${code(name)} review not recorded`, tone: "quiet", attention: false });
  } else {
    facts.push({
      id: `repo-${index}-review`,
      label: "Review",
      text: `${code(name)} review recorded at ${code(head(repo.review.head))}, ${formatAgo(repo.review.at, now)}`,
      tone: "quiet",
      attention: false,
    });
  }
  const pr = repo.pullRequest;
  if (pr === undefined || (pr.error === undefined && pr.number === undefined)) {
    facts.push({ id: `repo-${index}-pr`, label: "Pull request", text: `${code(name)} pull request not recorded`, tone: "quiet", attention: false });
  } else if (pr.error !== undefined) {
    facts.push({ id: `repo-${index}-pr`, label: "Pull request", text: `${code(name)} pull request unreadable`, tone: "deny", attention: true });
  } else {
    const number = pr.number as number;
    const state = (pr.state ?? "").toUpperCase();
    if (state === "MERGED") {
      facts.push({ id: `repo-${index}-pr`, label: "Merged change", text: `${code(name)} pull request #${number} merged`, tone: "quiet", attention: false });
    } else {
      const word = pr.isDraft === true ? "draft" : state === "" ? "state not recorded" : state.toLowerCase();
      const conflict = state.includes("CONFLICT");
      facts.push({
        id: `repo-${index}-pr`,
        label: "Pull request",
        text: `${code(name)} pull request #${number} ${word}`,
        tone: conflict ? "ask" : "quiet",
        attention: conflict,
      });
    }
  }
  if (pr?.checks === undefined) {
    facts.push({ id: `repo-${index}-checks`, label: "Checks", text: `${code(name)} checks not recorded`, tone: "quiet", attention: false });
  } else {
    const checks = checksOf(pr.checks);
    facts.push({
      id: `repo-${index}-checks`,
      label: "Checks",
      text: `${code(name)} checks: ${checks.text} (last recorded)`,
      tone: checks.tone,
      attention: checks.tone !== "quiet",
    });
  }
  return facts;
}

function factsForTicket(ticket: UiTicket, questions: readonly WorkbenchQuestion[], now: number): OpsFact[] {
  const facts: OpsFact[] = [];
  if (questions.length > 0) {
    facts.push({
      id: "approvals",
      label: "Approvals",
      text: `${questions.length} ${questions.length === 1 ? "question" : "questions"} waiting for an answer`,
      tone: "ask",
      attention: true,
    });
  }
  ticket.holds.forEach((hold, index) => {
    facts.push({
      id: `hold-${index}`,
      label: "Hold",
      text: `${hold.calls.join(", ")} waits for ${hold.until}`,
      tone: "ask",
      attention: true,
    });
  });
  if (ticket.problem !== undefined) {
    facts.push({ id: "workflow-problem", label: "Workflow", text: `unreadable: ${ticket.problem}`, tone: "deny", attention: true });
  }
  const mismatch = mismatchOf(ticket);
  if (mismatch !== undefined) {
    facts.push({ id: "tracker-mismatch", label: "Tracker", text: mismatch, tone: "ask", attention: true });
  }
  if (ticket.workflow?.planApproved !== undefined) {
    facts.push({
      id: "plan",
      label: "Plan",
      text: `approved with ${ticket.workflow.planApproved.scenarios} scenarios planned`,
      tone: "quiet",
      attention: false,
    });
  }
  if (ticket.repos.length === 0) {
    facts.push({ id: "repos-none", label: "Evidence", text: "no repository evidence recorded", tone: "quiet", attention: false });
  }
  ticket.repos.forEach((repo, index) => facts.push(...repoFacts(repo, index, now)));
  const scenarios = scenarioCells(ticket);
  const total = Math.max(scenarios.planned, scenarios.cells.length);
  if (total === 0 && ticket.scenarios.length === 0) {
    facts.push({ id: "scenarios", label: "Scenarios", text: "none recorded", tone: "quiet", attention: false });
  } else {
    const open = scenarios.cells.filter((cell) => cell === "open").length;
    let text = `${scenarios.pass} of ${total} passed`;
    if (scenarios.fail > 0) text += `, ${scenarios.fail} failing`;
    if (scenarios.waived > 0) text += `, ${scenarios.waived} waived`;
    if (open > 0) text += `, ${open} not recorded`;
    facts.push({ id: "scenarios", label: "Scenarios", text, tone: scenarios.fail > 0 ? "deny" : "quiet", attention: scenarios.fail > 0 });
  }
  if (facts.length === 0) {
    facts.push({ id: "evidence-none", label: "Evidence", text: "none recorded", tone: "quiet", attention: false });
  }
  return facts.sort((a, b) => Number(b.attention) - Number(a.attention));
}

const runOrder = (a: UiRun, b: UiRun): number => {
  const rank = (run: UiRun): number => {
    if (runNeedsAttention(run)) return 0;
    if (isGoing(run.state)) return 1;
    if (run.state === "finished") return 2;
    return 3;
  };
  return rank(a) - rank(b) || timeOf(b.startedAt ?? b.createdAt) - timeOf(a.startedAt ?? a.createdAt) || a.id.localeCompare(b.id);
};

const groupRank = (group: OpsGroup): number => {
  if (group.needsAttention) return 0;
  if (group.runs.some((run) => isGoing(run.state))) return 1;
  if (group.runs.some((run) => run.state === "finished")) return 2;
  return 3;
};
const newestRunTime = (group: OpsGroup): number =>
  Math.max(0, ...group.runs.map((run) => timeOf(run.startedAt ?? run.createdAt)));

/**
 * Builds the Operations groups from the daemon's runs and the active tickets. Runs whose ticket is not in the active list
 * live in one "Unlinked runs" group at the end; when ticket state is unavailable all runs share one group and no ticket
 * facts are invented. Waiting approval questions attach to a ticket only when their folder is inside one of its repos.
 */
export function buildOperations(input: OperationsInput): OperationsModel {
  const { runs, tickets, waiting } = input;
  const now = input.now ?? Date.now();
  const matchedQuestions = new Set<string>();
  if (tickets !== undefined) {
    for (const ticket of tickets.tickets) {
      for (const question of questionsInside(waiting, ticket.repos.map((repo) => repo.root))) matchedQuestions.add(question.id);
    }
  }
  const unmatchedApprovals = waiting.filter((question) => !matchedQuestions.has(question.id)).length;
  const groups: OpsGroup[] = [];
  if (runs !== undefined && runs.runs.length > 0) {
    if (tickets === undefined) {
      const groupRuns = [...runs.runs].sort(runOrder);
      groups.push({
        id: "without-ticket-state",
        kind: "without-ticket-state",
        title: "Runs",
        runs: groupRuns,
        facts: [],
        needsAttention: groupRuns.some(runNeedsAttention),
      });
    } else {
      const byKey = new Map(tickets.tickets.map((ticket) => [ticket.key.toUpperCase(), ticket]));
      const entries = new Map<string, { ticket: UiTicket; runs: UiRun[] }>();
      const unlinked: UiRun[] = [];
      for (const run of runs.runs) {
        const ticket = byKey.get(run.ticket.toUpperCase());
        if (ticket === undefined) {
          unlinked.push(run);
          continue;
        }
        const entry = entries.get(ticket.key);
        if (entry === undefined) entries.set(ticket.key, { ticket, runs: [run] });
        else entry.runs.push(run);
      }
      const linked: OpsGroup[] = [...entries.values()].map(({ ticket, runs: ticketRuns }) => {
        const groupRuns = [...ticketRuns].sort(runOrder);
        const questions = questionsInside(waiting, ticket.repos.map((repo) => repo.root));
        const facts = factsForTicket(ticket, questions, now);
        return {
          id: `ticket:${ticket.key}`,
          kind: "ticket" as const,
          ticket,
          title: ticket.key,
          runs: groupRuns,
          facts,
          needsAttention: facts.some((fact) => fact.attention) || groupRuns.some(runNeedsAttention),
        };
      });
      linked.sort((a, b) => groupRank(a) - groupRank(b) || newestRunTime(b) - newestRunTime(a) || a.title.localeCompare(b.title));
      groups.push(...linked);
      if (unlinked.length > 0) {
        const groupRuns = [...unlinked].sort(runOrder);
        groups.push({
          id: "unlinked",
          kind: "unlinked",
          title: "Unlinked runs",
          runs: groupRuns,
          facts: [],
          needsAttention: groupRuns.some(runNeedsAttention),
        });
      }
    }
  }
  return { groups, unmatchedApprovals };
}

const groupText = (group: OpsGroup): string => {
  const ticket = group.ticket;
  return [
    group.title,
    ticket?.key ?? "",
    ticket?.workflow?.name ?? "",
    ticket?.workflow?.stage ?? "",
    ...(ticket?.repos.map((repo) => repo.name) ?? []),
    ...group.facts.map((fact) => `${fact.label} ${fact.text}`),
  ]
    .join(" ")
    .toLowerCase();
};

const runText = (run: UiRun): string =>
  [
    run.id,
    run.ticket,
    run.agent,
    agentName(run.agent),
    run.checkout,
    baseName(run.checkout),
    run.branch ?? "",
    STATE_WORD[run.state],
    run.reason ?? "",
    endingOf(run)?.words ?? "",
    run.resumedFrom ?? "",
  ]
    .join(" ")
    .toLowerCase();

/**
 * Filters the groups without changing what came from the server. A state filter keeps only runs of that state; Needs
 * attention keeps the groups that need a look, with all their runs when the ticket's own facts are what need attention.
 * Search matches the ticket's text or keeps only the runs whose text matches.
 */
export function filterOperations(groups: readonly OpsGroup[], filters: OperationsFilters): OpsGroup[] {
  const query = filters.query.trim().toLowerCase();
  const result: OpsGroup[] = [];
  for (const group of groups) {
    const ticketAttention = group.facts.some((fact) => fact.attention);
    let runs: UiRun[];
    switch (filters.filter) {
      case "all":
        runs = group.runs;
        break;
      case "attention":
        runs = ticketAttention ? group.runs : group.runs.filter(runNeedsAttention);
        break;
      case "running":
        runs = group.runs.filter((run) => isGoing(run.state));
        break;
      case "finished":
        runs = group.runs.filter((run) => run.state === "finished");
        break;
      case "failed":
        runs = group.runs.filter((run) => run.state === "failed");
        break;
      case "stopped":
        runs = group.runs.filter((run) => run.state === "stopped");
        break;
    }
    const included = runs.length > 0 || (filters.filter === "attention" && ticketAttention);
    if (!included) continue;
    if (query !== "") {
      const groupHit = groupText(group).includes(query);
      if (!groupHit) {
        runs = runs.filter((run) => runText(run).includes(query));
        if (runs.length === 0) continue;
      }
    }
    result.push(runs === group.runs ? group : { ...group, runs });
  }
  return result;
}
