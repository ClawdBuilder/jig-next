# connectors/jira

## Overview

`@clawdbuilder/jig-jira`: the `jira` tool over Jira's REST API version 2 (Jira Data Center and Jira Cloud; text is wiki
markup) as a `ConnectorModule` that any host of [`packages/runtime`](../../packages/runtime/EGM.md) can register. It
knows no agent. [`plugins/jig-jira`](../../plugins/jig-jira/EGM.md) is Pi's own version and is separate: the two share no
code, so a fix to one may be needed in the other. Its [README](../../plugins/jig-jira/README.md) and
[docs](../../plugins/jig-jira/docs/writes.md) describe the actions, the settings and the writes in detail. Parent:
[root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- `createJiraConnector()`: the connector (`name` `jira`, tool `jira`, section `jira`, `skillsDir` `skills/`). Make one
  for each runtime: `register(api)` keeps that runtime's API for `classify` and `preview`, and a second runtime is
  refused. `register` registers nothing else.
- `JIRA_VERSION`, `JIRA_ACTIONS`, `validateJiraSection(raw)`, `parseJiraConfig(raw)` (the settings with defaults, or
  undefined), and the types `JiraAction`, `JiraSettings`, `Auth` and `CommentSearch`.
- **Reads**: `get`, `search` (JQL; with `commented`, the issues a person commented on), `comments`, `transitions`,
  `changelog`, `attachments`, `assignable`, `find_field`, `link_types`.
- **Writes**: `create`, `comment`, `edit_comment`, `delete_comment`, `transition`, `update`, `link`, `unlink`. The ones
  that send long text use the review screen, the others a dialog.
- The tool is `sequential` and not `usesFolder`. Its input is plain JSON Schema (`schema.ts`).

## Settings (`jig.json`)

The `jira` section, with the same keys as jig-jira reads: `site` (https), `auth`, `projects`, `updateFields`, `fields`,
`createDefaults`, `privateNames`, `environment` (default `external`, never `local`), `timeoutSeconds`,
`searchTimeoutSeconds`, `me`, `othersComments`, `commentSearch`. `auth` is one of `{email, token}` (Cloud, Basic),
`{token}` (Data Center, bearer), `{oauth, cloudId?}` (a token command), `{signIn}` (a company sign-in service, which may
give a `Cookie` header) or `{transport}` (a transport or relay that holds the session). A person's `auth` replaces a
company's whole (`replace`); `privateNames` add up (`union`). An invalid section is not used at all; the tool quotes its
first problem.

## Layout

- `connector.ts`, `onboarding.ts` (sign-in methods and setup questions), `tool.ts` (`classify`, `preview`, `execute`),
  `schema.ts`, `params.ts`, `classify.ts`.
- Settings: `settings.ts` (types), `config.ts`, `config-auth.ts`, `config-values.ts`, `messages.ts`, `fields.ts`.
- Jira: `http.ts` (the one request, and what each failure means), `api.ts` (one function for each endpoint),
  `values.ts` (reading answers).
- Reads: `reads.ts`, `commented.ts`, `jql.ts`, `window.ts`, `field-hint.ts`, `format.ts`.
- Writes: `plans.ts` with `plan-comment.ts`, `plan-create.ts` (and `create-meta.ts`, `plan-fields.ts`), `plan-issue.ts`
  and `plan-link.ts`; `plan.ts` (the fingerprint); `writes.ts` (sends once).
- Previews: `shown.ts` (the facts and the plain body), `page.ts` (the page's markup), `wiki.ts` and `wiki-inline.ts`
  (wiki markup to HTML), `pointers.ts` (local paths and private names in outgoing text).

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,policy,runtime}` and `node:` modules. No Pi, no `typebox`, no
  MCP, no plugin, no other connector (`boundaries.test.ts`).
- **No globals.** No module-level mutable value and no global `jig()`. `execute` uses `call.jig`; only the connector
  instance keeps the registered API. Settings are read on every call. The one thing kept between calls, in the tool
  instance, is what was learned about a site and sign-in (search endpoint, field list, whether ScriptRunner is there).
- **What was approved is what is sent.** `preview` and `execute` build the same plan. `execute` plans again and compares
  its fingerprint (the request, and what the person relied on, such as the old text or status) with
  `call.seen.fingerprint`; a difference is a refusal, "changed since the preview", and nothing is sent. When the preview
  could not be built there is no fingerprint to compare, and the person decided knowing it was unavailable.
- **A write is never sent twice.** After a lost reply the issue is read once, and the result says what that read shows.
- **A mistake in a call is not asked about.** It is an `InputError` from `preview`. Any other `TypeError` there is
  rethrown as an ordinary error, so a bug never reads as invalid input.
- **The preview page is untrusted text made safe** (`wiki.ts`): the source is escaped before it is converted, links are
  http, https and mailto only. The host adds the buttons, strips active tags and, on a page with buttons, all styles;
  `page.ts` writes the `=` of a `style=` in text or in a link as `&#61;` so that stripping hides no words. The
  connector adds no endpoint that approves.
- **No credential here.** Settings hold references; `jig.http.request` reads and attaches them, or a transport signs in.
  A token written into the section is refused and never repeated. Plain http is refused, and a redirect is not followed.
- **The environment decides masking.** The tool does not set `masksOwnResults`.

## Side effects

HTTPS requests to the configured site (or `api.atlassian.com` for OAuth with a `cloudId`) through `jig.http.request`.
Nothing is written to disk by this code, and nothing runs in the background.

## Verification

- Run: `npm run test:engine` (no Pi loaded; includes `connectors/*/test/*.test.ts`, with a made-up Jira)
- Run: `node --import ./test/support/host.mjs --test plugins/jig-core/test/boundaries.test.ts`
- Run: `npm run check` and `npm run check:claude`
- Not run by any test of this folder: a real Jira Data Center or Cloud, a real relay, ScriptRunner.
