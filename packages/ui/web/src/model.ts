// What the page works out from the server's answers. Pure functions, so model.test.ts can check them in Node.
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiApprovals, UiHold, UiOverview, UiRepoStatus, UiStatus, UiTicket, UiTickets } from "../../src/types.ts";
import { formatAgo, shortCommit } from "./format.ts";

/** plan.md, then notes.md, then the rest in name order. */
export function orderFiles<T extends { name: string }>(files: readonly T[]): T[] {
  const rank = (name: string) => (name === "plan.md" ? 0 : name === "notes.md" ? 1 : 2);
  return [...files].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

/** The stages to show in the stepper: the definition's, else the ones the history went through. */
export function stagesOf(ticket: UiTicket): { stages: string[]; current: number } {
  const workflow = ticket.workflow;
  if (workflow === undefined) return { stages: [], current: -1 };
  const stages =
    workflow.stages.length > 0 ? workflow.stages : [...new Set([...workflow.history.map((move) => move.to), workflow.stage])];
  return { stages, current: stages.indexOf(workflow.stage) };
}

/** One thing that happened to a ticket, for its timeline. */
export type LineEvent =
  | { kind: "stage"; at: string; stage: string; via: string; first: boolean }
  | { kind: "plan"; at: string; scenarios: number }
  | { kind: "tests"; at: string; repo: string; passed: boolean; head: string; summary: string }
  | { kind: "review"; at: string; repo: string; head: string };

const timeOf = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};

/**
 * What happened to a ticket, newest first. The move into the current stage is left out: the timeline draws the current
 * stage as its own "now" node.
 */
export function pastEvents(ticket: UiTicket): LineEvent[] {
  const events: LineEvent[] = [];
  const workflow = ticket.workflow;
  if (workflow !== undefined) {
    const last = workflow.history.length - 1;
    workflow.history.forEach((move, index) => {
      if (index === last && move.to === workflow.stage) return;
      events.push({ kind: "stage", at: move.at, stage: move.to, via: move.via, first: move.from === null });
    });
    if (workflow.planApproved !== undefined) {
      events.push({ kind: "plan", at: workflow.planApproved.at, scenarios: workflow.planApproved.scenarios });
    }
  }
  for (const repo of ticket.repos) {
    if (repo.tests !== undefined) {
      events.push({
        kind: "tests",
        at: repo.tests.ranAt,
        repo: repo.name,
        passed: repo.tests.passed,
        head: shortCommit(repo.tests.head),
        summary: repo.tests.summary,
      });
    }
    if (repo.review !== undefined) {
      events.push({ kind: "review", at: repo.review.at, repo: repo.name, head: shortCommit(repo.review.head) });
    }
  }
  return events.sort((a, b) => timeOf(b.at) - timeOf(a.at));
}

/** The stages after the current one, the furthest first, as the timeline draws them above "now". */
export function upcomingStages(ticket: UiTicket): string[] {
  const { stages, current } = stagesOf(ticket);
  return current < 0 ? [] : stages.slice(current + 1).reverse();
}

export type Tone = "deny" | "ask" | "quiet";

/** A pull request's checks in words, and whether they need attention. */
export function checksOf(checks: { pass: number; fail: number; pending: number; skipped?: number; total: number }): {
  text: string;
  tone: Tone;
} {
  if (checks.fail > 0) return { text: `${checks.fail} of ${checks.total} failing`, tone: "deny" };
  if (checks.pending > 0) return { text: `${checks.pass} of ${checks.total} pass, ${checks.pending} running`, tone: "ask" };
  const skipped = checks.skipped ?? 0;
  if (checks.pass === 0 && skipped > 0) return { text: `no check ran: ${skipped} skipped`, tone: "ask" };
  return { text: `${checks.pass} of ${checks.total} pass${skipped > 0 ? `, ${skipped} skipped` : ""}`, tone: "quiet" };
}

/** A repository's state in a word or two, for a board card: its pull request when it has one, else its tests. */
/** The ticket's issue on the Jira site, when the server gave one. */
export const jiraLink = (site: string | undefined, key: string): string | undefined =>
  site === undefined ? undefined : `${site}/browse/${encodeURIComponent(key)}`;

export function repoStateOf(repo: UiRepoStatus): { text: string; tone: Tone } {
  const pr = repo.pullRequest;
  if (pr?.error !== undefined) return { text: "PR unreadable", tone: "deny" };
  if (pr?.number !== undefined) {
    const state = pr.isDraft === true ? "draft" : (pr.state ?? "open").toLowerCase();
    const tone = pr.checks === undefined ? "quiet" : checksOf(pr.checks).tone;
    return { text: `#${pr.number} ${state}`, tone };
  }
  if (repo.tests !== undefined) return repo.tests.passed ? { text: "tests pass", tone: "quiet" } : { text: "tests fail", tone: "deny" };
  return { text: "no tests yet", tone: "quiet" };
}

/** The ticket's status in the issue tracker for a card: its name, and when it was read for the tooltip. Nothing until a read has worked. */
export function statusBoxOf(ticket: UiTicket, now: number = Date.now()): { text: string; title: string } | undefined {
  const status = ticket.ticketStatus;
  if (status === undefined) return undefined;
  const failed = status.error === undefined ? "" : `. The latest read failed: ${status.error}`;
  return { text: status.name, title: `Status in the issue tracker, read ${formatAgo(status.at, now)}${failed}` };
}

/**
 * Where the ticket and the work disagree, in plain words, for the card's "!": a pull request is merged or the workflow is at
 * its last stage but the tracker's category is not done, or the category is done but the workflow is not at its last stage.
 * Nothing when they agree, when the tracker was never read, or when the workflow's stages are not known (the last one cannot
 * be told from the history alone).
 */
export function mismatchOf(ticket: UiTicket): string | undefined {
  const status = ticket.ticketStatus;
  const workflow = ticket.workflow;
  if (status === undefined || workflow === undefined) return undefined;
  const last = workflow.stages.length === 0 ? undefined : workflow.stages[workflow.stages.length - 1] === workflow.stage;
  const merged = ticket.repos.some((repo) => repo.pullRequest?.state?.toUpperCase() === "MERGED");
  if (status.category.toLowerCase() === "done") return last === false ? "Ticket closed, work not at its last stage" : undefined;
  if (merged && last === true) return "PR merged and last stage reached, ticket not closed";
  if (merged) return "PR merged, ticket not closed";
  return last === true ? "Last stage reached, ticket not closed" : undefined;
}

/** One column of the board: the tickets in one stage. `gone` marks a stage the workflow no longer has. */
export interface BoardColumn {
  stage: string;
  tickets: UiTicket[];
  gone: boolean;
}

/** One workflow's row of columns; `workflow` is null for the tickets with no workflow. */
export interface BoardLane {
  workflow: string | null;
  columns: BoardColumn[];
}

/** Unreadable first, then held, then the longest in their stage. */
const boardOrder = (a: UiTicket, b: UiTicket): number => {
  const attention = (ticket: UiTicket) => (ticket.problem !== undefined ? 0 : ticket.holds.length > 0 ? 1 : 2);
  return (
    attention(a) - attention(b) ||
    timeOf(a.workflow?.stageSince ?? "") - timeOf(b.workflow?.stageSince ?? "") ||
    a.key.localeCompare(b.key)
  );
};

/**
 * The board: per workflow, one column per stage in the definition's order. The stages come with every ticket list, read
 * from the definition then, so a changed workflow changes its columns. A ticket in a stage the definition no longer has
 * gets a column of its own at the end rather than vanishing.
 */
export function boardOf(tickets: readonly UiTicket[]): BoardLane[] {
  const byWorkflow = new Map<string | null, UiTicket[]>();
  for (const ticket of tickets) {
    const name = ticket.workflow?.name ?? null;
    byWorkflow.set(name, [...(byWorkflow.get(name) ?? []), ticket]);
  }
  return [...byWorkflow.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([workflow, members]) => {
      if (workflow === null) return { workflow, columns: [{ stage: "no workflow", tickets: [...members].sort(boardOrder), gone: false }] };
      const defined = members.find((ticket) => (ticket.workflow?.stages.length ?? 0) > 0)?.workflow?.stages;
      const stages = defined ?? [...new Set(members.flatMap((ticket) => stagesOf(ticket).stages))];
      const current = (ticket: UiTicket) => ticket.workflow?.stage ?? "";
      const gone = [...new Set(members.map(current).filter((stage) => !stages.includes(stage)))];
      return {
        workflow,
        columns: [...stages.map((stage) => ({ stage, gone: false })), ...gone.map((stage) => ({ stage, gone: true }))].map((column) => ({
          ...column,
          tickets: members.filter((ticket) => current(ticket) === column.stage).sort(boardOrder),
        })),
      };
    });
}

export type ScenarioCell = "pass" | "fail" | "waived" | "open";

/** One cell per scenario: those recorded, then the planned ones not recorded yet. */
export function scenarioCells(ticket: UiTicket): { cells: ScenarioCell[]; planned: number; pass: number; fail: number; waived: number } {
  const planned = ticket.workflow?.planApproved?.scenarios ?? 0;
  const recorded: ScenarioCell[] = ticket.scenarios.map((scenario) => scenario.status);
  const open: ScenarioCell[] = Array.from({ length: Math.max(0, planned - recorded.length) }, () => "open");
  const count = (status: ScenarioCell) => recorded.filter((cell) => cell === status).length;
  return { cells: [...recorded, ...open], planned, pass: count("pass"), fail: count("fail"), waived: count("waived") };
}

/** What a ticket looks like now, cut to what a person would call a change. */
export function fingerprint(ticket: UiTicket): string {
  const workflow = ticket.workflow;
  return JSON.stringify([
    workflow?.stage,
    workflow?.history.length,
    workflow?.planApproved?.at,
    ticket.problem,
    ticket.ticketStatus?.name,
    ticket.ticketStatus?.category,
    ticket.holds.map((hold) => [hold.until, ...hold.calls]),
    ticket.repos.map((repo) => [
      repo.tests?.head,
      repo.tests?.passed,
      repo.review?.head,
      repo.pullRequest?.state,
      repo.pullRequest?.checks?.pass,
      repo.pullRequest?.checks?.fail,
      repo.pullRequest?.checks?.pending,
      repo.pullRequest?.checks?.skipped,
    ]),
    ticket.scenarios.map((scenario) => `${scenario.id}:${scenario.status}`),
    ticket.files.map((file) => `${file.name}@${file.updatedAt}`).sort(),
  ]);
}

/**
 * The tickets that changed since the person last had them open: those whose fingerprint differs from the one seen, and
 * new ones. The open ticket never counts: it is being looked at.
 */
export function changedKeys(
  tickets: readonly UiTicket[],
  seen: Readonly<Record<string, string>>,
  open: string | undefined,
): Set<string> {
  return new Set(tickets.filter((ticket) => ticket.key !== open && seen[ticket.key] !== fingerprint(ticket)).map((ticket) => ticket.key));
}

export interface InboxItem {
  id: string;
  group: "held" | "problems" | "blocked";
  tone: "ask" | "deny";
  title: string;
  detail?: string;
  /** The hold, for a held item: the page sets its calls in code. */
  hold?: UiHold;
  /** The ticket to open. */
  ticket?: string;
  /** A command that looks into it or fixes it, to copy. */
  command?: string;
}

/** The first \`jig …\` command quoted in backticks in a piece of text, such as a doctor line's fix. */
export function commandIn(text: string): string | undefined {
  return /`(jig [^`]+)`/.exec(text)?.[1];
}

/** Text split at its backticks: the odd parts were quoted, as in Markdown's inline code. */
export function tickParts(text: string): { text: string; code: boolean }[] {
  const parts = text.split("`");
  // An unmatched backtick stays a backtick.
  if (parts.length % 2 === 0) return [{ text, code: false }];
  return parts.map((part, index) => ({ text: part, code: index % 2 === 1 })).filter((part) => part.text !== "");
}

/** What Activity should show for a \`jig lens …\` command, which the page reads itself; undefined for any other. */
export function activityPresetOf(command: string): { days: number; blockedOnly: boolean } | undefined {
  if (!/^jig lens(?:\s|$)/.test(command)) return undefined;
  const days = Number(/--days[ =](\d+)/.exec(command)?.[1] ?? "1");
  return { days: days >= 1 && days <= 365 ? days : 1, blockedOnly: /--only-blocked\b/.test(command) };
}

const PIN_WORDS: Record<string, { tone: "ask" | "deny"; text: string }> = {
  drifted: { tone: "deny", text: "its tools changed since they were pinned" },
  unreadable: { tone: "deny", text: "its pin cannot be read" },
  unpinned: { tone: "ask", text: "its tools are not pinned" },
};

/** Everything that needs the person now, the most serious first: problems, then holds, then blocked calls. */
export function inboxOf(tickets: UiTickets | undefined, status: UiStatus | undefined, overview: UiOverview | undefined): InboxItem[] {
  const items: InboxItem[] = [];
  const holdsProblem = tickets?.holdsProblem ?? overview?.holdsProblem;
  if (holdsProblem !== undefined) {
    items.push({
      id: "holds-problem",
      group: "problems",
      tone: "deny",
      title: "The holds file cannot be read",
      detail: `${holdsProblem} Until it can, every call but a read is held.`,
    });
  }
  if (status !== undefined) {
    status.problems.forEach((problem, index) =>
      items.push({ id: `config-${index}`, group: "problems", tone: "deny", title: "Configuration", detail: problem }),
    );
    for (const agent of status.agents) {
      if (agent.problem !== undefined) {
        items.push({ id: `agent-${agent.agent}`, group: "problems", tone: "deny", title: `${agent.agent}: could not look`, detail: agent.problem });
      }
    }
    status.doctor.forEach((line, index) => {
      if (line.status !== "error" && line.status !== "warn") return;
      const fix = line.fix?.trim();
      const isCommand = fix !== undefined && /^jig\s[^`]*$/.test(fix);
      const quoted = fix === undefined || isCommand ? undefined : commandIn(fix);
      const detail = [line.detail, fix !== undefined && !isCommand ? `Fix: ${fix}` : undefined].filter(Boolean).join(" ");
      items.push({
        id: `doctor-${index}`,
        group: "problems",
        tone: line.status === "error" ? "deny" : "ask",
        title: line.agent === undefined ? line.label : `${line.agent}: ${line.label}`,
        ...(detail === "" ? {} : { detail }),
        ...(isCommand ? { command: fix } : quoted === undefined ? {} : { command: quoted }),
      });
    });
    for (const upstream of status.upstreams) {
      const words = PIN_WORDS[upstream.pin.state];
      if (words === undefined) continue;
      const command = upstream.commands.find((one) => one.command.includes("--check")) ?? upstream.commands[0];
      items.push({
        id: `pin-${upstream.name}`,
        group: "problems",
        tone: words.tone,
        title: `${upstream.name}: ${words.text}`,
        ...(command === undefined ? {} : { command: command.command }),
      });
    }
    [...status.upstreamProblems, ...status.connectorProblems, ...status.skills.problems].forEach((problem, index) =>
      items.push({ id: `problem-${index}`, group: "problems", tone: "deny", title: problem }),
    );
  }
  items.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === "deny" ? -1 : 1));
  const holds = [...(tickets?.tickets.flatMap((ticket) => ticket.holds) ?? []), ...(tickets?.holds ?? [])];
  holds.forEach((hold, index) =>
    items.push({
      id: `hold-${index}`,
      group: "held",
      tone: "ask",
      title: `${hold.calls.join(", ")} waits for ${hold.until}`,
      hold,
      ticket: hold.ticket,
    }),
  );
  const blocked = overview?.today.blocked ?? 0;
  if (blocked > 0) {
    items.push({
      id: "blocked-today",
      group: "blocked",
      tone: "ask",
      title: blocked === 1 ? "1 call was blocked today" : `${blocked} calls were blocked today`,
    });
  }
  return items;
}
// ---- approval questions, which agents' gateways leave here for the person --------------------------------------------

/** The questions that still wait: one whose time has run out is gone, whether or not the server has said so yet. */
export function waitingQuestions(approvals: UiApprovals | undefined, now: number): WorkbenchQuestion[] {
  return (approvals?.questions ?? []).filter((question) => Date.parse(question.expiresAt) > now);
}

/** Whether a folder is the other or inside it. Paths are compared as written, with "/" between parts. */
export function pathInside(child: string, parent: string): boolean {
  const plain = (path: string) => (path.length > 1 ? path.replaceAll("\\", "/").replace(/\/+$/, "") : path);
  const [inner, outer] = [plain(child), plain(parent)];
  return outer !== "" && (inner === outer || inner.startsWith(outer === "/" ? "/" : `${outer}/`));
}

/** The questions asked from a folder inside any of the given repositories: what a ticket shows as waiting for the person. */
export function questionsInside(questions: readonly WorkbenchQuestion[], roots: readonly string[]): WorkbenchQuestion[] {
  return questions.filter((question) => roots.some((root) => pathInside(question.cwd, root)));
}

/** "closes in 8 min", "closes in under a minute", or "closed". */
export function closesIn(expiresAt: string, now: number): string {
  const left = Date.parse(expiresAt) - now;
  if (Number.isNaN(left)) return "";
  if (left <= 0) return "closed";
  if (left < 60_000) return "closes in under a minute";
  if (left < 3_600_000) return `closes in ${Math.ceil(left / 60_000)} min`;
  return `closes in ${Math.round(left / 3_600_000)} h`;
}

/** The muted line under a question's title, in the order it is read: who, what, where, when. */
export function questionLine(question: WorkbenchQuestion, now: number): { who: string | undefined; what: string[]; rest: string[] } {
  return {
    who: question.agent,
    what: [question.tool, ...(question.action === undefined ? [] : [question.action])],
    rest: [...(question.environment === undefined ? [] : [question.environment]), `asked ${formatAgo(question.askedAt, now)}`, closesIn(question.expiresAt, now)].filter((part) => part !== ""),
  };
}

/** The window title: the count of waiting questions first, so a tab in the background shows that something waits. */
export function pageTitle(waiting: number): string {
  return waiting > 0 ? `(${waiting}) Jig workbench` : "Jig workbench";
}

/** The questions whose id is not among those already seen. */
export function newQuestions(seen: ReadonlySet<string>, questions: readonly WorkbenchQuestion[]): WorkbenchQuestion[] {
  return questions.filter((question) => !seen.has(question.id));
}

/** What a screen reader is told when questions arrive. */
export function announcementOf(fresh: readonly WorkbenchQuestion[]): string | undefined {
  const [first] = fresh;
  if (first === undefined) return undefined;
  return fresh.length === 1 ? `A question is waiting for you: ${first.header}` : `${fresh.length} questions are waiting for you.`;
}

/**
 * Where a question's answer stands on this page.
 *  - signing: the passkey prompt is open; sending: the answer is on its way to the workbench's server;
 *  - sent: the server took it. `revision` is the approvals revision the page had when the answer began;
 *  - cancelled: the person closed the prompt, and nothing was sent; failed: something stopped it, and nothing was sent.
 */
export type AnswerState =
  | { kind: "signing" }
  | { kind: "sending" }
  | { kind: "sent"; revision: number }
  | { kind: "cancelled" }
  | { kind: "failed"; message: string };

export interface RowStatus {
  /** What the row says about its answer, or nothing. */
  text: string | undefined;
  tone: "quiet" | "ask" | "deny";
  /** True while an answer is in flight: its buttons wait. */
  busy: boolean;
}

/**
 * A row's state in words. `fetched` is the approvals revision the question was read at. A question that is still there
 * after a sent answer, and that now carries a problem from a fetch made since the answer began, was refused by the
 * gateway: the problem is shown and the person may answer again. (The gateway writes the problem into the question, and
 * the same text twice is told apart by the fetch, not by the words.)
 */
export function rowStatus(state: AnswerState | undefined, question: WorkbenchQuestion, fetched: number): RowStatus {
  const problem = question.problem;
  switch (state?.kind) {
    case "signing":
      return { text: "Waiting for your passkey…", tone: "ask", busy: true };
    case "sending":
      return { text: "Sending your answer…", tone: "quiet", busy: true };
    case "sent":
      if (problem !== undefined && fetched > state.revision) return { text: problem, tone: "deny", busy: false };
      return { text: "Sent. Waiting for the agent's gateway…", tone: "quiet", busy: true };
    case "cancelled":
      return { text: "Passkey cancelled. Nothing was sent.", tone: "ask", busy: false };
    case "failed":
      return { text: state.message, tone: "deny", busy: false };
    default:
      return problem === undefined ? { text: undefined, tone: "quiet", busy: false } : { text: problem, tone: "deny", busy: false };
  }
}

/** Count only rows that can take an answer. Leave busy rows visible until the gateway settles them. */
export function questionCount(waiting: readonly WorkbenchQuestion[], states: Readonly<Record<string, AnswerState>>, fetched: number): number {
  return waiting.filter((question) => !rowStatus(states[question.id], question, fetched).busy).length;
}

/** What the dashed place in the Inbox says when no question waits: whether questions can come here, and what happens when they do. */
export function approvalsPlace(approvals: UiApprovals | undefined, unavailable: boolean): string {
  if (unavailable) return "This workbench was started without approvals, so agents ask in their terminal.";
  if (approvals === undefined) return "Looking for approval questions…";
  if (approvals.passkeys === 0) {
    return "Approval questions come here once a passkey is registered. One is registered from a review page. Until then agents ask in their terminal.";
  }
  return "While this page is open, an agent's approval questions wait here, and Go ahead needs your passkey.";
}
