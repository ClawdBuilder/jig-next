// Plugins & Agents: the configuration, the connectors, the upstream MCP servers and their pins, the skills, the agents and
// what `jig doctor` says. Nothing here changes anything: each change is a command to copy into a terminal.
import { useState } from "react";
import type { ReactNode } from "react";
import type { UiDoctorLine, UiStatus } from "../../../src/types.ts";
import { formatAgo } from "../format.ts";
import { useJson } from "../hooks.ts";
import { Badge, Card, CopyCommand, ErrorNote, statusTone } from "./ui.tsx";
import type { Tone } from "./ui.tsx";

const PIN_TONE: Record<string, Tone> = { pinned: "ok", unpinned: "warn", drifted: "error", unreadable: "error" };

function DoctorLines({ lines }: { lines: readonly UiDoctorLine[] }) {
  if (lines.length === 0) return <p className="text-sm muted">Nothing to report.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {lines.map((line, index) => (
        <li key={index} className="flex items-start gap-2 text-sm">
          <Badge tone={statusTone(line.status)}>{line.status}</Badge>
          <div className="min-w-0">
            <div>
              <span className="font-medium">{line.label}</span>
              {line.detail === undefined ? null : <span className="muted">: {line.detail}</span>}
            </div>
            {line.fix === undefined ? null : <div className="text-xs muted">fix: {line.fix}</div>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-2 py-1 text-sm">
      <span className="muted">{label}</span>
      <span className="min-w-0 break-all">{children}</span>
    </div>
  );
}

export function PluginsView({ revision }: { revision: number }) {
  const [refreshes, setRefreshes] = useState(0);
  // A refresh asks the source to look again at what is slow to find, such as the agents.
  const status = useJson<UiStatus>(refreshes === 0 ? "/api/status" : `/api/status?refresh=1&n=${refreshes}`, revision);
  const data = status.data;
  if (data === undefined) {
    return status.error !== undefined ? <div className="p-6"><ErrorNote message={status.error} /></div> : <div className="p-6 text-sm muted">Loading…</div>;
  }
  const general = data.doctor.filter((line) => line.agent === undefined);
  const errors = data.doctor.filter((line) => line.status === "error").length;
  const warnings = data.doctor.filter((line) => line.status === "warn").length;
  return (
    <div className="h-full overflow-y-auto">
      <header className="flex items-center gap-3 border-b border-jig px-6 py-3">
        <h1 className="text-base font-semibold">Plugins &amp; Agents</h1>
        <Badge tone={errors > 0 ? "error" : warnings > 0 ? "warn" : "ok"}>
          {errors} error{errors === 1 ? "" : "s"}, {warnings} warning{warnings === 1 ? "" : "s"}
        </Badge>
        <span className="ml-auto text-xs muted">checked {formatAgo(data.generatedAt)}</span>
        <button type="button" className="btn" disabled={status.loading} onClick={() => setRefreshes((n) => n + 1)}>
          {status.loading ? "Refreshing…" : "Refresh"}
        </button>
      </header>
      <div className="grid gap-4 p-6 xl:grid-cols-2">
        <ErrorNote message={status.error} />
        <Card title="Agents">
          <div className="flex flex-col gap-4">
            {data.agents.map((agent) => (
              <div key={agent.agent} className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{agent.agent}</span>
                  {agent.version === undefined ? null : <span className="text-xs mono muted">{agent.version}</span>}
                  <Badge tone={agent.problem !== undefined ? "error" : agent.detected ? "ok" : "muted"}>
                    {agent.problem !== undefined ? "could not look" : agent.detected ? "detected" : "not detected"}
                  </Badge>
                </div>
                {agent.configDir === undefined ? null : <div className="text-xs mono muted">{agent.configDir}</div>}
                <DoctorLines lines={data.doctor.filter((line) => line.agent === agent.agent)} />
                <CopyCommand command={`jig setup ${agent.agent}`} />
              </div>
            ))}
          </div>
        </Card>
        <Card title="Doctor">
          <DoctorLines lines={general} />
        </Card>
        <Card title="Upstream MCP servers">
          {data.upstreams.length === 0 ? <p className="text-sm muted">No upstreams in jig.json.</p> : null}
          <div className="flex flex-col gap-4">
            {data.upstreams.map((upstream) => (
              <div key={upstream.name} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold mono">{upstream.name}</span>
                  <Badge tone="muted">{upstream.environment ?? "no environment"}</Badge>
                  <Badge tone={PIN_TONE[upstream.pin.state] ?? "muted"}>{upstream.pin.state}</Badge>
                  <Badge tone="muted">pin: {upstream.pinMode}</Badge>
                  {upstream.pin.tools === undefined ? null : <span className="text-xs muted">{upstream.pin.tools} tools</span>}
                  {upstream.pin.pinnedAt === undefined ? null : <span className="text-xs muted">pinned {formatAgo(upstream.pin.pinnedAt)}</span>}
                </div>
                {upstream.pin.hash === undefined ? null : <div className="truncate text-xs mono muted" title={upstream.pin.hash}>{upstream.pin.hash}</div>}
                {upstream.commands.map((command) => <CopyCommand key={command.command} command={command.command} label={command.label} />)}
              </div>
            ))}
          </div>
          {data.upstreamProblems.map((problem) => <p key={problem} className="mt-2 text-sm text-err">{problem}</p>)}
        </Card>
        <Card title="Connectors">
          <ul className="flex flex-col gap-2">
            {data.connectors.map((connector) => (
              <li key={`${connector.origin}:${connector.name}`} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold mono">{connector.name}</span>
                <Badge tone={connector.origin === "built-in" ? "info" : "muted"}>{connector.origin}</Badge>
                {connector.module === undefined ? null : <span className="text-xs mono muted">{connector.module}</span>}
                {connector.description === undefined ? null : <span className="w-full text-xs muted">{connector.description}</span>}
              </li>
            ))}
          </ul>
          {data.connectorProblems.map((problem) => <p key={problem} className="mt-2 text-sm text-err">{problem}</p>)}
        </Card>
        <Card title="Skills">
          {data.skills.sources.length === 0 ? <p className="text-sm muted">No skills in jig.json.</p> : null}
          <ul className="flex flex-col gap-1 text-sm">
            {data.skills.sources.map((source) => (
              <li key={source.name}><span className="font-medium">{source.name}</span> <span className="text-xs mono muted">{source.path}</span></li>
            ))}
            {data.skills.overlays.map((overlay) => (
              <li key={`${overlay.skill}:${overlay.displayName}`}>
                <Badge tone="muted">overlay</Badge> {overlay.skill} ({overlay.displayName}) <span className="text-xs mono muted">{overlay.path}</span>
              </li>
            ))}
          </ul>
          {data.skills.problems.map((problem) => <p key={problem} className="mt-2 text-sm text-err">{problem}</p>)}
        </Card>
        <Card title="Configuration">
          <Row label="jig.json"><span className="mono">{data.configFile.path}</span> {data.configFile.exists ? null : <Badge tone="warn">not there</Badge>}</Row>
          {data.extendsFiles.map((extended) => <Row key={extended} label="extends"><span className="mono">{extended}</span></Row>)}
          <Row label="state folder"><span className="mono">{data.stateDir}</span></Row>
          <Row label="tickets folder"><span className="mono">{data.ticketsDir ?? "–"}</span></Row>
          <Row label="secret backends">{data.secretBackends.join(", ") || "none"}</Row>
          {data.problems.map((problem) => <p key={problem} className="mt-2 text-sm text-err">{problem}</p>)}
        </Card>
        <Card title="Commands">
          <div className="flex flex-col gap-2">
            {data.commands.map((command) => <CopyCommand key={command.command} command={command.command} label={command.label} />)}
          </div>
          <p className="mt-3 text-xs muted">The workbench is read-only. Run these in your own terminal; the page updates by itself.</p>
        </Card>
      </div>
    </div>
  );
}
