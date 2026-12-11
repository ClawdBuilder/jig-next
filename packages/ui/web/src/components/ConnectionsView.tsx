// Connections: one card for each connection of jig.json (the Jira site, a Mongo database, the log store, a relay, ...), and a page
// for each that its card opens. The page only looks: a secret reference is never resolved, and a change is made in jig.json, in
// the person's own terminal and editor.
import { useMemo } from "react";
import type { UiStatus } from "../../../src/types.ts";
import { cardsOf } from "../connection-cards.ts";
import { connectionsMeta } from "../connections.ts";
import type { Loaded } from "../hooks.ts";
import { ConnectionCardView } from "./ConnectionCardView.tsx";
import { Icon } from "./Icon.tsx";
import { CopyCommand, Empty, ErrorNote, Loading } from "./ui.tsx";

/** Nothing is set yet. Dashed, because it is not there; and no control, because the page changes nothing. */
function NoConnections({ command }: { command: string }) {
  return (
    <div className="slot-later conn-none">
      <span className="tile" data-tone="later">
        <Icon name="link" />
      </span>
      <div>
        <p>No connections are set. A connection (a database, a Jira site, a log store) is written in jig.json; this page shows it once it is.</p>
        <p className="conn-none-command">
          To see what Jig reads, run <CopyCommand command={command} />
        </p>
      </div>
    </div>
  );
}

export function ConnectionsView({ status, onRefresh, onOpen }: { status: Loaded<UiStatus>; onRefresh: () => void; onOpen: (id: string) => void }) {
  const data = status.data;
  const connections = data?.connections;
  const cards = useMemo(() => (connections === undefined ? [] : cardsOf(connections)), [connections]);
  const doctor = data?.commands.find((one) => one.command.startsWith("jig doctor"))?.command ?? "jig doctor";
  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Connections</h1>
        {data === undefined || connections === undefined ? null : <p className="view-meta">{connectionsMeta(data, cards.length)}</p>}
        <button type="button" className="btn view-action" disabled={status.loading} onClick={onRefresh}>
          <Icon name="refresh" size={14} />
          {status.loading ? "Looking again…" : "Look again"}
        </button>
      </header>
      <div className="view-body">
        {status.error === undefined ? null : <ErrorNote message={status.error} />}
        {data === undefined ? (
          status.error === undefined ? (
            <Loading what="connections" />
          ) : (
            <Empty title="Nothing to show" />
          )
        ) : connections === undefined ? (
          <Empty title="Connections are not shown">This jig is older than the page: update it to see connections.</Empty>
        ) : cards.length === 0 ? (
          <NoConnections command={doctor} />
        ) : (
          <ul className="conn-grid" aria-label="Connections">
            {cards.map((card) => (
              <li key={card.id}>
                <ConnectionCardView card={card} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
