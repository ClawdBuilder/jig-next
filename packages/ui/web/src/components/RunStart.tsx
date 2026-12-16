// Starting an agent on a ticket: a form (the ticket, the checkout and, if wished, a first message), then a review that says
// exactly what will happen, then Start. The review is what the server's token belongs to: nothing starts that it did not
// show. Where no daemon can be reached the form stays and shows the command to run instead, and says why.
import { useState } from "react";
import type { UiRunPlan, UiRuns } from "../../../src/types.ts";
import type { RunAnswer } from "../api.ts";
import { runReview, runStart, runsServer } from "../runs-flow.ts";
import type { ActionEntry, ReviewEntry, RunsServer } from "../runs-flow.ts";
import { agentName, daemonCommand, EMPTY_START, workCommand } from "../runs.ts";
import type { StartForm } from "../runs.ts";
import { Icon } from "./Icon.tsx";
import { CopyCommand, ErrorNote, Loading, Ticks } from "./ui.tsx";

/** The last part of a path, which is what a quick pick says; the whole path is its title. */
const lastPart = (folder: string): string => folder.split("/").filter(Boolean).at(-1) ?? folder;

/** Why the page cannot start agents now, and what to run in a terminal instead. */
export function NoDaemon({ reason, flag, form }: { reason: string; flag: string | undefined; form: StartForm }) {
  return (
    <div className="note-ask run-nodaemon" role="status">
      <Icon name="alert" size={16} />
      <div>
        <p>
          <Ticks text={reason} /> The page starts and stops agents only through the Jig daemon, so here it shows the commands instead.
        </p>
        <p className="run-cmd-line">
          <span className="text-muted">Start the daemon</span> <CopyCommand command={daemonCommand(flag)} />
        </p>
        <p className="run-cmd-line">
          <span className="text-muted">Then start the run</span> <CopyCommand command={workCommand(form, flag)} />
        </p>
      </div>
    </div>
  );
}

/** What a start would do, in the order a person decides by: who, where, with what, and what the agent is allowed. */
export function PlanReview({
  plan,
  action,
  onStart,
  onBack,
}: {
  plan: UiRunPlan;
  action: ActionEntry;
  onStart: () => void;
  onBack: () => void;
}) {
  return (
    <section className="group edit-review run-review" aria-label="Review the start" aria-busy={action.running}>
      <h2 className="label group-title">Review: start an agent</h2>
      <dl className="conn-dl">
        <div>
          <dt>Agent</dt>
          <dd>{agentName(plan.agent)}</dd>
        </div>
        <div>
          <dt>Ticket</dt>
          <dd className="mono">{plan.ticket}</dd>
        </div>
        <div>
          <dt>Checkout</dt>
          <dd className="mono">{plan.checkout}</dd>
        </div>
        <div>
          <dt>{agentName(plan.agent)} profile</dt>
          <dd>
            <span className="mono">{plan.profile.dir}</span>
            <span className="text-muted">from {plan.profile.from}</span>
          </dd>
        </div>
        <div>
          <dt>First message</dt>
          <dd>
            {plan.message === undefined ? (
              <span className="text-muted">None. The agent is told to work on the ticket, following its workflow.</span>
            ) : (
              <span className="run-message">{plan.message}</span>
            )}
          </dd>
        </div>
      </dl>
      <ul className="run-will" aria-label="What will happen">
        {plan.will.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <ErrorNote message={action.error} />
      <div className="edit-actions">
        <button type="button" className="btn btn-primary" disabled={action.running} aria-busy={action.running} onClick={onStart}>
          {action.running ? "Starting…" : "Start"}
        </button>
        <button type="button" className="btn" disabled={action.running} onClick={onBack}>
          Back to editing
        </button>
      </div>
    </section>
  );
}

/** The form itself: what the person types, why they cannot start, and what the last attempt said. */
export function StartFormView({
  runs,
  control,
  form,
  review,
  refused,
  onChange,
  onBegin,
  onCancel,
}: {
  runs: UiRuns | undefined;
  control: UiRuns["control"] | undefined;
  form: StartForm;
  review: ReviewEntry | undefined;
  refused: string | undefined;
  onChange: (patch: Partial<StartForm>) => void;
  onBegin: () => void;
  onCancel: () => void;
}) {
  const problems = review?.preview?.problems ?? [];
  return (
    <section className="group run-start" aria-label="Start a run" aria-busy={review?.running === true}>
      <h2 className="label group-title">Start an agent on a ticket</h2>
      {control === undefined ? <Loading what="what the daemon can do" /> : null}
      {control?.available === false ? <NoDaemon reason={control.reason} flag={runs?.configFlag} form={form} /> : null}
      {control?.available === true && control.note !== undefined ? <p className="edit-hint">{control.note}</p> : null}
      <div className="edit-rows">
        <div className="edit-row">
          <label className="edit-label" htmlFor="run-ticket">
            Ticket
          </label>
          <div className="edit-control">
            <input
              id="run-ticket"
              className="field mono edit-input"
              value={form.ticket}
              autoComplete="off"
              spellCheck={false}
              placeholder="ORDERS-12"
              onChange={(event) => onChange({ ticket: event.target.value })}
            />
          </div>
        </div>
        <div className="edit-row">
          <label className="edit-label" htmlFor="run-repo">
            Checkout folder
          </label>
          <div className="edit-control">
            <input
              id="run-repo"
              className="field mono edit-input"
              value={form.repo}
              autoComplete="off"
              spellCheck={false}
              placeholder="~/dev/orders-api"
              onChange={(event) => onChange({ repo: event.target.value })}
            />
            <p className="edit-hint">The top folder of the git checkout the agent works in. Its full path, starting with / or ~/.</p>
            {runs === undefined || runs.checkouts.length === 0 ? null : (
              <div className="run-picks" role="group" aria-label="Checkouts used before">
                <span className="text-muted">Used before</span>
                {runs.checkouts.map((folder) => (
                  <button key={folder} type="button" className="btn" title={folder} onClick={() => onChange({ repo: folder })}>
                    <span className="mono">{lastPart(folder)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="edit-row">
          <label className="edit-label" htmlFor="run-prompt">
            First message
          </label>
          <div className="edit-control">
            <textarea
              id="run-prompt"
              className="field field-area"
              value={form.prompt}
              rows={4}
              placeholder="Optional. Left empty, the agent is told to work on the ticket, following its workflow."
              onChange={(event) => onChange({ prompt: event.target.value })}
            />
          </div>
        </div>
      </div>
      <ErrorNote message={refused} />
      <ErrorNote message={review?.error} />
      {problems.map((problem) => (
        <ErrorNote key={problem} message={problem} />
      ))}
      {review?.running === true ? <Loading what="the review" /> : null}
      <div className="edit-actions">
        {control?.available === true ? (
          <button type="button" className="btn btn-primary" disabled={review?.running === true} onClick={onBegin}>
            Review
          </button>
        ) : null}
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

export function RunStart({
  runs,
  initialTicket,
  api = runsServer,
  onStarted,
  onCancel,
}: {
  runs: UiRuns | undefined;
  initialTicket?: string | undefined;
  api?: RunsServer;
  onStarted: (answer: RunAnswer) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<StartForm>({ ...EMPTY_START, ticket: initialTicket ?? "" });
  const [review, setReview] = useState<ReviewEntry | undefined>();
  const [action, setAction] = useState<ActionEntry>({ running: false });
  // What the last start said when it was refused: its review is spent, so the form comes back with the words.
  const [refused, setRefused] = useState<string | undefined>();
  const control = runs?.control;
  const plan = review?.preview?.plan;
  const token = review?.preview?.token;

  const change = (patch: Partial<StartForm>) => {
    setForm((before) => ({ ...before, ...patch }));
    setReview(undefined);
    setRefused(undefined);
  };
  const begin = () => {
    setRefused(undefined);
    void runReview(form, api, setReview);
  };
  const start = () => {
    if (token === undefined) return;
    void runStart(token, api, (entry) => {
      setAction(entry);
      if (entry.answer !== undefined) onStarted(entry.answer);
      else if (entry.error !== undefined) {
        // The token is spent whatever came of it: back to the form, with the words, to review again.
        setReview(undefined);
        setRefused(entry.error);
      }
    });
  };

  if (control?.available === true && plan !== undefined && token !== undefined) {
    return <PlanReview plan={plan} action={action} onStart={start} onBack={() => setReview(undefined)} />;
  }
  return (
    <StartFormView
      runs={runs}
      control={control}
      form={form}
      review={review}
      refused={refused}
      onChange={change}
      onBegin={begin}
      onCancel={onCancel}
    />
  );
}
