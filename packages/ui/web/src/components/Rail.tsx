// The left rail: the name, the live connection, the three tabs, the holds in force and the theme.
import type { ReactNode } from "react";
import type { UiOverview } from "../../../src/types.ts";
import type { StreamState } from "../api.ts";
import type { ThemeChoice } from "../theme.ts";

export type Tab = "tickets" | "trace" | "plugins";

const CONNECTION: Record<StreamState, { label: string; dot: string }> = {
  live: { label: "Live", dot: "dot-live" },
  connecting: { label: "Connecting…", dot: "dot-connecting" },
  offline: { label: "Reconnecting…", dot: "dot-offline" },
  "signed-out": { label: "Signed out", dot: "dot-offline" },
};

function Icon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

const ICONS: Record<Tab, string> = {
  tickets: "M4 5h16v14H4zM8 9h8M8 13h5",
  trace: "M3 12h4l3-7 4 14 3-7h4",
  plugins: "M9 3v4M15 3v4M7 7h10v5a5 5 0 0 1-10 0zM12 17v4",
};

function NavButton({ tab, current, onSelect, children, badge }: { tab: Tab; current: Tab; onSelect: (tab: Tab) => void; children: ReactNode; badge?: ReactNode }) {
  return (
    <button
      type="button"
      className="nav-item flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm"
      aria-current={tab === current ? "page" : undefined}
      onClick={() => onSelect(tab)}
    >
      <Icon path={ICONS[tab]} />
      <span className="flex-1">{children}</span>
      {badge}
    </button>
  );
}

export function Rail(props: {
  tab: Tab;
  onSelect: (tab: Tab) => void;
  stream: StreamState;
  overview: UiOverview | undefined;
  version: string | undefined;
  theme: ThemeChoice;
  onTheme: (choice: ThemeChoice) => void;
}) {
  const { tab, onSelect, stream, overview, version, theme, onTheme } = props;
  const connection = CONNECTION[stream];
  const holds = overview?.holds ?? 0;
  const today = overview?.today;
  return (
    <nav className="flex w-56 shrink-0 flex-col gap-4 border-r border-jig surface px-3 py-4" aria-label="Workbench">
      <div className="px-2">
        <div className="flex items-baseline gap-2">
          <span className="text-lg font-bold tracking-tight">Jig</span>
          <span className="text-xs muted">workbench</span>
        </div>
        <div className="mt-1 flex items-center gap-2 text-xs muted" role="status" aria-live="polite">
          <span className={`dot ${connection.dot}`} />
          {connection.label}
          {version === undefined ? null : <span className="ml-auto mono">v{version}</span>}
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <NavButton tab="tickets" current={tab} onSelect={onSelect} badge={holds > 0 ? <span className="badge badge-warn" title="Holds in force">{holds}</span> : undefined}>
          Tickets
        </NavButton>
        <NavButton tab="trace" current={tab} onSelect={onSelect}>
          Trace
        </NavButton>
        <NavButton tab="plugins" current={tab} onSelect={onSelect} badge={overview !== undefined && overview.configProblems > 0 ? <span className="badge badge-error">{overview.configProblems}</span> : undefined}>
          Plugins &amp; Agents
        </NavButton>
      </div>
      {today === undefined ? null : (
        <div className="mx-2 rounded-lg border border-jig raised px-3 py-2 text-xs">
          <div className="mb-1 font-semibold">Today (UTC)</div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 muted">
            <span>calls</span><span className="text-right mono">{today.calls}</span>
            <span>blocked</span><span className={`text-right mono ${today.blocked > 0 ? "text-warn" : ""}`}>{today.blocked}</span>
            <span>errors</span><span className={`text-right mono ${today.errors > 0 ? "text-err" : ""}`}>{today.errors}</span>
          </div>
        </div>
      )}
      <div className="mt-auto px-2">
        <div className="mb-1 text-xs muted">Theme</div>
        <div className="flex rounded-lg border border-jig raised p-0.5" role="radiogroup" aria-label="Theme">
          {(["system", "light", "dark"] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={theme === choice}
              className={`flex-1 rounded-md px-1.5 py-1 text-xs capitalize ${theme === choice ? "surface font-semibold" : "muted"}`}
              onClick={() => onTheme(choice)}
            >
              {choice}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[11px] leading-snug muted">Read-only. Changes are made with the commands shown, in your own terminal.</p>
      </div>
    </nav>
  );
}
