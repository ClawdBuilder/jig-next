// Activity: Jig's records, filtered, with the counts over every matching record and the newest records as a table.
// Records hold no tool arguments and no output, so a record's detail is shown whole.
import { useState } from "react";
import type { RecordLine } from "@clawdbuilder/jig-protocol";
import type { UiTrace } from "../../../src/types.ts";
import { formatDuration, formatStamp, formatTime } from "../format.ts";
import { useDebounced, useJson } from "../hooks.ts";
import { agentMark, Icon, MarkIcon } from "./Icon.tsx";
import { Chip, CopyButton, Empty, ErrorNote, Loading } from "./ui.tsx";
import type { Tone } from "./ui.tsx";

export interface TraceFilters {
  days: number;
  limit: number;
  kind: "" | "call" | "decision" | "turn" | "settings";
  agent: string;
  session: string;
  onlyBlocked: boolean;
  search: string;
}

export const DEFAULT_FILTERS: TraceFilters = { days: 1, limit: 200, kind: "", agent: "", session: "", onlyBlocked: false, search: "" };

/** The query string of `/api/trace` for a set of filters. */
export function traceQueryString(filters: TraceFilters): string {
  const params = new URLSearchParams({ days: String(filters.days), limit: String(filters.limit) });
  if (filters.kind !== "") params.set("kind", filters.kind);
  if (filters.agent.trim() !== "") params.set("agent", filters.agent.trim());
  if (filters.session.trim() !== "") params.set("session", filters.session.trim());
  if (filters.search.trim() !== "") params.set("q", filters.search.trim());
  if (filters.onlyBlocked) params.set("blocked", "1");
  return params.toString();
}

/** A record's result, coloured only when it needs attention. */
export function resultOf(record: RecordLine): { text: string; tone: Tone } {
  if (record.kind === "turn") return { text: "turn", tone: "quiet" };
  if (record.kind === "settings") return { text: "saved", tone: "quiet" };
  if (record.kind === "decision") {
    return { text: record.decision, tone: record.decision === "deny" ? "deny" : record.decision === "ask" ? "ask" : "quiet" };
  }
  return { text: record.outcome, tone: record.outcome === "ok" ? "quiet" : record.outcome === "blocked" ? "ask" : "deny" };
}

function whatOf(record: RecordLine): string {
  if (record.kind === "turn") return record.model;
  if (record.kind === "settings") return `${record.sections.join(", ")} (${record.action})`;
  return record.action === undefined ? record.tool : `${record.tool} ${record.action}`;
}

function detailOf(record: RecordLine): string {
  if (record.kind === "turn") return `${record.input} in, ${record.output} out`;
  if (record.kind === "settings") return `${record.connection}  ${record.before?.slice(0, 8) ?? "none"} → ${record.after.slice(0, 8)}`;
  if (record.kind === "decision") return record.reason ?? "";
  return [record.durationMs === undefined ? "" : formatDuration(record.durationMs), record.error ?? ""].filter(Boolean).join("  ");
}

export function AgentName({ agent }: { agent: string | undefined }) {
  if (agent === undefined) return <>–</>;
  const mark = agentMark(agent);
  return (
    <span className="agent-name">
      {mark === undefined ? null : <MarkIcon mark={mark} size={16} />}
      {agent}
    </span>
  );
}

const valueText = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

function RecordDetail({ record, onClose }: { record: RecordLine; onClose: () => void }) {
  const entries = Object.entries(record).filter(([, value]) => value !== undefined && value !== null && value !== "");
  return (
    <aside className="record" aria-label="Record">
      <header className="record-head">
        <h2 className="record-title">{whatOf(record)}</h2>
        <button type="button" className="btn btn-icon" onClick={onClose} aria-label="Close the record">
          <Icon name="close" size={14} />
        </button>
      </header>
      <p className="record-time">{formatTime(record.time)}</p>
      <dl className="record-fields">
        {entries.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd className={typeof value === "string" && value.length < 80 && !/\s/.test(value) ? "mono" : undefined}>
              {typeof value === "object" ? <pre className="mono">{valueText(value)}</pre> : String(value)}
            </dd>
          </div>
        ))}
      </dl>
      <CopyButton text={JSON.stringify(record, null, 2)} label="Copy as JSON" what="the record as JSON" />
    </aside>
  );
}

export function ActivityView({ revision, blockedOnly, days }: { revision: number; blockedOnly: boolean; days?: number | undefined }) {
  const [filters, setFilters] = useState<TraceFilters>({ ...DEFAULT_FILTERS, onlyBlocked: blockedOnly, ...(days === undefined ? {} : { days }) });
  const [selected, setSelected] = useState<string | undefined>();
  const typed = useDebounced(filters, 300);
  const trace = useJson<UiTrace>(`/api/trace?${traceQueryString(typed)}`, revision);
  const set = <K extends keyof TraceFilters>(key: K, value: TraceFilters[K]) => setFilters((before) => ({ ...before, [key]: value }));
  const data = trace.data;
  const agents = Object.keys(data?.summary.agents ?? {}).sort();
  const chosen = data?.records.find((record) => record.id === selected);
  const summary = data?.summary;
  const now = Date.now();

  return (
    <div className="view">
      <header className="view-head view-head-tools">
        <h1 className="view-title">Activity</h1>
        <div className="toolbar" role="search">
          <input
            className="field field-search"
            type="search"
            aria-label="Search the records"
            value={filters.search}
            placeholder="Search tool, action, reason, error"
            onChange={(event) => set("search", event.target.value)}
            maxLength={200}
          />
          <select className="field" aria-label="Days" value={filters.days} onChange={(event) => set("days", Number(event.target.value))}>
            {[...new Set([1, 2, 7, 14, 30, 90, filters.days])].sort((a, b) => a - b).map((n) => (
              <option key={n} value={n}>
                {n === 1 ? "Today (UTC)" : `Last ${n} days`}
              </option>
            ))}
          </select>
          <select
            className="field"
            aria-label="Kind"
            value={filters.kind}
            onChange={(event) => set("kind", event.target.value as TraceFilters["kind"])}
          >
            <option value="">Every kind</option>
            <option value="call">Calls</option>
            <option value="decision">Decisions</option>
            <option value="turn">Turns</option>
            <option value="settings">Settings changes</option>
          </select>
          <select className="field" aria-label="Agent" value={filters.agent} onChange={(event) => set("agent", event.target.value)}>
            <option value="">Every agent</option>
            {[...new Set([...agents.filter((name) => name !== "unknown"), ...(filters.agent === "" ? [] : [filters.agent])])].map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <input
            className="field mono field-session"
            aria-label="Session"
            value={filters.session}
            placeholder="Session"
            onChange={(event) => set("session", event.target.value)}
            maxLength={200}
          />
          <label className="check">
            <input type="checkbox" checked={filters.onlyBlocked} onChange={(event) => set("onlyBlocked", event.target.checked)} />
            Blocked only
          </label>
          <select className="field" aria-label="Rows" value={filters.limit} onChange={(event) => set("limit", Number(event.target.value))}>
            {[50, 200, 500, 2000].map((n) => (
              <option key={n} value={n}>
                {n} rows
              </option>
            ))}
          </select>
        </div>
      </header>
      <p className="tally">
        {summary === undefined ? (
          <span className="text-muted">Counting…</span>
        ) : (
          <>
            <span>
              <b className="num">{summary.calls}</b> calls
            </span>
            <span>
              <b className="num">{summary.decisions}</b> decisions
            </span>
            <span>
              <b className="num">{summary.turns}</b> turns
            </span>
            {summary.settings > 0 ? (
              <span>
                <b className="num">{summary.settings}</b> settings changes
              </span>
            ) : null}
            <span className={summary.blocked > 0 ? "text-ask" : undefined}>
              <b className="num">{summary.blocked}</b> blocked or denied
            </span>
            <span className={summary.errors > 0 ? "text-deny" : undefined}>
              <b className="num">{summary.errors}</b> errors
            </span>
            <span>
              p50 <b className="num">{formatDuration(summary.durationMs.p50)}</b>
            </span>
            <span>
              p95 <b className="num">{formatDuration(summary.durationMs.p95)}</b>
            </span>
            {data !== undefined && data.records.length < summary.total ? (
              <span className="text-muted">
                showing the newest <span className="num">{data.records.length}</span> of <span className="num">{summary.total}</span>
              </span>
            ) : null}
          </>
        )}
      </p>
      {trace.error === undefined ? null : (
        <div className="view-note">
          <ErrorNote message={trace.error} />
        </div>
      )}
      {data !== undefined && (data.skippedFiles.length > 0 || data.skippedLines > 0) ? (
        <p className="view-note text-ask">
          {data.skippedFiles.length > 0 ? `${data.skippedFiles.length} record file(s) too large or unreadable. ` : ""}
          {data.skippedLines > 0 ? `${data.skippedLines} line(s) that are not records were skipped.` : ""}
        </p>
      ) : null}
      <div className="split">
        <div className="table-wrap">
          {data === undefined ? (
            trace.error === undefined ? (
              <Loading what="records" />
            ) : null
          ) : data.records.length === 0 ? (
            <Empty title="No records">
              {filters.days === 1 ? (
                <>
                  Nothing matches today, a UTC day.{" "}
                  <button type="button" className="btn empty-action" onClick={() => set("days", 7)}>
                    Show the last 7 days
                  </button>
                </>
              ) : (
                "Nothing matches these filters."
              )}
            </Empty>
          ) : (
            <table className="records">
              <thead>
                <tr>
                  <th className="label">Time</th>
                  <th className="label">Agent</th>
                  <th className="label">Tool and action</th>
                  <th className="label">Result</th>
                  <th className="label">By</th>
                  <th className="label">Detail</th>
                </tr>
              </thead>
              <tbody>
                {data.records.map((record) => {
                  const result = resultOf(record);
                  const open = record.id === selected;
                  const toggle = () => setSelected(open ? undefined : record.id);
                  return (
                    <tr key={record.id} aria-selected={open} data-tone={result.tone} onClick={toggle}>
                      <td className="num">
                        <button
                          type="button"
                          className="row-open"
                          aria-pressed={open}
                          aria-label={`${open ? "Close" : "Open"} the record of ${whatOf(record)} at ${formatTime(record.time)}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggle();
                          }}
                        >
                          {formatStamp(record.time, now)}
                        </button>
                      </td>
                      <td className="cell-clip">
                        <AgentName agent={(record as { agent?: string }).agent} />
                      </td>
                      <td className="cell-clip mono" title={whatOf(record)}>
                        {whatOf(record)}
                      </td>
                      <td>{result.tone === "quiet" ? <span className="text-muted">{result.text}</span> : <Chip tone={result.tone}>{result.text}</Chip>}</td>
                      <td className="text-muted">
                        {record.kind === "turn" ? "–" : record.kind === "settings" ? record.proof : (record.enforcedBy ?? "–")}
                      </td>
                      <td className="cell-clip cell-wide text-muted" title={detailOf(record)}>
                        {detailOf(record) || "–"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        {chosen === undefined ? null : <RecordDetail record={chosen} onClose={() => setSelected(undefined)} />}
      </div>
    </div>
  );
}