// Only the current run gets controls. The daemon decides whether a session can continue.
import { useState } from "react";
import type { UiRun, UiRuns } from "../../../src/types.ts";
import type { RunAnswer } from "../api.ts";
import { baseName, formatAgo } from "../format.ts";
import { useNow } from "../hooks.ts";
import { agentName, isGoing, runsOfTicket } from "../runs.ts";
import { ReplyRun, StopRun } from "./RunDetail.tsx";
import { RunList, RunState, shortId } from "./RunParts.tsx";

interface Props {
  ticket: string;
  runs: UiRuns;
  questions: number;
  answering?: boolean;
  unavailable: boolean;
  onOpenRun: (id: string) => void;
  onStartRun?: ((key: string) => void) | undefined;
  onChanged?: (() => void) | undefined;
  onContinued?: ((answer: RunAnswer) => void) | undefined;
}

function nextAction(run: UiRun, questions: number, answering = false): string {
  if (questions === 1) return "Your turn to answer the question above.";
  if (questions > 1) return "Your turn to answer the questions above.";
  if (answering && isGoing(run.state)) return "Waiting for the answer to go through.";
  if (run.state === "starting") return "Waiting for the agent to start.";
  if (run.state === "running") return `${agentName(run.agent)} is working.`;
  if (run.state === "failed") return "Open the run to check the error.";
  if (run.canReply) return "Review the run or resume it with a message.";
  return "Review the run. There is no saved conversation to resume.";
}

function CurrentRun({ run, runs, questions, answering, unavailable, onOpenRun, onChanged, onContinued }: Props & { run: UiRun }) {
  const [reply, setReply] = useState(false);
  const now = useNow(30_000);
  const going = isGoing(run.state);
  const resume = !going && run.canReply ? onContinued : undefined;
  const when = run.endedAt ?? run.startedAt ?? run.createdAt;
  return (
    <>
      <div className="tv-current">
        <div className="tv-current-info">
          <button type="button" className="link-button" onClick={() => onOpenRun(run.id)}>
            {agentName(run.agent)} <span className="mono">{shortId(run.id)}</span>
          </button>
          <RunState run={run} />
          <span className="text-muted" title={run.checkout}>
            {baseName(run.checkout)}{run.branch ? ` · ${run.branch}` : ""} · {run.endedAt ? "ended" : "started"} {formatAgo(when, now)}
          </span>
        </div>
        <p className="tv-next" role="status">{nextAction(run, questions, answering)}</p>
        {going && onChanged ? <StopRun run={run} runs={runs} onDone={onChanged} /> : null}
        {resume ? (
          <button type="button" className="btn" aria-expanded={reply} aria-controls="ticket-reply" onClick={() => setReply(!reply)}>
            {reply ? "Close reply" : "Resume"}
          </button>
        ) : null}
      </div>
      {going && unavailable ? <p className="tv-runs-none text-muted">Approvals are unavailable here. Check the agent’s terminal for questions.</p> : null}
      {resume ? (
        <div id="ticket-reply" hidden={!reply}>
          <ReplyRun run={run} runs={runs} now={now} onDone={resume} />
        </div>
      ) : null}
    </>
  );
}

export function TicketRuns(props: Props) {
  const { ticket, runs, onOpenRun, onStartRun } = props;
  const mine = runsOfTicket(runs.runs, ticket);
  const current = mine.find((run) => isGoing(run.state)) ?? mine[0];
  if (!current && !onStartRun) return null;
  const busy = current !== undefined && isGoing(current.state);
  const others = mine.filter((run) => run.id !== current?.id);
  return (
    <section className="tv-runs" aria-labelledby="tv-runs-title">
      <h2 className="label group-title" id="tv-runs-title">
        Runs <span className="num">{mine.length}</span>
        {onStartRun ? (
          <button type="button" className="btn tv-runs-start" disabled={busy} title={busy ? "A run is already active on this ticket" : undefined} onClick={() => onStartRun(ticket)}>
            Start a run
          </button>
        ) : null}
      </h2>
      {current ? <CurrentRun key={current.id} {...props} run={current} /> : (
        <p className="text-muted tv-runs-none">{runs.more ? "No recent runs for this ticket." : "No agent has worked on this ticket yet."}</p>
      )}
      {others.length > 0 ? (
        <details className="tv-history">
          <summary>Other runs ({others.length})</summary>
          <RunList runs={others} label={`Runs on ${ticket}`} onOpen={onOpenRun} />
        </details>
      ) : null}
    </section>
  );
}
