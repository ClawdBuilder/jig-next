// Plugins: the agents, the upstream MCP servers and their pins, the connectors, the skills, what `jig doctor` says and
// the configuration. Every plugin is one row: a tile, its name and tags, one line, and at the far right a slot with its
// state and the command that changes it. A later version puts a passkey-gated control in that same slot.
import { Fragment, useState } from "react";
import type { ReactNode } from "react";
import type { UiAgent, UiDoctorLine, UiStatus } from "../../../src/types.ts";
import { formatAgo } from "../format.ts";
import type { Loaded } from "../hooks.ts";
import { activityPresetOf } from "../model.ts";
import type { UiAgentSetupApplied } from "../setup-flow.ts";
import type { SetupMode } from "../setup.ts";
import { AgentSetupPanel } from "./AgentSetupPanel.tsx";
import { agentMark, connectorMark, Icon } from "./Icon.tsx";
import { fillOf, PluginRow, State } from "./PluginRow.tsx";
import type { Fill } from "./PluginRow.tsx";
import { SetupDone } from "./SetupParts.tsx";
import { Chip, CopyCommand, Empty, ErrorNote, Loading, Ticks } from "./ui.tsx";
import type { Tone } from "./ui.tsx";

const PIN: Record<string, { tone: Tone; text: string }> = {
  pinned: { tone: "quiet", text: "Pinned" },
  unpinned: { tone: "ask", text: "Not pinned" },
  drifted: { tone: "deny", text: "Drifted" },
  unreadable: { tone: "deny", text: "Unreadable" },
};

const DOCTOR_TONE: Record<string, Tone> = { error: "deny", warn: "ask" };

function DoctorLines({ lines }: { lines: readonly UiDoctorLine[] }) {
  if (lines.length === 0) return <p className="text-muted">Nothing to report.</p>;
  return (
    <ul className="doctor">
      {lines.map((line, index) => {
        const tone = DOCTOR_TONE[line.status] ?? "quiet";
        return (
          <li key={index}>
            <span className="doctor-status">
              {tone === "quiet" ? <span className="text-muted">{line.status}</span> : <Chip tone={tone}>{line.status}</Chip>}
            </span>
            <span className="doctor-text">
              <b>{line.label}</b>
              {line.detail === undefined ? null : (
                <span className="text-muted">
                  : <Ticks text={line.detail} />
                </span>
              )}
              {line.fix === undefined ? null : (
                <span className="doctor-fix">
                  Fix: <Ticks text={line.fix} />
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Section({ id, title, count, children }: { id: string; title: string; count?: number; children: ReactNode }) {
  return (
    <section className="group" aria-labelledby={`plugins-${id}`}>
      <h2 className="label group-title" id={`plugins-${id}`}>
        {title} {count === undefined ? null : <span className="num">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

function Problems({ problems }: { problems: readonly string[] }) {
  return (
    <>
      {problems.map((problem) => (
        <ErrorNote key={problem} message={problem} />
      ))}
    </>
  );
}

type ShowActivity = (preset: { days: number; blockedOnly: boolean }) => void;

function Body({
  data,
  canSetup,
  onSetUp,
  panelAgent,
  panel,
  onShowActivity,
}: {
  data: UiStatus;
  canSetup: boolean;
  onSetUp: (agent: string, mode: SetupMode) => void;
  panelAgent?: string;
  panel?: ReactNode;
  onShowActivity: ShowActivity;
}) {
  const general = data.doctor.filter((line) => line.agent === undefined);
  // Setting up an agent is already in that agent's row.
  const commands = data.commands.filter((command) => !command.command.startsWith("jig setup "));
  return (
    <>
      <Section id="agents" title="Agents" count={data.agents.length}>
        <ul className="rows">
          {data.agents.map((agent) => {
            const lines = data.doctor.filter((line) => line.agent === agent.agent);
            const worst = lines.some((line) => line.status === "error") ? "deny" : lines.some((line) => line.status === "warn") ? "ask" : undefined;
            // An agent's tile is lime and black when it is there; its warnings are told on the right, not on its logo.
            const fill: Fill = agent.detected ? "brand" : "outline";
            // Codex has no profile choice here: its route is `jig setup codex` and CODEX_HOME.
            const canAct = canSetup && agent.detected && agent.profile !== undefined;
            const action: ReactNode =
              canAct && agent.setUp === true ? (
                <>
                  <button type="button" className="btn" onClick={() => onSetUp(agent.agent, "install")}>
                    Update setup
                  </button>
                  <button type="button" className="btn" onClick={() => onSetUp(agent.agent, "remove")}>
                    Remove setup
                  </button>
                </>
              ) : canAct ? (
                <button type="button" className="btn" onClick={() => onSetUp(agent.agent, "install")}>
                  Set up
                </button>
              ) : undefined;
            return (
              <Fragment key={agent.agent}>
                <PluginRow
                  name={agent.agent}
                  mark={agentMark(agent.agent)}
                  fill={fill}
                  tags={agent.version === undefined ? [] : [agent.version]}
                  line={
                    agent.problem ??
                    (agent.configDir === undefined ? (
                      agent.detail
                    ) : agent.profile === undefined ? (
                      <span className="mono">{agent.configDir}</span>
                    ) : (
                      <span className="prow-agent-dir">
                        <span className="mono">{agent.configDir}</span>
                        <span className="prow-agent-profile">
                          {agent.profile.usualDir === agent.configDir ? "your usual profile" : "Jig profile"}
                        </span>
                      </span>
                    ))
                  }
                  state={
                    agent.problem !== undefined ? (
                      <State tone="deny">Could not look</State>
                    ) : worst !== undefined ? (
                      <State tone={worst}>{worst === "deny" ? "Needs setup" : "Check setup"}</State>
                    ) : (
                      <State tone="quiet">{agent.detected ? "Detected" : <span className="text-muted">Not detected</span>}</State>
                    )
                  }
                  {...(action === undefined ? { command: `jig setup ${agent.agent}` } : { action })}
                  {...(lines.length === 0 ? {} : { details: <DoctorLines lines={lines} /> })}
                />
                {panelAgent === agent.agent && panel !== undefined ? <li className="prow-panel">{panel}</li> : null}
              </Fragment>
            );
          })}
        </ul>
      </Section>
      <Section id="upstreams" title="Upstream MCP servers" count={data.upstreams.length}>
        {data.upstreams.length === 0 ? <p className="text-muted group-empty">No upstreams in jig.json.</p> : null}
        <ul className="rows">
          {data.upstreams.map((upstream) => {
            const pin = PIN[upstream.pin.state] ?? { tone: "quiet" as Tone, text: upstream.pin.state };
            const check = upstream.commands.find((one) => one.command.includes("--check")) ?? upstream.commands[0];
            const facts = [
              upstream.pin.tools === undefined ? undefined : `${upstream.pin.tools} tools`,
              upstream.pin.pinnedAt === undefined ? undefined : `pinned ${formatAgo(upstream.pin.pinnedAt)}`,
            ].filter(Boolean);
            return (
              <PluginRow
                key={upstream.name}
                name={upstream.name}
                mark={{ icon: "server" }}
                fill={fillOf(pin.tone)}
                tags={[upstream.environment ?? "no environment", `${upstream.pinMode} pin`]}
                line={facts.length === 0 ? "Not pinned yet." : facts.join(" · ")}
                state={<State tone={pin.tone}>{pin.text}</State>}
                {...(check === undefined ? {} : { command: check.command })}
                details={
                  <div className="prow-more">
                    {upstream.pin.hash === undefined ? null : (
                      <p>
                        <span className="text-muted">Pin </span>
                        <span className="mono hash">{upstream.pin.hash}</span>
                      </p>
                    )}
                    {upstream.commands.map((command) => (
                      <p key={command.command} className="prow-command">
                        <span className="text-muted">{command.label}</span>
                        <CopyCommand command={command.command} />
                      </p>
                    ))}
                  </div>
                }
              />
            );
          })}
        </ul>
        <Problems problems={data.upstreamProblems} />
      </Section>
      <Section id="connectors" title="Connectors" count={data.connectors.length}>
        <ul className="rows">
          {data.connectors.map((connector) => (
            <PluginRow
              key={`${connector.origin}:${connector.name}`}
              name={connector.name}
              mark={connector.origin === "built-in" ? connectorMark(connector.name) : undefined}
              tags={[connector.origin]}
              {...(connector.description === undefined ? {} : { line: connector.description })}
              {...(connector.module === undefined ? {} : { state: <span className="mono state-path">{connector.module}</span> })}
            />
          ))}
        </ul>
        <Problems problems={data.connectorProblems} />
      </Section>
      <Section id="skills" title="Skills" count={data.skills.sources.length + data.skills.overlays.length}>
        {data.skills.sources.length + data.skills.overlays.length === 0 ? <p className="text-muted group-empty">No skills in jig.json.</p> : null}
        <ul className="rows">
          {data.skills.sources.map((source) => (
            <PluginRow key={source.name} name={source.name} mark={{ icon: "book" }} tags={["source"]} line={<span className="mono">{source.path}</span>} />
          ))}
          {data.skills.overlays.map((overlay) => (
            <PluginRow
              key={`${overlay.skill}:${overlay.displayName}`}
              name={overlay.displayName}
              mark={{ icon: "layers" }}
              tags={["overlay", overlay.skill]}
              line={<span className="mono">{overlay.path}</span>}
            />
          ))}
        </ul>
        <Problems problems={data.skills.problems} />
      </Section>
      <Section id="doctor" title="Doctor" count={general.length}>
        <DoctorLines lines={general} />
      </Section>
      <Section id="configuration" title="Configuration">
        <Problems problems={data.problems} />
        <dl className="config">
          <div>
            <dt>jig.json</dt>
            <dd>
              <span className="mono">{data.configFile.path}</span> {data.configFile.exists ? null : <Chip tone="ask">not there</Chip>}
            </dd>
          </div>
          {data.extendsFiles.map((extended) => (
            <div key={extended}>
              <dt>extends</dt>
              <dd className="mono">{extended}</dd>
            </div>
          ))}
          <div>
            <dt>State folder</dt>
            <dd className="mono">{data.stateDir}</dd>
          </div>
          <div>
            <dt>Tickets folder</dt>
            <dd className="mono">{data.ticketsDir ?? "–"}</dd>
          </div>
          <div>
            <dt>Secret backends</dt>
            <dd>{data.secretBackends.join(", ") || "none"}</dd>
          </div>
        </dl>
      </Section>
      <Section id="commands" title="Commands" count={commands.length}>
        <ul className="rows">
          {commands.map((command) => {
            const preset = activityPresetOf(command.command);
            return preset === undefined ? (
              <PluginRow
                key={command.command}
                name={command.label}
                mark={{ icon: "terminal" }}
                fill="outline"
                command={command.command}
              />
            ) : (
              <PluginRow
                key={command.command}
                name={command.label}
                mark={{ icon: "activity" }}
                fill="outline"
                line={
                  <>
                    The records <code className="mono tick">{command.command}</code> reads, shown here.
                  </>
                }
                state={
                  <button type="button" className="btn" onClick={() => onShowActivity(preset)}>
                    Show in Activity
                  </button>
                }
              />
            );
          })}
        </ul>
      </Section>
    </>
  );
}

export function PluginsView({
  status,
  canSetup = false,
  onRefresh,
  onShowActivity,
}: {
  status: Loaded<UiStatus>;
  canSetup?: boolean;
  onRefresh: () => void;
  onShowActivity: ShowActivity;
}) {
  const [panelAgent, setPanelAgent] = useState<string | undefined>();
  const [panelMode, setPanelMode] = useState<SetupMode>("install");
  const [applied, setApplied] = useState<UiAgentSetupApplied | undefined>();
  const data = status.data;
  const selected: UiAgent | undefined =
    panelAgent === undefined ? undefined : data?.agents.find((agent) => agent.agent === panelAgent);
  const openPanel = (agent: string, mode: SetupMode): void => {
    setApplied(undefined);
    setPanelAgent(agent);
    setPanelMode(mode);
  };
  const errors = data?.doctor.filter((line) => line.status === "error").length ?? 0;
  const warnings = data?.doctor.filter((line) => line.status === "warn").length ?? 0;
  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Plugins</h1>
        {data === undefined ? null : (
          <p className="view-meta">
            <span className={errors > 0 ? "text-deny" : undefined}>
              {errors} {errors === 1 ? "error" : "errors"}
            </span>
            ,{" "}
            <span className={warnings > 0 ? "text-ask" : undefined}>
              {warnings} {warnings === 1 ? "warning" : "warnings"}
            </span>{" "}
            · checked {formatAgo(data.generatedAt)}
          </p>
        )}
        <button type="button" className="btn view-action" disabled={status.loading} onClick={onRefresh}>
          <Icon name="refresh" size={14} />
          {status.loading ? "Looking again…" : "Look again"}
        </button>
      </header>
      <div className="view-body">
        {status.error === undefined ? null : <ErrorNote message={status.error} />}
        {applied === undefined ? null : <SetupDone applied={applied} onDismiss={() => setApplied(undefined)} />}
        {data === undefined ? (
          status.error === undefined ? (
            <Loading what="plugins" />
          ) : (
            <Empty title="Nothing to show" />
          )
        ) : (
          <Body
            data={data}
            canSetup={canSetup}
            onSetUp={openPanel}
            panelAgent={panelAgent}
            panel={
              selected === undefined ? undefined : (
                <AgentSetupPanel
                  key={`${selected.agent}:${panelMode}`}
                  agent={selected}
                  mode={panelMode}
                  onClose={() => setPanelAgent(undefined)}
                  onApplied={(done) => {
                    setApplied(done);
                    setPanelAgent(undefined);
                    onRefresh();
                  }}
                />
              )
            }
            onShowActivity={onShowActivity}
          />
        )}
      </div>
    </div>
  );
}