// The workbench: a session first (see api.ts), then the rail and one of three tabs. Each tab reloads its section when
// the live stream says that section changed.
import { useCallback, useEffect, useState } from "react";
import type { UiOverview, UiSection } from "../../src/types.ts";
import { getJson, listen, startSession } from "./api.ts";
import type { StreamState } from "./api.ts";
import { PluginsView } from "./components/PluginsView.tsx";
import { Rail } from "./components/Rail.tsx";
import type { Tab } from "./components/Rail.tsx";
import { TicketsView } from "./components/TicketsView.tsx";
import { TraceView } from "./components/TraceView.tsx";
import { useJson } from "./hooks.ts";
import { applyTheme, storedTheme } from "./theme.ts";
import type { ThemeChoice } from "./theme.ts";

const TAB_KEY = "jig-ui-tab";
const TABS: readonly Tab[] = ["tickets", "trace", "plugins"];

function initialTab(): Tab {
  try {
    const saved = sessionStorage.getItem(TAB_KEY);
    return TABS.find((tab) => tab === saved) ?? "tickets";
  } catch {
    return "tickets";
  }
}

type Revisions = Record<UiSection, number>;

function Workbench({ onSignedOut }: { onSignedOut: () => void }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [stream, setStream] = useState<StreamState>("connecting");
  const [revisions, setRevisions] = useState<Revisions>({ tickets: 0, trace: 0, status: 0 });
  const [theme, setTheme] = useState<ThemeChoice>(storedTheme);
  const [version, setVersion] = useState<string | undefined>();
  const overview = useJson<UiOverview>("/api/overview", revisions.tickets + revisions.trace + revisions.status);

  useEffect(() => {
    const controller = new AbortController();
    const bump = (sections: UiSection[]) =>
      setRevisions((before) => {
        const next = { ...before };
        for (const section of sections) next[section] += 1;
        return next;
      });
    void listen(bump, setStream, controller.signal);
    getJson<{ version: string }>("/api/meta", controller.signal).then(
      (meta) => setVersion(meta.version),
      () => undefined,
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (stream === "signed-out") onSignedOut();
  }, [stream, onSignedOut]);

  const select = useCallback((next: Tab) => {
    setTab(next);
    try {
      sessionStorage.setItem(TAB_KEY, next);
    } catch {
      // The tab is remembered for this page only.
    }
  }, []);

  const chooseTheme = useCallback((choice: ThemeChoice) => {
    setTheme(choice);
    applyTheme(choice);
  }, []);

  return (
    <div className="flex h-full">
      <Rail tab={tab} onSelect={select} stream={stream} overview={overview.data} version={version} theme={theme} onTheme={chooseTheme} />
      <div className="min-w-0 flex-1">
        {tab === "tickets" ? <TicketsView revision={revisions.tickets} /> : null}
        {tab === "trace" ? <TraceView revision={revisions.trace} /> : null}
        {tab === "plugins" ? <PluginsView revision={revisions.status} /> : null}
      </div>
    </div>
  );
}

type Phase = { kind: "starting" } | { kind: "ready" } | { kind: "refused"; message: string };

export function App() {
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  useEffect(() => {
    startSession().then(
      () => setPhase({ kind: "ready" }),
      (error: unknown) => setPhase({ kind: "refused", message: error instanceof Error ? error.message : String(error) }),
    );
  }, []);
  const signedOut = useCallback(
    () => setPhase({ kind: "refused", message: "This session has ended. Run `jig ui` again and open the address it prints." }),
    [],
  );
  if (phase.kind === "ready") return <Workbench onSignedOut={signedOut} />;
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="card max-w-md p-6 text-center">
        <div className="mb-2 text-lg font-bold">Jig workbench</div>
        {phase.kind === "starting" ? (
          <p className="text-sm muted">Starting a session…</p>
        ) : (
          <>
            <p className="text-sm">{phase.message}</p>
            <p className="mt-3 text-xs muted">Each address works once. Run <code className="mono">jig ui</code> in a terminal for a new one.</p>
          </>
        )}
      </div>
    </div>
  );
}
