// Usage: what the agents cost in one UTC month, from the report `jig usage --format json` prints. The token columns do not
// overlap: "Input" is only what was not cached, so what the cache gave and took sits beside it. Every text from the report
// (a model's name, a session's id) is rendered as text.
import { useState } from "react";
import type { ReactNode } from "react";
import type { UsageRow, UsageSession, UsageTotals } from "@clawdbuilder/jig-protocol";
import type { UiUsage } from "../../../src/types.ts";
import { formatCount, formatMoney, formatPercent, formatClock } from "../format.ts";
import { useJson } from "../hooks.ts";
import { monthChoices, monthOf, notesOf, SESSIONS_SHOWN } from "../usage.ts";
import { AgentName } from "./ActivityView.tsx";
import { CopyCommand, Empty, ErrorNote, Loading } from "./ui.tsx";

const NUMBER_HEADS = ["Input", "Cache write", "Cache read", "Output", "Total", "Cache hit", "Cost"] as const;

function Numbers({ row }: { row: UsageTotals }) {
  return (
    <>
      <td className="r num">{formatCount(row.input)}</td>
      <td className="r num">{formatCount(row.cacheWrite)}</td>
      <td className="r num">{formatCount(row.cacheRead)}</td>
      <td className="r num">{formatCount(row.output)}</td>
      <td className="r num">{formatCount(row.tokens)}</td>
      <td className="r num">{formatPercent(row.cacheHitPct)}</td>
      <td className="r num">
        {formatMoney(row.cost)}
        {row.unpriced > 0 ? (
          <span className="usage-star" title={`${row.unpriced} turn${row.unpriced === 1 ? "" : "s"} without a price: their cost is not in this`}>
            *
          </span>
        ) : null}
      </td>
    </>
  );
}

function Heads({ lead }: { lead: readonly string[] }) {
  return (
    <tr>
      {lead.map((name) => (
        <th key={name} className="label">
          {name}
        </th>
      ))}
      {NUMBER_HEADS.map((name) => (
        <th key={name} className="label r">
          {name}
        </th>
      ))}
    </tr>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="usage-block" aria-label={title}>
      <h2 className="label">{title}</h2>
      <table className="usage-table">{children}</table>
    </section>
  );
}

function TotalBlock({ total }: { total: UsageTotals }) {
  return (
    <Block title="Month">
      <thead>
        <Heads lead={["Turns"]} />
      </thead>
      <tbody>
        <tr>
          <td className="num">{formatCount(total.turns)}</td>
          <Numbers row={total} />
        </tr>
      </tbody>
    </Block>
  );
}

function RowsBlock({ title, lead, rows, agents = false }: { title: string; lead: string; rows: readonly UsageRow[]; agents?: boolean }) {
  return (
    <Block title={title}>
      <thead>
        <Heads lead={[lead]} />
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <td className="cell-clip mono" title={row.key}>
              {agents ? <AgentName agent={row.key} /> : row.key}
            </td>
            <Numbers row={row} />
          </tr>
        ))}
      </tbody>
    </Block>
  );
}

function SessionsBlock({ report }: { report: UiUsage }) {
  const [all, setAll] = useState(false);
  const shown = all ? report.bySession : report.bySession.slice(0, SESSIONS_SHOWN);
  const hidden = report.bySession.length - shown.length;
  const unlisted = report.sessions - report.bySession.length;
  return (
    <Block title={`By session, dearest first (${formatCount(report.sessions)})`}>
      <thead>
        <Heads lead={["Session", "Agent", "Ticket", "First", "Last"]} />
      </thead>
      <tbody>
        {shown.map((session: UsageSession) => (
          <tr key={session.key}>
            <td className="cell-clip mono" title={`${session.key}\n${session.models.join(", ")}`}>
              {session.key}
            </td>
            <td>
              <AgentName agent={session.agent} />
            </td>
            <td className="mono">{session.ticket ?? "–"}</td>
            <td className="num text-muted">{formatClock(session.first)}</td>
            <td className="num text-muted">{formatClock(session.last)}</td>
            <Numbers row={session} />
          </tr>
        ))}
      </tbody>
      {hidden > 0 || unlisted > 0 ? (
        <tfoot>
          <tr>
            <td colSpan={5 + NUMBER_HEADS.length} className="usage-more">
              {hidden > 0 ? (
                <button type="button" className="btn" onClick={() => setAll(true)}>
                  Show all {formatCount(report.bySession.length)}
                </button>
              ) : null}
              {unlisted > 0 ? <span className="text-muted"> {formatCount(unlisted)} cheaper sessions are in the totals but not listed.</span> : null}
            </td>
          </tr>
        </tfoot>
      ) : null}
    </Block>
  );
}

/** The month's numbers: the totals, then each cut of them. */
export function UsageReportView({ report }: { report: UiUsage }) {
  const notes = notesOf(report);
  const { total } = report;
  if (total.turns === 0) {
    return (
      <Empty title={`No usage is recorded for ${report.month}`}>
        Agents record it as they work once <code className="mono">jig-v2 setup</code> has run for them. To count what Claude Code did before, run{" "}
        <CopyCommand command="jig-v2 usage import claude-code" />
      </Empty>
    );
  }
  return (
    <>
      <p className="tally">
        <span>
          <b className="num">{formatMoney(total.cost)}</b> cost
        </span>
        <span>
          <b className="num">{formatCount(total.turns)}</b> turns
        </span>
        <span>
          <b className="num">{formatCount(report.sessions)}</b> sessions
        </span>
        <span>
          <b className="num">{formatCount(total.tokens)}</b> tokens
        </span>
        <span>
          cache hit <b className="num">{formatPercent(total.cacheHitPct)}</b>
        </span>
      </p>
      <div className="usage-scroll">
        <p className="usage-legend">
          "Input" is only what was not cached; "Cache write" and "Cache read" are what the cache took and gave. Cache hit is cache read ÷
          (input + cache write + cache read).
        </p>
        {notes.unpricedTurns > 0 ? (
          <p className="usage-note text-ask" role="status">
            * {formatCount(notes.unpricedTurns)} turn{notes.unpricedTurns === 1 ? "" : "s"} without a price, so the cost leaves {notes.unpricedTurns === 1 ? "it" : "them"} out:{" "}
            <span className="mono">{notes.unpriced.join(", ")}</span>. Add a price under <code className="mono">usage.prices</code> in jig.json.
          </p>
        ) : null}
        {notes.skipped === undefined ? null : <p className="usage-note text-ask">{notes.skipped}</p>}
        <TotalBlock total={total} />
        <RowsBlock title="By model" lead="Model" rows={report.byModel} />
        <RowsBlock title="By agent" lead="Agent" rows={report.byAgent} agents />
        {report.byTicket.length > 0 ? <RowsBlock title="By ticket" lead="Ticket" rows={report.byTicket} /> : null}
        <SessionsBlock report={report} />
      </div>
    </>
  );
}

export function UsageView({ revision }: { revision: number }) {
  const current = monthOf(Date.now());
  const [month, setMonth] = useState(current);
  const usage = useJson<UiUsage>(`/api/usage?month=${month}`, revision);
  const error = usage.error === "Not found" ? "This workbench has no usage to show." : usage.error;
  return (
    <div className="view">
      <header className="view-head view-head-tools">
        <h1 className="view-title">Usage</h1>
        <div className="toolbar">
          <select className="field" aria-label="Month (UTC)" value={month} onChange={(event) => setMonth(event.target.value)}>
            {monthChoices(current, month).map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </select>
        </div>
      </header>
      {error === undefined ? null : (
        <div className="view-note">
          <ErrorNote message={error} />
        </div>
      )}
      {usage.data === undefined ? (
        error === undefined ? (
          <Loading what="usage" />
        ) : null
      ) : usage.data.total.turns === 0 ? (
        <div className="view-body">
          <UsageReportView report={usage.data} />
        </div>
      ) : (
        <UsageReportView report={usage.data} />
      )}
    </div>
  );
}
