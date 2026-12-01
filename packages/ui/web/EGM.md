# jig-ui web

## Overview

The workbench page: React 19, Tailwind 4 and `marked`, built by Vite into `dist/`, which is committed so an install
needs no build. Not a workspace: its devDependencies stay here. Parent: [packages/ui](../EGM.md).

## Interface

- **`src/App.tsx`**: starts the session (`api.ts`), then the rail and one of three tabs. Each tab reloads its section
  when the stream names it (`update` with `{ sections }`), and every section reloads on (re)connect.
- **`src/api.ts`**: `startSession` (reads `#t=<token>`, wipes the fragment with `history.replaceState`, swaps the token
  with `POST /api/session`, keeps the session in `sessionStorage["jig-ui-session"]`), `getJson` (adds
  `Authorization: Bearer`; a 401 forgets the session), `listen` (reads `/api/events` with `fetch` and reconnects with
  backoff), `parseEvents`, `sectionsOf`, `bootTokenOf`.
- **`src/markdown.tsx`**: `Markdown`, `PlainText`, `renderMarkdown`, `safeHref`.
- **`src/components/`**: `Rail`, `TicketsView` (list, stage stepper, holds banner, repository badges, scenario pills,
  reading pane, document switcher), `TraceView` (filters, counters, table, record detail), `PluginsView` (agents,
  doctor, upstreams and pins, connectors, skills, configuration, commands), `ui.tsx` (badges, cards, `CopyCommand`).
- **`theme/`**: `theme.css` (the shared palette, copied from the review page) and a cut-down `theme-client.ts`
  (`themeBootScript` and the choice helpers). `scripts/theme-boot.ts` writes `public/theme-boot.js` from it.
- **`scripts/manifest.ts`**: writes `build.json` (hashes of the sources and of `dist/`).
- Types come from `../src/types.ts` and `@clawdbuilder/jig-protocol`, as `import type` only.

## Invariants

- **No HTML from data.** Nothing in `src/` or `theme/` uses `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `document.write`, `eval` or `new Function` (`../test/web.test.ts`). Markdown is
  `marked.lexer` tokens turned into React elements: an `html` token is literal text, a link works only for `http:`,
  `https:` and `mailto:` (opened with `noopener noreferrer`), an image is its alt text and is never loaded.
- **No cookie, no `EventSource`, no `localStorage` token.** The session is in `sessionStorage` and goes out only as the
  `Authorization` header of same-origin, relative requests (`credentials: "omit"`). The theme choice alone is in
  `localStorage["jig-theme"]`, shared with the review page.
- **CSP-compatible**: no inline script (the theme boot is a file), no external host, no image but `data:`.
- **Read-only**: the page only GETs. A change is a command shown with a Copy button.
- **`dist/` and `build.json` are committed and match the sources** (`index.html`, `vite.config.ts`,
  `package-lock.json`, `public/theme-boot.js`, `theme/`, `src/`). Rebuild after any change; never hand-edit `dist/`.
  Nothing but source goes in `src/` or `public/`.
- **Exact pins**, the same versions as the review page where they overlap.

## Side effects

- Build only: `npm run build` writes `public/theme-boot.js`, `dist/` and `build.json`.
- In the browser: same-origin `fetch` to `/api/*`; `sessionStorage` (session, tab); `localStorage` (theme);
  `navigator.clipboard.writeText` when a Copy button is pressed.

## Verification

- `npm --prefix packages/ui/web ci`, then `run check`, `test` and `run build`.
