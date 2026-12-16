// What the Runs view, a run's page and a ticket's runs share: how a state is drawn, and the controls that start, stop and
// continue. Text from the server is rendered as text.
import type { UiRun } from "../../../src/types.ts";
import { baseName, formatAgo } from "../format.ts";
import { STATE_WORD, costOf, isGoing, stateTone } from "../runs.ts";
import { Chip } from "./ui.tsx";

/** A run's state: a word, in a colour only when it needs a look. A running one has the live square. */
export function RunState({ run }: { run: Pick<UiRun, "state" | "reason"> }) {
  const tone = stateTone(run);
  return (
    <span className="run-state">
      {run.state === "running" ? <span className="live-dot" aria-hidden="true" /> : null}
      {tone === "quiet" ? (
        <span className={isGoing(run.state) ? undefined : "text-muted"}>{STATE_WORD[run.state]}</span>
      ) : (
        <Chip tone={tone}>{STATE_WORD[run.state]}</Chip>
      )}
    </span>
  );
}

/** A ticket's runs, newest first, each a button that opens the run. */
export function RunList({ runs, label, onOpen }: { runs: readonly UiRun[]; label: string; onOpen: (id: string) => void }) {
  return (
    <ul className="run-list" aria-label={label}>
      {runs.map((run) => (
        <li key={run.id}>
          <button type="button" className="run-item" onClick={() => onOpen(run.id)}>
            <RunState run={run} />
            <span className="mono run-id">{shortId(run.id)}</span>
            <span className="text-muted run-item-text" title={run.checkout}>
              {baseName(run.checkout)}, started {formatAgo(run.startedAt ?? run.createdAt)}
            </span>
            <span className="mono text-muted num">{costOf(run)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The first eight characters of a run's id: enough for `jig runs show`, and what a person can read out. */
export const shortId = (id: string): string => id.slice(0, 8);
