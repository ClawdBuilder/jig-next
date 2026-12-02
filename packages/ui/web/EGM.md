# jig-ui web

## Overview

The workbench page: React 19, Tailwind 4 and `marked`, built by Vite into `dist/`, which is committed so an install
needs no build. Not a workspace: its devDependencies stay here. Parent: [packages/ui](../EGM.md).

## Interface

- **`src/App.tsx`**: starts the session (`api.ts`), then the sidebar, one view and the status bar. It loads the overview,
  the tickets and the status, and reloads each when the stream names its section (`update` with `{ sections }`); every
  section reloads on (re)connect.
- **`src/api.ts`**: `startSession` (reads `#t=<token>`, wipes the fragment with `history.replaceState`, swaps the token
  with `POST /api/session`, keeps the session in `sessionStorage["jig-ui-session"]`), `getJson` (adds
  `Authorization: Bearer`; a 401 forgets the session), `listen` (reads `/api/events` with `fetch` and reconnects with
  backoff), `parseEvents`, `sectionsOf`, `bootTokenOf`.
- **`src/markdown.tsx`**: `Markdown`, `PlainText`, `renderMarkdown`, `safeHref`.
- **`src/model.ts`**: pure functions over the server's answers: `orderFiles`, `stagesOf`, `pastEvents`,
  `upcomingStages`, `checksOf`, `repoStateOf`, `boardOf` (the board's rows and columns, from each workflow's stages),
  `scenarioCells`, `fingerprint`, `changedKeys`, `activityPresetOf`, `inboxOf` (tested in `model.test.ts`).
- **`src/seen.ts`**: `useChanged`, the tickets that changed since they were last open, kept in
  `sessionStorage["jig-ui-seen"]`. **`src/view.ts`**: the open view, kept in `sessionStorage["jig-ui-view"]`.
- **`src/components/`**: `Sidebar` (Inbox, Board, Activity, Plugins, the ticket tree with the open ticket's documents),
  `TicketView` (folder tab, stage stepper, repository facts, scenarios, the timeline with holds as gates, the reading
  pane), `InboxView` (problems, holds, blocked calls, and the place approvals take later), `BoardView` (a column per
  stage of each workflow, a card per ticket, empty stages narrow and dashed), `ActivityView` (one-line
  filters, counts, the records table with keyboard-openable rows, record detail), `PluginsView` (one row per plugin with
  a right-hand slot for state and command), `StatusBar` (live state, today's counts, theme), `Icon` (Lucide outlines, and `MarkIcon` with company logos from Simple Icons),
  `ui.tsx` (`Chip`, `CopyButton`, `CopyCommand`, `Empty`, `ErrorNote`, `Loading`).
- **`src/styles.css`**: the design language (see `../DESIGN.md`): dark and light tokens, Bricolage Grotesque and
  JetBrains Mono (self-hosted from `@fontsource-variable`, imported in `main.tsx`), square corners, 1 px rules.
- **`theme/`**: `theme-client.ts` (`themeBootScript` and the choice helpers); `scripts/theme-boot.ts` writes
  `public/theme-boot.js` from it, dark by default. `theme.css` is the review page's palette, kept for that page; the
  workbench no longer imports it.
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
- **Read-only**: the page only GETs. A change is a command shown with a Copy button.
- **`dist/` and `build.json` are committed and match the sources** (`index.html`, `vite.config.ts`,
  `package-lock.json`, `public/theme-boot.js`, `theme/`, `src/`). Rebuild after any change; never hand-edit `dist/`.
  Nothing but source goes in `src/` or `public/`.
- **Exact pins**, the same versions as the review page where they overlap.

## Side effects

- Build only: `npm run build` writes `public/theme-boot.js`, `dist/` and `build.json`.
- In the browser: same-origin `fetch` to `/api/*`; `sessionStorage` (session, open view, what was seen); `localStorage`
  (theme);
  `navigator.clipboard.writeText` when a Copy button is pressed.

## Verification

- `npm --prefix packages/ui/web ci`, then `run check`, `test` and `run build`.