# Connections in the workbench

* **Author:** Jig maintainers
* **Date:** 2026-12-11
* **Status:** proposal, revised after review; Phase A (the read-only view) and Phase B (test a saved connection) are built

## Overview

A developer sets up the systems their agents reach from Jig's workbench instead of by editing `jig.json` by hand:
a Mongo database per environment, a Jira site, a log store. They fill in a form, press **Test connection**, see it
work, and press **Save**. Every agent (Claude Code, OpenCode, Pi) uses the new connection, because all of them read the
same `jig.json` through the same gateway and hook.

This is item 23 of the [ticket-first workbench](ticket-first-workbench.md) ("Settings in the page, with employer
locks"), narrowed to connections. It is the first write the page makes beyond an answer to an approval question, so
most of this page is about what keeps that write, and the test before it, safe.

## What exists today

- **One settings file for every agent.** `jig.json` and the files it extends hold every connector's section. The
  agents' own files (`settings.json`, `opencode.json`, Pi's settings) hold only the lines `jig setup` writes to
  start Jig's gateway and hook. Nothing about a connection is kept per agent, and this design adds nothing there.
- **A connection is a section**, read at the top level or under `"sections": { … }`
  (`packages/policy/src/extends.ts`). The shapes the forms must cover:
  - **Mongo:** `mongo.connections.<env>` is one connection, or several by name
    (`mongo.connections.staging.{orders,billing}`, and a call then takes `cluster`). Each has `uri`, `user` (a
    plain name or a secret reference), `password` (a secret reference), `authSource`, `tls`, `via` (an SSH
    forward or a company tunnel), `requireIndex` and `services`. Read limits are in `mongo.access.<env>`.
  - **Jira:** `jira.site` (`https`, and it may have a path, as Data Center often does) and `jira.auth`: a Cloud
    token, a Data Center token, OAuth through a declared command, a `transport`, or a `signIn` service.
  - **Logs:** `logs.backend` (`type`, `url`, `auth` or `transport`, `consoleProxy`, `tenant`) and
    `logs.environments.<name>` (`index` or a Loki selector, `filter`, `jigEnvironment`).
  - **The other built-ins:** `git-forge`, `workflow`, `review`, `api` and `ops` also read sections.
- **Settings hold no secrets, only references** (`pass:`, `env:`, `keychain:`, `op://`, `cmd:`, `file:`). A
  token written into a section is refused.
- **The rules already hold for any value a form could write.** An environment nobody defined counts as production.
  Every write to production is denied. A company-defined environment can only be made stricter by the person's file.
- **Only `jig.json` itself is guarded** (`packages/policy/src/protected-defaults.ts`), with the files it extends.
  Its folder is not, so an agent can create other files beside it.
- **When settings are read.** The hook reads `jig.json` on every call, because it is a new process each time. A
  gateway reads it once, when its session starts (`packages/runtime/src/policy-store.ts`). Nothing records which
  gateways are running.
- **The page writes one thing:** a passkey-signed answer to an approval question, which the gateway verifies. A
  passkey can be registered only through the `review` connector, so only from inside an agent session.
- **Records** know two call origins (`agent`, `workflow`; Phase B added `person`) and three line kinds (`call`, `turn`, `decision`)
  (`packages/protocol/src/records.ts`). `jig lens` and the workbench server check them strictly.

## What the developer sees

A **Connections** view, grouped by connector. Phase A lists every configured connector, the built-ins and those from
the `connectors` section; the forms of Phase C start with Mongo, Jira and Logs. Each connection is one card on the
overview (a tile, its title, its address, a few facts, its environment and kind, and a state at the bottom such as
`Tested 2 min ago`, `Not tested` or `Problem: …`), and the card opens a page for that connection, where Phase C's form
and **Test connection** go.

Each value carries where it came from:

- **Company, locked**: under a key a company file locks (below). Shown, never editable.
- **Company default**: from an extended file. Shown, and the person may override it in their own file.
- **Yours**: from the person's own `jig.json`.

Upstreams (vendors' MCP servers) and `jig pin` stay in Plugins.

### Secret references: passive checks only

While a tab is open the server looks for changes every 1.5 s and reads a view again whenever it changed. Resolving a
reference there would run `gpg` and its PIN prompt, Touch ID, a Keychain dialog, or a person's own `cmd:` program, again
and again. So the list only ever
looks, and never resolves:

| Reference | What the list shows |
| --- | --- |
| `env:NAME` | `set` or `not set`: whether the variable exists in the process serving the page |
| `file:path` | `found` or `missing`: one `stat`, never a read |
| `pass:entry` | `found` or `missing`: whether `<storeDir>/<entry>.gpg` exists. `gpg` never runs |
| `cmd:name` | `declared` or `not declared` in `secrets.commands`. The command never runs |
| `op://…`, `keychain:…` | `configured, not checked`, until a test |

A value is never read into the page. A reference to a backend that is off shows as a problem.

### Adding a Mongo connection

1. **Add connection → Mongo.**
2. **Environment.** Pick one the files already define, or name a new one with its kind (`test` or `production`). A
   company production environment shows as production, and the choice is disabled. A new `test` environment gets a
   warning in the form and in the Save diff: it lets writes ask instead of being denied, and turns masking off for that
   name in **every** connector, not just this one.
3. **One cluster or several.** Several gives each a name.
4. **Address.** `mongodb://` or `mongodb+srv://`. One that holds a user or password is refused as it is typed,
   and the text is not sent anywhere.
5. **Sign-in.** The user, as a name or a reference, and the password, as a reference (open decision 1). `authSource`
   and `tls` under "More".
6. **Route.** Direct, an SSH forward, or a company tunnel.
7. **Services and read limits.** Optional, in the words of the Mongo README. `requireIndex` shows its default.
8. **Test connection**, then **Save**, which shows the change as a diff of the person's `jig.json` and asks for the
   passkey.

### Adding Jira or a log store

The same steps. Jira: the site (with a path where the server has one), then how to sign in: a Cloud token, a Data
Center token, OAuth through a declared command, a relay, or a sign-in service the company file declares. Logs: the
backend (Elasticsearch or OpenSearch, through a console proxy or not, or Loki), how to sign in or the relay, then one
row per environment with its index or selector, filter and Jig environment.

## How it works

### Who does the work

The page only shows the form. The work is done by the process that serves the page: `jig ui` today, and `jig serve`
once it exists (item 2). `packages/ui` may not load the runtime or the connectors (`AGENTS.md`), so it gains only an
interface, as it already has with `UiSource`:

```ts
interface UiConnections {
    /** Passive: reads settings and stats files, never resolves a secret. */
    list(): UiConnectionList | Promise<UiConnectionList>;
    /** A saved connection, by id: no proof needed. */
    testSaved(id: string): Promise<UiConnectionTest>;
    /** An unsaved draft: needs proof when it changes a host, a route or which secret goes to which host. */
    testDraft(draft: UiConnectionDraft, proof?: WorkbenchAssertion): Promise<UiConnectionTest>;
    save(draft: UiConnectionDraft, proof: WorkbenchAssertion): Promise<UiConnectionSaved>;
}
```

The CLI implements it, and the server calls it only for a request with a valid session, from the page's own origin.

Phase B ships the smallest part of this: `UiSource.testConnection?(id)`, for a saved connection by the id of its card
(`jira`, `mongo:<environment>`, `logs`), behind `POST /api/connections/test`. The server takes one test at a time, and a
source without the method answers 404, so the page offers no button. The rest (`list`, `testDraft`, `save`) is Phase C.

The CLI may not import a connector either, and its package already carries every connector once, inside the bundled
gateway (`dist/jig-gateway.mjs`, with the Mongo driver). Importing them again into the `ui` command would ship a
second copy. So a test runs **in a short-lived child process of that bundled gateway** (a probe mode,
`jig-gateway --probe`). The draft goes to it on stdin, never to a file. The child resolves the secret, makes the one
call, prints one line of result and exits, so a Mongo pool, an SSH forward and a relay socket all end with it. Only the
passkey check is loaded into the CLI, from the runtime by `await import()`, as `ui` and `pin` already load it.

### Test connection

Each connector says how it is tested, through a new optional part of `ConnectorModule`, as built in Phase B:

```ts
probe?: {
    tool: string; // the tool whose rules judge the test
    environment(target: { environment?: string; cluster?: string }, jig: JigApi): string; // throws a plain Error
    run(target, jig: JigApi, signal: AbortSignal): Promise<{ ok: boolean; summary: string; detail?: string }>;
};
```

`Runtime.probe(connector, target)` judges it as a read of that tool (action `probe`, origin `person`, with no screen, so a
question becomes a refusal), gives it 20 seconds, cleans and caps what it says at 500 characters, writes one record line
and never rejects.

The CLI holds no recipe of its own. What each one does:

| Connector | Probe |
| --- | --- |
| Mongo | `ping`, then the collections of the first database the connection names in `services` or `access`. `listDatabases` is never used, because it fails for a user of a single database. Closes the client and the forward in `finally` |
| Jira | `GET /myself`, which says who is signed in; a site with no `/myself` is asked `GET /serverInfo` for its version instead |
| Logs | One search of the last minute in the chosen environment (the first configured, when none is named), which counts and reads no lines. `sources` alone opens no connection |

A connector without `probe` shows **Test** disabled, with the reason.

**Two kinds of test, because a test sends a real secret to a real host.** If a draft could pair a saved reference
(say the production Jira token) with a host of the caller's choosing, a test would deliver that token to that host,
whatever the page is shown afterwards. Anything that can reach the local server with a session could try that, and it
could equally point a new `test` environment at a production host to read it unmasked. So:

- **A saved connection** is tested by its id. The host, route and secret all come from the saved settings, so a test
  can do nothing a working agent could not. No passkey.
- **An unsaved draft** that adds or changes a host, a route (`via`, `transport`, `consoleProxy`), an environment's
  kind, or which reference goes to which host, needs the passkey first, over a challenge bound to that draft's digest.
  A draft that changes none of these (only `services`, `access` or a timeout) is tested freely.
- The probe is judged by policy as a read and recorded like any other call. Masking applies by the environment's kind
  **as saved**, never as the draft says.
- Errors never repeat a reference or a value.

### Save

1. **The challenge.** The server makes a single-use challenge over three things: the file's path, the digest of the
   file as it is now (`before`), and the digest of the text Save will write (`after`). The page shows that diff, and
   the person's passkey signs exactly it.
2. **The check.** The CLI verifies the assertion with the runtime's passkey code. `passkeys.json` is also updated by
   running gateways (each use stores the signature counter), so the update takes a lock, re-reads the file and
   accepts only a counter that went up, or one the authenticator always reports as 0. Without a registered passkey, Save
   is disabled and names how to register one.
3. **The file as it is.** The CLI `lstat`s `jig.json`. A link or anything but a plain file of this user's is
   refused, with the reason. It re-reads the file and refuses if the digest is no longer `before`: a hand edit in
   between is never overwritten.
4. **The whole result is checked** with `loadPolicyConfig`, locks included. A result with any problem is not written,
   because while a problem stands only reads go on, so a bad save would stop every agent's writes.
5. **The write.** Only the person's own `jig.json`, never an extended file. The text keeps the file's indentation,
   key order and line endings, as `adapters/claude-code/src/settings.ts` does for agent settings. It goes through
   `replacePrivateFile`: a temporary file with a random name, created exclusively (never through a link someone
   planted), synced, then renamed over `jig.json`.
6. **The previous file** is copied into the state folder, which only Jig writes and agents' file tools cannot reach:
   `<stateDir>/settings-history/<time>-jig.json`, mode 0600 in a folder of 0700. Nothing new is left beside
   `jig.json`.
7. **A fresh machine** has no `jig.json`. The first save creates the folder (0700) and the file (0600) with
   `createPrivateFile`, which fails if something appeared there meanwhile.
8. **One record line** says that the person changed which section, and how it was proven. It holds no values.

### Records

Two additions to `packages/protocol/src/records.ts`, made in Phase B and Phase C, with `jig lens` and the workbench
server taught to read them:

- a call origin `person`, for a probe the page asked for (Phase B, built; a rule may name it, as `origin: "person"`);
- a line kind `settings`: which file and section changed, the proof, the `before` and `after` digests (Phase C).

### Reaching running agents

New sessions read the new file. A running gateway does not, and nothing today knows which gateways are running. So the
first version says only: `Saved. New sessions use it. Sessions already running keep the old settings until they
restart.` A count needs a presence file per gateway in the state folder, which Phase D adds.

Phase D also reloads a running gateway, between calls and never during one. Reloading the policy store is not enough:
the reload must also close and rebuild what was built from the old settings (Mongo pools and their forwards, relay
transports, connector caches). A reload with a problem keeps the old settings and becomes a status line.

## Why the passkey

`jig.json` decides what agents may do, so it is the most valuable thing an agent could change. Agents cannot write
it with their file tools, and the sandbox keeps the shell out. The page is a new way in: anything that can reach the
local server with a session could try. A passkey needs a person's touch, which no agent can give. This is the same proof
approvals already rest on, and the same rule PRODUCT.md sets: "Never imply a write the page cannot do."

What a save can never do, whatever the form sends:

- write a secret value into a settings file;
- loosen anything a company file sets: an environment's kind, a mask, a rule, a lock;
- touch the policy keys (`rules`, `classify`, `protectedPaths`, `secrets`, `locks`), or change an existing
  environment. Adding a new one is allowed, with the warning above. The rest stays a hand edit until item 23 covers it;
- write any file other than the person's own `jig.json` and its copy in the state folder.

## Company locks

A company file locks keys with a new top-level key, `locks`, added to the policy keys (`POLICY_KEYS`). It cannot
go under `sections`, where every key is a connector's section by name.

```json
"locks": ["jira", "logs.backend", "mongo.connections.prod"]
```

- An entry is a whole section or a dotted path into one.
- Locks add up across extended files. The person's own file cannot remove one, and a lock in the person's own file is
  a problem.
- **The policy package enforces them**, when it merges the layers, so the hook and the gateway fail closed too, not
  only the page. A person's value under a locked key is a configuration problem, whether the section is written at the
  top level or under `sections`. That covers:
  - a value set at or below the locked path;
  - a `null` at or above it, which would delete it;
  - a replacement of a parent object;
  - a sibling that takes its place, where a section accepts one of several forms. If the company locks
    `logs.backend.auth`, a person's `logs.backend.transport` replaces it, and is refused.
- The page shows a locked value with a lock and no control.

## Phases

| Phase | What ships | Needs |
| --- | --- | --- |
| A | Connections view, read-only: every connector's values with their origin, passive secret checks, problems by key. Changes are commands to copy, in the slot where Save will be. **Built** | nothing new |
| B | Test a saved connection; `probe` on Mongo, Jira and Logs; `jig-gateway --probe`; the `person` origin. **Built** | A |
| C | Add, edit and remove with Save, and test of unsaved drafts, passkey-gated; the `settings` record line; `locks` | B; **passkey registration outside an agent session** (item 5), since a fresh user cannot register one today |
| D | Presence files and running-session counts; reload between calls, rebuilding pools, forwards and relays | C |

Phase A is safe to build now. Phases B to D move unchanged from `jig ui` into `jig serve` when the daemon exists.

## Decisions

Proposed answers, to confirm before Phase C:

1. **Secrets: references only.** The form takes a reference, such as a `pass` entry the person made. Storing a
   pasted secret (`pass insert`) waits until people ask for it, since Jig writes credentials nowhere today.
2. **Passkey on every save, and on a draft test** that changes a host, a route, an environment's kind or which secret
   goes to which host.
3. **Removing a connection a running ticket uses: warn and allow.** Revoking a broken or compromised endpoint is never
   blocked.
4. **Locks: a top-level `locks` list** of sections or dotted paths, enforced in the policy package.
5. **Upstreams stay in Plugins**, with `jig pin`.
