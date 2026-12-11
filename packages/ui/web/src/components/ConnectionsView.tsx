// Connections: every section of jig.json that a connector reads, as rows of values, each with where it came from and, for
// every secret reference, whether it is there. The page only looks: a reference is never resolved, and a change is made
// in jig.json, in the person's own terminal and editor. A row is the Plugins row, so it reads the same.
import type { UiConnectionRow, UiConnectionSection, UiSecretState, UiStatus } from "../../../src/types.ts";
import { connectionsMeta, CUT, ORIGIN_WORD, originWord, relativePath, SECRET_TONE, SECRET_WORD, secretNeed, summaryOf } from "../connections.ts";
import type { Loaded } from "../hooks.ts";
import { connectorMark, Icon } from "./Icon.tsx";
import { fillOf, monogram, PluginRow, State } from "./PluginRow.tsx";
import { Chip, CopyCommand, Empty, ErrorNote, Loading } from "./ui.tsx";

function SecretWord({ state }: { state: UiSecretState["state"] }) {
  if (state === "not-checked") return <span className="text-muted">{SECRET_WORD[state]}</span>;
  return <Chip tone={SECRET_TONE[state]}>{SECRET_WORD[state]}</Chip>;
}

/** Every value of a row: its path, what it holds, where it came from and, for a reference, the state it is in. */
export function ConnectionValues({ row }: { row: UiConnectionRow }) {
  return (
    <ul className="cvalues" aria-label={`Values of ${row.path}`}>
      {row.values.map((value, index) => (
        <li key={`${value.path}:${index}`}>
          <span className="mono cvalue-path">{relativePath(row.path, value.path)}</span>
          <span className="mono cvalue-text">{value.text}</span>
          <span className="cvalue-meta">
            {value.path === CUT ? null : <span className="text-muted">{ORIGIN_WORD[value.origin]}</span>}
            {value.secret === undefined ? null : <SecretWord state={value.secret.state} />}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Up to three values on one muted line. */
function Summary({ row }: { row: UiConnectionRow }) {
  const { parts, more } = summaryOf(row);
  return (
    <>
      {parts.map((part, index) => (
        <span key={`${part.label ?? ""}:${index}`}>
          {index === 0 ? null : " · "}
          {part.label === undefined ? null : <>{part.label} </>}
          <span className="mono">{part.text}</span>
        </span>
      ))}
      {more > 0 ? <span> · and {more} more</span> : null}
    </>
  );
}

function Row({ section, row }: { section: UiConnectionSection; row: UiConnectionRow }) {
  const need = secretNeed(row.values);
  const mark = section.connector === undefined ? undefined : connectorMark(section.connector);
  // The last row of a section that was cut short is a note, not a setting: it says how many rows were left out.
  if (row.path === CUT) {
    return <PluginRow name={CUT} mark={mark} letters={monogram(section.name)} fill="outline" line={row.values[0]?.text} />;
  }
  return (
    <PluginRow
      name={row.path}
      mono
      mark={mark}
      letters={monogram(section.name)}
      fill={need === undefined ? "solid" : fillOf(need.tone)}
      line={<Summary row={row} />}
      state={
        <>
          <State tone="quiet">{originWord(row.values.map((value) => value.origin))}</State>
          {need === undefined ? null : (
            <Chip tone={need.tone} title={need.title}>
              {need.text}
            </Chip>
          )}
        </>
      }
      details={<ConnectionValues row={row} />}
    />
  );
}

function Group({ section, index }: { section: UiConnectionSection; index: number }) {
  const id = `connections-${index}`;
  return (
    <section className="group" aria-labelledby={id}>
      <h2 className="label group-title" id={id}>
        {section.name} <span className="num">{section.rows.filter((row) => row.path !== CUT).length}</span>
        {section.connector === undefined || section.connector === section.name ? null : (
          <span className="group-note">read by {section.connector}</span>
        )}
      </h2>
      <ul className="rows">
        {section.rows.map((row, at) => (
          <Row key={`${row.path}:${at}`} section={section} row={row} />
        ))}
      </ul>
      {section.problems.map((problem) => (
        <ErrorNote key={problem} message={problem} />
      ))}
    </section>
  );
}

/** Nothing is set yet. Dashed, because it is not there; and no control, because the page changes nothing. */
function NoConnections({ command }: { command: string }) {
  return (
    <div className="slot-later conn-none">
      <span className="tile" data-tone="later">
        <Icon name="link" />
      </span>
      <div>
        <p>No connections are set. A connection (a database, a Jira site, a log store) is written in jig.json; this page shows it once it is.</p>
        <p className="conn-none-command">
          To see what Jig reads, run <CopyCommand command={command} />
        </p>
      </div>
    </div>
  );
}

export function ConnectionsView({ status, onRefresh }: { status: Loaded<UiStatus>; onRefresh: () => void }) {
  const data = status.data;
  const connections = data?.connections;
  const doctor = data?.commands.find((one) => one.command.startsWith("jig doctor"))?.command ?? "jig doctor";
  return (
    <div className="view">
      <header className="view-head">
        <h1 className="view-title">Connections</h1>
        {data === undefined || connections === undefined ? null : <p className="view-meta">{connectionsMeta(data)}</p>}
        <button type="button" className="btn view-action" disabled={status.loading} onClick={onRefresh}>
          <Icon name="refresh" size={14} />
          {status.loading ? "Looking again…" : "Look again"}
        </button>
      </header>
      <div className="view-body">
        {status.error === undefined ? null : <ErrorNote message={status.error} />}
        {data === undefined ? (
          status.error === undefined ? (
            <Loading what="connections" />
          ) : (
            <Empty title="Nothing to show" />
          )
        ) : connections === undefined ? (
          <Empty title="Connections are not shown">This jig is older than the page: update it to see connections.</Empty>
        ) : connections.sections.length === 0 ? (
          <NoConnections command={doctor} />
        ) : (
          connections.sections.map((section, index) => <Group key={section.name} section={section} index={index} />)
        )}
      </div>
    </div>
  );
}
