// The sidebar: the name, the six views with what needs attention counted, and the tickets with the open one's
// documents under it. Every entry is a button; the open one is marked with aria-current.
import type { ReactNode } from "react";
import type { UiTicket } from "../../../src/types.ts";
import type { View } from "../view.ts";
import { orderFiles } from "../model.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./Icon.tsx";

function NavItem(props: { icon: IconName; label: string; current: boolean; onSelect: () => void; count?: ReactNode }) {
  return (
    <li>
      <button type="button" className="nav-item" aria-current={props.current ? "page" : undefined} onClick={props.onSelect}>
        <Icon name={props.icon} />
        <span className="nav-label">{props.label}</span>
        {props.count}
      </button>
    </li>
  );
}

function TicketItem(props: {
  ticket: UiTicket;
  open: boolean;
  changed: boolean;
  doc: string | undefined;
  onOpen: (doc?: string) => void;
}) {
  const { ticket, open, changed } = props;
  const files = open ? orderFiles(ticket.files) : [];
  const shown = files.find((file) => file.name === props.doc)?.name ?? files[0]?.name;
  return (
    <li>
      <button
        type="button"
        className="tk"
        aria-current={open ? "true" : undefined}
        data-changed={changed ? "" : undefined}
        onClick={() => props.onOpen()}
      >
        <span className="tk-row">
          <span className="tk-key mono">{ticket.key}</span>
          {changed ? <span className="tk-changed">changed</span> : null}
        </span>
        <span className="tk-sub">
          {ticket.workflow?.stage ?? "no workflow"}
          {ticket.holds.length > 0 ? <span className="text-ask"> · {ticket.holds.length} held</span> : null}
          {ticket.problem !== undefined ? <span className="text-deny"> · unreadable</span> : null}
        </span>
      </button>
      {files.length > 0 ? (
        <ul className="docs" aria-label={`${ticket.key} documents`}>
          {files.map((file) => (
            <li key={file.name}>
              <button
                type="button"
                className="doc"
                aria-current={file.name === shown ? "page" : undefined}
                title={file.name}
                onClick={() => props.onOpen(file.name)}
              >
                {file.name}
              </button>
            </li>
          ))}
          {ticket.moreFiles === true ? <li className="doc-more">Only the first 100 are listed.</li> : null}
        </ul>
      ) : null}
    </li>
  );
}

export function Sidebar(props: {
  view: View;
  onView: (view: View) => void;
  tickets: readonly UiTicket[] | undefined;
  openKey: string | undefined;
  changed: ReadonlySet<string>;
  inboxCount: number;
  errorCount: number;
  /** How many runs go now; given only when this workbench has runs. */
  runsGoing?: number;
  onOpenRuns?: (() => void) | undefined;
  /** Opens the read-only Operations view; given only when this workbench has runs. */
  onOpenOperations?: (() => void) | undefined;
}) {
  const { view, onView, tickets, openKey, changed } = props;
  return (
    <nav className="sidebar" aria-label="Workbench">
      <div className="brand">
        <img src="/favicon.svg" alt="" width={22} height={22} style={{ alignSelf: "center" }} />
        <span className="wordmark">Jig</span>
        <span className="brand-sub">workbench</span>
      </div>
      <ul className="nav">
        <NavItem
          icon="inbox"
          label="Inbox"
          current={view.kind === "inbox"}
          onSelect={() => onView({ kind: "inbox" })}
          count={props.inboxCount > 0 ? <span className="count count-accent">{props.inboxCount}</span> : undefined}
        />
        <NavItem icon="board" label="Board" current={view.kind === "board"} onSelect={() => onView({ kind: "board" })} />
        <NavItem icon="activity" label="Activity" current={view.kind === "activity"} onSelect={() => onView({ kind: "activity" })} />
        <NavItem icon="usage" label="Usage" current={view.kind === "usage"} onSelect={() => onView({ kind: "usage" })} />
        {props.onOpenRuns === undefined ? null : (
          <NavItem
            icon="terminal"
            label="Runs"
            current={view.kind === "runs" || view.kind === "run"}
            onSelect={props.onOpenRuns}
            count={
              props.runsGoing !== undefined && props.runsGoing > 0 ? (
                <span className="count" title={`${props.runsGoing} going`}>
                  {props.runsGoing}
                </span>
              ) : undefined
            }
          />
        )}
        {props.onOpenOperations === undefined ? null : (
          <NavItem
            icon="operations"
            label="Operations"
            current={view.kind === "operations"}
            onSelect={props.onOpenOperations}
          />
        )}
        <NavItem
          icon="link"
          label="Connections"
          current={view.kind === "connections" || view.kind === "connection"}
          onSelect={() => onView({ kind: "connections" })}
        />
        <NavItem
          icon="plug"
          label="Plugins"
          current={view.kind === "plugins"}
          onSelect={() => onView({ kind: "plugins" })}
          count={props.errorCount > 0 ? <span className="count count-deny">{props.errorCount}</span> : undefined}
        />
      </ul>
      <div className="tree-head">
        <h2 className="label">Tickets</h2>
        {tickets === undefined ? null : <span className="label num">{tickets.length}</span>}
      </div>
      <ul className="tree" aria-label="Tickets">
        {(tickets ?? []).map((ticket) => (
          <TicketItem
            key={ticket.key}
            ticket={ticket}
            open={ticket.key === openKey}
            changed={changed.has(ticket.key)}
            doc={view.kind === "ticket" ? view.doc : undefined}
            onOpen={(doc) => onView({ kind: "ticket", key: ticket.key, ...(doc === undefined ? {} : { doc }) })}
          />
        ))}
        {tickets !== undefined && tickets.length === 0 ? <li className="tree-empty">No active tickets.</li> : null}
      </ul>
    </nav>
  );
}
