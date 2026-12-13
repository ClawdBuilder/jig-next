// The form that adds, changes and removes a connection of the person's own jig.json, on the connection's page or on the
// overview. It never writes by itself: "Review changes" shows what would change (a diff with every credential hidden) and a
// Save that works only for that review; "Test this draft" asks the connection one small question that only reads, with what
// is in the form and before anything is saved. A credential field takes a secret reference and nothing else, an address
// takes no user or password, and what the company locks is read-only with a lock. Text from the server is rendered as text.
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { UiConnectionForm, UiConnectionFormQuery, UiConnectionSaved } from "../../../src/types.ts";
import { connectionFormPath } from "../api.ts";
import { runDraftTest, runReview, runSave, serverApi } from "../connection-edit-flow.ts";
import type { DraftTestEntry, EditApi, ReviewEntry, SaveEntry } from "../connection-edit-flow.ts";
import {
  addRow,
  defaultText,
  draftOf,
  fieldsOf,
  isEditable,
  isFullyLocked,
  isLocked,
  followsCompany,
  withCurrent,
  isNamedForm,
  keptFromCompany,
  keepAgain,
  keyOf,
  lockedField,
  problemsOf,
  removalOf,
  removeRow,
  replaceKept,
  setRow,
  setText,
  startState,
  textOf,
  environmentChoices,
  wasKept,
} from "../connection-edit.ts";
import type { Field, FormState } from "../connection-edit.ts";
import { useJson, useNow } from "../hooks.ts";
import { LockMark } from "./ConnectionParts.tsx";
import { TestResult } from "./ConnectionTest.tsx";
import { Icon } from "./Icon.tsx";
import { ErrorNote, Loading } from "./ui.tsx";

/** What the page that holds the editor does with its outcome. */
export interface EditorHost {
  /** Whether a draft that is not saved can be tested here. */
  canTestDraft: boolean;
  /** Another connection's test is running: one test runs at a time. */
  testsBusy: boolean;
  /** The change was saved; `removed` when the connection is gone, so its page has nothing left to show. */
  onSaved(saved: UiConnectionSaved, removed: boolean): void;
  onCancel(): void;
}

const NEW_ENVIRONMENT = "+new";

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

/** The mark of a field a new connection needs: an asterisk to the eye, and a word to a screen reader. */
function Required() {
  return (
    <>
      <span aria-hidden="true"> *</span>
      <span className="sr-only"> (required)</span>
    </>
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

// The inputs ------------------------------------------------------------------------------------------------------------------

/** One row of the form: its label (and the lock), the input, what the company gives, and what is wrong with the text. */
function FieldRow({
  field,
  form,
  state,
  problem,
  onChange,
}: {
  field: Field;
  form: UiConnectionForm;
  state: FormState;
  problem: string | undefined;
  onChange: (next: FormState) => void;
}) {
  const id = `f-${field.path.replace(/\./g, "-")}`;
  const locked = lockedField(form, field);
  const kept = state.kept.includes(field.path);
  const company = defaultText(form, field.path);
  const text = textOf(state, field.path);
  const followsIt = followsCompany(form, state, field.path);
  const described = [field.hint === undefined ? undefined : `${id}-hint`, problem === undefined ? undefined : `${id}-problem`]
    .filter((one) => one !== undefined)
    .join(" ");
  const mono = field.type === "address" || field.type === "reference";
  let control: ReactNode;
  if (field.type === "choice") {
    control = (
      <select id={id} className="field" value={text} disabled={locked} aria-describedby={described || undefined} onChange={(event) => onChange(setText(state, field.path, event.target.value))}>
        {(field.choices ?? []).map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    );
  } else if (kept) {
    control = (
      <span className="edit-kept">
        <span className="text-muted">{keptFromCompany(form, field.path) ? "Set by your company, not shown" : "Kept as it is in jig.json, not shown"}</span>
        <button id={id} type="button" className="btn" disabled={locked} onClick={() => onChange(replaceKept(state, field.path))}>
          Replace
        </button>
      </span>
    );
  } else {
    control = (
      <span className="edit-kept">
        <input
          id={id}
          className={`field edit-input${mono ? " mono" : ""}`}
          type="text"
          value={text}
          disabled={locked}
          placeholder={company ?? field.example ?? ""}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={problem === undefined ? undefined : true}
          aria-describedby={described || undefined}
          onChange={(event) => onChange(setText(state, field.path, event.target.value))}
        />
        {field.type === "reference" && wasKept(form, field.path) && !locked ? (
          <button type="button" className="btn" onClick={() => onChange(keepAgain(form, state, field.path))}>
            {keptFromCompany(form, field.path) ? "Keep your company's" : "Keep what jig.json has"}
          </button>
        ) : null}
      </span>
    );
  }
  return (
    <div className="edit-row">
      <label className="edit-label" htmlFor={id}>
        {field.label}
        {field.required && state.action === "add" && company === undefined && !locked ? <Required /> : null}
        {locked ? <LockMark /> : null}
      </label>
      <div className="edit-control">
        {control}
        {field.type === "reference" && !kept && !locked ? (
          <p className="edit-hint">
            A reference to where the secret is kept ({form.secretBackends.map((one) => `${one}:`).join(" ") || "none is turned on"}), never the secret.
          </p>
        ) : null}
        {field.hint === undefined ? null : (
          <p id={`${id}-hint`} className="edit-hint">
            {field.hint}
          </p>
        )}
        {company === undefined || (kept && keptFromCompany(form, field.path)) || (followsIt && locked) ? null : followsIt ? (
          <p className="edit-hint">Your company gives this value. It stays your company's until you enter another.</p>
        ) : (
          <p className="edit-hint">
            Your company's: <span className="mono">{company}</span>
          </p>
        )}
        {problem === undefined ? null : (
          <p id={`${id}-problem`} className="edit-problem">
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}

/** Mongo: the environment a new connection is in (one that is defined, or a new one with its kind); fixed for one that exists. */
function MongoEnvironment({
  form,
  state,
  problem,
  onChange,
}: {
  form: UiConnectionForm;
  state: FormState;
  problem: string | undefined;
  onChange: (next: FormState) => void;
}) {
  if (state.action === "edit") {
    return (
      <div className="edit-row">
        <span className="edit-label">Environment</span>
        <div className="edit-control">
          <span className="mono">{form.environment}</span>
        </div>
      </div>
    );
  }
  const pick = state.created ? NEW_ENVIRONMENT : state.environment;
  return (
    <>
      <div className="edit-row">
        <label className="edit-label" htmlFor="f-environment">
          Environment
          <Required />
        </label>
        <div className="edit-control">
          <select
            id="f-environment"
            className="field"
            value={pick}
            onChange={(event) => {
              const value = event.target.value;
              onChange(value === NEW_ENVIRONMENT ? { ...state, created: true, environment: "" } : { ...state, created: false, environment: value });
            }}
          >
            <option value="">Pick one</option>
            {environmentChoices(form).map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
            <option value={NEW_ENVIRONMENT}>A new environment…</option>
          </select>
          {state.created ? null : problem === undefined ? null : <p className="edit-problem">{problem}</p>}
        </div>
      </div>
      {state.created ? (
        <>
          <div className="edit-row">
            <label className="edit-label" htmlFor="f-new-environment">
              New environment
            </label>
            <div className="edit-control">
              <input
                id="f-new-environment"
                className="field edit-input mono"
                type="text"
                value={state.environment}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={problem === undefined ? undefined : true}
                onChange={(event) => onChange({ ...state, environment: event.target.value })}
              />
              {problem === undefined ? null : <p className="edit-problem">{problem}</p>}
            </div>
          </div>
          <div className="edit-row">
            <label className="edit-label" htmlFor="f-new-kind">
              Its kind
            </label>
            <div className="edit-control">
              <select
                id="f-new-kind"
                className="field"
                value={state.createdKind}
                onChange={(event) => onChange({ ...state, createdKind: event.target.value === "production" ? "production" : "test" })}
              >
                <option value="test">test: a call may go ahead with less asking</option>
                <option value="production">production: masked, and writes are denied</option>
              </select>
              <p className="edit-hint">The kind decides what a call here may do, so it is shown again in the review. It is written to your jig.json.</p>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}

/** The log environments of a store: a name, the index or stream selector, and the Jig environment its results are judged in. */
function LogEnvironments({
  form,
  state,
  problems,
  onChange,
}: {
  form: UiConnectionForm;
  state: FormState;
  problems: Record<string, string>;
  onChange: (next: FormState) => void;
}) {
  const loki = textOf(state, "backend.type") === "loki";
  const locked = form.locked.includes("environments");
  return (
    <section className="group" aria-label="Environments">
      <h2 className="label group-title">
        Environments {locked ? <LockMark /> : null}
      </h2>
      {state.rows.length === 0 ? <p className="edit-hint">No environment of your own yet.</p> : null}
      {state.rows.length === 0 ? null : (
        <div className="conn-table-wrap">
          <table className="conn-table edit-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">{loki ? "Stream selector" : "Index pattern"}</th>
                <th scope="col">Jig environment</th>
                <th scope="col">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {state.rows.map((row) => {
                const rowLocked = locked || (isLocked(form.locked, `environments.${row.name.trim()}`) && row.name.trim() !== "");
                const nameProblem = problems[`rows.${row.key}.name`];
                const targetProblem = problems[`rows.${row.key}.target`];
                return (
                  <tr key={row.key}>
                    <td>
                      <input
                        className="field edit-input mono"
                        type="text"
                        aria-label="Environment name"
                        value={row.name}
                        disabled={rowLocked || row.inCompany}
                        aria-invalid={nameProblem === undefined ? undefined : true}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) => onChange(setRow(state, row.key, { name: event.target.value }))}
                      />
                      {row.inCompany ? <p className="edit-hint">Your company's</p> : null}
                      {nameProblem === undefined ? null : <p className="edit-problem">{nameProblem}</p>}
                    </td>
                    <td>
                      <input
                        className="field edit-input mono"
                        type="text"
                        aria-label={loki ? "Stream selector" : "Index pattern"}
                        value={row.target}
                        disabled={rowLocked}
                        placeholder={loki ? '{app="orders-api"}' : "app-prod-*"}
                        aria-invalid={targetProblem === undefined ? undefined : true}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(event) => onChange(setRow(state, row.key, { target: event.target.value }))}
                      />
                      {targetProblem === undefined ? null : <p className="edit-problem">{targetProblem}</p>}
                    </td>
                    <td>
                      <select
                        className="field"
                        aria-label="Jig environment"
                        value={row.jigEnvironment}
                        disabled={rowLocked}
                        onChange={(event) => onChange(setRow(state, row.key, { jigEnvironment: event.target.value }))}
                      >
                        <option value="">Its own name</option>
                        {withCurrent(environmentChoices(form), row.jigEnvironment).map((choice) => (
                          <option key={choice.value} value={choice.value}>
                            {choice.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label={`Remove ${row.name.trim() === "" ? "this environment" : row.name.trim()}`}
                        title={row.inCompany ? "Your company defines this environment: it cannot be removed here" : "Remove this environment"}
                        disabled={rowLocked || row.inCompany}
                        onClick={() => onChange(removeRow(state, row.key))}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {locked ? null : (
        <p className="edit-add">
          <button type="button" className="btn" onClick={() => onChange(addRow(state))}>
            Add an environment
          </button>
        </p>
      )}
      <p className="edit-hint">
        Changing an environment of your company's writes only what you change into your own jig.json. Filters and the other keys of an environment
        stay as they are: change them in jig.json.
      </p>
    </section>
  );
}


// The form -----------------------------------------------------------------------------------------------------------------------

const TITLES = { jira: "Jira site", mongo: "Mongo database", logs: "Log store" } as const;

/** The form of one connection, once the server has given it. */
export function EditorForm({ form, host, api = serverApi }: { form: UiConnectionForm; host: EditorHost; api?: EditApi }) {
  const [state, setState] = useState<FormState>(() => startState(form));
  const [attempted, setAttempted] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [review, setReview] = useState<ReviewEntry | undefined>();
  const [save, setSave] = useState<SaveEntry>({ running: false });
  const [test, setTest] = useState<DraftTestEntry>({ running: false });
  const now = useNow(30_000);
  const editable = isEditable(form);
  const draft = useMemo(() => (removing ? removalOf(form) : draftOf(form, state)), [form, state, removing]);
  const key = keyOf(draft);
  const shown = problemsOf(form, state, attempted);
  const current = review !== undefined && review.key === key ? review : undefined;
  const token = current?.preview?.token;
  const canSave = token !== undefined && current?.preview?.problems.length === 0 && !save.running && !current.running;

  const change = (next: FormState): void => {
    setState(next);
    setRemoving(false);
    setReview(undefined);
    setSave({ running: false });
    setTest({ running: false });
  };
  const complete = (): boolean => {
    setAttempted(true);
    return Object.keys(problemsOf(form, state, true)).length === 0;
  };
  const askReview = (): void => {
    if (!editable || !complete()) return;
    setSave({ running: false });
    void runReview(draft, api, setReview);
  };
  const askRemoval = (): void => {
    setRemoving(true);
    setSave({ running: false });
    void runReview(removalOf(form), api, setReview);
  };
  const askTest = (): void => {
    if (!complete()) return;
    void runDraftTest(draft, api, setTest);
  };
  const doSave = (): void => {
    if (token === undefined) return;
    void runSave(token, api, (entry) => {
      setSave(entry);
      if (entry.saved !== undefined) host.onSaved(entry.saved, removing);
      // A token is used once: after a refusal the review has to be made again.
      else if (entry.error !== undefined) setReview(undefined);
    });
  };

  const fields = fieldsOf(form, state);
  const title = TITLES[form.connector];
  const named = isNamedForm(form);
  return (
    <form
      className="edit"
      aria-label={state.action === "add" ? `Add a ${title.toLowerCase()}` : `Change the ${title.toLowerCase()}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        askReview();
      }}
    >
      {isFullyLocked(form) ? (
        <p className="note-lock">
          <LockMark /> Your company locks this connection, so your own jig.json cannot change it. You can still test it.
        </p>
      ) : null}
      {named ? (
        <p className="note-lock">
          This environment has several connections by name. Change them in jig.json; here you can test or remove it.
        </p>
      ) : null}
      {editable ? (
        <>
          <section className="group" aria-label={title}>
            <h2 className="label group-title">{state.action === "add" ? `New ${title.toLowerCase()}` : title}</h2>
            <div className="edit-rows">
              {form.connector === "mongo" ? <MongoEnvironment form={form} state={state} problem={shown.environment} onChange={change} /> : null}
              {fields.map((field) => (
                <FieldRow key={field.path} field={field} form={form} state={state} problem={shown[field.path]} onChange={change} />
              ))}
            </div>
          </section>
          {form.connector === "logs" ? <LogEnvironments form={form} state={state} problems={shown} onChange={change} /> : null}
        </>
      ) : null}
      <div className="edit-actions">
        {editable ? (
          <button type="submit" className="btn btn-primary" disabled={review?.running === true}>
            Review changes
          </button>
        ) : null}
        {host.canTestDraft ? (
          <button
            type="button"
            className="btn"
            disabled={host.testsBusy || test.running || removing}
            aria-busy={test.running}
            title={
              host.testsBusy && !test.running
                ? "Another connection is being tested."
                : "Asks this connection one small question that only reads, with what is in the form. Nothing is saved."
            }
            onClick={askTest}
          >
            <Icon name="refresh" size={14} />
            {test.running ? "Testing…" : "Test this draft"}
          </button>
        ) : null}
        <button type="button" className="btn" onClick={host.onCancel}>
          Cancel
        </button>
        {form.own && form.id !== undefined ? (
          <button type="button" className="btn edit-remove" disabled={review?.running === true} onClick={askRemoval}>
            Remove connection
          </button>
        ) : null}
      </div>
      {test.result === undefined ? null : (
        <div className="conn-test">
          <TestResult result={test.result} now={now} />
        </div>
      )}
      <p className="edit-hint">Nothing is written until you review the changes and press Save.</p>
      {current === undefined ? null : (
        <Review
          entry={current}
          removing={removing}
          save={save}
          canSave={canSave}
          onSave={doSave}
          onBack={() => {
            setReview(undefined);
            setRemoving(false);
          }}
        />
      )}
    </form>
  );
}

/** Opens the form of a card, or of a new connection, and shows it when the server has it. */
export function ConnectionEditor({ query, host, api }: { query: UiConnectionFormQuery; host: EditorHost; api?: EditApi }) {
  const found = useJson<UiConnectionForm>(connectionFormPath(query), 0);
  if (found.data === undefined) {
    return (
      <div className="edit">
        {found.error === undefined ? <Loading what="the form" /> : <ErrorNote message={found.error} />}
        <div className="edit-actions">
          <button type="button" className="btn" onClick={host.onCancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  }
  return <EditorForm form={found.data} host={host} {...(api === undefined ? {} : { api })} />;
}
