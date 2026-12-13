# Connections in the workbench

* **Author:** Jig maintainers
* **Date:** 2026-12-11
* **Status:** Phase A (the read-only view), Phase B (test a saved connection) and Phase C (add, edit and remove, with a review and a save proven by the page's session) are built; Phase D is not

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
- **The page wrote one thing before Phase C:** a passkey-signed answer to an approval question, which the gateway
  verifies. A passkey can be registered only through the `review` connector, so only from inside an agent session.
  That is why Phase C does not wait for a passkey: see Decisions.
- **Records** know three call origins (`agent`, `workflow`; Phase B added `person`) and four line kinds (`call`, `turn`,
  `decision`; Phase C added `settings`) (`packages/protocol/src/records.ts`). `jig lens` and the workbench server check them
  strictly.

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
8. **Test this draft**, then **Review changes**, which shows the change as a diff of the person's `jig.json`, and
   **Save**, which works only for that review.

Phase C builds steps 1, 2, 4 and 5 (the address, the user, the password and `authSource` and `tls`). A connection
with several clusters by name, a route (`via`), `services` and the read limits are left for a hand edit: the form keeps
`via`, `services` and `requireIndex` of a connection it changes exactly as they are, and shows an environment with
several clusters as something to test or remove. See "As built" below.

### Adding Jira or a log store

The same steps. Jira: the site (with a path where the server has one), then how to sign in: a Cloud token, a Data
Center token, OAuth through a declared command, a relay, or a sign-in service the company file declares. Logs: the
backend (Elasticsearch or OpenSearch, through a console proxy or not, or Loki), how to sign in or the relay, then one
row per environment with its index or selector, filter and Jig environment.

## How it works

### Who does the work

The page only shows the form. The work is done by the process that serves the page: `jig ui` today, and `jig serve`
once it exists (item 2). `packages/ui` may not load the runtime or the connectors (`AGENTS.md`), so it gains only an
interface, as it already has with `UiSource`. Every method is optional, and a source that leaves one out gets a 404 on
its route and shows the page no control for it:

```ts
interface UiSource {
    /** Phase B: a saved connection, by the id of its card. */
    testConnection?(id: string): Promise<UiConnectionTest>;
    /** The values of one card's form (or of a new connection of a kind), the company's values, what is locked. */
    connectionForm?(query: { id: string } | { connector: "jira" | "mongo" | "logs" }): UiConnectionForm | undefined;
    /** Applies a draft to the text of the person's own file and says what would change. Writes nothing. */
    previewConnection?(draft: unknown): UiConnectionPreview;
    /** Writes what a preview offered, by its single-use token, if the file is still what it was. */
    saveConnection?(token: string): UiSaveResult;
    /** Tests a draft that is not saved: its section goes to the test program on stdin, and to no file. */
    testConnectionDraft?(draft: unknown): UiConnectionTest | Promise<UiConnectionTest>;
}
```

The CLI implements it, and the server calls it only for a request with a valid session, from the page's own origin
(an exact `Origin`, checked before the session, the content type and the body). The routes are `POST
/api/connections/test` (Phase B), `GET /api/connections/form`, `POST /api/connections/preview`, `POST
/api/connections/save` and `POST /api/connections/test-draft`. One test runs at a time, a saved one or a draft, and
`/api/meta` says whether the source can edit and test a draft, so a page of a source that cannot shows no control.

The CLI may not import a connector either, and its package already carries every connector once, inside the bundled
gateway (`dist/jig-gateway.mjs`, with the Mongo driver). Importing them again into the `ui` command would ship a
second copy. So a test runs **in a short-lived child process of that bundled gateway** (a probe mode,
`jig-gateway --probe`). The draft goes to it on stdin, never to a file. The child resolves the secret, makes the one
call, prints one line of result and exits, so a Mongo pool, an SSH forward and a relay socket all end with it. Only the
passkey check, if a passkey is required later, would be loaded into the CLI from the runtime by `await import()`, as
`ui` and `pin` already load it.

Phase C gives the probe one more input. A request may carry `section: { name, value }`: the section the form holds,
as it would be saved. The child reads it in place of the person's own section of that name (`RuntimeOptions.sectionOverrides`),
with the company's layers and locks as they are, and never writes it anywhere. A name that is one of Jig's own policy
keys is refused, and the whole request is at most 20 KiB. A draft that is not changed from what is saved can still be
tested, which is what a person does when they open a form and press the button.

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

**Two kinds of test, and what each risks, because a test sends a real secret to a real host.** If a draft could pair a
saved reference (say the production Jira token) with a host of the caller's choosing, a test would deliver that token to
that host, whatever the page is shown afterwards. Anything that can reach the local server with a session could try that,
and it could equally point a new `test` environment at a production host to read it unmasked.

- **A saved connection** is tested by its id. The host, route and secret all come from the saved settings, so a test
  can do nothing a working agent could not.
- **An unsaved draft** is tested with the section the form holds. The first design asked for a passkey before a draft
  that adds or changes a host, a route (`via`, `transport`, `consoleProxy`), an environment's kind, or which reference
  goes to which host. Phase C does not have a passkey (Decisions, 2), so a draft test is proven by the page's session
  like a save. **That leaves the risk above open to anything that holds the session**, and it is accepted for now; it
  is the first thing a passkey would close (see "What protects a save").
- The probe is judged by policy as a read and recorded like any other call (origin `person`). Masking applies by the
  environment's kind **as saved**, never as the draft says: the child is given the section and nothing about a new
  environment, so a name nobody defined stays production.
- Errors never repeat a reference or a value.

### Save

1. **The review.** The page sends its draft. The server applies it to the text of the person's own file without
   writing, and answers with the diff (every credential that is not a reference hidden), the warnings, the problems
   and, only when there is no problem, a single-use token. The token lasts five minutes, at most eight are held, and
   it is bound to three things: the file's path, the digest of the file as it is now (`before`), and the digest of
   the text Save will write (`after`), with the draft's digest. Any change to the form makes the review stale, and
   the page asks for another.
2. **The proof.** Save sends only the token, never a draft, so what is written is what the person was shown. The
   page's session proves it (Decisions, 2); no passkey is asked for. The record says `proof: "session"`, and the
   token is the place a passkey challenge would go.
3. **The file as it is.** The CLI `lstat`s `jig.json`. A link or anything but a plain file of this user's is
   refused, with the reason. It re-reads the file and refuses if the digest is no longer `before`: a hand edit in
   between is never overwritten.
4. **The whole result is checked** with `loadPolicyConfig`, locks included. A result with any problem is not written,
   because while a problem stands only reads go on, so a bad save would stop every agent's writes.
5. **The write.** Only the person's own `jig.json`, never an extended file. The text keeps the file's indentation,
   key order and line endings, as `adapters/claude-code/src/settings.ts` does for agent settings. It goes through
   `replacePrivateFile`: a temporary file with a random name, created exclusively (never through a link someone
   planted), synced, then renamed over `jig.json`.
6. **The previous file** is copied into the state folder, where only Jig writes and no file tool of an agent can (`settings-history`
   is one of the guarded state names, so a copy cannot be overwritten to fake a past; reads stay allowed, as for the records):
   `<stateDir>/settings-history/<time>-jig.json`, mode 0600 in a folder of 0700. Jig never removes a copy. Nothing new is left beside
   `jig.json`.
7. **A fresh machine** has no `jig.json`. The first save creates the folder (0700) and the file (0600) with
   `createPrivateFile`, which fails if something appeared there meanwhile.
8. **One record line** says that the person changed which section, and how it was proven. It holds no values.

### Records

Two additions to `packages/protocol/src/records.ts`, made in Phase B and Phase C, with `jig lens`, `jig otel` and the
workbench server taught to read them:

- a call origin `person`, for a probe the page asked for (Phase B, built; a rule may name it, as `origin: "person"`);
- a line kind `settings` (Phase C, built): the file, the top-level keys that changed (`sections`), the `action`
  (`add`, `edit` or `remove`), the card it was done on, the `proof` (`session` now; `passkey` is reserved), the
  `before` (absent on a fresh machine) and `after` digests, and the program that wrote it (`jig-ui`). It holds no
  value, neither old nor new.

### Reaching running agents

New sessions read the new file. A running gateway does not, and nothing today knows which gateways are running. So the
first version says only: `Saved. New sessions use it. Sessions already running keep the old settings until they
restart.` A count needs a presence file per gateway in the state folder, which Phase D adds.

Phase D also reloads a running gateway, between calls and never during one. Reloading the policy store is not enough:
the reload must also close and rebuild what was built from the old settings (Mongo pools and their forwards, relay
transports, connector caches). A reload with a problem keeps the old settings and becomes a status line.

## What protects a save, and what a passkey would add

`jig.json` decides what agents may do, so it is the most valuable thing an agent could change. Agents cannot write it
with their file tools, and the sandbox keeps the shell out. The page is a new way in.

**What protects a save today** (the owner decided on 2026-12-12 that the page's session is the proof, as on
2026-12-03 for passkeys being off for now):

- The page's session: an address that works once, traded for a session token sent as a header (no cookie), and an
  exact `Origin` on every write. The server listens on this machine only.
- A review that a save is bound to. A page cannot save anything but what the diff showed, a hand edit between the
  review and Save makes the save fail, and the token works once.
- The whole result is checked again with locks, and a result with any problem is not written.
- A copy of the old file in the state folder, and a record line that holds no value.
- The limits below.

**What it does not protect against, said plainly: anyone who holds the page's session can save.** A program that can
reach the local server and read the session (from the tab's storage, or from the address the terminal printed) can
change `jig.json` within the limits below, and can test a draft as described above. This design relies on an agent's
shell not reaching the server, which the sandbox's network rules are meant to keep; where there is no sandbox, that
does not hold.

**What a passkey would add later:** a person's touch, which no program that only holds the session can give, over a
challenge bound to the same `before` and `after` digests that the token already carries. Nothing has to be redone
for it: the token, the record's `proof` and the save steps stay, and a passkey becomes one more thing a save checks.
It also brings back the rule that a draft test which adds or changes a host, a route, an environment's kind or which
reference goes to which host needs the touch first. It depends on registering a passkey outside an agent session
(item 5), since a fresh user cannot today.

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
- The policy package may not import a connector, so which sections take a value whole (a person's `auth` replaces a
  company's, as `jira.auth` does) and which keys exclude each other (`logs.backend.auth` and `transport`) are two
  tables in `packages/policy/src/locks.ts`. A test (`adapters/claude-code/test/lock-tables.test.ts`) reads each
  connector's own declarations and fails when they disagree with the tables.
- A lock stops a value being **set**. A removal of a connection the person's own file holds is never refused for a
  lock, since it can only make the person's file say less.

## Phases

| Phase | What ships | Needs |
| --- | --- | --- |
| A | Connections view, read-only: every connector's values with their origin, passive secret checks, problems by key. Changes are commands to copy, in the slot where Save will be. **Built** | nothing new |
| B | Test a saved connection; `probe` on Mongo, Jira and Logs; `jig-gateway --probe`; the `person` origin. **Built** | A |
| C | Add, edit and remove with a review and Save, and a test of unsaved drafts, proven by the page's session; the `settings` record line; `locks`. **Built** | B |
| D | Presence files and running-session counts; reload between calls, rebuilding pools, forwards and relays | C |

Phase A is safe to build now. Phases B to D move unchanged from `jig ui` into `jig serve` when the daemon exists.

## Decisions

Answers, as the owner decided them for Phase C on 2026-12-12:

1. **Secrets: references only.** The form takes a reference, such as a `pass` entry the person made. Storing a
   pasted secret (`pass insert`) waits until people ask for it, since Jig writes credentials nowhere today.
2. **Save and draft tests are proven by the page session for now, per the 2026-12-03 decision; each save records its
   proof; a passkey can be required later.** Anyone who holds the page's session can save: see "What protects a save".
3. **Removing a connection a running ticket uses: warn and allow.** Revoking a broken or compromised endpoint is never
   blocked.
4. **Locks: a top-level `locks` list** of sections or dotted paths, enforced in the policy package.
5. **Upstreams stay in Plugins**, with `jig pin`.

## As built (Phase C)

What Phase C does, and where it stops, so a hand edit is never a surprise:

- **Scope.** Add, edit and remove for the Jira site, each Mongo environment and the log store, and, since the git rules
  (the last section below), the `git` section. A removal takes out only
  what the person's own file defines; a connection only a company file gives cannot be removed here, but it can be
  edited (next point).
- **A connection the company gives is edited as what is in effect.** The form opens on the connection as it works now:
  the person's own value where there is one, else the company's, for every field, the way to sign in (read from the
  sign-in in effect, so a company's relay opens as a relay and not as a token), a Mongo connection's keys and every
  environment of a log store. The draft then writes only what the person changed: a key their own file does not set,
  and whose value is the one the form opened with, is left out, so it keeps coming from the company and follows the
  company's later changes. A form that has changed nothing has nothing to write, and the review says so. Rules that
  follow from "write only what you changed":
  - A sign-in the person writes replaces the company's whole (the sections' `replace`: `jira.auth`, `logs.backend.auth`),
    and in a log store a sign-in or a transport the person sets leaves out the company's other (`oneOf`). The file
    holds the person's sign-in alone, and the merge never mixes the two. The runtime already laid sections this way;
    the CLI's own layering, which the page reads to show what is in effect, did not, and now follows the same rules
    (`layer` with `rulesOf`, from the policy package's tables, with a test against the runtime's `layered`). The web
    form's reading of "in effect" is held to the runtime's by the same test, so nothing in the server's draft code
    has to write around a mix.
  - A person's file can set a value over the company's but cannot leave one out with an empty field, so an emptied
    field the company gives is a problem at review ("Your company gives this value"), and so is "Not set here" for a
    log store's sign-in while the company says how to sign in.
  - A secret that only the company's file holds, and that the page therefore never saw, cannot be copied into a sign-in
    of the person's. Changing that sign-in asks for a reference of their own.
  - A log environment of the company's is a row of the table. Its name and its removal are fixed; a change to its
    index, selector or Jig environment writes only that key into the person's file, and the company's other keys of it
    (a filter, say) stay the company's. An unchanged one is not written at all.
  - A Mongo environment that holds several connections by name in effect is not edited here, whoever gave it.
  - A test of a draft that changes nothing tests the connection as it stands.
- **What each form covers.** Jira: `site`, `environment` and `auth` (Cloud token, Data Center token, OAuth command with
  `cloudId`, `transport` or `signIn`). Mongo: one connection's `uri`, `user`, `password`, `authSource` and `tls`, and
  the environment (a defined one, or a new one with its kind). Logs: `backend` (`type`, `url`, `auth` or `transport`,
  `consoleProxy`, `tenant`) and each environment's name, index or selector and `jigEnvironment`.
- **What it leaves for a hand edit, and keeps exactly as it is.** Everything else in a section: Jira's `projects`,
  `fields`, `updateFields`, `privateNames` and timeouts; Mongo's `via`, `services`, `requireIndex`, the `access` rules
  and a connection by several names; Logs' `filter`, `timeField`, `messageField`, `maxWindow` and timeouts; and the other
  built-ins' sections. A key a form does not cover is never sent, so it is never changed.
- **Credentials.** A credential field takes a secret reference and nothing else, checked as it is typed and again by the
  server. A credential the file holds that is not a reference is never sent to the page: the form is told it is
  "kept", and sends `{ "keep": true }` to leave it, or a reference to replace it. An address with a user or password
  is refused as it is typed and by the server. The diff hides what is not a reference (`(hidden)`) and the user
  info of an address (`•••@`).
- **The edit keeps the file's own text.** The server turns the draft into the smallest changes to the person's section
  (set, add or remove one key) and splices them into the text, so comments-free formatting, indentation, key order,
  line endings, a byte-order mark and the final newline stay as they are. The result is parsed and compared with what
  the draft meant; if the splice cannot be shown to be right, the file is rewritten with the detected indentation
  and line ending, and the review says so in a warning.
- **Any problem blocks a save.** The result is loaded with `loadPolicyConfig`, and any problem it reports, one the file
  already had included, stops the save and is shown, since a problem stands for every agent's writes.
- **Preview does not run the connector's own check;** Test does. A "validate only" mode of the probe is a possible
  follow-up.
- **A symlinked `jig.json`** is refused, as is a file that is not the user's own, not a plain file, or over 1 MiB.
- **One form read** is added to the routes, `GET /api/connections/form`, so the page gets the person's values, the
  company's, the locks, the environments and the backends that are on in one answer.

## As built (the git rules)

The `git` section is the fourth thing with a form. It has no credential, nothing to test, and a part nobody else has:
rules written as templates, which the page cannot read, because the web bundle holds no policy code.

- **Scope.** The form covers `base`, `protected`, `ticketKeys`, `branchName`, `commitMessage`, `prTitle` and `accounts`. It
  leaves `forges`, `cloneHost`, `prTemplate` and the watch keys for a hand edit and never sends them. It goes through
  the same guards, review, token, save, splice, history copy, locks and `settings` record as the others; `git` is a kind
  the draft route accepts (`connector=git`, a card `id` of `git`), and a locked key is read-only in the form and left out
  of the draft. A company's `accounts` stay the company's: the form edits yours and shows theirs beneath. Like the
  others, it opens on what is in effect and writes only what changed, so a rule a company gives keeps following it. A
  rule is laid over the company's key by key, a list replaces the company's list, and what only a company gives cannot
  be left out from here (the same "Your company sets this" refusal).
- **Words come from the server, and only from the policy package.** What a rule means, its examples and what is wrong
  with it are said by `explainGitRule` in `packages/policy`, the code the hook, the connector and `jig doctor` use, so
  the sentence on the page is the rule that is enforced. Two surfaces use it. The status carries `connections.git`: each
  rule's sentence, examples and (for a custom pattern) its expression, the lists and the accounts in order. And a
  form types a rule while the server answers: `POST /api/connections/explain-git` (advertised as `connections.explain`
  in `/api/meta`) takes a rule, the ticket keys and optionally a name to try, and returns the sentence, 2 to 3 names
  that pass, 1 to 2 that fail, which format cannot be read and how the name fared. The live examples are
  therefore **server-computed**, not computed in the browser: the policy package may not be bundled into the page, and
  a second copy of the compiler in the page would be a second reading of the rule. The route reads, writes and keeps
  nothing; it shares the other POST routes' guards (exact Origin, session token, capability, JSON body), caps a request
  at 6000 characters of rule and a tried text at 300, and a workbench without the route (an older jig, an embedder) shows
  the form without examples and says so; the review still checks the rule.
- **What the form checks itself.** Only what needs no policy: that a base branch, a protected name, a ticket key and a
  remote look like one, that a pattern is a regular expression, that nothing is listed twice. The server checks the whole
  at review, with the same `gitSectionProblems` that `jig doctor` and the connector use, and only a problem the change
  *brings* blocks it: a rule that was already broken does not stop a person fixing the base branch.
- **The words for the Git page** are in the status, so an older jig that does not send them still shows the values in
  the list as before.
- **Enforcement is not in the page.** The rules apply to an agent's shell commands in the hook
  (`packages/policy/src/git-enforce.ts`); see [Git rules](../configuration.md#git-rules).
