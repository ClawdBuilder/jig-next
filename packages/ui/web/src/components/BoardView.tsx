// The board: every active ticket as a card in its stage's column, one row of columns per workflow. The columns are the
// workflow definition's stages as the server reads them now, so a changed workflow changes the board. Read-only: a card
// opens its ticket, and moving one stays the workflow tool's job until Phase 2.
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { UiTicket, UiTickets } from "../../../src/types.ts";
import { formatSince } from "../format.ts";
import type { Loaded } from "../hooks.ts";
import { boardOf, jiraLink, mismatchOf, repoStateOf, scenarioCells, statusBoxOf } from "../model.ts";
import type { BoardColumn } from "../model.ts";
import { Empty, ErrorNote, JiraLink, Loading } from "./ui.tsx";

const toneClass = { deny: "text-deny", ask: "text-ask", quiet: "text-muted" } as const;

function Card(props: { ticket: UiTicket; changed: boolean; now: number; linked: boolean; onOpen: () => void }) {
  const { ticket, changed, now, onOpen } = props;
  const scenarios = scenarioCells(ticket);
  const total = Math.max(scenarios.planned, scenarios.cells.length);
  const box = statusBoxOf(ticket, now);
  const mismatch = mismatchOf(ticket);
  return (
    <button
      type="button"
      className="card"
      data-changed={changed ? "" : undefined}
      data-linked={props.linked ? "" : undefined}
      onClick={onOpen}
    >
      <span className="card-row">
        <span className="card-id">
          <span className="card-key mono">{ticket.key}</span>
          {box === undefined ? null : (
            <span className="card-status" title={box.title}>
              {box.text}
            </span>
          )}
          {mismatch === undefined ? null : (
            <span className="card-warn text-ask" role="img" aria-label={mismatch} title={mismatch}>
              !
            </span>
          )}
        </span>
        {changed ? <span className="tk-changed">changed</span> : null}
      </span>
      <span className="card-sub">
        {ticket.problem === undefined ? <>for {formatSince(ticket.workflow?.stageSince, now)}</> : <span className="text-deny">unreadable</span>}
        {ticket.holds.length > 0 ? <span className="text-ask"> · {ticket.holds.length} held</span> : null}
      </span>
      {ticket.repos.length === 0 ? null : (
        <span className="card-repos">
          {ticket.repos.map((repo) => {
            const state = repoStateOf(repo);
            return (
              <span key={repo.root} className="card-repo">
                <span className="card-repo-name mono">{repo.name}</span>
                <span className={toneClass[state.tone]}>{state.text}</span>
              </span>
            );
          })}
        </span>
      )}
      {scenarios.cells.length === 0 || scenarios.cells.length > 60 ? null : (
        <span className="card-meter">
          <span className="meter meter-sm" aria-hidden="true">
            {scenarios.cells.map((cell, index) => (
              <i key={index} data-cell={cell} />
            ))}
          </span>
          <span className="card-sub num">
            {scenarios.pass}/{total}
          </span>
        </span>
      )}
    </button>
  );
}

function Column(props: {
  column: BoardColumn;
  changed: ReadonlySet<string>;
  now: number;
  jiraSite: string | undefined;
  onOpen: (key: string) => void;
}) {
  const { column } = props;
  const empty = column.tickets.length === 0;
  return (
    <section
      className="col"
      data-gone={column.gone ? "" : undefined}
      data-empty={empty ? "" : undefined}
      aria-label={`${column.stage}, ${empty ? "empty" : column.tickets.length}${column.gone ? ", no longer in the workflow" : ""}`}
    >
      <header className="col-head">
        <h3 className="col-name" title={column.stage}>
          {column.stage}
        </h3>
        {empty ? null : <span className="count">{column.tickets.length}</span>}
      </header>
      {column.gone ? <p className="col-note">This workflow no longer has this stage.</p> : null}
      {empty ? null : (
        <ul className="cards">
          {column.tickets.map((ticket) => {
            // The Jira link sits beside the card's button, over its corner: a link inside a button is not valid HTML.
            const jira = jiraLink(props.jiraSite, ticket.key);
            return (
              <li key={ticket.key} className="card-slot">
                <Card
                  ticket={ticket}
                  changed={props.changed.has(ticket.key)}
                  now={props.now}
                  linked={jira !== undefined}
                  onOpen={() => props.onOpen(ticket.key)}
                />
                {jira === undefined ? null : <JiraLink href={jira} ticketKey={ticket.key} className="card-jira" />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A row of columns that marks its right edge while more of it is out of sight. */
function Columns({ columns, children }: { columns: readonly BoardColumn[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const look = () => setMore(element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
    look();
    element.addEventListener("scroll", look, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(look);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", look);
      observer?.disconnect();
    };
  }, []);
  // An empty stage keeps its column, narrower, so the stages with tickets get the width.
  const template = columns.map((column) => (column.tickets.length === 0 ? "minmax(96px, 160px)" : "minmax(168px, 320px)")).join(" ");
  return (
    <div className="columns-frame" data-more={more ? "" : undefined}>
      <div ref={ref} className="columns" style={{ gridTemplateColumns: template }}>
        {children}
      </div>
    </div>
  );
}

export function BoardView(props: { tickets: Loaded<UiTickets>; changed: ReadonlySet<string>; onOpen: (key: string) => void }) {
  const data = props.tickets.data;
  const lanes = useMemo(() => boardOf(data?.tickets ?? []), [data]);
  const held = data?.tickets.filter((ticket) => ticket.holds.length > 0).length ?? 0;
  const now = Date.now();
  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Board</h1>
        {data === undefined ? null : (
          <p className="view-meta">
            <span className="num">{data.tickets.length}</span> active
            {held > 0 ? (
              <span className="text-ask">
                {" "}
                · <span className="num">{held}</span> held
              </span>
            ) : null}
          </p>
        )}
      </header>
      <div className="view-body">
        {data === undefined ? (
          props.tickets.error === undefined ? (
            <Loading what="tickets" />
          ) : (
            <ErrorNote message={props.tickets.error} />
          )
        ) : data.tickets.length === 0 ? (
          <Empty title="No active tickets">
            {data.ticketsDir === null ? "No tickets folder is set in jig.json." : `Start one with the workflow tool, or add a folder under ${data.ticketsDir}.`}
          </Empty>
        ) : (
          <div className="lanes">
            {lanes.map((lane) => (
              <section key={lane.workflow ?? ""} className="lane" aria-label={lane.workflow ?? "No workflow"}>
                <h2 className="label lane-head">
                  {lane.workflow ?? "No workflow"}
                  <span className="num">{lane.columns.reduce((sum, column) => sum + column.tickets.length, 0)}</span>
                </h2>
                <Columns columns={lane.columns}>
                  {lane.columns.map((column) => (
                    <Column
                      key={column.stage}
                      column={column}
                      changed={props.changed}
                      now={now}
                      jiraSite={data.jiraSite}
                      onOpen={props.onOpen}
                    />
                  ))}
                </Columns>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}