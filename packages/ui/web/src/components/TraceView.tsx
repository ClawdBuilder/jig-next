// The trace: Jig's records, filtered, with the counts over every matching record and the newest records as a table.
// Records hold no tool arguments and no output, so a record's detail is shown whole.
import { useState } from "react";
import type { RecordLine } from "@clawdbuilder/jig-protocol";
import type { UiTrace } from "../../../src/types.ts";
import { formatDuration, formatTime } from "../format.ts";
import { useDebounced, useJson } from "../hooks.ts";
import { Badge, Empty, ErrorNote } from "./ui.tsx";
import type { Tone } from "./ui.tsx";

export interface TraceFilters {
  days: number;
  limit: number;
  kind: "" | "call" | "decision" | "turn";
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

function resultOf(record: RecordLine): { text: string; tone: Tone } {
  if (record.kind === "turn") return { text: "turn", tone: "muted" };
  if (record.kind === "decision") {
    return { text: record.decision, tone: record.decision === "deny" ? "error" : record.decision === "ask" ? "warn" : "ok" };
  }
  const tone: Tone = record.outcome === "ok" ? "ok" : record.outcome === "blocked" ? "warn" : "error";
  return { text: record.outcome, tone };
}

function whatOf(record: RecordLine): string {
  if (record.kind === "turn") return record.model;
  return record.action === undefined ? record.tool : `${record.tool} ${record.action}`;
}

function detailOf(record: RecordLine): string {
  if (record.kind === "turn") return `${record.input} in, ${record.output} out`;
  if (record.kind === "decision") return record.reason ?? "";
  return [record.durationMs === undefined ? "" : formatDuration(record.durationMs), record.error ?? ""].filter(Boolean).join("  ");
}

function Counter({ label, value, tone }: { label: string; value: string | number; tone?: "warn" | "err" }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs muted">{label}</div>
      <div className={`text-xl font-semibold mono ${tone === "warn" ? "text-warn" : tone === "err" ? "text-err" : ""}`}>{value}</div>
    </div>
  );
}

export function TraceView({ revision }: { revision: number }) {
  const [filters, setFilters] = useState<TraceFilters>(DEFAULT_FILTERS);
  const [selected, setSelected] = useState<string | undefined>();
  const typed = useDebounced(filters, 300);
  const trace = useJson<UiTrace>(`/api/trace?${traceQueryString(typed)}`, revision);
  const set = <K extends keyof TraceFilters>(key: K, value: TraceFilters[K]) => setFilters((before) => ({ ...before, [key]: value }));
  const data = trace.data;
  const agents = Object.keys(data?.summary.agents ?? {}).sort();
  const chosen = data?.records.find((record) => record.id === selected);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-end gap-3 border-b border-jig px-6 py-3">
        <h1 className="mr-2 self-center text-base font-semibold">Trace</h1>
        <label className="flex flex-col gap-1 text-xs muted">
          Days
          <select className="field" value={filters.days} onChange={(event) => set("days", Number(event.target.value))}>
            {[1, 2, 7, 14, 30, 90].map((n) => <option key={n} value={n}>{n === 1 ? "Today" : `${n} days`}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs muted">
          Kind
          <select className="field" value={filters.kind} onChange={(event) => set("kind", event.target.value as TraceFilters["kind"])}>
            <option value="">All</option>
            <option value="call">Calls</option>
            <option value="decision">Decisions</option>
            <option value="turn">Turns</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs muted">
          Agent
          <select className="field" value={filters.agent} onChange={(event) => set("agent", event.target.value)}>
            <option value="">All</option>
            {[...new Set([...agents.filter((name) => name !== "unknown"), ...(filters.agent === "" ? [] : [filters.agent])])].map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs muted">
          Session
          <input className="field mono w-36" value={filters.session} placeholder="any" onChange={(event) => set("session", event.target.value)} maxLength={200} />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs muted">
          Search
          <input className="field" type="search" value={filters.search} placeholder="tool, action, reason, error…" onChange={(event) => set("search", event.target.value)} maxLength={200} />
        </label>
        <label className="flex items-center gap-2 self-center pt-4 text-sm">
          <input type="checkbox" checked={filters.onlyBlocked} onChange={(event) => set("onlyBlocked", event.target.checked)} />
          Blocked only
        </label>
        <label className="flex flex-col gap-1 text-xs muted">
          Rows
          <select className="field" value={filters.limit} onChange={(event) => set("limit", Number(event.target.value))}>
            {[50, 200, 500, 2000].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </header>
      <div className="grid grid-cols-3 gap-3 px-6 py-4 lg:grid-cols-6">
        <Counter label="Calls" value={data?.summary.calls ?? "–"} />
        <Counter label="Decisions" value={data?.summary.decisions ?? "–"} />
        <Counter label="Blocked / denied" value={data?.summary.blocked ?? "–"} tone={(data?.summary.blocked ?? 0) > 0 ? "warn" : undefined} />
        <Counter label="Errors" value={data?.summary.errors ?? "–"} tone={(data?.summary.errors ?? 0) > 0 ? "err" : undefined} />
        <Counter label="p50 duration" value={formatDuration(data?.summary.durationMs.p50)} />
        <Counter label="p95 duration" value={formatDuration(data?.summary.durationMs.p95)} />
      </div>
      <div className="px-6"><ErrorNote message={trace.error} /></div>
      {data !== undefined && (data.skippedFiles.length > 0 || data.skippedLines > 0) ? (
        <p className="px-6 pb-2 text-xs text-warn">
          {data.skippedFiles.length > 0 ? `${data.skippedFiles.length} record file(s) too large or unreadable. ` : ""}
          {data.skippedLines > 0 ? `${data.skippedLines} line(s) that are not records were skipped.` : ""}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto px-6 pb-6">
          {data !== undefined && data.records.length === 0 ? <Empty title="No records">Nothing matches these filters.</Empty> : (
            <table className="trace-table w-full border-collapse text-sm">
              <thead>
                <tr><th>Time</th><th>Agent</th><th>Kind</th><th>Tool / action</th><th>Result</th><th>By</th><th>Detail</th></tr>
              </thead>
              <tbody>
                {(data?.records ?? []).map((record) => {
                  const result = resultOf(record);
                  return (
                    <tr key={record.id} aria-selected={record.id === selected} className="cursor-pointer" onClick={() => setSelected(record.id === selected ? undefined : record.id)}>
                      <td className="whitespace-nowrap mono text-xs">{formatTime(record.time)}</td>
                      <td className="max-w-32 truncate">{(record as { agent?: string }).agent ?? "–"}</td>
                      <td className="muted">{record.kind}</td>
                      <td className="max-w-64 truncate mono text-xs" title={whatOf(record)}>{whatOf(record)}</td>
                      <td><Badge tone={result.tone}>{result.text}</Badge></td>
                      <td className="muted">{record.kind === "turn" ? "–" : (record.enforcedBy ?? "–")}</td>
                      <td className="max-w-96 truncate muted" title={detailOf(record)}>{detailOf(record) || "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        {chosen === undefined ? null : (
          <aside className="w-96 shrink-0 overflow-y-auto border-l border-jig p-4" aria-label="Record">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Record</h3>
              <button type="button" className="btn" onClick={() => setSelected(undefined)}>Close</button>
            </div>
            <pre className="md-plain text-xs">{JSON.stringify(chosen, null, 2)}</pre>
          </aside>
        )}
      </div>
    </div>
  );
}
