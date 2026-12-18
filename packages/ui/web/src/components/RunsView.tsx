// The Runs view: the agents the daemon started, newest first, and the form that starts one. A row opens the run. Starting asks
// the person to review what will happen before anything does (see RunStart.tsx). Where no daemon can be reached the list
// still shows, from the daemon's files, and the form shows the commands to run instead.
import type { UiRuns } from "../../../src/types.ts";
import type { RunAnswer } from "../api.ts";
import { baseName, formatAgo } from "../format.ts";
import type { Loaded } from "../hooks.ts";
import type { RunsServer } from "../runs-flow.ts";
import { agentName, costOf, runsMeta } from "../runs.ts";
import { RunStart } from "./RunStart.tsx";
import { RunState, shortId } from "./RunParts.tsx";
import { StartedNote } from "./RunDetail.tsx";
import { Empty, ErrorNote, Loading } from "./ui.tsx";

export function RunsView({
  runs,
  starting,
  ticket,
  notice,
  api,
  onDismiss,
  onStart,
  onCancel,
  onStarted,
  onOpenRun,
}: {
  runs: Loaded<UiRuns>;
  /** The Start form is open. */
  starting: boolean;
  /** The ticket the form begins with. */
  ticket: string | undefined;
  notice: string | undefined;
  api?: RunsServer;
  onDismiss: () => void;
  onStart: () => void;
  onCancel: () => void;
  onStarted: (answer: RunAnswer) => void;
  onOpenRun: (id: string) => void;
}) {
  const data = runs.data;
  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Runs</h1>
        <p className="view-meta">{data === undefined ? "the agents Jig started" : runsMeta(data)}</p>
        {starting ? null : (
          <div className="view-actions">
            <button type="button" className="btn btn-primary" onClick={onStart}>
              Start a run
            </button>
          </div>
        )}
      </header>
      <div className="view-body">
        {notice === undefined ? null : <StartedNote text={notice} onDismiss={onDismiss} />}
        {runs.error !== undefined && data === undefined ? <ErrorNote message={runs.error} /> : null}
        {data === undefined && runs.error === undefined ? <Loading what="runs" /> : null}
        {starting ? (
          <RunStart runs={data} initialTicket={ticket} {...(api === undefined ? {} : { api })} onStarted={onStarted} onCancel={onCancel} />
        ) : null}
        {data === undefined ? null : data.runs.length === 0 ? (
          <Empty title="No runs yet">Start an agent on a ticket here, or with jig-v2 work in a terminal. Its runs appear here.</Empty>
        ) : (
          <section className="group" aria-label="Runs">
            <table className="records run-table">
              <thead>
                <tr>
                  <th scope="col" className="label">
                    Ticket
                  </th>
                  <th scope="col" className="label">
                    State
                  </th>
                  <th scope="col" className="label">
                    Checkout
                  </th>
                  <th scope="col" className="label">
                    Started
                  </th>
                  <th scope="col" className="label">
                    Ended
                  </th>
                  <th scope="col" className="label r">
                    Cost
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.runs.map((run) => (
                  <tr key={run.id} onClick={() => onOpenRun(run.id)}>
                    <td>
                      <button
                        type="button"
                        className="row-open mono"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenRun(run.id);
                        }}
                      >
                        {run.ticket}
                        <span className="sr-only">, run {shortId(run.id)}</span>
                      </button>
                    </td>
                    <td>
                      <RunState run={run} />
                    </td>
                    <td className="cell-clip" title={run.checkout}>
                      <span className="mono">{baseName(run.checkout)}</span>
                      {run.agent === "claude-code" ? null : <span className="text-muted"> {agentName(run.agent)}</span>}
                    </td>
                    <td className="text-muted" title={run.startedAt ?? run.createdAt}>
                      {formatAgo(run.startedAt ?? run.createdAt)}
                    </td>
                    <td className="text-muted" title={run.endedAt}>
                      {run.endedAt === undefined ? "–" : formatAgo(run.endedAt)}
                    </td>
                    <td className="r mono num">{costOf(run)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.more ? (
              <p className="conn-note">
                Only the newest {data.runs.length} are listed. <code className="mono tick">jig-v2 runs list</code> shows more.
              </p>
            ) : null}
          </section>
        )}
      </div>
    </div>
  );
}
