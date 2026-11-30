# connectors/logs

## Overview

`@clawdbuilder/jig-logs`: the read-only `logs` tool over Elasticsearch, OpenSearch, an OpenSearch Dashboards or Kibana
console proxy, and Loki, as a `ConnectorModule` that any host of [`packages/runtime`](../../packages/runtime/EGM.md) can
register. It knows no agent. [`plugins/jig-logs`](../../plugins/jig-logs/EGM.md) is Pi's own version and is separate: the
two share no code, so a fix to one may be needed in the other. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- `createLogsConnector()`: the connector (`name` `logs`, tool `logs`, section `logs`, `skillsDir` `skills/`). Make one
  for each runtime: `register(api)` keeps that runtime's API for `classify`, and a second runtime is refused.
- `LOGS_VERSION`, `LOGS_ACTIONS`, `validateLogsSection(raw)`, `parseLogsConfig(raw)` (the settings with defaults, or
  undefined), and the types of those settings.
- **`logs` actions** (`action` is optional; the default is `search`): `sources` (local read; the configured environments,
  from the settings alone) and `search` (a read in the source's `jigEnvironment`, which defaults to its own name). A
  search takes `environment`, one of `phrase` and `query`, and `window` or `from`/`to`, `size`, `order`, `match`,
  `exclude`, `around`, `chars`, `offset`. There is no separate summary action: a search's answer is the summary.
- The input is plain JSON Schema (`schema.ts`).

## Settings (`jig.json`)

The `logs` section, with the same keys as jig-logs reads: `backend` (`type` `elasticsearch`, the default, or `loki`;
`url`; `auth` or `transport`; `consoleProxy` for Elasticsearch; `tenant` for Loki), `environments`, `maxWindow` and
`timeoutSeconds`. A person's `backend.auth` replaces a company's whole (`replace`), and `backend.auth` and
`backend.transport` drop each other (`oneOf`). An invalid section is not used at all; the tool quotes its first problem.

## Layout

- `connector.ts`, `onboarding.ts` (the section's sign-in methods and setup questions), `tool.ts` (`classify`, `execute`),
  `schema.ts`, `params.ts`, `limits.ts`, `sources.ts`.
- Settings: `settings.ts` (types), `validate.ts`, `config.ts`, `filter.ts`, `messages.ts`, `values.ts`.
- A search: `query.ts`, `time.ts`, `search.ts` (buckets, halving, gaps), `request.ts` (the one send), `response.ts`,
  `failure.ts`.
- The answer: `summary.ts`, `line.ts`, `clip.ts`.
- One file per store in `backends/` (`elasticsearch.ts`, `loki.ts` with `logql.ts`), listed in `backends/index.ts`.

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,policy,runtime}` and `node:` modules. No Pi, no `typebox`, no
  MCP, no plugin, no other connector (`boundaries.test.ts`).
- **Read-only.** Every call is classified `effect: "read"`. The only requests are a search (or Loki's `query_range`) and
  the same without the query, to see whether a window holds data. A console proxy request is a `POST` that names the
  inner method.
- **The model's text is one value.** It never becomes a key, an index, a path or a clause. A Loki `query` must be a
  pipeline with no `{` outside quotes; `classify` and the request builder both check it. The index, the selector and the
  filters come from the settings only.
- **The environment decides masking.** The runtime masks the whole result for a production or unknown Jig environment, so
  the tool does not set `masksOwnResults`. `local` is refused as a `jigEnvironment`. `sources` is not masked, so it
  shows no address, sign-in or filter value.
- **No credential here.** Settings hold references; `jig.http.request` reads and attaches them, through a transport or a
  relay when one is named. A redirect is an error. No error repeats a reply's body, which may repeat the query.
- **Cuts stay readable to the masker** (`clip.ts`): a cut never leaves half a JSON body or quoted value, because a masked
  line that cannot be read is withheld. The header and filter lines never repeat the model's `match` or `exclude` terms.
- **No state between calls**: no module-level mutable value and no global `jig()`. `execute` uses `call.jig`; only the
  connector instance keeps the registered API. Settings are read on every call.
- Bounded: 200 hits, 20 lines a page, 16 MiB a reply, 64 requests (more for a window of many buckets), no new request
  after 80 seconds. What was not searched is named as a gap.

## Side effects

Sends read requests to the configured backend. A secret is read once for each call's requests. Nothing is written to disk
by this code, and nothing runs in the background.

## Verification

- Run: `npm run test:engine` (no Pi loaded; includes `connectors/*/test/*.test.ts`, with a made-up network)
- Run: `node --import ./test/support/host.mjs --test plugins/jig-core/test/boundaries.test.ts`
- Run: `npm run check`
- Not run by any test of this folder: a real Elasticsearch, OpenSearch, Dashboards, Kibana or Loki.
