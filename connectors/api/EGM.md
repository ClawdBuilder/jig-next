# connectors/api

## Overview

`@clawdbuilder/jig-api`: the `api` tool for saved HTTP requests, as a `ConnectorModule` that any host of
[`packages/runtime`](../../packages/runtime/EGM.md) can register. It reads Postman, Bruno, OpenAPI and `.http`
collections, plans each request, and sends it through Jig's `http.request`. Reads run, a write goes only to a test
environment after a preview, and the hosts a request may reach are pinned in `jig.json`, never in a collection's files.
It knows no agent. See [README](README.md) for usage and configuration. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- `createApiConnector(options?)`: the connector (`name` `api`, tool `api`, section `api`, `skillsDir` `skills/`). Make
  one for each runtime: `register(api)` keeps that runtime's API for `classify` and `preview`, which get none of their
  own, and a second runtime is refused. It holds nothing open, so it has no `close`. `options` are for tests (`timeoutScale`,
  `now`, `lookup` for DNS, `postmanApi` for the Postman API's address, `tag` for the markers' tag).
- `API_VERSION`, `API_ACTIONS`, `validateApi(raw)`, `readApi(raw, places?)`, `settingsOf(raw, places)`, `readKey`, and the
  types `ApiSettings`, `EnvironmentMapping`, `ApiOptions`, `ApiAction`, `Places`, `Lookup` and `LookedUp`.
- **`api` actions** (fixed verbs; a saved request's name is never an action): `list` and `show` (local reads),
  `run`, `run_folder` and `call` (read or write, by the plan), `postman_environments` (an external read) and `refresh`
  (an external write that always asks). The input is plain JSON Schema (`schema.ts`): one flat object, with `params.ts`
  saying which parameters each action takes.
- **Classification**: `classify` plans a `run`, `run_folder` or `call` in full (`prepare.ts`), so it reads the section
  and the collections. The request identity goes in the call's facts, cut to 64 characters: `request` is
  `<collection>:<path>` for `run` and `<METHOD> <host>` for `call`; `run_folder` gives `folder`, `requests`, `ran` and
  `failed`.

## Settings (`jig.json`)

The `api` section: `collections`, `environments` (each with `environment`, `hosts`, and `signIn` or `transport`),
`secrets`, `reads`, `adHoc`, `allowPlainLocal` (a list of ports) and `timeoutSec`. A person's `environments.*` and
`collections.*` replace a company's whole (`replace`), because merging two sources or a sign-in and a transport would name
both. The section's check is of its shape only and touches no disk. An invalid section is not used at all; the tool
quotes its first problem. Paths are read against `jig.home` and the state folder is `jig.stateDir`, both given by the
runtime; the connector reads neither the environment nor the home folder.

## Layout

- `connector.ts`, `onboarding.ts` (the section's setup questions and sign-in methods), `tool.ts` (`classify`, `preview`,
  `execute`), `schema.ts`, `params.ts`, `messages.ts`.
- Settings: `config.ts` (the section), `reference.ts` (a secret reference's shape), `state.ts` (the connector's folder
  below the state folder).
- Finding and planning: `catalog.ts` (collections, read again when their files change), `model.ts`, `template.ts`,
  `resolve.ts` (variables and secrets), `optional.ts`, `ad-hoc.ts` (the checks on a `call`), `planning.ts` (hosts, headers,
  bodies, sign-in), `prepare.ts` (the plans of a call, shared by `classify`, `preview` and `execute`), `pins.ts` (what
  `classify` saw), `show.ts` (`list` and `show` text).
- Running: `folder.ts` (`run_folder`), `errors.ts` (what a lost reply or a blocked send says), `refresh.ts` and
  `postman-list.ts` (the Postman cloud actions).
- `engine/`: `plan.ts` (the plan and its fingerprint), `text.ts` (text with secrets and generated values in it), `preview.ts`,
  `address.ts` and `dns.ts` (where a request may not go), `http.ts` (filling a plan in and sending it), `wire.ts` (one
  exchange through Jig), `scrub.ts` (credentials out of an answer), `render.ts` (the framing of untrusted text), `json.ts`,
  `values.ts`.
- `sources/`: `source.ts` (the interface) and `index.ts` (the list); `files.ts`, `yaml.ts`, `texts.ts`; Postman:
  `postman.ts`, `postman-request.ts`, `postman-body.ts`, `postman-auth.ts`, `postman-values.ts`, `postman-api.ts`,
  `postman-cloud.ts`; Bruno: `bruno.ts`, `bruno-tree.ts`, `bruno-reading.ts`, `bruno-request.ts`, `bruno-environments.ts`,
  `bruno-types.ts`, `bruno-bru.ts`, `bruno-yaml.ts`; OpenAPI: `openapi.ts`, `openapi-spec.ts`, `openapi-operation.ts`,
  `openapi-body.ts`, `openapi-security.ts`; `.http`: `http-file.ts`, `http-file-env.ts`, `http-file-parse.ts`.
- Outside `src/`: `skills/api/` (the skill and its references), `test/` (with `fixtures/` of an example orders API in
  every format, and `support/`, a harness over a real runtime and fake servers).

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,runtime,policy}`, `node:` modules and `yaml`. Only
  `sources/yaml.ts` imports `yaml`, statically, because `classify` is synchronous and parses YAML. No Pi, no `typebox`, no
  MCP, no global `jig()` (checked by `test/boundaries.test.ts` and `npm run check`).
- **Hosts pinned in `jig.json` are the only destinations.** `planning.ts` checks every address of a plan, and every token
  address of an OAuth sign-in, against `api.environments.<label>.hosts`. A label nobody mapped has none. Collection
  files supply methods, paths, bodies and variable names, never reach. `engine/address.ts` refuses link-local and
  metadata addresses, other forms of this machine and credentials in an address, and allows plain `http` only on
  `127.0.0.1` and `localhost` ports that `allowPlainLocal` lists.
- **DNS is checked before anything is sent.** A request leaves from one place, `engine/wire.ts`, which checks its address and
  asks `engine/dns.ts` about every request that no transport carries, and `engine/http.ts` about an OAuth token address. Only `dns.ts` looks a name up. The window
  between the lookup and the connection (DNS rebinding) is not closed; the pins keep it to names the person chose.
- **Secrets are resolved only in `engine/http.ts` and never leave an answer.** A plan holds references, never values. A
  credential that is exactly one reference goes to Jig's `http.request` as a reference. Anything the connector fills in is
  removed from the answer in its raw, JSON-escaped and URL-encoded forms (`engine/scrub.ts`), and is in no preview, fact
  or message.
- **Verbs, not names, are classified.** The action is `run`, `run_folder` or `call`, so a rule cannot be written about, or
  evaded with, a name from a file. `reads` entries are qualified (method, collection, path) and make a write method a
  read outside production only. A `call` is a read only by its method.
- **What the person approved is what runs.** `preview` and `execute` plan the same way (`prepare.ts`). `execute` compares
  the plan's fingerprint with `call.seen` and sends nothing when they differ. `classify` pins the effect and fingerprint
  (`pins.ts`), and `execute` refuses when the pin is missing or moved, so a file changed between the two cannot send
  what nobody decided about. A `refresh` runs only with an approved preview that still matches. A request is sent once
  and never again; a lost reply is described, not retried.
- **Production writes never run.** The floor denies them, `call` is refused in production, and an OpenAPI collection runs in
  production only with `allowProductionReads`.
- **Untrusted text is framed** (`engine/render.ts`). An answer, a `list` or `show` text, a Postman list and a refresh report
  sit between markers with a random tag made for each call, after the answer came. Line breaks are made plain, control
  characters replaced and marker-like lines removed. The whole text is at most `MAX_TEXT` (40,000 characters), under the
  size at which the runtime cuts a result, so the end marker always shows; the whole body goes in `data.body`. The marker
  lines and the warning line hold no brace, bracket, double quote or equals sign, so the masker leaves them alone.
- **Files are written only under the runtime's state folder**: `<stateDir>/api/postman-cloud/<id>.json`, with
  `replacePrivateFile`, in folders made with mode 0700. Nothing is written beside a collection.
- **Collections are read, never run.** A source reads local files, synchronously, runs nothing in them and does not throw
  for what they hold: a problem is listed, and a request it cannot send is refused when it is run. A file a request
  uploads must lie inside the collection's folder after links are followed.
- **The environment decides masking**: the runtime masks production results, so the tool does not set `masksOwnResults`.

## Side effects

Sends HTTP requests through Jig's `http.request` to the pinned hosts, and for `refresh` and `postman_environments` to
the Postman API (`api.postman.com` or `api.eu.postman.com`). Looks host names up through the system's resolver. Reads
collection files and the files a request uploads. Writes one file, the Postman cloud copy, only when the person
approved a `refresh`. Starts no process. Registering reads and sends nothing; files are read when a call needs them.

## Verification

- Run: `npm test` (includes `connectors/api/test/*.test.ts`, which drive a real runtime against fake servers on
  `127.0.0.1`)
- Run: `npm run check`
- Not run by any test of this folder: a live HTTP service or OAuth server, the live Postman API, and real exports from
  Postman, Bruno and the `.http` editors.
