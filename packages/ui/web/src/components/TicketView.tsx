// One ticket: its key on a folder tab and the stage stepper, then the approval questions that wait for the person from its
// repositories, and below them the timeline (the holds as gates, the current stage with each repository's state, what
// happened) beside the open document.
import { useMemo } from "react";
import type { ReactNode } from "react";
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiHold, UiRuns, UiTicket, UiTicketFile } from "../../../src/types.ts";
import { baseName, formatAgo, formatBytes, formatClock, formatDay, formatHourMinute, formatSince, shortCommit } from "../format.ts";
import { useJson } from "../hooks.ts";
import { Markdown, PlainText, safeHref } from "../markdown.tsx";
import { checksOf, jiraLink, orderFiles, pastEvents, scenarioCells, stagesOf, upcomingStages } from "../model.ts";
import { runsOfTicket } from "../runs.ts";
import type { LineEvent } from "../model.ts";
import { ApprovalList } from "./ApprovalRow.tsx";
import { Icon } from "./Icon.tsx";
import { RunList } from "./RunParts.tsx";
import { Empty, ErrorNote, JiraLink } from "./ui.tsx";

function Stepper({ ticket }: { ticket: UiTicket }) {
  const { stages, current } = stagesOf(ticket);
  if (stages.length === 0) return null;
  return (
    <ol className="stepper" aria-label="Workflow stages">
      {stages.map((stage, index) => (
        <li
          key={stage}
          className="step"
          data-state={index < current ? "done" : index === current ? "current" : "next"}
          aria-current={index === current ? "step" : undefined}
        >
          {stage}
        </li>
      ))}
    </ol>
  );
}

function Calls({ hold }: { hold: UiHold }) {
  return (
    <>
      {hold.calls.map((call, index) => (
        <span key={call}>
          {index > 0 ? ", " : null}
          <code className="mono">{call}</code>
        </span>
      ))}
    </>
  );
}

/** A hold, drawn as the gate the agent cannot pass. */
export function Gate({ hold }: { hold: UiHold }) {
  return (
    <div className="gate">
      <span className="gate-word">Held</span> <Calls hold={hold} /> waits for <b className="gate-until">{hold.until}</b>
      {hold.repos.length > 0 ? <span className="gate-repos"> in {hold.repos.map(baseName).join(", ")}</span> : null}
    </div>
  );
}

function eventText(event: LineEvent, manyRepos: boolean): { title: ReactNode; detail?: string; node: "stage" | "event" | "fail" } {
  const where = manyRepos && "repo" in event ? ` in ${event.repo}` : "";
  switch (event.kind) {
    case "stage": {
      // How the move was made: "advance" and "back" read as the title itself; anything else is shown under it.
      const title = event.first ? `started in ${event.stage}` : event.via === "back" ? `back to ${event.stage}` : event.stage;
      const plain = event.first || event.via === "back" || event.via === "advance";
      return { title: <b>{title}</b>, ...(plain ? {} : { detail: event.via }), node: "stage" };
    }
    case "plan":
      return { title: `plan approved, ${event.scenarios} ${event.scenarios === 1 ? "scenario" : "scenarios"}`, node: "event" };
    case "tests":
      return {
        title: (
          <>
            <span className={event.passed ? undefined : "text-deny"}>tests {event.passed ? "pass" : "fail"}</span> at{" "}
            <span className="mono">{event.head}</span>
            {where}
          </>
        ),
        detail: event.summary,
        node: event.passed ? "event" : "fail",
      };
    case "review":
      return {
        title: (
          <>
            reviewed at <span className="mono">{event.head}</span>
            {where}
          </>
        ),
        node: "event",
      };
  }
}

function Line({ ticket }: { ticket: UiTicket }) {
  const workflow = ticket.workflow;
  const events = useMemo(() => pastEvents(ticket), [ticket]);
  if (workflow === undefined) {
    return <Empty title="No workflow">This ticket has a folder but no workflow state, so it has no stages or holds.</Empty>;
  }
  const manyRepos = ticket.repos.length > 1;
  const next = upcomingStages(ticket).at(-1);
  return (
    <ol className="line" aria-label="Timeline, newest first" data-first={ticket.holds.length > 0 ? "gate" : "now"}>
      {ticket.holds.map((hold, index) => (
        <li key={`hold-${index}`} className="ln" data-kind="gate">
          <Gate hold={hold} />
        </li>
      ))}
      <li className="ln" data-kind="now">
        <span className="ln-time mono">now</span>
        <span className="ln-text">
          <b>{workflow.stage}</b>
          <span className="ln-detail">
            {" "}
            for {formatSince(workflow.stageSince)}, since {formatClock(workflow.stageSince)}
          </span>
          {next === undefined ? null : <span className="ln-sub">next: {next}</span>}
        </span>
      </li>
      <RepoState ticket={ticket} />
      {events.flatMap((event, index) => {
        const text = eventText(event, manyRepos);
        const day = formatDay(event.at);
        const previous = index === 0 ? "today" : formatDay(events[index - 1]?.at ?? "");
        const row = (
          <li key={index} className="ln" data-kind={text.node}>
            <span className="ln-time mono">{formatHourMinute(event.at)}</span>
            <span className="ln-text">
              {text.title}
              {text.detail === undefined || text.detail === "" ? null : <span className="ln-sub">{text.detail}</span>}
            </span>
          </li>
        );
        return day === previous ? [row] : [
          <li key={`day-${index}`} className="ln" data-kind="day">
            <span className="label">{day}</span>
          </li>,
          row,
        ];
      })}
    </ol>
  );
}

function PullRequest({ pr }: { pr: NonNullable<UiTicket["repos"][number]["pullRequest"]> }) {
  if (pr.number === undefined) return <span className="text-muted" title={pr.error}>none</span>;
  const state = pr.isDraft ? "draft" : (pr.state ?? "").toLowerCase();
  const href = safeHref(pr.url);
  const label = (
    <>
      <span className="mono">#{pr.number}</span> {state}
    </>
  );
  return href === undefined ? (
    <span>{label}</span>
  ) : (
    <a className="link" href={href} target="_blank" rel="noopener noreferrer">
      {label}
      <Icon name="external" size={12} />
    </a>
  );
}

/** Each repository's state now, and the scenarios: drawn under the current stage, on the line. */
function RepoState({ ticket }: { ticket: UiTicket }) {
  const scenarios = scenarioCells(ticket);
  if (ticket.repos.length === 0 && scenarios.cells.length === 0) return null;
  return (
    <li className="ln" data-kind="state">
      <div className="state-block">
        {ticket.repos.map((repo) => {
          const checks = repo.pullRequest?.checks === undefined ? undefined : checksOf(repo.pullRequest.checks);
          return (
            <section key={repo.root} className="repo" aria-label={repo.name}>
              <h2 className="repo-name" title={repo.root}>
                {repo.name}
              </h2>
              <dl className="repo-facts">
                <div>
                  <dt>Tests</dt>
                  <dd title={repo.tests?.summary}>
                    {repo.tests === undefined ? (
                      <span className="text-muted">not run</span>
                    ) : (
                      <>
                        <span className={repo.tests.passed ? undefined : "text-deny"}>{repo.tests.passed ? "pass" : "fail"}</span>{" "}
                        <span className="text-muted">at</span> <span className="mono">{shortCommit(repo.tests.head)}</span>
                      </>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Review</dt>
                  <dd>
                    {repo.review === undefined ? (
                      <span className="text-muted">not yet</span>
                    ) : (
                      <>
                        done <span className="text-muted">at</span> <span className="mono">{shortCommit(repo.review.head)}</span>
                      </>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Pull request</dt>
                  <dd>{repo.pullRequest === undefined ? <span className="text-muted">–</span> : <PullRequest pr={repo.pullRequest} />}</dd>
                </div>
                <div>
                  <dt>Checks</dt>
                  <dd className={checks === undefined ? "text-muted" : `text-${checks.tone}`}>{checks?.text ?? "–"}</dd>
                </div>
              </dl>
            </section>
          );
        })}
        {ticket.repos.length === 0 ? <p className="text-muted repo-none">No repository is linked yet.</p> : null}
        {scenarios.cells.length === 0 ? null : (
          <div className="scenarios">
            <p className="scenario-count">
              <span className="text-muted">Scenarios</span> <b className="num">{scenarios.pass}</b> of{" "}
              <span className="num">{Math.max(scenarios.planned, scenarios.cells.length)}</span> pass
              {scenarios.fail > 0 ? <span className="text-deny">, {scenarios.fail} failing</span> : null}
              {scenarios.waived > 0 ? <span className="text-muted">, {scenarios.waived} waived</span> : null}
            </p>
            {scenarios.cells.length <= 60 ? (
              <span className="meter" aria-hidden="true">
                {scenarios.cells.map((cell, index) => (
                  <i key={index} data-cell={cell} />
                ))}
              </span>
            ) : null}
          </div>
        )}
      </div>
    </li>
  );
}

function Reader({ ticketKey, name, revision }: { ticketKey: string; name: string | undefined; revision: number }) {
  const path = name === undefined ? null : `/api/ticket-file?key=${encodeURIComponent(ticketKey)}&name=${encodeURIComponent(name)}`;
  const file = useJson<UiTicketFile>(path, revision);
  if (name === undefined) return <Empty title="No notes yet">The ticket's folder has no .md or .txt file.</Empty>;
  if (file.error !== undefined && file.data?.name !== name) return <ErrorNote message={file.error} />;
  if (file.data === undefined || file.data.name !== name) return <p className="loading">Loading {name}…</p>;
  return (
    <article>
      <header className="doc-head">
        <h2 className="doc-tab mono" title={file.data.name}>
          {file.data.name}
        </h2>
        <p className="doc-meta">
          {formatBytes(file.data.size)} · updated {formatAgo(file.data.updatedAt)}
        </p>
      </header>
      {/\.md$/i.test(name) ? <Markdown source={file.data.content} /> : <PlainText source={file.data.content} />}
    </article>
  );
}

/** The ticket's runs, newest first, with the way to start another. Nothing at all when it has none and none can be started. */
function TicketRuns({
  ticket,
  runs,
  onOpenRun,
  onStartRun,
}: {
  ticket: string;
  runs: UiRuns;
  onOpenRun: (id: string) => void;
  onStartRun: ((key: string) => void) | undefined;
}) {
  const mine = runsOfTicket(runs.runs, ticket);
  if (mine.length === 0 && onStartRun === undefined) return null;
  return (
    <section className="tv-runs" aria-labelledby="tv-runs-title">
      <h2 className="label group-title" id="tv-runs-title">
        Runs <span className="num">{mine.length}</span>
        {onStartRun === undefined ? null : (
          <button type="button" className="btn tv-runs-start" onClick={() => onStartRun(ticket)}>
            Start a run
          </button>
        )}
      </h2>
      {mine.length === 0 ? <p className="text-muted tv-runs-none">No agent has worked on this ticket yet.</p> : <RunList runs={mine} label={`Runs on ${ticket}`} onOpen={onOpenRun} />}
    </section>
  );
}

export function TicketView({
  ticket,
  doc,
  revision,
  waiting,
  jiraSite,
  runs,
  onOpenRun,
  onStartRun,
}: {
  ticket: UiTicket;
  doc: string | undefined;
  revision: number;
  /** The questions asked from a folder inside this ticket's repositories. */
  waiting: readonly WorkbenchQuestion[];
  /** The Jira site the ticket's key links to, when there is one. */
  jiraSite?: string | undefined;
  /** The runs, when this workbench has them: this ticket's are listed under its head. */
  runs?: UiRuns | undefined;
  onOpenRun?: ((id: string) => void) | undefined;
  onStartRun?: ((key: string) => void) | undefined;
}) {
  const files = useMemo(() => orderFiles(ticket.files), [ticket.files]);
  const shown = files.find((file) => file.name === doc)?.name ?? files[0]?.name;
  const workflow = ticket.workflow;
  const jira = jiraLink(jiraSite, ticket.key);
  return (
    <div className="tv">
      <header className="tv-head">
        <h1 className="folder-tab mono">{ticket.key}</h1>
        {jira === undefined ? null : <JiraLink href={jira} ticketKey={ticket.key} className="tv-jira" />}
        <p className="tv-meta">
          {workflow === undefined ? (
            "no workflow"
          ) : (
            <>
              {workflow.name} <span aria-hidden="true">·</span> in <b>{workflow.stage}</b> for {formatSince(workflow.stageSince)}
              {workflow.planApproved === undefined ? null : (
                <>
                  {" "}
                  <span aria-hidden="true">·</span> plan approved
                </>
              )}
            </>
          )}
        </p>
        <Stepper ticket={ticket} />
      </header>
      {ticket.problem === undefined ? null : (
        <div className="tv-note">
          <ErrorNote message={`The workflow state cannot be read: ${ticket.problem}`} />
        </div>
      )}
      {waiting.length === 0 ? null : (
        <section className="tv-ask" aria-labelledby="tv-ask-title">
          <h2 className="label group-title" id="tv-ask-title">
            Waiting for you <span className="num">{waiting.length}</span>
          </h2>
          <ApprovalList questions={waiting} label={`Questions waiting for you on ${ticket.key}`} />
        </section>
      )}
      {runs === undefined || onOpenRun === undefined ? null : (
        <TicketRuns ticket={ticket.key} runs={runs} onOpenRun={onOpenRun} onStartRun={onStartRun} />
      )}
      <div className="tv-body">
        <section className="line-col" aria-label="Timeline">
          <Line ticket={ticket} />
        </section>
        <section className="doc-pane" aria-label="Document">
          <Reader ticketKey={ticket.key} name={shown} revision={revision} />
        </section>
      </div>
    </div>
  );
}