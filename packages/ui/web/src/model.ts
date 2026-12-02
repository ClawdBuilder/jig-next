// What the page works out from the server's answers. Pure functions, so model.test.ts can check them in Node.
import type { UiHold, UiOverview, UiRepoStatus, UiStatus, UiTicket, UiTickets } from "../../src/types.ts";
import { shortCommit } from "./format.ts";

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
export function checksOf(checks: { pass: number; fail: number; pending: number; total: number }): { text: string; tone: Tone } {
  if (checks.fail > 0) return { text: `${checks.fail} of ${checks.total} failing`, tone: "deny" };
  if (checks.pending > 0) return { text: `${checks.pass} of ${checks.total} pass, ${checks.pending} running`, tone: "ask" };
  return { text: `${checks.pass} of ${checks.total} pass`, tone: "quiet" };
}

/** A repository's state in a word or two, for a board card: its pull request when it has one, else its tests. */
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
    ticket.holds.map((hold) => [hold.until, ...hold.calls]),
    ticket.repos.map((repo) => [
      repo.tests?.head,
      repo.tests?.passed,
      repo.review?.head,
      repo.pullRequest?.state,
      repo.pullRequest?.checks?.pass,
      repo.pullRequest?.checks?.fail,
      repo.pullRequest?.checks?.pending,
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