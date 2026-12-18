// One run: how it stands and how it ended, what the agent said last and what went wrong (redacted when the daemon wrote it,
// as `jig runs show` prints it), where and with which Claude Code profile it ran, and what can be done about it: Stop while
// it goes, Reply once it has ended. Where no daemon can be reached those are the commands to run instead.
import { useState } from "react";
import type { UiRun, UiRunDetail, UiRuns } from "../../../src/types.ts";
import { runDetailPath } from "../api.ts";
import type { RunAnswer } from "../api.ts";
import { formatClock, formatSince } from "../format.ts";
import type { Loaded } from "../hooks.ts";
import { useJson, useNow } from "../hooks.ts";
import { runReply, runStop, runsServer } from "../runs-flow.ts";
import type { ActionEntry, RunsServer } from "../runs-flow.ts";
import { agentName, coldHours, costOf, endingOf, isGoing, replyCommand, stopCommand } from "../runs.ts";
import { Icon } from "./Icon.tsx";
import { RunState, shortId } from "./RunParts.tsx";
import { CopyCommand, Empty, ErrorNote, Loading, Ticks } from "./ui.tsx";

/** The note under a run that was just started or continued: said once, until it is dismissed. */
export function StartedNote({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div className="note-saved" role="status">
      <span className="conn-test-ok">
        <Icon name="check" size={16} />
      </span>
      <span>{text}</span>
      <button type="button" className="btn btn-icon" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

export function Facts({ detail, onOpenRun, onOpenTicket }: { detail: UiRunDetail; onOpenRun: (id: string) => void; onOpenTicket: (key: string) => void }) {
  const { run } = detail;
  const ending = endingOf(run);
  const profile = Object.entries(detail.profile);
  const usage = detail.usage;
  return (
    <dl className="conn-dl run-facts">
      <div>
        <dt>Ticket</dt>
        <dd>
          <button type="button" className="link-button mono" onClick={() => onOpenTicket(run.ticket)}>
            {run.ticket}
          </button>
        </dd>
      </div>
      <div>
        <dt>State</dt>
        <dd>
          <RunState run={run} />
          {ending === undefined ? null : <span>{ending.words}</span>}
          {ending?.code === undefined ? null : <code className="mono text-muted">{ending.code}</code>}
        </dd>
      </div>
      <div>
        <dt>Agent</dt>
        <dd>{agentName(run.agent)}</dd>
      </div>
      <div>
        <dt>Checkout</dt>
        <dd>
          <span className="mono">{run.checkout}</span>
          {run.branch === undefined ? null : <span className="text-muted">on {run.branch}</span>}
        </dd>
      </div>
      {profile.length === 0 ? null : (
        <div>
          <dt>{agentName(run.agent)} profile</dt>
          <dd>
            {profile.map(([key, value]) => (
              <span key={key} className="mono" title={key}>
                {value}
              </span>
            ))}
          </dd>
        </div>
      )}
      <div>
        <dt>Started</dt>
        <dd className="mono">{formatClock(run.startedAt ?? run.createdAt)}</dd>
      </div>
      {run.endedAt === undefined ? null : (
        <div>
          <dt>Ended</dt>
          <dd className="mono">{formatClock(run.endedAt)}</dd>
        </div>
      )}
      <div>
        <dt>Cost</dt>
        <dd>
          <span className="mono">{costOf(run)}</span>
          {usage === undefined ? null : (
            <span className="text-muted">
              {usage.turns} {usage.turns === 1 ? "turn" : "turns"}, {usage.inputTokens} in, {usage.outputTokens} out, {usage.cacheReadTokens} cache read
            </span>
          )}
        </dd>
      </div>
      {detail.denials === undefined || detail.denials === 0 ? null : (
        <div>
          <dt>Refused calls</dt>
          <dd className="text-ask">{detail.denials}</dd>
        </div>
      )}
      {run.resumedFrom === undefined ? null : (
        <div>
          <dt>Continues</dt>
          <dd>
            <button type="button" className="link-button mono" onClick={() => onOpenRun(run.resumedFrom as string)}>
              {shortId(run.resumedFrom)}
            </button>
          </dd>
        </div>
      )}
      <div>
        <dt>Run</dt>
        <dd className="mono">{run.id}</dd>
      </div>
    </dl>
  );
}

/** The agent's last words and its errors: text, never markup. */
export function Said({ detail }: { detail: UiRunDetail }) {
  if (detail.summary === undefined && detail.errors.length === 0) {
    return (
      <p className="text-muted run-said-none">
        {isGoing(detail.run.state) ? "It has not said anything yet. Its last words appear here when it ends." : "No last words were kept for this run."}
      </p>
    );
  }
  return (
    <div className="run-said">
      {detail.summary === undefined ? null : (
        <section className="group" aria-label="Its last words">
          <h2 className="label group-title">Its last words</h2>
          <p className="run-words">{detail.summary}</p>
        </section>
      )}
      {detail.errors.length === 0 ? null : (
        <section className="group" aria-label="Its errors">
          <h2 className="label group-title">Errors</h2>
          {detail.errors.map((line, index) => (
            <ErrorNote key={index} message={line} />
          ))}
        </section>
      )}
    </div>
  );
}

/** Stop, while the run goes: a button where the daemon can be reached, else the command. */
export function StopRun({
  run,
  runs,
  api = runsServer,
  onDone,
}: {
  run: UiRun;
  runs: UiRuns | undefined;
  api?: RunsServer;
  onDone: (answer: RunAnswer) => void;
}) {
  const [action, setAction] = useState<ActionEntry>({ running: false });
  const stop = () =>
    void runStop(run.id, api, (entry) => {
      setAction(entry);
      if (entry.answer !== undefined) onDone(entry.answer);
    });
  if (runs?.control.available !== true) {
    return (
      <p className="run-cmd-line">
        <span className="text-muted">To stop it, run</span> <CopyCommand command={stopCommand(run.id, runs?.configFlag)} />
      </p>
    );
  }
  return (
    <div className="run-act">
      <ErrorNote message={action.error} />
      <button type="button" className="btn" disabled={action.running || !!action.answer} aria-busy={action.running} onClick={stop}>
        {action.running ? "Stopping…" : action.answer ? "Stop requested" : "Stop"}
        <span className="sr-only"> run {shortId(run.id)}</span>
      </button>
    </div>
  );
}

/** Reply, once the run has ended: what is typed goes to the agent as its prompt, in a new run that continues this one. */
export function ReplyRun({
  run,
  runs,
  api = runsServer,
  now,
  onDone,
}: {
  run: UiRun;
  runs: UiRuns | undefined;
  api?: RunsServer;
  now: number;
  onDone: (answer: RunAnswer) => void;
}) {
  const [message, setMessage] = useState("");
  const [action, setAction] = useState<ActionEntry>({ running: false });
  const cold = runs === undefined ? undefined : coldHours(run, runs.cacheMs, now);
  const send = () =>
    void runReply(run.id, message, api, (entry) => {
      setAction(entry);
      if (entry.answer !== undefined) onDone(entry.answer);
    });
  const available = runs?.control.available === true;
  return (
    <section className="group run-reply" aria-label="Reply">
      <h2 className="label group-title">Reply</h2>
      {cold === undefined ? null : (
        <p className="note-ask">
          <Icon name="alert" size={16} />
          <span>
            This run ended {cold} h ago, so its conversation is no longer cached. Replying sends all of it again, which costs more.
          </span>
        </p>
      )}
      <label className="sr-only" htmlFor="run-reply-text">
        Your message to the agent
      </label>
      <textarea
        id="run-reply-text"
        className="field field-area"
        value={message}
        rows={4}
        placeholder="What should it do next?"
        onChange={(event) => setMessage(event.target.value)}
      />
      <p className="edit-hint">
        Sending starts the agent again in the same checkout and profile, and tells it this message. It continues this conversation as a new run.
      </p>
      <ErrorNote message={action.error} />
      {available ? (
        <div className="edit-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={action.running || !!action.answer || message.trim() === ""}
            aria-busy={action.running}
            onClick={send}
          >
            {action.running ? "Sending…" : "Send"}
          </button>
        </div>
      ) : (
        <p className="run-cmd-line">
          <span className="text-muted">
            <Ticks text={runs?.control.available === false ? runs.control.reason : "The daemon is not known yet."} /> To reply from a terminal, run
          </span>{" "}
          <CopyCommand command={replyCommand(run.id, message, runs?.configFlag)} />
        </p>
      )}
    </section>
  );
}

export function RunDetailView({
  id,
  runs,
  revision,
  notice,
  onDismiss,
  onBack,
  onOpenRun,
  onOpenTicket,
  onChanged,
  onContinued,
  backLabel = "Runs",
}: {
  id: string;
  runs: Loaded<UiRuns>;
  revision: number;
  notice: string | undefined;
  onDismiss: () => void;
  onBack: () => void;
  onOpenRun: (id: string) => void;
  onOpenTicket: (key: string) => void;
  /** A run was stopped here: read the runs again. */
  onChanged: () => void;
  /** A reply started a new run: open it. */
  onContinued: (answer: RunAnswer) => void;
  /** Where the back control returns to; Runs by default, Operations when opened from there. */
  backLabel?: string;
}) {
  const detail = useJson<UiRunDetail>(runDetailPath(id), revision);
  const now = useNow(60_000);
  const data = detail.data?.run.id === id ? detail.data : undefined;
  return (
    <div className="view">
      <header className="view-head conn-head">
        <button type="button" className="conn-back" onClick={onBack}>
          <span className="conn-arrow" aria-hidden="true">
            ←
          </span>{" "}
          {backLabel}
        </button>
        <div className="conn-who">
          <div className="conn-who-text">
            <h1 className="view-title">
              <span className="mono">{data?.run.ticket ?? "Run"}</span>
            </h1>
            <p className="view-meta">
              Run <span className="mono">{shortId(id)}</span>
              {data === undefined ? null : (
                <>
                  {" "}
                  <span aria-hidden="true">·</span> started {formatSince(data.run.startedAt ?? data.run.createdAt)} ago
                </>
              )}
            </p>
          </div>
        </div>
      </header>
      <div className="view-body">
        {notice === undefined ? null : <StartedNote text={notice} onDismiss={onDismiss} />}
        {detail.error !== undefined && data === undefined ? <ErrorNote message={detail.error} /> : null}
        {data === undefined && detail.error === undefined ? <Loading what="the run" /> : null}
        {data === undefined && detail.error !== undefined ? <Empty title="No such run">It may have been deleted. Go back to the runs.</Empty> : null}
        {data === undefined ? null : (
          <>
            <Facts detail={data} onOpenRun={onOpenRun} onOpenTicket={onOpenTicket} />
            {isGoing(data.run.state) ? <StopRun run={data.run} runs={runs.data} onDone={() => onChanged()} /> : null}
            <Said detail={data} />
            {data.run.canReply ? <ReplyRun run={data.run} runs={runs.data} now={now} onDone={onContinued} /> : null}
            {!isGoing(data.run.state) && !data.run.canReply ? (
              <p className="text-muted run-said-none">This run cannot be continued: the agent kept no conversation to go on with.</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
