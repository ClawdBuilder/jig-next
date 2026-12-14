// The status bar: the live connection, today's counts, what the page can change, the theme and the version.
import type { UiOverview } from "../../../src/types.ts";
import type { StreamState } from "../api.ts";
import type { ThemeChoice } from "../theme.ts";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./Icon.tsx";

const CONNECTION: Record<StreamState, { label: string; state: string }> = {
  live: { label: "Live", state: "live" },
  connecting: { label: "Connecting…", state: "waiting" },
  offline: { label: "Reconnecting…", state: "down" },
  "signed-out": { label: "Signed out", state: "down" },
};

const THEMES: readonly { choice: ThemeChoice; icon: IconName; label: string }[] = [
  { choice: "system", icon: "monitor", label: "Follow the system" },
  { choice: "light", icon: "sun", label: "Light" },
  { choice: "dark", icon: "moon", label: "Dark" },
];

export function StatusBar(props: {
  stream: StreamState;
  overview: UiOverview | undefined;
  version: string | undefined;
  theme: ThemeChoice;
  onTheme: (choice: ThemeChoice) => void;
}) {
  const connection = CONNECTION[props.stream];
  const today = props.overview?.today;
  const holds = props.overview?.holds ?? 0;
  return (
    <footer className="statusbar">
      <span className="sb-live" role="status" aria-live="polite" data-state={connection.state}>
        <span className="live-dot" aria-hidden="true" />
        {connection.label}
      </span>
      {today === undefined ? null : (
        <span className="sb-counts" title={`UTC day ${today.date}`}>
          <span>
            Today (UTC) <b className="num">{today.calls}</b> calls
          </span>
          <span className={today.blocked > 0 ? "text-ask" : undefined}>
            <b className="num">{today.blocked}</b> blocked
          </span>
          <span className={today.errors > 0 ? "text-deny" : undefined}>
            <b className="num">{today.errors}</b> errors
          </span>
          <span className={holds > 0 ? "text-ask" : undefined}>
            <b className="num">{holds}</b> {holds === 1 ? "hold" : "holds"}
          </span>
        </span>
      )}
      <span className="sb-note">Agents' changes run in your terminal; an approval here needs a passkey</span>
      <span className="sb-theme" role="radiogroup" aria-label="Theme">
        {THEMES.map((one) => (
          <button
            key={one.choice}
            type="button"
            role="radio"
            aria-checked={props.theme === one.choice}
            aria-label={one.label}
            title={one.label}
            onClick={() => props.onTheme(one.choice)}
          >
            <Icon name={one.icon} size={14} />
          </button>
        ))}
      </span>
      {props.version === undefined ? null : <span className="mono sb-version">v{props.version}</span>}
    </footer>
  );
}