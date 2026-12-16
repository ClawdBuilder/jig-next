// Runs on the page, as pure functions: the words for how a run stands and how it ended, the commands to copy where the page
// cannot do something, the runs of one ticket, and what the Start form checks before it asks the server. Nothing here
// decides what is allowed: the server's controller and the daemon do, and their refusals are shown as they come.
import type { UiRun, UiRunState, UiRuns } from "../../src/types.ts";
import type { Tone } from "./components/ui.tsx";

/** The state as the page says it. */
export const STATE_WORD: Readonly<Record<UiRunState, string>> = {
  starting: "starting",
  running: "running",
  finished: "finished",
  failed: "failed",
  stopped: "stopped",
};

/** An agent's name as the page says it. */
export const agentName = (agent: string): string => (agent === "claude-code" ? "Claude Code" : agent);

/** A state that has not ended. */
export const isGoing = (state: UiRunState): boolean => state === "starting" || state === "running";

/**
 * The colour a state earns: only what needs a look. A failure is deny; a run that stopped for any reason but a person's stop
 * is ask, since nobody chose it. Going and finished runs, and one that was stopped on purpose, stay plain.
 */
export function stateTone(run: Pick<UiRun, "state" | "reason">): Tone {
  if (run.state === "failed") return "deny";
  if (run.state === "stopped" && run.reason !== "stopped") return "ask";
  return "quiet";
}

const REASONS: Readonly<Record<string, string>> = {
  stopped: "It was stopped.",
  "no-init": "It did not show within 30 seconds that it was running under Jig's rules, so it was stopped.",
  "stream-cap": "It wrote more output than is allowed, so it was stopped.",
  "exited-without-result": "It ended without giving a result.",
  "daemon-lost": "The daemon lost track of it, so how it ended is not known.",
  "daemon-lost-before-spawn": "The daemon went away before the agent started.",
  "spawn-failed": "The agent's program could not be started.",
  error_max_turns: "It used all the turns it was allowed.",
  error_during_execution: "It hit an error while it worked.",
  resume_target_not_found: "Claude Code no longer has the conversation this run was to continue.",
};

/** How a run ended, in a sentence, with the daemon's short code to look up. Nothing for a run that has not ended. */
export function endingOf(run: Pick<UiRun, "state" | "reason">): { words: string; code?: string } | undefined {
  if (isGoing(run.state)) return undefined;
  if (run.state === "finished") return { words: "It ended on its own, with a result." };
  const code = run.reason;
  if (code === undefined) return { words: run.state === "failed" ? "It failed." : "It was stopped." };
  const ungoverned = /^not-governed:(.+)$/.exec(code);
  if (ungoverned !== null) {
    return { words: `It did not run under Jig's rules (${ungoverned[1]}), so it was stopped.`, code };
  }
  return { words: REASONS[code] ?? (run.state === "failed" ? "It failed." : "It was stopped."), code };
}

/** Runs of one ticket, newest first. Ticket keys that differ only in case are one ticket, as the daemon counts them. */
export function runsOfTicket(runs: readonly UiRun[], key: string): UiRun[] {
  const wanted = key.toUpperCase();
  return runs.filter((run) => run.ticket.toUpperCase() === wanted);
}

/** How many runs are going now. */
export const goingCount = (runs: readonly UiRun[] | undefined): number => (runs ?? []).filter((run) => isGoing(run.state)).length;

/** The line under the Runs title. */
export function runsMeta(runs: UiRuns): string {
  const going = goingCount(runs.runs);
  const total = `${runs.runs.length}${runs.more ? "+" : ""} ${runs.runs.length === 1 && !runs.more ? "run" : "runs"}`;
  return going > 0 ? `${going} going, ${total}` : total;
}

/** A path or word as a shell reads it: as it is when plain, else in single quotes. */
export function shellQuote(word: string): string {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

const withFlag = (command: string, flag: string | undefined): string => (flag === undefined ? command : `${command} ${flag}`);

/** `jig daemon start`, which makes the controls appear. */
export const daemonCommand = (flag: string | undefined): string => withFlag("jig daemon start", flag);

/** What the Start form would be as a command, for where there is no daemon to do it. */
export function workCommand(form: { ticket: string; repo: string; prompt: string }, flag: string | undefined): string {
  const ticket = form.ticket.trim() === "" ? "<TICKET>" : shellQuote(form.ticket.trim());
  const repo = form.repo.trim() === "" ? "<path>" : shellQuote(form.repo.trim());
  const prompt = form.prompt.trim() === "" ? "" : ` --prompt ${shellQuote(form.prompt.trim())}`;
  return withFlag(`jig work ${ticket} --repo ${repo}${prompt}`, flag);
}

export const stopCommand = (id: string, flag: string | undefined): string => withFlag(`jig runs stop ${id.slice(0, 8)}`, flag);

export function replyCommand(id: string, message: string, flag: string | undefined): string {
  const prompt = message.trim() === "" ? "" : ` --prompt ${shellQuote(message.trim())}`;
  return withFlag(`jig runs resume ${id.slice(0, 8)}${prompt}`, flag);
}

/**
 * Why a run's conversation is out of the agent's cache, in whole hours, when it is: a reply then sends all of it again.
 * `cacheMs` is the server's: what the CLI warns by, so the two agree.
 */
export function coldHours(run: Pick<UiRun, "endedAt">, cacheMs: number, now: number): number | undefined {
  if (run.endedAt === undefined) return undefined;
  const idle = now - Date.parse(run.endedAt);
  return Number.isFinite(idle) && idle > cacheMs ? Math.floor(idle / cacheMs) : undefined;
}

/** What the person typed to start a run. */
export interface StartForm {
  ticket: string;
  repo: string;
  prompt: string;
}

export const EMPTY_START: StartForm = { ticket: "", repo: "", prompt: "" };

/**
 * Why the form cannot be reviewed yet: only what is left blank. What is not a ticket key or a path the server says, in
 * its own words, when the review is asked for: the page keeps no copy of those rules.
 */
export function startProblems(form: StartForm): string[] {
  const problems: string[] = [];
  if (form.ticket.trim() === "") problems.push("Write the ticket's key, such as ORDERS-12.");
  if (form.repo.trim() === "") problems.push("Give the checkout's full path, such as ~/dev/orders-api.");
  return problems;
}

/** The request the form sends: trimmed, with no message when none was written. */
export function startRequestOf(form: StartForm): { ticket: string; repo: string; prompt?: string } {
  const prompt = form.prompt.trim();
  return { ticket: form.ticket.trim(), repo: form.repo.trim(), ...(prompt === "" ? {} : { prompt: form.prompt }) };
}

/** What the page says after a start or a reply made a run: the run, and what the server noted. */
export function startedWords(answer: { run: UiRun; note?: string }, verb: "started" | "continued"): string {
  const head = `The agent ${verb === "started" ? "was started" : "was started again to continue this conversation"} as run ${answer.run.id.slice(0, 8)}.`;
  return answer.note === undefined ? head : `${head} ${answer.note}`;
}

/** A run's cost in dollars, or a dash when the agent did not say. */
export const costOf = (run: Pick<UiRun, "costUsd">): string => (run.costUsd === undefined ? "–" : `$${run.costUsd.toFixed(2)}`);
