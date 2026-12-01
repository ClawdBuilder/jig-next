// Tickets and the reading pane: the active tickets, each one's workflow stage, the holds in force, its repositories and
// scenarios, and its notes and plans rendered as Markdown.
import { useEffect, useMemo, useState } from "react";
import type { UiHold, UiTicket, UiTicketFile, UiTickets } from "../../../src/types.ts";
import { baseName, formatAgo, formatBytes, shortCommit } from "../format.ts";
import { useJson } from "../hooks.ts";
import { Markdown, PlainText } from "../markdown.tsx";
import { Badge, Empty, ErrorNote, SectionTitle } from "./ui.tsx";

/** plan.md, then notes.md, then the rest in name order. */
export function orderFiles<T extends { name: string }>(files: readonly T[]): T[] {
  const rank = (name: string) => (name === "plan.md" ? 0 : name === "notes.md" ? 1 : 2);
  return [...files].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

/** The stages to show in the stepper: the definition's, else the ones the history went through. */
export function stagesOf(ticket: UiTicket): { stages: string[]; current: number } {
  const workflow = ticket.workflow;
  if (workflow === undefined) return { stages: [], current: -1 };
  const stages = workflow.stages.length > 0 ? workflow.stages : [...new Set([...workflow.history.map((move) => move.to), workflow.stage])];
  return { stages, current: stages.indexOf(workflow.stage) };
}

function Stepper({ ticket }: { ticket: UiTicket }) {
  const { stages, current } = stagesOf(ticket);
  if (stages.length === 0) return null;
  return (
    <ol className="flex flex-wrap items-center gap-2" aria-label="Workflow stages">
      {stages.map((stage, index) => {
        const state = index < current ? "step-done" : index === current ? "step-current" : "step-upcoming";
        return (
          <li key={stage} className="flex items-center gap-2" aria-current={index === current ? "step" : undefined}>
            <span className={`step ${state}`}>
              <span className="step-mark">{index < current ? "✓" : index + 1}</span>
              <span className={`text-sm ${index === current ? "font-semibold" : "muted"}`}>{stage}</span>
            </span>
            {index < stages.length - 1 ? <span className="step-line" /> : null}
          </li>
        );
      })}
    </ol>
  );
}

function HoldsBanner({ holds }: { holds: readonly UiHold[] }) {
  if (holds.length === 0) return null;
  return (
    <div className="banner-hold px-3 py-2 text-sm" role="note">
      <div className="mb-1 font-semibold text-warn">{holds.length === 1 ? "1 hold in force" : `${holds.length} holds in force`}</div>
      <ul className="flex flex-col gap-1">
        {holds.map((hold, index) => (
          <li key={index}>
            <span className="mono">{hold.calls.join(", ")}</span> waits for <strong>{hold.until}</strong>
            {hold.repos.length > 0 ? <span className="muted"> in {hold.repos.map(baseName).join(", ")}</span> : null}
            <span className="muted"> (stage {hold.stage})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Repos({ ticket }: { ticket: UiTicket }) {
  if (ticket.repos.length === 0) return null;
  return (
    <div>
      <SectionTitle count={ticket.repos.length}>Repositories</SectionTitle>
      <ul className="flex flex-col gap-2">
        {ticket.repos.map((repo) => (
          <li key={repo.root} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium" title={repo.root}>{repo.name}</span>
            {repo.tests === undefined ? (
              <Badge tone="muted">no test run</Badge>
            ) : (
              <Badge tone={repo.tests.passed ? "ok" : "error"} title={repo.tests.summary}>
                tests {repo.tests.passed ? "pass" : "fail"} @ {shortCommit(repo.tests.head)}
              </Badge>
            )}
            {repo.review === undefined ? <Badge tone="muted">not reviewed</Badge> : <Badge tone="ok">reviewed @ {shortCommit(repo.review.head)}</Badge>}
            {repo.pullRequest === undefined ? null : repo.pullRequest.number === undefined ? (
              <Badge tone="muted" title={repo.pullRequest.error}>no pull request</Badge>
            ) : (
              <Badge tone={repo.pullRequest.state === "MERGED" || repo.pullRequest.state === "merged" ? "ok" : repo.pullRequest.isDraft ? "muted" : "info"}>
                PR #{repo.pullRequest.number} {repo.pullRequest.isDraft ? "draft" : (repo.pullRequest.state ?? "").toLowerCase()}
              </Badge>
            )}
            {repo.pullRequest?.checks === undefined ? null : (
              <Badge tone={repo.pullRequest.checks.fail > 0 ? "error" : repo.pullRequest.checks.pending > 0 ? "warn" : "ok"}>
                checks {repo.pullRequest.checks.pass}/{repo.pullRequest.checks.total}
              </Badge>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Scenarios({ ticket }: { ticket: UiTicket }) {
  if (ticket.scenarios.length === 0 && ticket.workflow?.planApproved === undefined) return null;
  const planned = ticket.workflow?.planApproved?.scenarios ?? 0;
  const passed = ticket.scenarios.filter((scenario) => scenario.status !== "fail").length;
  return (
    <div>
      <SectionTitle>Scenarios {planned > 0 ? `· ${passed} of ${planned}` : ""}</SectionTitle>
      <div className="flex flex-wrap gap-1.5">
        {ticket.scenarios.map((scenario) => (
          <Badge key={scenario.id} tone={scenario.status === "pass" ? "ok" : scenario.status === "fail" ? "error" : "muted"} title={formatAgo(scenario.at)}>
            #{scenario.id} {scenario.status}
          </Badge>
        ))}
        {ticket.scenarios.length === 0 ? <span className="text-sm muted">none recorded yet</span> : null}
      </div>
    </div>
  );
}

function Reader({ ticketKey, name, revision }: { ticketKey: string; name: string | undefined; revision: number }) {
  const path = name === undefined ? null : `/api/ticket-file?key=${encodeURIComponent(ticketKey)}&name=${encodeURIComponent(name)}`;
  const file = useJson<UiTicketFile>(path, revision);
  if (name === undefined) return <Empty title="No notes yet">The ticket's folder has no .md or .txt file.</Empty>;
  if (file.error !== undefined && file.data?.name !== name) return <ErrorNote message={file.error} />;
  if (file.data === undefined || file.data.name !== name) return <div className="p-6 text-sm muted">Loading {name}…</div>;
  return (
    <article>
      <div className="mb-4 flex items-center gap-3 text-xs muted">
        <span className="mono">{file.data.name}</span>
        <span>{formatBytes(file.data.size)}</span>
        <span>updated {formatAgo(file.data.updatedAt)}</span>
      </div>
      {/\.md$/i.test(name) ? <Markdown source={file.data.content} /> : <PlainText source={file.data.content} />}
    </article>
  );
}

export function TicketsView({ revision }: { revision: number }) {
  const tickets = useJson<UiTickets>("/api/tickets", revision);
  const [selected, setSelected] = useState<string | undefined>();
  const [document, setDocument] = useState<string | undefined>();
  const list = tickets.data?.tickets ?? [];
  const ticket = list.find((one) => one.key === selected) ?? list[0];
  const files = useMemo(() => orderFiles(ticket?.files ?? []), [ticket]);
  const shown = files.find((one) => one.name === document)?.name ?? files[0]?.name;
  useEffect(() => setDocument(undefined), [ticket?.key]);

  if (tickets.data === undefined) {
    return tickets.error !== undefined ? <div className="p-6"><ErrorNote message={tickets.error} /></div> : <div className="p-6 text-sm muted">Loading tickets…</div>;
  }
  const orphanHolds = tickets.data.holds;
  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-72 shrink-0 flex-col border-r border-jig">
        <div className="border-b border-jig px-4 py-3">
          <h1 className="text-base font-semibold">Tickets</h1>
          <p className="truncate text-xs muted mono" title={tickets.data.ticketsDir ?? undefined}>
            {tickets.data.ticketsDir ?? "no tickets folder"}
          </p>
        </div>
        {tickets.data.holdsProblem === undefined ? null : <div className="p-3"><ErrorNote message={`Holds: ${tickets.data.holdsProblem}`} /></div>}
        <ul className="min-h-0 flex-1 overflow-y-auto p-2" role="listbox" aria-label="Tickets">
          {list.map((one) => (
            <li key={one.key}>
              <button
                type="button"
                role="option"
                aria-selected={one.key === ticket?.key}
                className="list-item flex w-full flex-col gap-1 px-3 py-2 text-left"
                onClick={() => setSelected(one.key)}
              >
                <span className="flex items-center gap-2">
                  <span className="font-semibold mono text-sm">{one.key}</span>
                  {one.holds.length > 0 ? <Badge tone="warn">{one.holds.length} held</Badge> : null}
                  {one.problem !== undefined ? <Badge tone="error">unreadable</Badge> : null}
                </span>
                <span className="text-xs muted">
                  {one.workflow === undefined ? "no workflow" : `${one.workflow.name} · ${one.workflow.stage}`} · {one.files.length} file{one.files.length === 1 ? "" : "s"}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {list.length === 0 ? <Empty title="No active tickets">Start one with the workflow tool, or add a folder under the tickets folder.</Empty> : null}
      </aside>
      <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        {orphanHolds.length > 0 ? <div className="px-6 pt-4"><HoldsBanner holds={orphanHolds} /></div> : null}
        {ticket === undefined ? null : (
          <>
            <header className="flex flex-col gap-4 border-b border-jig px-6 py-4">
              <div className="flex flex-wrap items-baseline gap-3">
                <h2 className="text-xl font-bold mono">{ticket.key}</h2>
                {ticket.workflow === undefined ? <Badge tone="muted">no workflow</Badge> : (
                  <span className="text-sm muted">
                    {ticket.workflow.name} · in <strong>{ticket.workflow.stage}</strong> since {formatAgo(ticket.workflow.stageSince)}
                  </span>
                )}
                {ticket.workflow?.planApproved === undefined ? null : <Badge tone="ok">plan approved</Badge>}
              </div>
              <ErrorNote message={ticket.problem} />
              <Stepper ticket={ticket} />
              <HoldsBanner holds={ticket.holds} />
              <Repos ticket={ticket} />
              <Scenarios ticket={ticket} />
            </header>
            <div className="px-6 py-5">
              <Reader ticketKey={ticket.key} name={shown} revision={revision} />
            </div>
          </>
        )}
      </main>
      {ticket === undefined ? null : (
        <aside className="w-56 shrink-0 overflow-y-auto border-l border-jig p-3" aria-label="Documents">
          <SectionTitle count={files.length}>Documents</SectionTitle>
          <ul className="flex flex-col gap-0.5" role="listbox" aria-label="Documents">
            {files.map((one) => (
              <li key={one.name}>
                <button
                  type="button"
                  role="option"
                  aria-selected={one.name === shown}
                  className="list-item flex w-full flex-col px-2.5 py-1.5 text-left"
                  onClick={() => setDocument(one.name)}
                >
                  <span className="truncate text-sm mono" title={one.name}>{one.name}</span>
                  <span className="text-[11px] muted">{formatBytes(one.size)} · {formatAgo(one.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
          {ticket.moreFiles === true ? <p className="mt-2 text-xs muted">Only the first 100 files are listed.</p> : null}
        </aside>
      )}
    </div>
  );
}
