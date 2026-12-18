// Agent operations: a read-only view alongside Runs, with the daemon's runs grouped by ticket, the facts each ticket
// holds and what evidence is recorded. It only reads the answers the workbench already has (runs, tickets and waiting
// approvals), routes linked work to the existing ticket, document reader and run detail, and never starts, stops or
// answers anything itself.
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiRuns, UiTickets } from "../../../src/types.ts";
import { formatStamp, formatTime } from "../format.ts";
import type { Loaded } from "../hooks.ts";
import { orderFiles } from "../model.ts";
import {
  EMPTY_OPERATIONS_FILTERS,
  buildOperations,
  filterOperations,
  opsMetaOf,
  runOutcomeText,
  runSublineOf,
  sourceStatusOf,
  ticketMetaOf,
} from "../operations.ts";
import type { OperationsFilters, OpsFilter, OpsGroup } from "../operations.ts";
import { costOf } from "../runs.ts";
import { RunState } from "./RunParts.tsx";
import { Chip, Empty, ErrorNote, Loading, Ticks } from "./ui.tsx";

function atText(updatedAt: string | undefined, now: number): string {
  return updatedAt === undefined ? "at an unknown time" : `at ${formatStamp(updatedAt, now)}`;
}

function renderGroup(
  group: OpsGroup,
  options: {
    now: number;
    ticketsLoading: boolean;
    onOpenRun: (id: string) => void;
    onOpenTicket: (key: string, doc?: string) => void;
  },
) {
  const { now, ticketsLoading, onOpenRun, onOpenTicket } = options;
  const ticket = group.ticket;
  return (
    <section
      key={group.id}
      className="ops-group"
      aria-labelledby={`ops-title-${group.id}`}
      data-kind={group.kind}
      data-attention={group.needsAttention ? "" : undefined}
    >
      <header className="ops-group-head">
        {ticket === undefined ? (
          <h2 className="ops-title" id={`ops-title-${group.id}`}>
            {group.title}
          </h2>
        ) : (
          <h2 className="ops-title" id={`ops-title-${group.id}`}>
            <button
              type="button"
              className="link-button mono"
              aria-label={`Open ticket ${ticket.key}`}
              onClick={() => onOpenTicket(ticket.key)}
            >
              {ticket.key}
            </button>
          </h2>
        )}
        {ticket === undefined ? null : <span className="ops-group-meta">{ticketMetaOf(ticket, now)}</span>}
      </header>
      {group.kind === "unlinked" ? (
        <p className="ops-group-note">These runs' tickets are not in the active ticket list, so no ticket evidence is shown.</p>
      ) : null}
      {group.kind === "without-ticket-state" ? (
        <p className="ops-group-note">
          {ticketsLoading
            ? "Ticket state is still loading, so these runs are shown without ticket facts or evidence yet."
            : "Ticket state is unavailable, so these runs are shown without ticket facts or evidence."}
        </p>
      ) : null}
      {group.facts.length > 0 ? (
        <dl className="repo-facts ops-facts">
          {group.facts.map((fact) => (
            <div key={fact.id}>
              <dt>{fact.label}</dt>
              <dd className={fact.tone === "deny" ? "text-deny" : fact.tone === "ask" ? "text-ask" : undefined}>
                <Ticks text={fact.text} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {ticket !== undefined && ticket.files.length > 0 ? (
        <div className="ops-files">
          <span className="label">Documents</span>
          <ul className="ops-file-list" aria-label={`Documents on ${ticket.key}`}>
            {orderFiles(ticket.files).map((file) => (
              <li key={file.name}>
                <button
                  type="button"
                  className="link-button mono"
                  aria-label={`Open ${file.name} on ${ticket.key}`}
                  onClick={() => onOpenTicket(ticket.key, file.name)}
                >
                  {file.name}
                </button>
              </li>
            ))}
          </ul>
          {ticket.moreFiles === true ? <span className="text-muted ops-group-note">Only the first 100 are listed.</span> : null}
        </div>
      ) : null}
      <ul
        className="ops-runs"
        aria-label={
          ticket === undefined
            ? group.kind === "unlinked"
              ? "Unlinked runs"
              : "Runs without ticket state"
            : `Runs on ${ticket.key}`
        }
      >
        {group.runs.map((run) => {
          const outcome = runOutcomeText(run);
          return (
            <li key={run.id}>
              <button type="button" className="ops-run" onClick={() => onOpenRun(run.id)}>
                <span className="ops-run-main">
                  <span className="ops-run-top">
                    <RunState run={run} />
                    {group.kind === "ticket" ? null : <span className="mono ops-run-ticket">{run.ticket}</span>}
                    {outcome === undefined ? null : <span className="ops-run-outcome">{outcome}</span>}
                  </span>
                  <span className="ops-run-sub">{runSublineOf(run, now)}</span>
                </span>
                <span
                  className="ops-run-cost mono num"
                  title={run.costUsd === undefined ? "Cost was not recorded" : undefined}
                >
                  {costOf(run)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function OperationsView({
  runs,
  tickets,
  waiting,
  approvalsUnavailable,
  filters,
  onFilters,
  onOpenRun,
  onOpenTicket,
  now = Date.now(),
}: {
  runs: Loaded<UiRuns>;
  tickets: Loaded<UiTickets>;
  waiting: readonly WorkbenchQuestion[];
  approvalsUnavailable: boolean;
  filters: OperationsFilters;
  onFilters: (filters: OperationsFilters) => void;
  onOpenRun: (id: string) => void;
  onOpenTicket: (key: string, doc?: string) => void;
  now?: number;
}) {
  const runsStatus = sourceStatusOf(runs);
  const ticketsStatus = sourceStatusOf(tickets);
  const model = buildOperations({ runs: runs.data, tickets: tickets.data, waiting, now });
  const shown = filterOperations(model.groups, filters);
  const stamps = [runs.updatedAt, tickets.updatedAt].filter((value): value is string => typeof value === "string").sort();
  const lastRefresh = stamps.at(-1);
  const staleRuns = runsStatus === "stale";
  const staleTickets = ticketsStatus === "stale";
  const dataStale = staleRuns || staleTickets;
  const refreshing = runsStatus === "refreshing" || ticketsStatus === "refreshing";
  const meta = runsStatus === "unavailable" ? "Run data unavailable" : opsMetaOf(runs.data, waiting.length, approvalsUnavailable);
  const approvalNote =
    model.unmatchedApprovals === 0
      ? undefined
      : `${model.unmatchedApprovals} approval ${
          model.unmatchedApprovals === 1 ? "question is" : "questions are"
        } waiting in the Inbox${
          tickets.data === undefined
            ? "."
            : model.unmatchedApprovals === 1
              ? " and matches no active ticket folder."
              : " and match no active ticket folder."
        }`;

  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Operations</h1>
        <p className="view-meta">{meta}</p>
      </header>
      <div className="view-body">
        {runsStatus === "unavailable" && runs.error !== undefined ? (
          <ErrorNote message="Run data is unavailable." detail={runs.error} />
        ) : null}
        {staleRuns ? (
          <ErrorNote
            message={`Runs could not be refreshed. Showing the last runs read ${atText(runs.updatedAt, now)}.`}
            detail={runs.error}
          />
        ) : null}
        {ticketsStatus === "unavailable" && tickets.error !== undefined ? (
          <ErrorNote message="Ticket state is unavailable. Runs are shown without ticket facts or evidence." detail={tickets.error} />
        ) : null}
        {staleTickets ? (
          <ErrorNote
            message={`Ticket state could not be refreshed. Showing the last ticket state read ${atText(tickets.updatedAt, now)}.`}
            detail={tickets.error}
          />
        ) : null}
        {approvalsUnavailable ? (
          <p className="ops-note">Approvals are unavailable in this workbench, so waiting approval questions are not shown.</p>
        ) : null}
        {ticketsStatus === "loading" && runs.data !== undefined ? <p className="ops-note">Loading ticket state…</p> : null}
        {ticketsStatus === "unavailable" && tickets.error === undefined && runs.data !== undefined ? (
          <p className="ops-note">Ticket state is unavailable, so runs are shown without ticket facts or evidence.</p>
        ) : null}
        {approvalNote === undefined ? null : <p className="ops-note">{approvalNote}</p>}
        <p className="ops-status">
          <span title={lastRefresh === undefined ? undefined : formatTime(lastRefresh)}>
            Last refresh {lastRefresh === undefined ? "unknown" : formatStamp(lastRefresh, now)}
          </span>
          {refreshing ? <span>Refreshing…</span> : null}
          {staleRuns ? <Chip tone="ask">Runs stale</Chip> : null}
          {staleTickets ? <Chip tone="ask">Ticket state stale</Chip> : null}
        </p>
        <p className="ops-scope">
          Data comes from the Jig daemon's run records, the active tickets and waiting approvals. PR checks are as last
          recorded in ticket state, not live; terminal panes and external workers are not read.
        </p>
        {runsStatus === "loading" ? <Loading what="runs" /> : null}
        {runsStatus === "unavailable" ? (
          <Empty title="Run data is unavailable">
            {runs.error === undefined
              ? "This workbench was started without a way to list agent runs, so there is nothing to group here."
              : "The run list could not be read; the error is above."}
          </Empty>
        ) : null}
        {runs.data === undefined ? null : runs.data.runs.length === 0 ? (
          <Empty title="No agent runs yet">
            Start an agent on a ticket in Runs, or with jig-v2 work in a terminal. Its runs appear here.
          </Empty>
        ) : (
          <>
            <div className="ops-tools">
              <input
                className="field field-search"
                type="search"
                aria-label="Search tickets, runs and evidence"
                placeholder="Search tickets, agents, runs, evidence"
                maxLength={200}
                value={filters.query}
                onChange={(event) => onFilters({ ...filters, query: event.target.value })}
              />
              <select
                className="field"
                aria-label="Show"
                value={filters.filter}
                onChange={(event) => onFilters({ ...filters, filter: event.target.value as OpsFilter })}
              >
                <option value="all">Everything</option>
                <option value="attention">Needs attention</option>
                <option value="running">With running runs</option>
                <option value="finished">With finished runs</option>
                <option value="failed">With failed runs</option>
                <option value="stopped">With stopped runs</option>
              </select>
            </div>
            {runs.data.more ? (
              <p className="conn-note">
                Only the newest {runs.data.runs.length} runs are listed. <code className="mono tick">jig-v2 runs list</code> shows
                more.
              </p>
            ) : null}
            {shown.length === 0 ? (
              <div className="empty">
                <p className="empty-title">No matching work</p>
                <p className="empty-text">No ticket, run or evidence matches this search and filter.</p>
                <div className="empty-action">
                  <button type="button" className="btn" onClick={() => onFilters({ ...EMPTY_OPERATIONS_FILTERS })}>
                    Clear filters
                  </button>
                </div>
              </div>
            ) : (
              <div className="ops-groups" data-stale={dataStale ? "" : undefined}>
                {shown.map((group) => renderGroup(group, { now, ticketsLoading: ticketsStatus === "loading", onOpenRun, onOpenTicket }))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
