---
name: jira
description: Jira issues (jira tool) in wiki markup - get, search, comment, update, transition, link, create. Use when the user names an issue key, or asks to search, comment on, move, update or create an issue.
---

# Jira work

Use the `jira` tool for every Jira operation, on Jira Data Center or Jira Cloud. Reads run at once. Every write shows the
person a preview and asks first; the preview can be opened as a page that renders the text the way Jira will show it.
`delete_comment` cannot be undone.

Reads: `get`, `search`, `comments`, `transitions`, `changelog`, `attachments`, `assignable`, `find_field`, `link_types`.
Writes: `create`, `comment`, `edit_comment`, `delete_comment`, `transition`, `update`, `link`, `unlink`.

```json
{"action":"get","key":"PROJ-123"}
{"action":"comment","key":"PROJ-123","text":"Checked staging: order 123 now completes."}
```

## Read before you write

- `get` the issue first: its fields, description and latest comments. Use `comments` when the thread is longer, and `transitions` before moving the issue.
- Results cut a description at 4,000 characters and a comment at 1,500. Before you rewrite a description or a comment, read it whole with `full: true`, or the rest is lost.
- A person is given to `update` or `create` by the id that `assignable` shows (`assignable` takes an issue `key`, not `project`). A custom field is found by name with `find_field`; give it to `update` by name or id.
- After a change, read it back with `get` (add `include` for a custom field) and compare it with what you meant.

## Previews, changes and refusals

- Check the preview's facts and text before the person answers. Do not retry a call the person declined.
- "changed since the preview" means the issue or the comment changed while the person was reading, so nothing was sent. Read the issue again, then run the write again for a new preview.
- If a write's reply is lost, the tool reads the issue once and says whether it happened. Believe it, and ask before running a write it says did not happen. A write is never sent twice.

## One transition at a time

- Call `transitions` and use the exact transition name (or its id). The name of a status is not a transition name: "Done" may be the status, and "Resolve Issue" the transition.
- Move once, read the new status in the result, and only then decide on the next move.
- To reach a status without caring where the issue is now, give `to` (the status name) instead of `transition`, and `via`
  (statuses it may pass through, such as `["Open"]`). It does nothing when the issue is already in `to`, takes the
  transition to `to` when there is one, and otherwise goes through the first `via` status that is available and tries
  again. It enters no other status, and not one the issue has already been in. The preview shows the first step; if it
  stops short, the result says where.

## Comments and descriptions

- Short and factual. Start with the answer in one or two sentences, then the evidence: what was checked, where and when (times in UTC), and the numbers.
- Anyone should understand it at the first read. Short sentences, everyday words, issue keys written out. Facts that a reader compares go in a table.
- Never paste a local path (`/home/...`, `~/...`, `./script.sh`), the name of your notes or working files, or a folder only you can open. Readers cannot follow them. Put the rows that matter in the text, or ask the person to attach the file and refer to it as `[^name.csv]`.
- Never paste a secret, a token, a password or a customer's personal data.
- The preview flags local paths and private names. Rewrite the text instead of approving it.

## Wiki markup

Text in Jira fields is wiki markup, not Markdown. `**bold**`, backticks, `# Heading`, `[text](url)` and code fences show up literally.

| Write | You get |
|---|---|
| `h3. Heading` (`h1.` to `h6.`) | a heading |
| `*bold*`, `_italic_`, `-strike-`, `+underline+`, `{{monospace}}` | marks |
| `* item`, `** nested`, `# numbered` | lists |
| `[text\|https://example.test]`, `[https://example.test]` | a link (http, https and mailto only) |
| `[~accountid:ID]` on Jira Cloud, `[~username]` on Data Center | a mention |
| `{code:java}...{code}`, `{noformat}...{noformat}` | a block, kept as written |
| `{quote}...{quote}`, `bq. a line` | a quote |
| `{panel:title=Next steps}...{panel}` | a panel |
| `{color:red}text{color}` | a colour |
| `\|\|Name\|\|Value\|\|` then `\|a\|b\|` | a table |
| `----`, `\\` | a rule, a line break |

- `{` and `}` open macros, even inside `{{ }}`. Write a placeholder as `<name>`, or put text with braces in `{code}`.
- A line that starts with `*`, `#` or `-` and a space is a list item.
- A `|` ends a table cell, except inside a `[link]`.

## Creating issues

- `create` needs `project`, `type` and `summary`. Ask the person for any value you would have to guess, such as the components or the priority.
- The preview shows every field with its final value and the possible duplicates. If one looks like the same issue, tell the person instead of creating another.
- The person may have listed their projects. A `create` for another project is refused with the list; use one of them.
- Other fields go in `fields`, by name or id.
- The person may have defaults for some fields. The preview marks them `(from your defaults)`; do not set those fields again unless the person wants a different value, and say if a default looks wrong for this issue.

## Searching

- `search` takes JQL, such as `project = PROJ AND status = "In Progress" ORDER BY updated DESC`. With no `jql` it looks in the listed projects, newest first, and the result names the query it ran; with none listed, a search without `jql` is refused.
- To get the next page, pass the `page` value the result gave. `include` adds fields by name or id.
- JQL has no "commented by". To find the issues a person commented on, use `commented: {by, from?, to?}` on `search` (without `limit` or `page`, which do not apply with `commented`), not the Participants field and not one `comments` call per issue. `by` is `"me"` or an account id, user name or email; `from` and `to` are days (`2026-10-01`) on the person's own clock, both included. Narrow `jql` (project, component, status or date range) so at most 500 issues match; a bigger set is refused with advice.
- The result lists each match with the ids and dates of the comments, not their text. Read a text with `comments`. If it lists issues whose comments could not be read, say so; do not treat them as having none.
- A note under a result about `labels != x` means that clause also drops the issues with no labels. Use `(labels is EMPTY OR labels != x)` if those should stay.

## Updating fields

- `update` sets only the fields that are allowed. If one is refused, the message lists the ones that are.
- Give a list field its whole new value in `fields`: `labels` replaces the labels.
- To add or remove one value and keep the others, use `update` instead of `fields`: `{"labels": [{"add": "a"}, {"remove": "b"}]}`. Adding a value that is there changes nothing.

## Links between issues

- Call `link_types` for the names and phrases. `link` reads "key <phrase> to": `key: "PROJ-1"`, `to: "PROJ-2"`, `linkType: "blocks"` makes PROJ-1 block PROJ-2. The other phrase (`is blocked by`) turns it round.
- Check the direction in the preview: it says what each issue reads and which one Jira gets as outward.
- `unlink` takes the two issues; give `linkType` when there is more than one link between them. Read the issue's `Links:` first, so you remove the one meant.
- A link that already exists is refused. Report it and stop.

## Setup and sign-in

- The tool needs the `jira` section of `jig.json`: `site` (https) and `auth`. If a call says Jira is not set up or its settings have a problem, repeat that line to the person. Do not edit `jig.json` yourself.
- Sign-in is one of: an email and API token (Cloud), a personal access token (Data Center), an OAuth token command, a company sign-in service, or a transport or relay that holds the person's session (such as a browser session cookie). The settings hold secret references, never the secrets.
- A 401, or a redirect to a sign-in page, means the sign-in expired or is wrong. Ask the person to sign in again or renew the token. A 403 means the account lacks permission. Never ask them to paste a token or a cookie into the chat, and do not call Jira another way.
