// The "Test connection" control of a connection's page, and what the last test found. A test asks the connection one small
// question that only reads (Jig judges and records it like any read), so the words here never speak of changing anything.
import type { UiConnectionTest } from "../../../src/types.ts";
import { capital } from "../connection-model.ts";
import type { ConnectionTests } from "../connection-tests.ts";
import { formatAgo } from "../format.ts";
import { useNow } from "../hooks.ts";
import { Icon } from "./Icon.tsx";
import { ErrorNote } from "./ui.tsx";

/**
 * What the last test found: a quiet line when it reached the connection, a deny note with the reason when it did not. A
 * connector words its own failures, some starting in lower case ("no answer from Jira"), so the line starts with a capital.
 */
export function TestResult({ result, now }: { result: UiConnectionTest; now: number }) {
  if (!result.ok) return <ErrorNote message={capital(result.summary)} detail={result.detail} />;
  return (
    <p className="conn-test-result" role="status">
      <span className="conn-test-ok">
        <Icon name="check" size={16} />
      </span>
      <span>{result.summary}</span>
      <span className="text-muted">{`· ${result.ms === undefined ? "" : `${Math.round(result.ms)} ms · `}${formatAgo(result.at, now)}`}</span>
    </p>
  );
}

export function TestConnection({ id, tests }: { id: string; tests: ConnectionTests }) {
  const entry = tests.states[id];
  const running = entry?.running === true;
  const now = useNow(30_000);
  return (
    <div className="conn-test">
      <button
        type="button"
        className="btn"
        disabled={tests.busy}
        aria-busy={running}
        title={
          tests.busy && !running
            ? "Another connection is being tested."
            : "Asks this connection one small question that only reads. Nothing is changed."
        }
        onClick={() => tests.run(id)}
      >
        <Icon name="refresh" size={14} />
        {running ? "Testing…" : "Test connection"}
      </button>
      {entry?.result === undefined ? null : <TestResult result={entry.result} now={now} />}
    </div>
  );
}
