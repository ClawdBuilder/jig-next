# jira

`@clawdbuilder/jig-jira` gives an agent one tool, `jira`, over Jira's REST API version 2, for **Jira Data Center**
and **Jira Cloud**. Text is Jira wiki markup. Reads run at once. Every write asks, and shows the text as Jira will
render it. In Claude Code the tool is `mcp__plugin_jig_gateway__jira`.

## Actions

| Reads | Writes |
| --- | --- |
| `get`, `search` (JQL; `commented` finds issues a person commented on), `comments`, `transitions`, `changelog`, `attachments`, `assignable`, `find_field`, `link_types` | `create`, `comment`, `edit_comment`, `delete_comment`, `transition`, `update`, `link`, `unlink` |

## Settings: the `jira` section

```json
"jira": {
  "site": "https://jira.example.com",
  "auth": { "token": "pass:work/jira-token" },
  "projects": ["ABC", "OPS"],
  "updateFields": ["summary", "description", "labels", "priority", "assignee", "Story Points"],
  "fields": { "Story Points": "customfield_10016" },
  "createDefaults": { "labels": ["from-agent"] },
  "privateNames": ["build-host-01", "internal-share"],
  "environment": "external"
}
```

| Key | Meaning |
| --- | --- |
| `site` | The base address. `https` only; it may have a path |
| `auth` | How to sign in (below) |
| `projects` | Project keys. A `search` without JQL looks in them, and `create`, `link` and `unlink` accept only them |
| `updateFields` | The fields `update` may set, by name or id. Default: `summary`, `description`, `labels`, `priority`, `assignee` |
| `fields` | Friendly name → field id, such as `"Story Points": "customfield_10016"`. a call's `fields` and `updateFields` can then use the name |
| `createDefaults` | Values `create` gives a field the call does not set |
| `privateNames` | Folder or host names that must not leave in text. The preview flags them, as it flags local paths |
| `environment` | The Jig environment for every call. Default `external` (reads run, writes ask). Never `local` |
| `timeoutSeconds`, `searchTimeoutSeconds` | 5 to 120; defaults 30 and 60 |
| `me` | Who "me" is when the site does not answer `GET /myself`: an account id (Cloud), or a user name or key (Data Center) |
| `othersComments` | `true` lets `edit_comment` and `delete_comment` change other people's comments. Default `false` |
| `commentSearch` | `auto` (default), `scriptrunner` or `read`: how `search`'s `commented` filter finds issues |

### `auth`

| Form | For |
| --- | --- |
| `{ "email": "you@example.com", "token": "pass:work/jira-token" }` | Jira Cloud: an API token, sent as Basic authentication |
| `{ "token": "pass:work/jira-pat" }` | Jira Data Center: a personal access token, sent as a Bearer token |
| `{ "oauth": "cmd:jira-oauth", "cloudId": "…" }` | OAuth 2.0: a token printed by a declared command. `cloudId` routes through `api.atlassian.com` for Cloud |
| `{ "transport": "corp" }` | A transport or [relay](../../docs/relay-protocol.md) that holds the session. The tool sends no credential |
| `{ "signIn": "<name>" }` | A sign-in service the host registered, which supplies each request's headers |

Every token is a secret reference. A token written into the section is refused and never repeated. A person's `auth`
replaces a company's whole, and `privateNames` add up.

## Writes and previews

- **Rendered previews.** The question shows the facts (issue, action, fields) and the plain text. "Look in browser"
  shows the wiki markup rendered as HTML. The source is escaped before it is converted, and links are limited to
  `http`, `https` and `mailto`.
- **Pointers.** Local paths and `privateNames` in outgoing text are flagged in the preview.
- **What was approved is what is sent.** `preview` and `execute` build the same plan. Its SHA-256 fingerprint
  covers the request and what the person relied on (the old comment text, the status). A difference refuses the call,
  "changed since the preview", and nothing is sent. `get` the issue again, then retry.
- **Sent once.** After a lost reply the issue is read once, and the result says what that read shows.
- **Your comments only.** `edit_comment` and `delete_comment` touch only your own comments, unless `othersComments`
  is `true`.

Plain `http` is refused, and redirects are not followed.

More: [EGM.md](EGM.md) and [skills/jira/SKILL.md](skills/jira/SKILL.md).
