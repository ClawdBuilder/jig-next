// The workbench: a session first (see api.ts), then the sidebar, one view and the status bar. Each section reloads when
// the live stream says it changed. The approval questions that agents wait on are kept here, so the Inbox, a ticket and
// the window title agree on them.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WorkbenchQuestion } from "@clawdbuilder/jig-protocol";
import type { UiConnectionSaved, UiOverview, UiRuns, UiSection, UiStatus, UiTickets } from "../../src/types.ts";
import { useAnswers, useApprovals } from "./approvals.ts";
import { getJson, listen, startSession } from "./api.ts";
import type { RunAnswer } from "./api.ts";
import { useConnectionTests } from "./connection-tests.ts";
import type { ConnectionCapabilities, StreamState } from "./api.ts";
import { ActivityView } from "./components/ActivityView.tsx";
import { AnswerContext } from "./components/ApprovalRow.tsx";
import { BoardView } from "./components/BoardView.tsx";
import { ConnectionPage } from "./components/ConnectionPage.tsx";
import { ConnectionsView } from "./components/ConnectionsView.tsx";
import { InboxView } from "./components/InboxView.tsx";
import { OperationsView } from "./components/OperationsView.tsx";
import { PluginsView } from "./components/PluginsView.tsx";
import { RunDetailView } from "./components/RunDetail.tsx";
import { RunsView } from "./components/RunsView.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { StatusBar } from "./components/StatusBar.tsx";
import { TicketView } from "./components/TicketView.tsx";
import { UsageView } from "./components/UsageView.tsx";
import { Empty, ErrorNote, Loading } from "./components/ui.tsx";
import { useJson } from "./hooks.ts";
import { announcementOf, inboxOf, newQuestions, pageTitle, questionCount, questionsInside, waitingQuestions } from "./model.ts";
import { EMPTY_OPERATIONS_FILTERS } from "./operations.ts";
import type { OperationsFilters } from "./operations.ts";
import { goingCount, startedWords } from "./runs.ts";
import { useChanged } from "./seen.ts";
import { applyTheme, storedTheme } from "./theme.ts";
import type { ThemeChoice } from "./theme.ts";
import { storeView, storedView } from "./view.ts";
import type { View } from "./view.ts";

type Revisions = Record<UiSection, number>;

/** What a screen reader is told when a question arrives: said once for each question, the first time the page has it. */
function useAnnouncement(waiting: readonly WorkbenchQuestion[]): string {
  const seen = useRef(new Set<string>());
  const [text, setText] = useState("");
  useEffect(() => {
    const fresh = newQuestions(seen.current, waiting);
    for (const question of fresh) seen.current.add(question.id);
    const said = announcementOf(fresh);
    if (said !== undefined) setText(said);
  }, [waiting]);
  return text;
}

function Workbench({ onSignedOut }: { onSignedOut: () => void }) {
  const [view, setView] = useState<View>(storedView);
  const [stream, setStream] = useState<StreamState>("connecting");
  const [revisions, setRevisions] = useState<Revisions>({ tickets: 0, trace: 0, status: 0, runs: 0, approvals: 0 });
  const [theme, setTheme] = useState<ThemeChoice>(storedTheme);
  const [version, setVersion] = useState<string | undefined>();
  const [lookAgain, setLookAgain] = useState(0);
  // Whether this workbench has runs at all (the host gave it a way to look at them); `/api/meta` says.
  const [hasRuns, setHasRuns] = useState(false);
  // Whether this workbench can set agents up from the Plugins page; `/api/meta` says.
  const [canSetup, setCanSetup] = useState(false);
  // Read the runs again after a stop here, whatever the live stream says.
  const [runsAgain, setRunsAgain] = useState(0);
  // What the last start or reply said, at the top of the Runs pages until it is dismissed.
  const [runNotice, setRunNotice] = useState<string | undefined>();
  // Operations' search and filter live here, so returning to it keeps them while this tab stays open.
  const [opsFilters, setOpsFilters] = useState<OperationsFilters>({ ...EMPTY_OPERATIONS_FILTERS });
  // What this workbench can do with connections besides showing them; `/api/meta` says, and nothing is offered before it has.
  const [capabilities, setCapabilities] = useState<ConnectionCapabilities>({ edit: false, testDraft: false, explain: false });
  // The last save of a connection, said at the top of the Connections pages until it is dismissed.
  const [saved, setSaved] = useState<UiConnectionSaved | undefined>();
  const overview = useJson<UiOverview>("/api/overview", revisions.tickets + revisions.trace + revisions.status);
  const tickets = useJson<UiTickets>("/api/tickets", revisions.tickets);
  // Looking again asks the source to look at what is slow to find, such as the agents.
  const runs = useJson<UiRuns>(hasRuns ? "/api/runs" : null, revisions.runs + runsAgain);
  const status = useJson<UiStatus>(lookAgain === 0 ? "/api/status" : `/api/status?refresh=1&n=${lookAgain}`, revisions.status);

  useEffect(() => {
    const controller = new AbortController();
    const bump = (sections: UiSection[]) =>
      setRevisions((before) => {
        const next = { ...before };
        for (const section of sections) next[section] += 1;
        return next;
      });
    void listen(bump, setStream, controller.signal);
    getJson<{ version: string; connections?: Partial<ConnectionCapabilities>; runs?: boolean; agentSetup?: boolean }>(
      "/api/meta",
      controller.signal,
    ).then(
      (meta) => {
        setVersion(meta.version);
        setHasRuns(meta.runs === true);
        setCanSetup(meta.agentSetup === true);
        setCapabilities({
          edit: meta.connections?.edit === true,
          testDraft: meta.connections?.testDraft === true,
          explain: meta.connections?.explain === true,
        });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (stream === "signed-out") onSignedOut();
  }, [stream, onSignedOut]);

  const go = useCallback((next: View) => {
    setView(next);
    storeView(next);
    if (next.kind !== "connections" && next.kind !== "connection") setSaved(undefined);
    if (next.kind !== "runs" && next.kind !== "run") setRunNotice(undefined);
    document.querySelector<HTMLElement>("#main")?.scrollTo?.({ top: 0 });
  }, []);

  // A ticket opened from Operations keeps that origin when another document of it is chosen in the sidebar.
  const navigate = useCallback(
    (next: View) => {
      if (next.kind === "ticket" && next.from === undefined && view.kind === "ticket" && view.from === "operations") {
        go({ ...next, from: "operations" });
        return;
      }
      go(next);
    },
    [go, view],
  );

  const chooseTheme = useCallback((choice: ThemeChoice) => {
    setTheme(choice);
    applyTheme(choice);
  }, []);

  const { approvals, unavailable: approvalsUnavailable, fetched } = useApprovals(revisions.approvals);
  // A quiet or disconnected stream may never tell us a question just expired.
  const [expiry, setExpiry] = useState(0);
  const waiting = useMemo(() => waitingQuestions(approvals, Date.now()), [approvals, expiry]);
  useEffect(() => {
    if (waiting.length === 0) return;
    const next = Math.min(...waiting.map((question) => Date.parse(question.expiresAt)));
    const timer = setTimeout(() => setExpiry((n) => n + 1), Math.min(2_147_483_647, Math.max(0, next - Date.now())));
    return () => clearTimeout(timer);
  }, [waiting]);
  const answers = useAnswers(waiting, fetched, revisions.approvals);
  const count = questionCount(waiting, answers.states, fetched);
  const announcement = useAnnouncement(waiting);
  // Kept here, so the last test of each connection is still there when its page is opened again.
  const connectionTests = useConnectionTests();
  const saveDone = useCallback((done: UiConnectionSaved) => {
    setSaved(done);
    // The settings changed: read them again.
    setLookAgain((n) => n + 1);
  }, []);
  const editing = capabilities.edit
    ? {
        canTestDraft: capabilities.testDraft,
        canExplain: capabilities.explain,
        testsBusy: connectionTests.busy,
        saved,
        onSaved: saveDone,
        onDismiss: () => setSaved(undefined),
      }
    : undefined;
  useEffect(() => {
    document.title = pageTitle(count);
  }, [count]);

  // A start or a reply made a run: say so on its page, and read the runs again.
  const runStarted = useCallback(
    (answer: RunAnswer, verb: "started" | "continued") => {
      setRunNotice(startedWords(answer, verb));
      setRunsAgain((n) => n + 1);
      go({ kind: "run", id: answer.run.id });
    },
    [go],
  );
  const list = tickets.data?.tickets;
  const ticket = view.kind === "ticket" ? (list?.find((one) => one.key === view.key) ?? list?.[0]) : undefined;
  const changed = useChanged(list, ticket?.key);
  const inbox = useMemo(() => inboxOf(tickets.data, status.data, overview.data), [tickets.data, status.data, overview.data]);
  const waitingHere = useMemo(
    () => (ticket === undefined ? [] : questionsInside(waiting, ticket.repos.map((repo) => repo.root))),
    [waiting, ticket],
  );
  const errorCount = inbox.filter((item) => item.group === "problems" && item.tone === "deny").length;
  const holdsProblem = tickets.data?.holdsProblem ?? overview.data?.holdsProblem;

  return (
    <AnswerContext.Provider value={answers}>
      <div className="shell">
        <a className="skip" href="#main">
          Skip to the content
        </a>
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>
        <Sidebar
          view={view}
          onView={navigate}
          tickets={list}
          openKey={ticket?.key}
          changed={changed}
          inboxCount={count}
          errorCount={errorCount}
          {...(hasRuns ? { runsGoing: goingCount(runs.data?.runs) } : {})}
          onOpenRuns={hasRuns ? () => go({ kind: "runs" }) : undefined}
          onOpenOperations={hasRuns ? () => go({ kind: "operations" }) : undefined}
        />
        <main className="main" id="main" tabIndex={-1}>
          {holdsProblem === undefined ? null : (
            <div className="alarm" role="alert">
              <b>The holds file cannot be read.</b> {holdsProblem} Until it can, every call but a read is held.
            </div>
          )}
          {view.kind === "inbox" ? (
            <InboxView
              items={inbox}
              questions={waiting}
              actionable={count}
              approvals={approvals}
              approvalsUnavailable={approvalsUnavailable}
              loading={tickets.data === undefined || status.data === undefined}
              onOpenTicket={(key) => go({ kind: "ticket", key })}
              onShowBlocked={() => go({ kind: "activity", blockedOnly: true })}
            />
          ) : null}
          {view.kind === "board" ? <BoardView tickets={tickets} changed={changed} onOpen={(key) => go({ kind: "ticket", key })} /> : null}
          {view.kind === "activity" ? (
            <ActivityView
              key={`${view.blockedOnly === true}:${view.days ?? 1}`}
              revision={revisions.trace}
              blockedOnly={view.blockedOnly === true}
              days={view.days}
            />
          ) : null}
          {view.kind === "usage" ? <UsageView revision={revisions.trace} /> : null}
          {view.kind === "operations" ? (
            <OperationsView
              runs={runs}
              tickets={tickets}
              waiting={waiting}
              approvalsUnavailable={approvalsUnavailable}
              filters={opsFilters}
              onFilters={setOpsFilters}
              onOpenRun={(id) => go({ kind: "run", id, from: "operations" })}
              onOpenTicket={(key, doc) => go({ kind: "ticket", key, ...(doc === undefined ? {} : { doc }), from: "operations" })}
            />
          ) : null}
          {view.kind === "connections" ? (
            <ConnectionsView
              status={status}
              onRefresh={() => setLookAgain((n) => n + 1)}
              onOpen={(id) => go({ kind: "connection", id })}
              edit={editing}
            />
          ) : null}
          {view.kind === "connection" ? (
            <ConnectionPage
              key={view.id}
              status={status}
              id={view.id}
              tests={connectionTests}
              onBack={() => go({ kind: "connections" })}
              edit={editing}
            />
          ) : null}
          {view.kind === "runs" ? (
            <RunsView
              runs={runs}
              starting={view.starting === true}
              ticket={view.ticket}
              notice={runNotice}
              onDismiss={() => setRunNotice(undefined)}
              onStart={() => go({ kind: "runs", starting: true })}
              onCancel={() => go({ kind: "runs" })}
              onStarted={(answer) => runStarted(answer, "started")}
              onOpenRun={(id) => go({ kind: "run", id })}
            />
          ) : null}
          {view.kind === "run" ? (
            <RunDetailView
              key={view.id}
              id={view.id}
              runs={runs}
              revision={revisions.runs + runsAgain}
              notice={runNotice}
              onDismiss={() => setRunNotice(undefined)}
              onBack={() => go(view.from === "operations" ? { kind: "operations" } : { kind: "runs" })}
              backLabel={view.from === "operations" ? "Operations" : undefined}
              onOpenRun={(id) => go({ kind: "run", id, ...(view.from === "operations" ? { from: "operations" as const } : {}) })}
              onOpenTicket={(key) =>
                go({ kind: "ticket", key, ...(view.from === "operations" ? { from: "operations" as const } : {}) })
              }
              onChanged={() => setRunsAgain((n) => n + 1)}
              onContinued={(answer) => runStarted(answer, "continued")}
            />
          ) : null}
          {view.kind === "plugins" ? (
            <PluginsView
              status={status}
              canSetup={canSetup}
              onRefresh={() => setLookAgain((n) => n + 1)}
              onShowActivity={(preset) => go({ kind: "activity", days: preset.days, ...(preset.blockedOnly ? { blockedOnly: true } : {}) })}
            />
          ) : null}
          {view.kind === "ticket" ? (
            ticket !== undefined ? (
              <TicketView
                key={ticket.key}
                ticket={ticket}
                doc={view.doc}
                revision={revisions.tickets}
                waiting={waitingHere}
                questions={questionCount(waitingHere, answers.states, fetched)}
                approvalsUnavailable={approvalsUnavailable}
                onChanged={() => setRunsAgain((n) => n + 1)}
                onContinued={(answer) => runStarted(answer, "continued")}
                jiraSite={tickets.data?.jiraSite}
                runs={hasRuns ? runs.data : undefined}
                onOpenRun={(id) =>
                  go({ kind: "run", id, ...(view.from === "operations" ? { from: "operations" as const } : {}) })
                }
                onStartRun={(key) => go({ kind: "runs", starting: true, ticket: key })}
                onBack={view.from === "operations" ? () => go({ kind: "operations" }) : undefined}
              />
            ) : tickets.data === undefined ? (
              tickets.error === undefined ? (
                <Loading what="tickets" />
              ) : (
                <div className="view-note">
                  <ErrorNote message={tickets.error} />
                </div>
              )
            ) : (
              <Empty title="No active tickets">
                {tickets.data.ticketsDir === null
                  ? "No tickets folder is set in jig.json."
                  : `Start one with the workflow tool, or add a folder under ${tickets.data.ticketsDir}.`}
              </Empty>
            )
          ) : null}
        </main>
        <StatusBar stream={stream} overview={overview.data} version={version} theme={theme} onTheme={chooseTheme} />
      </div>
    </AnswerContext.Provider>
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
    () => setPhase({ kind: "refused", message: "This session has ended. Run `jig-v2 ui` again and open the address it prints." }),
    [],
  );
  if (phase.kind === "ready") return <Workbench onSignedOut={signedOut} />;
  return (
    <div className="gatehouse">
      <div className="gatehouse-tab">
        <span className="folder-tab">Jig</span>
      </div>
      <div className="gatehouse-body">
        <h1 className="gatehouse-title">{phase.kind === "starting" ? "Starting a session…" : "This page cannot open"}</h1>
        {phase.kind === "refused" ? <p className="gatehouse-text">{phase.message}</p> : null}
        <p className="gatehouse-hint">
          Each address works once. Run <code className="mono">jig-v2 ui</code> in a terminal for a new one.
        </p>
      </div>
    </div>
  );
}