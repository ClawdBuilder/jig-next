# connectors/mongo

## Overview

`@clawdbuilder/jig-mongo`: the `mongo` tool for MongoDB, as a `ConnectorModule` that any host of
[`packages/runtime`](../../packages/runtime/EGM.md) can register. Reads go through access lists and, in production, an
index check; writes go only to test environments, after a preview. It knows no agent. See [README](README.md) for usage
and configuration. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- `createMongoConnector(options?)`: the connector (`name` `mongo`, tool `mongo`, section `mongo`, `skillsDir`
  `skills/`, `close`). Make one for each runtime: `register(api)` keeps that runtime's API for `preview` and the routes,
  and a second runtime is refused. `options` are for tests (the driver seam, the session's timers, the deadline).
- **`probe`** (`probe.ts`, `createMongoProbe(options)`): the workbench's "Test connection" for one `mongo.connections` entry. It needs the
  environment (`mongo:staging` is `staging`); `cluster` is optional. It opens the connection as a call does (the same secrets,
  SSH forward or tunnel) in a session of its own, sends `{ ping: 1 }` (`Backend.ping`), lists the collections of the first
  database the connection names (`services`, else the allow list), and closes in `finally`: "Connected in <ms> ms. <n>
  collections in <db>." It never calls `listDatabases`, which fails for a user of one database, and judges as a read in the
  connection's environment.
- `close()` ends the connections and the SSH forwards; after it no connection is opened again. The runtime calls it from
  `stop()`.
- `MONGO_VERSION`, `MONGO_ACTIONS`, `validateMongoSection(raw)`, `readMongo(raw)`, `settingsOf(raw)`, and the types of
  the settings.
- **`mongo` actions**: `access` (a local read: the rules from `jig.json`), the reads `databases`, `collections`,
  `schema`, `stats`, `indexes`, `index_stats`, `explain`, `count`, `find`, `distinct`, `sample`, `aggregate`, and the
  writes `insert`, `update`, `replace`, `delete`, `bulk`, `create_index`, `drop_index` (and an `aggregate` that ends in
  `$out` or `$merge`). The input is plain JSON Schema (`schema.ts`).

## Settings (`jig.json`)

The `mongo` section: `connections` (by environment, one connection or several by name) and `access`. A person's `via`
replaces a company's whole (`replace`). The section's check is of its shape only, because a section's check is not told
the kinds of the environments: a deny list in production, server-side JavaScript in production and an unencrypted direct
production connection are refused when a call is made. An invalid section is not used at all; the tool quotes its first
problem.

## Layout

- `connector.ts`, `onboarding.ts` (the section's setup questions), `tool.ts` (`classify`, `preview`, `execute`),
  `schema.ts`, `params.ts`, `messages.ts`.
- Settings: `config.ts` (the section), `connection.ts` (one connection, TLS and the driver's limits), `settings-types.ts`,
  `access.ts` (the lists and the names that are always denied), `services.ts`.
- Planning a call: `plan.ts`, `filter.ts`, `expr.ts`, `pipeline.ts`, `ejson.ts`, `write-check.ts`.
- Reads: `reads.ts` (dispatch and `access`), `reads-common.ts`, `reads-meta.ts`, `reads-docs.ts`, `reads-shape.ts`;
  `require-index.ts` (the index check), `explain.ts` and `esr.ts` (the diagnosis and the index hint), `render.ts` (the
  framing of untrusted lines).
- Writes: `writes.ts`.
- Reaching a database: `session.ts` (one connection per environment, reused), `route.ts` and `ports.ts` (SSH forwards
  and company tunnels), `backend.ts` (the seam), `driver.ts` (the MongoDB driver), `bson.ts`, `errors.ts`.

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,runtime}`, `node:` modules and `mongodb`. Only `driver.ts`
  loads `mongodb`, with `await import()` when a connection is opened, so loading the connector loads no driver. No Pi, no
  `typebox`, no MCP, no global `jig()` (checked by `test/boundaries.test.ts` and `npm run check`).
- **Classified from the input alone**: `classify` reads no section. `access` is a `local` read.
- **Production writes never run**: the floor denies them, and the tool refuses them again when it plans a call.
- **What the person approved is what runs**: `preview` and `execute` plan the call the same way; a write compares its
  fingerprint with `call.seen` and sends nothing when they differ. A write is sent once and never again.
- **Database content is framed** (`render.ts`): documents, values and field paths sit between constant marker lines,
  with one line of JSON per document, so the masker reads each line and a document can never forge a marker.
- **No value in a diagnosis**: `explain`'s lines and the index hint name only fields the caller wrote and may see.
- **The environment decides masking**: the runtime masks production results, so the tool does not set
  `masksOwnResults`.
- **The password is resolved for the connection only** (`session.ts`), handed to the driver and nothing else.

## Side effects

Opens connections to the configured databases, and starts `ssh` for a forward, through Jig's `exec.run`. Both live until
`close()`. Writes go to test environments only, after the person approved the preview. Nothing is written to disk but a
private key for an SSH forward, in a private temporary folder, removed when the forward stops.

## Verification

- Run: `npm test` (includes `connectors/mongo/test/*.test.ts`, with a fake database and a fake `ssh`; `probe.test.ts` is the
  connection test)
- Run: `npm run check`
- `test/integration.test.ts` runs every action against a real MongoDB only when `JIG_TEST_MONGO_URI` is set, and is
  skipped otherwise.
- Not run by any test of this folder: a real SSH host or SOCKS tunnel.
