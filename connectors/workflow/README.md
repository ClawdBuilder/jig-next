# Ticket workflows and evidence

Decide what has to be true before a ticket can move on. A workflow defines the stages, the evidence
needed to leave each one and the actions to hold while the team works.

![An example workflow links research, planning, building and delivery to notes, approval, tests, review and checks.](../../docs/assets/ticket-line.svg)

**Example.** Tests passed on the payment fix, then another commit changed the retry logic.
A `tests-pass-at-head` condition needs a result for that new commit. Look at [the conditions](#the-conditions)
to see which evidence is missing.

The `workflow` tool in `@clawdbuilder/jig-workflow` evaluates the evidence and saves active [holds](#holds)
in Jig's state directory. A Claude Code hook can read a hold on a shell push while the gateway checks its own
pull request tool. Stage names and conditions vary by workflow.

## A workflow file

Put `<name>.json` in the `workflows` folder beside `jig.json` (or in a folder `workflow.folders` names):

```json
{
    "name": "feature",
    "description": "A change from plan to acceptance",
    "match": { "ticket": "^PROJ-\\d+$" },
    "branch": "feature/{ticket}",
    "stages": [
        { "id": "understand", "goal": "Write what you learn in the notes", "exit": ["notes-updated"] },
        { "id": "plan", "goal": "Write plan.md and have it approved", "exit": ["plan-approved"], "models": ["claude-opus-*", "claude-haiku-*"] },
        { "id": "build", "exit": ["tests-pass-at-head", "review-done"], "models": ["claude-sonnet-*", "claude-haiku-*"] },
        { "id": "deliver", "exit": ["pull-request-open", "checks-pass"], "tools": ["pr"] },
        { "id": "accept", "exit": ["scenarios-pass", "you-approve"], "scenarios": [1, 2] },
        { "id": "done" }
    ],
    "holds": [
        { "until": "plan-approved", "calls": ["git commit", "write", "edit"] },
        { "until": "tests-pass-at-head", "calls": ["git push", "pr create"] }
    ]
}
```

A file is checked strictly: an unknown field, condition or stage, or a duplicate stage id, rejects that file with the
key at fault, and `workflow list` reports it; the other files still load. `name` must match the file's name.

The last stage is the resting stage and must have no exits. A file whose last stage lists exits still loads, with a
warning in `workflow list`, in `workflow status` for a ticket on that workflow, and from `advance` there (`not done:
<the warning>` with `done: false`): `stage <id> is the last stage, so its exits are never checked: add an empty final
stage, for example { "id": "done" }`. The warning names the exact empty final stage to add; it is a migration message,
not a rejection, so existing tickets keep loading.

## Models for a stage

A stage may list `models`: **1 to 20 distinct patterns**, each 1 to 200 characters of letters, digits or
`. _ : / @ * -` with **at most 5 `*`**. `*` matches any run of characters, and a pattern is compared with the model's
full id and its plain name through `normalizeModel`, so `claude-sonnet-*` also matches a Bedrock id such as
`us.anthropic.claude-sonnet-5-5-20261001-v1:0`. The **last stage cannot list models** (it limits nothing), and an empty
list is an error ("name at least one model"):

```json
{ "id": "build", "exit": ["tests-pass-at-head"], "models": ["claude-sonnet-*", "claude-haiku-*"] }
```

The list is enforced by the host LLM proxy that `jig run` starts under `sandbox.llmAuth: "proxy"`. On **every**
authenticated model request the proxy reads the stage again from `<stateDir>/workflow-holds.json`, so `advance` or
`back` takes effect at the next request. A request for a model outside the list, or with any fallback in the body's
`models` list outside it, is refused with HTTP 400 before anything reaches the upstream, naming the ticket, stage,
workflow and allowed models:

```text
Jig: stage build of PROJ-1 (workflow feature) allows the models claude-sonnet-*, claude-haiku-*, and this request asked for claude-opus-5-5. Choose an allowed model and try again.
```

- A request without a model is refused whenever a stage has a limit, and a `GET` of a `/models` list is not gated.
- The connector writes `models` for every active workflow whose current stage lists models, even a workflow with no
  holds: `models: [{ ticket, workflow, stage, allowed, repos }]`. An entry with no bound repository is kept, because
  the ticket still matches. A file without `models` is still valid.
- When `jig run` does not use the model proxy and a stage limit applies at the start, it warns that the stage names
  its models and they are not enforced. When no proxy is used, a holds file that cannot be read warns too.
- **It refuses; it does not switch.** The person picks an allowed model. It does not apply outside `jig run` (a
  person who holds a provider key can start the agent directly), a subscription login cannot use the proxy, and there
  is no limit without an active workflow ticket; the last stage limits nothing.

## Calls on entering a stage: `onStart`

A stage may list `onStart`: up to 10 ordinary Jig tool calls that run, in order, when a ticket enters the stage by
`start`, `advance` or `back`. They run after the new stage is written, so a call that fails, is refused or is
declined never undoes the move, and never stops the calls after it.

```json
{
    "id": "build",
    "exit": ["tests-pass-at-head"],
    "onStart": [
        { "tool": "jira", "action": "transition", "input": { "key": "{ticket}", "to": "In Progress", "via": ["Open"] } },
        { "tool": "jira", "action": "update", "input": { "key": "{ticket}", "update": { "labels": [{ "add": "{values.releaseLabel}" }] } } }
    ]
}
```

```json
{ "workflow": { "values": { "releaseLabel": "acme-release-1" } } }
```

- Each entry has a `tool` and an `action` (non-empty names) and an `input`, a JSON object (default `{}`) that holds the
  call's other arguments. `action` is not repeated in `input`. `tool: "workflow"` is refused, and so is a call to the
  tool that is running the stage's calls.
- Strings in `input`, at any depth, may hold `{ticket}` (the ticket's key) and `{values.NAME}` (a short text of your
  own, from `workflow.values` in `jig.json`: an object of up to 50 one-line texts of at most 200 characters). `{{` and
  `}}` write a brace. Any other brace is refused when the file is read. A value you have not set skips that call and says
  so; the others run.
- **The calls go through Jig's usual path**: judged, asked about if the rules say so, run, cleaned and recorded, as an
  agent's call is, and not by this connector. Their origin is `workflow`, so a rule with `"origin": "workflow"` can
  allow them without allowing the agent the same call ([rules](../../docs/configuration.md#rules),
  [approvals](../../docs/approvals.md#calls-a-workflow-makes)). Production writes stay denied.
- The reply lists each call on one line: `ran`, `refused`, `declined`, `failed` or `skipped`, with the first line of
  what came back. The state keeps the last run: `onStart: { stage, at, results: [{ tool, action, outcome, text }] }`.
- Where nobody can be asked (a host with no screen), a call that would ask is refused, and says so.

For the Jira calls above, `transition` with `to` and `via` moves the ticket to a status whatever its starting point
(see the [jira connector](../jira/README.md)), and `update` with `add` adds a label and leaves the others.

## The conditions

| Condition | Met when |
|---|---|
| `notes-updated` | `notes.md` in the ticket folder changed since the stage began |
| `plan-approved` | `plan.md` is valid and is the text the person approved (SHA-256 fingerprint) |
| `tests-pass-at-head` | each bound repository's test command exited 0 at its HEAD, on a clean tree. The record says `command succeeded (exit 0)`, adds `no output` when it printed nothing, and keeps `outputLines`, the lines Jig kept from the run (the tail of a long one): exit 0 is the gate, and does not prove tests ran |
| `review-done` | the person approved each bound repository at its HEAD: with `workflow review`, or with their passkey in the review page (the [`review`](../review/README.md) tool's branch review) |
| `pull-request-open` | each bound repository's branch has an open pull request (`gh pr view`) |
| `checks-pass` | that pull request is at HEAD and at least one check succeeded, with none failed or pending. Skipped and neutral checks count as `skipped`, not passes, and are shown apart (`3 passed, 2 skipped`); all skipped or neutral is not met: `no check ran: all 2 were skipped or neutral` |
| `pull-request-merged` | each bound repository's pull request for the branch is merged (`gh` says MERGED). A new commit does not undo it, and a merge read earlier stands when the repository is back on `main` |
| `ticket-closed` | the issue tracker says the ticket is done: Jira's status category is `done`, whatever the status is called (Closed, Done, Resolved). Needs the `jira` section; without one it is never met, and says so |
| `scenarios-pass` | each scenario in scope (`stage.scenarios`, else all) passed with evidence, or was waived. Each pass or fail records its `source` (`agent` from `workflow scenario`; `person` and `tool` are for later routes) and `heads` (each bound repository's HEAD). `status` shows `scenario 1: passed, agent reported at abc1234`, adds `(HEAD moved since)` when a recorded HEAD changed, and shows `source not recorded` for old records; a waiver stays `waived (...)`. The gate still checks only plan approval, the scenario text hash and the result: these labels do not verify a current deployment |
| `you-approve` | the person said yes to `workflow advance` out of this stage |

## The ticket's status

For a running ticket, `workflow status` lists what the agent can prepare before a decision is needed.
For example, if scenario 2 failed and 4 is untested, the agent can trace the failure and check 4 independently.
Status keeps passes and waivers separate and flags results recorded before a change to HEAD. It suggests
`advance` only after the other exit conditions are met. A transition can trigger calls on entry to the next stage.
Check that those calls fit the request. The suggestions grant no permissions and perform no actions.

`workflow status` (and `advance`, from a stage that lists `ticket-closed`) asks Jira for the ticket's status and keeps the
last answer in the ticket's state, `ticketStatus: { at, name, category, error? }`, which `jig ui` shows on the ticket's
card (the name, and a `!` when the ticket and the work disagree). It is one `GET /rest/api/2/issue/<KEY>?fields=status`
that ends after 10 seconds and never asks the person anything.

The connector does not use the `jira` connector, and it never holds a credential. It reads the `jira` section of
`jig.json` as data (`site` and `auth`, which name a secret reference, a sign-in service or a transport, never a
secret), and Jig's HTTP reads the credential and sends the request. Without a `jira` section nothing is sent:
`ticket-closed` is not met and says Jira is not set up.

- `name` and `category` are from the last read that worked, and `at` is when. A read that fails keeps them and sets
  `error`; the next one that works clears it. A first read that fails stores nothing, and the reply says why.
- The condition is met only by a read that worked, now or the stored one: when the latest attempt failed it is not met,
  whatever the earlier reading said.
- A hold `until` `ticket-closed` is decided from the stored reading, so `workflow status` is what lifts it.

## Holds

A hold's `calls` name what waits for its `until` condition, inside the ticket's bound repositories:

- `write` or `edit`: every file write (either word holds both);
- `bash`: every shell command;
- `git push`, `git commit`, any `<program> <subcommand>`: that command in the shell, also after `cd <dir> &&`, through
  `git -C <dir>` and inside `sh -c`; `pr create` and `release create` also hold `gh`'s and `glab`'s own commands;
- any other tool, or `<tool> <action>`, such as `pr create`: that tool's calls in a bound repository.

The connector writes `<stateDir>/workflow-holds.json` whenever a workflow changes and on `status`. A condition about a
commit (`tests-pass-at-head`, `review-done`, `checks-pass`) is written with the commit it was met at, so the hold is
back the moment HEAD moves, without waiting for the next workflow call. Ticket conditions (the plan, the notes, the
scenarios) are read again at the next `workflow` call. A workflow at its last stage holds nothing. A holds file that
cannot be read blocks every call that is not a read until `workflow status` writes it again.

## The `workflow` section of `jig.json`

| Field | Default | Meaning |
|---|---|---|
| `folders` | none | More folders of workflow files: absolute, `~/...`, or from `jig.json`'s folder. A company's and yours add up |
| `disabled` | none | Workflows to leave out, by name. A company's and yours add up |
| `ticketsDir` | `$XDG_DATA_HOME/jig/tickets` | Where `<KEY>/notes.md` and `<KEY>/plan.md` are; the agent writes there |
| `tests` | by build file | A test command per repository (folder name or origin's name): a string, or `{ command, env, outside }` |
| `testTimeoutSeconds` | `900` | How long one test run may take, at most 7200 |
| `values` | none | Texts for the `{values.NAME}` placeholders of `onStart` calls: names of letters, digits, `_` and `-`, each a line of at most 200 characters. A company's and yours add up, yours winning |

```json
{ "workflow": { "tests": {
    "orders-api": { "command": "./gradlew test", "env": { "JAVA_HOME": "~/.sdkman/candidates/java/17.0.9-tem" } },
    "billing": { "command": "npm test", "outside": true }
} } }
```

Without an entry, the command comes from the build file: `./gradlew test`, `gradle test`, `mvn test`, `npm test`,
`go test ./...`, `cargo test` or `pytest`. For a Gradle wrapper the connector picks an installed JDK that the wrapper's
Gradle runs on and the build asks for (from `JAVA_HOME`, `PATH`, `~/.sdkman/candidates/java` and `/usr/lib/jvm`). An
`env` name that looks like a credential (`TOKEN`, `SECRET`, `KEY`, `PASSWORD`, `AUTH`, `COOKIE`, `AWS_*`, ...) is
refused: `jig.json` must not hold one in clear.

## Files

- `<ticketsDir>/<KEY>/notes.md`, `plan.md`: the agent's, made on `start` when missing and never overwritten.
- `<stateDir>/workflows/<KEY>/workflow.json`: the state, with the last pull request readings, the ticket's status and what
  the last `onStart` run did,
  mode 0600 in a 0700 folder, written through a temporary file and a rename. Records also keep optional `outputLines` on
  tests (the lines Jig kept from the run: the tail of a long one), optional `source` and `heads` on scenarios, and optional `skipped` in pull request check counts; files written
  before these fields still read. `start` with `replace: true` keeps the old one in `workflow-history/`.
- `<stateDir>/workflow-holds.json`: the holds in force, mode 0600.

Jig guards the state, the holds file and the workflow folders from the agent's file tools.

## Use

```ts
import { createWorkflowConnector } from "@clawdbuilder/jig-workflow";
const connectors = [createWorkflowConnector()];
```

The Claude Code plugin's gateway has it built in. The skill in `skills/workflow/SKILL.md` teaches an agent the flow.

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
