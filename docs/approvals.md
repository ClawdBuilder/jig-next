# Approvals

Jig answers every tool call with **allow**, **ask** or **deny**. This page explains which calls ask, where the
question appears, the answers a person can give, and how Jig makes sure what runs is what was approved.

## Reads and writes

Each call is classified by the environment it acts in and whether it reads or writes:

| Environment | Read | Write |
| --- | --- | --- |
| `local` (this machine) | runs | runs |
| `external` (GitHub, Jira, …) | runs | **asks** |
| a `test` environment (`staging`) | runs | **asks** |
| `production`, or any unknown name | runs | **denied** |

A call nothing classifies asks. Rules in `jig.json` can change a cell above the floor
([Configuration](configuration.md#rules)). Reads never wait for a person: listing pull requests, searching logs or
reading a Jira issue runs at once. Results from production are masked.

## Where the question appears

### The agent's built-in tools (hook)

For `Read`, `Write`, `Edit`, `Bash` and the like, the hook answers before the call runs:

- **allow**: the hook says nothing, and the agent's own permissions apply as usual;
- **ask**: the agent's own permission prompt appears, with Jig's reason;
- **deny**: the call does not run, and the agent is told why.

### Jig's tools (gateway)

A connector or upstream tool that asks is held while the gateway sends an MCP form to the agent's client:

| Choice | Answer | Effect |
| --- | --- | --- |
| Go ahead | `allow` | This call runs |
| Allow for this session | `allow-session` | This call runs, and later calls with the same tool, action and environment run without asking until the gateway stops |
| Look in browser | `look` | Opens the full preview in your browser, with the same choices as buttons |
| Don't | `decline` | The call does not run. The agent is told not to retry |

"Allow for this session" is left out when it cannot be remembered: a call that always asks, or one a gate held. For a
shell command outside the sandbox, a session allow covers that exact command only.

The form shows the preview's summary, cut to fit. "Look in browser" shows all of it: a pull request's body, a Jira
comment rendered as Jira will show it.

A client that cannot show forms gets a refusal (`no-screen`), never a silent yes. So does a closed form, an expired
one, or an answer that is not one of the choices offered.

### Agents the daemon starts

An agent `jig work` started (it has `JIG_RUN_ID`) has nobody at its screen, and Claude Code runs it with
`--permission-prompts none`. So every question becomes a refusal: the hook judges an ask as a `deny` with
`no-screen`, and its record says so instead of claiming a question was asked; the gateway, with no form to show,
refuses the same way. What such an agent may do without a person is what the rules allow. A run that needs an approval
stops at it; `jig runs show` says what it was refused, and `jig runs resume` continues it once the rules or the
ticket's state allow the call. The workbench's **Runs** view shows the same list and a run's page, and can stop a run or
reply to one that ended, when a daemon is running.

### The workbench

While the workbench (`jig ui`) is open and a passkey is registered, a gateway question goes there instead of to the
form. The call waits, and the agent's client shows "Waiting for your answer in the Jig workbench." The question waits in
the Inbox under "Approvals and reviews", with the whole preview:

| Button | Answer | Needs |
| --- | --- | --- |
| Go ahead | `allow` | your passkey |
| Allow for this session | `allow-session` | your passkey |
| Don't | `decline` | nothing |

- With no workbench open, or no passkey registered, the form asks as before. A client that cannot show forms can ask
  through the workbench instead of being refused.
- If the workbench closes while a question waits, the question moves to the form. A client without forms gets
  `no-screen`.
- A question waits up to 10 minutes, as the form does. Then it expires and the call does not run.
- A passkey is registered from a review page. It is trusted once you confirm its fingerprint where Jig asks you
  ([review](../connectors/review/README.md#approving)). The workbench and reviews use the same passkeys.
- Your agent's own permission prompts (the hook) stay in the terminal, and so do Pi's questions.
- `--no-workbench-approval` (`workbenchApproval: false`) keeps every question in the form.

How a yes is checked:

- The gateway and the workbench pass the question and the answer through private files in `<state>/approvals/`. The
  agent's file tools cannot write there.
- For each question, the gateway makes a fresh challenge for each yes. Your device signs it after it checks it is you
  (Windows Hello, Touch ID, a PIN).
- The gateway verifies the signature itself: over the challenge for that question and that answer, made on the
  workbench's own page, by a key you registered, with you verified. The workbench only passes the answer on. Nothing it
  writes approves by itself, so the workbench does not share the known limit of "Look in browser" below.
- What runs is checked against the preview, as with the form ([fingerprints](#fingerprints)).

## Calls a workflow makes

A workflow stage may list `onStart` calls ([workflow](../connectors/workflow/README.md#calls-on-entering-a-stage-onstart)).
Jig judges each one exactly as it judges an agent's call: the same floor, rules, gates, question, fingerprint check, result
cleaning and record. Three things differ:

- **Its origin is `workflow`.** Jig sets it from the tool that is making the call; nothing in a call's arguments can
  name it. Records carry it (`origin`) with the id of the call that made it (`parentToolCallId`).
- **Who asks.** With no rule, a write to `external` or a test environment asks, as for the agent: the person sees the
  same form, marked "Run by a workflow, not by the agent". A rule with `"origin": "workflow"` ([rules](configuration.md#rules))
  can allow the call without a question; the same call from the agent still asks. A rule for `agent` does not cover it.
- **"Allow for this session" is kept apart.** A yes to a workflow's call covers only workflow calls of that tool, action
  and environment, and a yes to the agent's covers only the agent's.

Nothing else is loosened. A write to production is denied whoever makes it, and a call that cannot be asked about
(no screen) is refused. The gateway has no screen of its own between two calls inside one tool call, so there a workflow's
call that would ask is refused as `no-screen` and shows as `refused` in the reply: allow it with an `origin` rule, or
use a host that asks in the session, such as Pi. A refused, declined or failed call never undoes the stage's move.

## Look in browser

The page is served by a small web server on this machine:

- it listens on `127.0.0.1` only, on a random port, from the first page until the gateway stops;
- every page address holds an unguessable key;
- every request's `Host` is checked, which stops DNS rebinding;
- an answer needs this server's `Origin` and the page's own CSRF token, compared in constant time;
- a page takes **one** answer, and expires after 5 minutes by default (at most an hour);
- every page sends a Content Security Policy with `frame-ancestors 'none'`, `X-Frame-Options: DENY` and
  `Cache-Control: no-store`;
- the preview is untrusted text. Active tags are stripped, and on a page with buttons so are styles. Jira's wiki
  markup is escaped before it is rendered, and its links are limited to `http`, `https` and `mailto`.

**Known limit:** the page address is a capability, not proof of a person. A program of the same user that can read
the browser opener's arguments could take the page's token and answer. The gateway keeps the address out of tool
results, records and logs. The OS sandbox written by `jig setup` keeps the agent's shell from reaching it. A host
that cannot rule out such a program should not treat "Look" as proof that a person answered.

## What was approved is what is sent

### Signed questions

The form's state travels through the client, so the gateway treats it as hostile. It is HMAC-SHA256 signed with a
per-process secret and compared in constant time. It is single-use, expires after 10 minutes, and is bound to the
tool, the arguments, the folder and the preview. A yes is refused if the classification, the folder or a gate's reason
changed since the question was asked.

### Fingerprints

A connector's write is planned once for the preview and again just before it is sent. Both plans get a SHA-256
**fingerprint** over:

- the target: the repository (`owner/name` on its host), the GitLab project, the push URL, the Jira issue;
- the content: the title and body, the comment text, the fields;
- what the person relied on: the head commit of a pull request, the old text of a comment, an issue's status.

If the fingerprints differ, the call is refused with "changed since the preview" and nothing is sent. Read again, then
retry. A merge is also pinned at the forge itself (`--match-head-commit` on GitHub, `sha` on GitLab).

If a preview could not be built, there is no fingerprint to compare. The question says the preview is unavailable,
and the person decides knowing that.

### Sent once

If a write's reply is lost (a timeout, a dropped connection), the connector reads the target once and reports what it
finds. It never sends the same write twice.

## Records

Every decision and every call is recorded under the state folder, with the tool, the classification, the decision and
its source. Records never hold the arguments or the output. `jig lens --only-blocked` lists what was refused or
declined.
