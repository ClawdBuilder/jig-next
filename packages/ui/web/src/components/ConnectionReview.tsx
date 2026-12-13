// What every connection form shares once a change is drafted: the outcome the page that holds the form hears, the note that tells
// where a save went, and the review (a diff with every credential hidden, what to know before it, and the Save that belongs to
// that review). The form of a Jira site, a Mongo database or a log store and the form of the git rules both end in it.
// Text from the server is rendered as text.
import type { UiConnectionSaved } from "../../../src/types.ts";
import type { ReviewEntry, SaveEntry } from "../connection-edit-flow.ts";
import { Icon } from "./Icon.tsx";
import { ErrorNote, Loading } from "./ui.tsx";

/** What the page that holds the editor does with its outcome. */
export interface EditorHost {
  /** Whether a draft that is not saved can be tested here. */
  canTestDraft: boolean;
  /** Whether a git rule can be explained while it is typed (the server says what it means). */
  canExplain?: boolean;
  /** Another connection's test is running: one test runs at a time. */
  testsBusy: boolean;
  /** The change was saved; `removed` when the connection is gone, so its page has nothing left to show. */
  onSaved(saved: UiConnectionSaved, removed: boolean): void;
  onCancel(): void;
}

/** The note that tells where a save went: what was written and where the old file is kept. Shown until it is dismissed. */
export function SavedNote({ saved, onDismiss }: { saved: UiConnectionSaved; onDismiss: () => void }) {
  return (
    <div className="note-saved" role="status">
      <span className="conn-test-ok">
        <Icon name="check" size={16} />
      </span>
      <span>
        {saved.message}
        {saved.history === undefined ? null : (
          <span className="note-more">
            The file as it was is kept in <span className="mono">{saved.history}</span>.
          </span>
        )}
      </span>
      <button type="button" className="btn btn-icon" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

/** One line of a diff, by what it starts with. A header or hunk line is quiet; a removed line and an added one carry their sign in colour. */
function diffClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) return "diff-meta";
  if (line.startsWith("+")) return "diff-add";
  if (line.startsWith("-")) return "diff-del";
  return "diff-same";
}

export function Diff({ text }: { text: string }) {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return (
    <pre className="edit-diff" aria-label="The changes to jig.json" tabIndex={0}>
      {lines.map((line, index) => (
        <span key={index} className={`diff-line ${diffClass(line)}`}>
          {line === "" ? " " : line}
        </span>
      ))}
    </pre>
  );
}

/** What a review found: why a save is refused, what to know before it, the diff, and the Save that belongs to it. */
export function Review({
  entry,
  removing,
  save,
  canSave,
  onSave,
  onBack,
}: {
  entry: ReviewEntry;
  removing: boolean;
  save: SaveEntry;
  canSave: boolean;
  onSave: () => void;
  onBack: () => void;
}) {
  const preview = entry.preview;
  return (
    <section className="group edit-review" aria-label="Review changes" aria-busy={entry.running}>
      <h2 className="label group-title">{removing ? "Review: remove this connection" : "Review changes"}</h2>
      {entry.running ? <Loading what="the changes" /> : null}
      <ErrorNote message={entry.error} />
      {entry.unchanged === true ? <p className="edit-hint">Nothing to save: the form says what your settings already say.</p> : null}
      {preview === undefined
        ? null
        : preview.problems.map((problem) => (
            <ErrorNote key={problem} message={problem} />
          ))}
      {preview === undefined
        ? null
        : preview.warnings.map((warning) => (
            <p key={warning} className="note-ask">
              <Icon name="alert" size={16} />
              <span>{warning}</span>
            </p>
          ))}
      {preview === undefined || preview.diff === "" ? null : <Diff text={preview.diff} />}
      {preview === undefined ? null : (
        <p className="edit-hint">
          Save writes <span className="mono">{preview.file}</span>. The file as it is now is copied to the settings history first, and nothing
          else is changed.
        </p>
      )}
      <ErrorNote message={save.error} />
      <div className="edit-actions">
        <button type="button" className="btn btn-primary" disabled={!canSave} aria-busy={save.running} onClick={onSave}>
          {save.running ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn" disabled={save.running} onClick={onBack}>
          Back to editing
        </button>
      </div>
    </section>
  );
}
