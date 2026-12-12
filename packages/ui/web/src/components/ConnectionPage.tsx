// One connection's page, opened from its card: how it connects, a log store's environments, a Mongo connection's read limits and
// services, then every setting with its label and where it came from. The page only looks, and can ask the connection one small
// question that reads ("Test connection"); a change is made in jig.json, which is why it ends with the command that checks the file
// and offers no control that writes.
import { useMemo } from "react";
import type { ReactNode } from "react";
import type { UiStatus } from "../../../src/types.ts";
import { cardsOf } from "../connection-cards.ts";
import type { ConnectionCard, EnvironmentRow, InfoLine, SettingLine } from "../connection-cards.ts";
import { kindWord, YOURS_TAG } from "../connection-labels.ts";
import type { ConnectionTests } from "../connection-tests.ts";
import type { Loaded } from "../hooks.ts";
import { ConnectionTile, Parts, SecretState } from "./ConnectionParts.tsx";
import { TestConnection } from "./ConnectionTest.tsx";
import { CopyCommand, Chip, Empty, ErrorNote, Loading } from "./ui.tsx";

function BackLink({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="conn-back" aria-label="Back to Connections" onClick={onBack}>
      <span className="conn-arrow" aria-hidden="true">
        ←
      </span>{" "}
      Connections
    </button>
  );
}

function Group({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="group" aria-label={title}>
      <h2 className="label group-title">
        {title}
        {count === undefined ? null : (
          <>
            {" "}
            <span className="num">{count}</span>
          </>
        )}
      </h2>
      {children}
    </section>
  );
}

function Connects({ lines }: { lines: readonly InfoLine[] }) {
  return (
    <dl className="conn-dl">
      {lines.map((line, index) => {
        const tag = line.origin === undefined ? undefined : YOURS_TAG[line.origin];
        return (
        <div key={index}>
          <dt>{line.label}</dt>
          <dd>
            <Parts parts={line.parts} />
            {tag === undefined ? null : <span className="conn-yours">{tag}</span>}
            <SecretState secret={line.secret} />
          </dd>
        </div>
        );
      })}
    </dl>
  );
}

/** Every value with its label; one that is yours carries a small tag, one that is the company's none. */
function Settings({ lines, label }: { lines: readonly SettingLine[]; label: string }) {
  return (
    <dl className="conn-dl" aria-label={label}>
      {lines.map((line, index) => {
        const tag = YOURS_TAG[line.origin];
        return (
          <div key={index}>
            <dt>{line.label}</dt>
            <dd>
              <span className="mono">{line.text}</span>
              {tag === undefined ? null : <span className="conn-yours">{tag}</span>}
              <SecretState secret={line.secret} />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function EnvironmentTable({ rows }: { rows: readonly EnvironmentRow[] }) {
  return (
    <div className="conn-table-wrap">
      <table className="conn-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Index or selector</th>
            <th scope="col">Filter</th>
            <th scope="col">Jig environment</th>
            <th scope="col">Kind</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <td>{row.name}</td>
              <td>{row.target}</td>
              <td>
                {row.filter.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </td>
              <td>{row.environment.name}</td>
              <td className="conn-kind" title={row.environment.words === "" ? undefined : row.environment.words}>
                {row.environment.kind === "production" ? <Chip tone="deny">{kindWord(row.environment)}</Chip> : kindWord(row.environment)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Details({ card, doctor }: { card: ConnectionCard; doctor: string }) {
  const { page } = card;
  return (
    <>
      {page.errors.map((error) => (
        <ErrorNote key={error} message={error} />
      ))}
      {page.connects.length === 0 ? null : (
        <Group title="How it connects">
          <Connects lines={page.connects} />
        </Group>
      )}
      {page.environments.length === 0 ? null : (
        <Group title="Environments" count={page.environments.length}>
          <EnvironmentTable rows={page.environments} />
        </Group>
      )}
      {page.groups.map((group) => (
        <Group key={group.title} title={group.title} count={group.lines.length}>
          <Settings lines={group.lines} label={group.title} />
        </Group>
      ))}
      {page.settings.length === 0 && page.cut.length === 0 ? null : (
      <Group title={page.connects.length === 0 ? "All settings" : "Other settings"} count={page.settings.length}>
        <Settings lines={page.settings} label={page.connects.length === 0 ? "All settings" : "Other settings"} />
        {page.cut.map((note) => (
          <p key={note} className="conn-note">
            {note}
          </p>
        ))}
      </Group>
      )}
      <p className="conn-footnote">
        These come from jig.json and the files it extends. To change one, edit the file; <CopyCommand command={doctor} /> checks it.
      </p>
    </>
  );
}

export function ConnectionPage({
  status,
  id,
  tests,
  onBack,
}: {
  status: Loaded<UiStatus>;
  id: string;
  tests: ConnectionTests;
  onBack: () => void;
}) {
  const data = status.data;
  const connections = data?.connections;
  const card = useMemo(() => (connections === undefined ? undefined : cardsOf(connections).find((one) => one.id === id)), [connections, id]);
  const doctor = data?.commands.find((one) => one.command.startsWith("jig doctor"))?.command ?? "jig doctor";
  return (
    <div className="view">
      <header className="view-head conn-head">
        <BackLink onBack={onBack} />
        {card === undefined ? null : (
          <div className="conn-who">
            <ConnectionTile card={card} large />
            <div className="conn-who-text">
              <h1 className="view-title">{card.title}</h1>
              {card.address === "" ? null : <p className="conn-page-address">{card.address}</p>}
              <p className="view-meta">{card.origin}</p>
            </div>
          </div>
        )}
        {card?.testable === true ? <TestConnection id={card.id} tests={tests} /> : null}
      </header>
      <div className="view-body">
        {status.error === undefined ? null : <ErrorNote message={status.error} />}
        {card !== undefined ? (
          <Details card={card} doctor={doctor} />
        ) : data === undefined ? (
          status.error === undefined ? (
            <Loading what="the connection" />
          ) : null
        ) : connections === undefined ? (
          <Empty title="Connections are not shown">This jig is older than the page: update it to see connections.</Empty>
        ) : (
          <Empty title="This connection is not there">It may have been renamed or taken out of jig.json since this page was opened.</Empty>
        )}
      </div>
    </div>
  );
}
