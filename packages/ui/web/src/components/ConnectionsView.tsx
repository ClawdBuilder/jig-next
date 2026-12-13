// Connections: one card for each connection of jig.json (the Jira site, a Mongo database, the log store, a relay, ...), and a page
// for each that its card opens. A secret reference is never resolved. Where the workbench can change connections, "Add
// connection" opens the form of a new Jira site, Mongo database or log store; where it cannot, a change is made in jig.json, in
// the person's own terminal and editor.
import { useMemo, useState } from "react";
import type { UiConnectionKind, UiConnectionSaved, UiStatus } from "../../../src/types.ts";
import { cardsOf } from "../connection-cards.ts";
import { connectionsMeta } from "../connections.ts";
import type { Loaded } from "../hooks.ts";
import { ConnectionCardView } from "./ConnectionCardView.tsx";
import { ConnectionEditor } from "./ConnectionEditor.tsx";
import { SavedNote } from "./ConnectionReview.tsx";
import { Icon } from "./Icon.tsx";
import { CopyCommand, Empty, ErrorNote, Loading } from "./ui.tsx";

/** What the overview needs where the workbench can change connections: left out, the overview only looks. */
export interface ViewEdit {
  canTestDraft: boolean;
  canExplain: boolean;
  /** One test runs at a time: true while any connection is tested. */
  testsBusy: boolean;
  saved: UiConnectionSaved | undefined;
  onSaved(saved: UiConnectionSaved): void;
  onDismiss(): void;
}

const KINDS: readonly { kind: UiConnectionKind; label: string }[] = [
  { kind: "jira", label: "Jira site" },
  { kind: "mongo", label: "Mongo database" },
  { kind: "logs", label: "Log store" },
  { kind: "git", label: "Git rules" },
];

/** The kinds of connection that have a form. */
function Chooser({ onChoose }: { onChoose: (kind: UiConnectionKind) => void }) {
  return (
    <div className="conn-add" role="group" aria-label="What to add">
      <span className="text-muted">Add a</span>
      {KINDS.map((one) => (
        <button key={one.kind} type="button" className="btn" onClick={() => onChoose(one.kind)}>
          {one.label}
        </button>
      ))}
    </div>
  );
}

/** Nothing is set yet. Dashed, because it is not there; and no control, unless the workbench can add one. */
function NoConnections({ command, canAdd }: { command: string; canAdd: boolean }) {
  return (
    <div className="slot-later conn-none">
      <span className="tile" data-tone="later">
        <Icon name="link" />
      </span>
      <div>
        <p>
          {canAdd
            ? "No connections are set. Add one with the button above, or write it in jig.json; this page shows it once it is."
            : "No connections are set. A connection (a database, a Jira site, a log store) is written in jig.json; this page shows it once it is."}
        </p>
        <p className="conn-none-command">
          To see what Jig reads, run <CopyCommand command={command} />
        </p>
      </div>
    </div>
  );
}

export function ConnectionsView({
  status,
  onRefresh,
  onOpen,
  edit,
}: {
  status: Loaded<UiStatus>;
  onRefresh: () => void;
  onOpen: (id: string) => void;
  edit?: ViewEdit;
}) {
  // "closed", the chooser, or the form of a new connection of a kind.
  const [adding, setAdding] = useState<"closed" | "choose" | UiConnectionKind>("closed");
  const data = status.data;
  const connections = data?.connections;
  const cards = useMemo(() => (connections === undefined ? [] : cardsOf(connections)), [connections]);
  const doctor = data?.commands.find((one) => one.command.startsWith("jig doctor"))?.command ?? "jig doctor";
  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Connections</h1>
        {data === undefined || connections === undefined ? null : <p className="view-meta">{connectionsMeta(data, cards.length)}</p>}
        {edit === undefined ? (
          <button type="button" className="btn view-action" disabled={status.loading} onClick={onRefresh}>
            <Icon name="refresh" size={14} />
            {status.loading ? "Looking again…" : "Look again"}
          </button>
        ) : (
          <div className="view-actions">
            <button type="button" className="btn" disabled={adding !== "closed" || connections === undefined} onClick={() => setAdding("choose")}>
              Add connection
            </button>
            <button type="button" className="btn" disabled={status.loading} onClick={onRefresh}>
              <Icon name="refresh" size={14} />
              {status.loading ? "Looking again…" : "Look again"}
            </button>
          </div>
        )}
      </header>
      <div className="view-body">
        {status.error === undefined ? null : <ErrorNote message={status.error} />}
        {edit?.saved === undefined ? null : <SavedNote saved={edit.saved} onDismiss={edit.onDismiss} />}
        {edit !== undefined && adding === "choose" ? <Chooser onChoose={setAdding} /> : null}
        {edit !== undefined && adding !== "closed" && adding !== "choose" ? (
          <ConnectionEditor
            query={{ connector: adding }}
            host={{
              canTestDraft: edit.canTestDraft,
              canExplain: edit.canExplain,
              testsBusy: edit.testsBusy,
              onSaved: (saved) => {
                setAdding("closed");
                edit.onSaved(saved);
              },
              onCancel: () => setAdding("closed"),
            }}
          />
        ) : data === undefined ? (
          status.error === undefined ? (
            <Loading what="connections" />
          ) : (
            <Empty title="Nothing to show" />
          )
        ) : connections === undefined ? (
          <Empty title="Connections are not shown">This jig is older than the page: update it to see connections.</Empty>
        ) : cards.length === 0 ? (
          <NoConnections command={doctor} canAdd={edit !== undefined} />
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
