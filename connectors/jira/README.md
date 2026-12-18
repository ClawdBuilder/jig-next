# Jira Cloud and Data Center

Read ORDERS-12 and draft a comment with the test result. You can check the rendered comment
before the `jira` tool posts it. Both Jira Cloud and Data Center use REST API v2 and Jira wiki markup.

![Read a Jira issue, check the rendered reply and approve the post.](../../docs/assets/issue.svg)

**Check the connection.** In the workbench, open **Connections → Jira → Test connection**.
The connector reads the signed-in identity. Confirm the site and account before approving any write.
Choose the authentication method for your deployment in [settings](#settings-the-jira-section).

Package `@clawdbuilder/jig-jira` · Claude Code tool `mcp__plugin_jig_gateway__jira`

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

## Moving to a status: `transition` with `to` and `via`

`transition` takes either `transition` (a transition's name or id, from `transitions`) or `to`, the name of a status.
With `to`, the tool reads the issue's status and its available transitions, and:

- does nothing, and says so, when the issue is already in `to`;
- takes the transition that leads to `to`, when there is one (when several lead there, it asks you to name one);
- otherwise, when `via` lists statuses (at most 5), takes the first one of them that is available, and tries again, at
  most `via.length + 1` moves in all.

It never enters a status that is not `to` or in `via`, and never one in `via` that the issue has been in before (read
from the issue's changelog; a history too long to read is refused), so a ticket that is past "Open" is not moved back to
it. The question lists the path it expects, and the call stops, with what it did, at the first step it cannot take.

`update` takes `fields` (the whole new value of a field) and/or `update` (`{"labels": [{"add": "a"}, {"remove": "b"}]}`:
add or remove one value of a list field and keep the others; adding a value that is already there changes nothing).
The same field cannot be in both, and both obey `updateFields`.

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

### Further reading

[EGM.md](EGM.md) and [skills/jira/SKILL.md](skills/jira/SKILL.md).

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
