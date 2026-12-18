# jig-ui web

## Overview

The workbench page: React 19, Tailwind 4 and `marked`, built by Vite into `dist/`, which is committed so an install
needs no build. Not a workspace: its devDependencies stay here. Parent: [packages/ui](../EGM.md).

## Interface

Jig commands offered for copying use the installed executable `jig-v2`, including suggestions received as `jig` from the host. Copying preserves arguments and commands for other programs.

- **`src/App.tsx`**: starts the session (`api.ts`), then the sidebar, one view and the status bar. It loads the overview,
  the tickets, the status and (when `/api/meta` says the host has `runs`) the runs, and reloads each when the stream
  names its section (`update` with `{ sections }`); every section reloads on (re)connect. A start or reply sets a notice
  and opens the run; a stop reads the runs again. The open view remembers a Runs list's `starting` flag and starting
  ticket, and a run's id, in `sessionStorage`. Operations' search and filter live in the page while the tab is open, so
  returning from a ticket or run keeps them; tickets and runs opened from Operations carry `from: "operations"` so
  the ticket's back control and the run's Back return there, and sidebar document selection keeps that origin.
- **`src/api.ts`**: `startSession` (reads `#t=<token>`, wipes the fragment with `history.replaceState`, swaps the token
  with `POST /api/session`, keeps the session in `sessionStorage["jig-ui-session"]`), `getJson` (adds
  `Authorization: Bearer`; a 401 forgets the session), `listen` (reads `/api/events` with `fetch` and reconnects with
  backoff), `parseEvents`, `sectionsOf`, `bootTokenOf`, `getApprovals` and `answerApproval` (`POST` of the choice
  and the assertion), and `postJson` with `testConnectionById` (`POST /api/connections/test` with `{ id }`), `connectionFormPath`, `previewConnection`,
  `saveConnection`, `testConnectionDraft` and `explainGitRule` (the connection-edit routes; `ConnectionCapabilities` is what `/api/meta` says the
  server can do), and the runs helpers: `getRuns` (`GET /api/runs`), `runDetailPath(id)`, `previewRun(request)`, `startRun(token)`,
  `stopRun(id)` and `replyToRun(id, message)` (`POST /api/runs/*`; `RunAnswer` is the run and an optional note). These and
  the session are the only requests the page sends that are not a GET.
- **`src/hooks.ts`**: `useJson` returns `Loaded<T>` (`data`, `error`, `loading`, and `updatedAt`: the time of the last
  successful answer, kept on a failed refresh so stale data can say how old it is), `useNow`, `useDebounced`.
- **`src/operations.ts`** (pure; `operations.test.ts`): the Operations view's model. `sourceStatusOf` (loading,
  unavailable, stale, ready, refreshing), `runNeedsAttention`, `runOutcomeText`, `runSublineOf`, `ticketMetaOf`,
  `runCounts`, `opsMetaOf`, `buildOperations` (runs grouped by active ticket key, facts per ticket from holds, waiting
  approvals matched by repository folder, workflow problem, tracker mismatch, plan, repository tests, review, pull
  request or merged change, last recorded checks and scenarios; unlinked runs in one group at the end; one group with no
  ticket facts when ticket state is unavailable; unmatched approval count), `filterOperations` (by attention, run state
  and search over ticket facts, agents, run ids and checkouts) and `EMPTY_OPERATIONS_FILTERS`. A continuation is only a
  fact; no manager or worker relationship is inferred, and missing values are not filled in.
- **`src/connection-edit.ts`** (pure; `connection-edit.test.ts`): the form's model. `FormState` (`kind`, `action`, the typed
  `text` by field key, `kept` credentials, `environment`, `created`, `rows` for a log store's environments), `startState` (from the
  server's form), `fieldsOf` (what each connector's form shows, with its label, hint and whether a credential),
  `problemsOf(form, state, strict)` (a pasted secret, an address with a user or password, a name spelled wrongly, what a new
  connection must have; while typing only what is already wrong), `draftOf` and `removalOf` (what is sent: a credential not
  replaced is `{ keep: true }`), `keyOf` (the signature that drops a review when the form changes), `isEditable`, `isLocked`,
  `wasKept`, `keptFromCompany` and `defaultText`. A form opens on what is in effect (`effectiveValues`: the person's own
  value, else the company's, laid as the sections are: a sign-in stands alone, a log store's sign-in and transport
  exclude each other; `cli/test/settings-layer.test.ts` holds it to the runtime), and `draftOf` writes only what changed
  from `startState`: a key the person's file does not set and that still says what the form opened with is left out. What
  your company gives and a field empties, a "not set here" sign-in and a company secret that would have to be copied
  into a sign-in of yours are said at review (`problemsOf`, strict).
- **`src/connection-edit-flow.ts`** (`connection-edit-flow.test.ts`): `runReview`, `runSave` and `runDraftTest` over an injectable
  `EditApi` (`serverApi` is the real one), each turning a server answer, a refusal or no server into plain words and never
  rejecting; `wordsFor` says what a save did.
- **`src/connection-git.ts`** (pure; `connection-git.test.ts`): the git form's model, the git section being rules, lists and a
  table rather than fields. `GitState` (`startState` from the server's form: what is in effect; each rule is `none`, a `template`
  of formats, a ticket toggle and forbidden lines, or a `custom` pattern), `ruleValue`/`valueOf` (the section as written),
  `draftOf` (only what changed: a rule laid over a company's writes only the keys that changed; a null takes out what is
  yours; nothing a company locks), `removalOf`, `problemsOf(form, state, strict)` (what needs no policy: a branch name, a ticket
  key, a remote, a regular expression, a duplicate; the server says the rest at review), `explainRequestFor` (what to ask the
  server to explain) and the setters. `connection-git-flow.ts` is `useExplanation`: one debounced request for a rule, the last
  answer kept while the next is on its way. The page holds no policy code: what a rule means (sentence, examples, what is
  wrong with it) comes from `POST /api/connections/explain-git`; `GitRules.tsx` (the Git page: sentences, ✓/✗ examples,
  chips, the protected list, the accounts table, "Custom pattern" with the expression folded away, "Try a name") and
  `GitEditor.tsx` (the form) render it, and `ConnectionReview.tsx` holds the review, the saved note and `EditorHost` that the
  two forms share.
- **`src/runs.ts`** (pure; `runs.test.ts`): the runs words and commands. `STATE_WORD`, `stateTone` (failed denies; a stop
  not made by a person asks; the rest stay quiet), `endingOf` (a sentence and the daemon's code), `runsOfTicket` (case folded),
  `goingCount`, `runsMeta`, `agentName`, `shellQuote`, `daemonCommand`, `workCommand`, `stopCommand`, `replyCommand`,
  `coldHours` (the cache threshold), `startProblems`, `startRequestOf`, `startedWords` and `costOf`. `src/runs-flow.ts`
  (`runs-flow.test.ts`): `runReview`, `runStart`, `runStop`, `runReply` and `wordsFor` over an injectable `RunsServer`
  (`runsServer` is the real one); a 404 `Not found` is a workbench with no runs routes, a missing run is "no such run any
  more", and nothing rejects.
- **`src/setup.ts`** and **`src/setup-flow.ts`**: the Plugins page's agent setup model (`shownDir`, `profileInfoOf`,
  `initialSetupState` defaulting to the separate profile, `profileSentence`, `setupRequestOf`, `agentDisplayName`) and the
  non-rejecting review/apply flow over an injectable `SetupServer` (`setupServer` is the real one). `src/api.ts` adds
  `previewAgentSetup` (`POST /api/agents/preview`) and `applyAgentSetup` (`POST /api/agents/apply`), and `/api/meta`'s
  `agentSetup` tells the page whether setup is offered.
- **`src/connection-tests.ts`**: `useConnectionTests()` (kept in `App`, so the last answer of each connection is still
  there when its page is opened again; one test at a time) and `runConnectionTest` (running, then the answer; a refusal,
  an unreadable answer or no server each become a failure with a plain line, and nothing rejects). `isTestable(id)` in
  `connection-model.ts` says which cards get the button (`jira`, `logs`, `mongo:<environment>`); `ConnectionCard.testable`
  carries it.
- **`src/passkey.ts`**: the WebAuthn ceremony. `base64UrlToBytes`, `bytesToBase64Url`, `requestOptions` (the question's
  `rpId`, its credential ids, `userVerification: "required"`, the challenge for the choice), `signWithPasskey`,
  `assertionOf`, `isCancelled`, `describePasskeyError`, `supportsPasskeys`. It only gets an assertion; the gateway checks it.
- **`src/approvals.ts`**: `useApprovals(revision)` (fetches `/api/approvals` when the stream names "approvals"),
  `useAnswers` (one prompt at a time, the state of each row) and `answerQuestion` (sign, then send; a 409 counts as
  sent, an aborted prompt as cancelled).
- **`src/markdown.tsx`**: `Markdown`, `PlainText`, `renderMarkdown`, `safeHref`.
- **`src/model.ts`**: pure functions over the server's answers: `orderFiles`, `stagesOf`, `pastEvents`,
  `upcomingStages`, `checksOf`, `repoStateOf`, `statusBoxOf` (the card's box with the tracker's status name, its age in the title),
  `mismatchOf` (the card's "!": a merged pull request or the last stage while the ticket is not closed, or a closed ticket
  before the last stage; the words it gives are the tooltip), `boardOf` (the board's rows and columns, from each workflow's stages),
  `scenarioCells`, `fingerprint`, `changedKeys`, `activityPresetOf`, `inboxOf`, and for approvals `waitingQuestions`,
  `questionsInside` (a plain path-prefix match of a question's folder against a ticket's repositories), `closesIn`,
  `questionLine`, `rowStatus`, `questionCount`, `approvalsPlace`, `pageTitle` ("(n) Jig workbench"), `newQuestions`, `announcementOf`
  (tested in `model.test.ts` and `components/ApprovalRow.test.tsx`).
- **`src/connections.ts`**: the words for a secret's state (`SECRET_WORD`, `SECRET_TONE`, `secretSentence`), `secretNeed` (the
  one chip a connection gets, ask for a secret that is not there, deny for a backend that is off), `isHidden` and
  `connectionsMeta` (tested in `connections.test.ts`).
- **`src/connection-cards.ts`** (with `connection-model.ts`, `connection-builders.ts` and `connection-labels.ts`; pure,
  tested in `connection-cards.test.ts`): `cardsOf` turns the server's sections of rows of values into one `ConnectionCard`
  for each connection: the Jira site, each entry of `mongo.connections`, the log store, git, the workflow, each relay
  and, for a section no builder knows, one generic card. A card has a stable id (`jira`, `mongo:staging`,
  `transports:<relay>`), a title, a mark, one address line, at most three facts, its environment with what its kind lets a
  call do (a name that is not in `UiConnections.environments` is production), its origin said once, its worst problem,
  and what its page shows: how it connects, a log store's environments, a Mongo connection's read limits and services,
  and every setting under a human label (`labelOf`: a small dictionary, else the path in words). A builder that finds
  nothing it knows gives no card, and the section becomes a generic card, so a set section is never missing.
- **`src/seen.ts`**: `useChanged`, the tickets that changed since they were last open, kept in
  `sessionStorage["jig-ui-seen"]`. **`src/view.ts`**: the open view, kept in `sessionStorage["jig-ui-view"]`; a
  `connection` view holds the id of the card it opened (a short string; one that is not valid goes back to Connections), a
  `runs` view may hold `starting: true` and a ticket to begin the Start form with, a `run` view holds a run id (a short
  string; one that is not valid goes back to Runs) and optionally `from: "operations"`, an `operations` view is the
  read-only Agent operations view, and a `ticket` view may hold a document and `from: "operations"`.
- **`src/components/`**: `Sidebar` (Inbox, Board, Activity, Usage, Runs when the host has runs with a count of those going,
  Operations when the host has runs, Connections, Plugins, the ticket tree with the open ticket's documents),
  `OperationsView` (read-only Agent operations alongside Runs: the daemon runs grouped by ticket with the ticket's facts,
  recorded evidence and document links that open the existing ticket reader, run rows that open the existing run detail,
  unlinked runs in their own group, last refresh, stale marks on preserved data, unavailable, empty, error and unmatched
  approval states, scope note, search and filter; it reads the workbench's existing loaded answers and adds no polling or
  controls), `TicketView` (folder tab, stage stepper, repository facts, scenarios, the timeline with holds as gates, "Waiting for
  you" for the questions in its repositories, the reading pane, and a quiet back to Operations only when opened from there), `TicketRuns` (the newest active run or the latest
  ended run, the next action, the other runs and "Start a run" when none is active). It shares `StopRun` and
  `ReplyRun` with the run page. Resume opens the reply form only when the server sends `canReply`. A successful
  stop stays disabled while the list catches up. A change of run clears the draft. See `TicketRuns.test.tsx`.
  `RunsView` (the list newest first with ticket, state, checkout, times and cost; the Start form in place of the list;
  `RunStart`/`PlanReview`/`StartFormView` and `NoDaemon` for the form, the review and the commands to copy with no daemon;
  `RunState`, `RunList` in `RunParts`; `RunDetail`/`Facts`/`Said`/`StartedNote`/`StopRun`/`ReplyRun` for one run's facts,
  last words, errors, Stop, Reply with the cache warning and the commands to copy), `InboxView` ("Approvals and reviews" first when a
  question waits, otherwise last with its dashed empty place; problems, holds, blocked calls), `ApprovalRow` (a row per
  question: the details toggle with the preview, "Go ahead", "Allow for this session" when offered, "Don't", and a status
  line), `BoardView` (a column per
  stage of each workflow, a card per ticket with the tracker's status beside its key and a warning "!" where the ticket and
  the work disagree, empty stages narrow and dashed), `ActivityView` (one-line
  filters, counts, the records table with keyboard-openable rows, record detail), `UsageView` (a month picker of UTC months, the
  month's cost, turns, sessions and cache hit, and tables by model, agent, ticket and session with input, cache write, cache read,
  output, total, cache hit and cost side by side; a `*` on a cost that leaves unpriced turns out; the sessions cut at 25 until asked;
  `src/usage.ts` holds the month choices and the notes), `PluginsView` (one row per plugin with
  a right-hand slot for state and command; the row itself is `PluginRow`), `ConnectionsView` (a grid of
  `ConnectionCardView` buttons, one per connection; an older CLI gets a note to update, and no connection a dashed note
  with `jig doctor` to copy), `ConnectionPage` (one connection: how it connects, a log store's environments, a Mongo
  connection's read limits and services, all settings with a "yours" tag, the way back, `jig doctor` to copy and, for a
  testable connection, `TestConnection` in `ConnectionTest.tsx`: the "Test connection" button and what the last test
  found; `ConnectionEditor.tsx`: the form in place of the lists for an Edit or an Add (the git section's is `GitEditor.tsx`), and
  `ConnectionReview.tsx`: the review (`Review`, `Diff`) and the note after a save (`SavedNote`); `ConnectionParts` are the tile, line, lock mark and chips the two share), `AgentSetupPanel` (a row's Set up, Update setup or Remove setup control opens the in-place panel: two profile radios each with one plain sentence, an editable folder for the separate profile, Review, then the exact change list, jig.json diff, problems and Set up or Remove; `SetupParts.tsx` renders the adapter install commands as a numbered list before the copyable sign-in and hand-launch
commands after a separate setup, and the done banner), `StatusBar` (live state, today's counts, theme), `Icon` (Lucide outlines, and `MarkIcon` with company logos from Simple Icons),
  `ui.tsx` (`Chip`, `CopyButton`, `CopyCommand`, `Empty`, `ErrorNote` with an optional second line, `Loading`).
- **`src/styles.css`**: the design language (see `../DESIGN.md`): dark and light tokens, Bricolage Grotesque and
  JetBrains Mono (self-hosted from `@fontsource-variable`, imported in `main.tsx`), square corners, 1 px rules.
- **`theme/`**: `theme-client.ts` (`themeBootScript` and the choice helpers); `scripts/theme-boot.ts` writes
  `public/theme-boot.js` from it, dark by default.
- **`scripts/manifest.ts`**: writes `build.json` (hashes of the sources and of `dist/`).
- Types come from `../src/types.ts` and `@clawdbuilder/jig-protocol`, as `import type` only.

## Invariants

- **No HTML from data.** Nothing in `src/` or `theme/` uses `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `document.write`, `eval` or `new Function` (`../test/web.test.ts`). Markdown is
  `marked.lexer` tokens turned into React elements: an `html` token is literal text, a link works only for `http:`,
  `https:` and `mailto:` (opened with `noopener noreferrer`), an image is its alt text and is never loaded.
- **No cookie, no `EventSource`, no `localStorage` token.** The session is in `sessionStorage` and goes out only as the
  `Authorization` header of same-origin, relative requests (`credentials: "omit"`). The theme choice alone is in
  `localStorage["jig-theme"]`, shared with the review page. The open view and what was seen are in `sessionStorage`.
- **CSP-compatible**: no inline script (the theme boot is a file), no external host, no image but `data:`.
- **Changes are commands, apart from four.** The page GETs, and a change is a command shown with a Copy button. The
  exceptions are changing a connection of the person's own `jig.json` (a form, `Review changes` that shows the diff, and `Save`,
  which sends only the token of that review; the words say what was written and where the old file went, and nothing on the
  page says "saved" before the server said so), setting up or removing an agent (`POST /api/agents/preview` then the
  review's single-use token to `POST /api/agents/apply`, with the sign-in and hand-launch commands only shown to copy),
  answering a waiting approval (and "Test connection" and "Test this draft",
  which ask one read and change nothing, so their words never speak of saving or changing): `POST /api/approvals/answer` with the choice and, for any choice but
  Don't, a passkey assertion from `navigator.credentials.get`, and the runs controls through the server's source
  (`POST /api/runs/{preview,start,stop,reply}`): starting takes a review that says agent, ticket, real checkout, profile
  and what will happen, and only its single-use token starts; the page never says a start, stop or reply worked until the
  server answered, and with no daemon reachable it shows the commands to copy and starts nothing. The page never decides:
  it sends what the authenticator signed and shows what the gateway did, and passes only the token, run id or message the
  person gave. A click prompts one passkey at a time; a question is "sent" until it leaves the folder.
- **Everything works by keyboard**: real buttons with names that include the question (for example "Go ahead: <header>"),
  `aria-expanded` on the toggle, a live region (`sr-only`) that announces a new waiting question, and
  `document.title` is "(n) Jig workbench" while n questions need an answer. The Inbox badge uses the same count.
  Expiry removes a question even on a quiet stream. A row awaiting a passkey, delivery or gateway response stays
  visible without adding to the count. A refusal that lets the person retry adds it back.
- **Operations is read-only.** The Operations view uses only the runs, tickets, pending approvals and refresh cycle the
  workbench already has: no new request, poll, route, control action, terminal read, external service or dependency. It
  keeps preserved data on a failed refresh only under a stale mark, shows each source's scope, and never infers a
  manager or worker relationship from a continuation or treats recorded checks as live.
- **`dist/` and `build.json` are committed and match the sources** (`index.html`, `vite.config.ts`,
  `package-lock.json`, `public/theme-boot.js`, `theme/`, `src/`). Rebuild after any change; never hand-edit `dist/`.
  Nothing but source goes in `src/` or `public/`.
- **Exact pins**, the same versions as the review page where they overlap.

## Side effects

- Build only: `npm run build` writes `public/theme-boot.js`, `dist/` and `build.json`.
- In the browser: same-origin `fetch` to `/api/*` (including the runs GETs and the preview/start/stop/reply POSTs and the
  `/api/agents/{preview,apply}` POSTs);
  `navigator.credentials.get` when an answer needs a passkey; `sessionStorage` (session, open view, what was seen);
  `localStorage` (theme); `navigator.clipboard.writeText` when a Copy button is pressed.

## Verification

- `npm --prefix packages/ui/web ci`, then `run check`, `test` and `run build`.