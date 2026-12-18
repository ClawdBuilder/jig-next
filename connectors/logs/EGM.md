# connectors/logs

## Overview

`@clawdbuilder/jig-logs`: the read-only `logs` tool over Elasticsearch, OpenSearch, an OpenSearch Dashboards or Kibana
console proxy, and Loki, as a `ConnectorModule` that any host of [`packages/runtime`](../../packages/runtime/EGM.md) can
register. It knows no agent. See [README](README.md) for usage and configuration. Parent: [root](../../EGM.md).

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
- **`probe`** (`probe.ts`, `createLogsProbe()`): the workbench's "Test connection". One count search over the last minute in the
  chosen environment (the first configured when none is named), through the backend's own request path and sign-in:
  "Reached the log store. <n> lines in the last minute in <env>." It reads no lines, and is judged as a read in that
  source's `jigEnvironment`.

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
  MCP, no plugin, no other connector (checked by `npm run check`).
- **Read-only.** Every call is classified `effect: "read"`. The only requests are a search (or Loki's `query_range`) and
  the same without the query, to see whether a window holds data, or to count the last minute of the window (see
  below). A console proxy request is a `POST` that names the inner method.
- **The model's text is one value.** It never becomes a key, an index, a path or a clause. A Loki `query` must be a
  pipeline with no `{` outside quotes; `classify` and the request builder both check it. The index, the selector and the
  filters come from the settings only.
- **The environment decides masking.** The runtime masks the whole result for a production or unknown Jig environment, so
  the tool does not set `masksOwnResults`. `local` is refused as a `jigEnvironment`. `sources` is not masked, so it
  shows no address, sign-in or filter value.
- **No credential here.** Settings hold references; `jig.http.request` reads and attaches them, through a transport or a
  relay when one is named. A redirect is an error. No error repeats a reply's body, which may repeat the query.
- **Cuts stay readable to the masker** (`clip.ts`): a cut never leaves half a JSON body or quoted value, because a masked
  line that cannot be read is withheld. JSON counts as readable the way the runtime's `readsAsJson` says. The header
  and filter lines never repeat the model's `match` or `exclude` terms.
- **No state between calls**: no module-level mutable value and no global `jig()`. `execute` uses `call.jig`; only the
  connector instance keeps the registered API. Settings are read on every call.
- Bounded: 200 hits, 20 lines a page, 16 MiB a reply, 64 requests (more for a window of many buckets), no new request
  after 80 seconds. What was not searched is named as a gap.
- **A silent backend stops the search.** A request that gets no reply (a timeout, a lost connection, a relay's lost
  read) is halved and tried again only when the backend is shown to be alive. When no request of a call has answered
  yet, the first such failure is followed by one count of the last minute of the window (one request, once a call, and
  not after the 80 seconds). If that gets no reply either, every window is a gap with the reason `not_answering`, the
  status is `failed`, the tool result is an error, and no check for data follows. A reply of any kind, an error status
  or a backend's own `timed_out` included, counts as an answer and keeps the halving.
- A search with status `failed` is an error result (`isError`); its text still names the gaps and the next step, and
  its facts keep the status, the request count and, for a relay, the code and request id of the last request that got
  no reply.
- **A timed-out probe has its own next step.** It says to check that the store is reachable and signed in (and the
  relay running), then retry the connection test; it does not tell the person to narrow a search.

## Side effects

Sends read requests to the configured backend. A secret is read once for each call's requests. Nothing is written to disk
by this code, and nothing runs in the background.

## Optional standalone build

`node scripts/build-logs-connector.mjs <new-folder>` bundles the factory as `createConnector` for a minimal
gateway, copies the skill, README, license and notices, and writes a private package manifest. The native tool
keeps the same name, section, probe and classification. The host supplies the runtime API. The package is built
separately from each adapter. Only the supplied new directory is written.

## Verification

- `node --test scripts/test/logs-connector.test.ts` installs a local tarball offline, exercises removal and
  recovery in a minimal gateway and verifies a production read with simulated HTTP, the probe, masking and audit.

- Run: `npm test` (includes `connectors/logs/test/*.test.ts`, with a made-up network; `probe.test.ts` is the connection test)
- Run: `npm run check`
- Not run by any test of this folder: a real Elasticsearch, OpenSearch, Dashboards, Kibana or Loki.
