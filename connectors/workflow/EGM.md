# connectors/workflow

## Overview

`@clawdbuilder/jig-workflow`: the `workflow` tool, which takes a ticket through the stages of a workflow file, decides
each exit condition from evidence it records, and writes the holds every Jig judgement enforces, as a `ConnectorModule`
that any host of [`packages/runtime`](../../packages/runtime/EGM.md) can register. It knows no agent.
See [README](README.md) for the workflow format, conditions, holds and configuration.
Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- `createWorkflowConnector()`: the connector (`name` `workflow`, tool `workflow`, section `workflow` with
  `union: ["folders", "disabled"]`, `skillsDir` `skills/`). `register(api)` keeps that runtime's API, registers the gate
  `workflow`, guards the folders of workflow files with `config.addProtectedPaths`, and listens for
  `JIG_EVENTS.reviewApproved` (`review-approved.ts`). A second runtime is refused.
- `recordReviewApproval(jig, payload)`: a branch approval from the review page with exact commits in `covered` is
  recorded as `state.reviews[root] = { head, at, summary }` in every workflow that binds a covered repository (only the
  event's ticket, when it names one), then the holds file is written again. Any other payload changes nothing.
- **Conditions** (`CONDITIONS`, a closed list): `notes-updated`, `plan-approved`, `tests-pass-at-head`, `review-done`,
  `pull-request-open`, `checks-pass`, `pull-request-merged`, `ticket-closed`, `scenarios-pass`, `you-approve`. Repository
  conditions are decided for each bound repository (`REPOSITORY_CONDITIONS`: the tests, review, pull request and checks
  ones, and `pull-request-merged`); of those, `tests-pass-at-head`, `review-done` and `checks-pass` belong to one commit
  (`HEAD_CONDITIONS`, written with `metAt`). `ticket-closed` is about the ticket. `checks-pass` needs at least one
  succeeded check and nothing failed or pending; skipped and neutral checks are counted in `checks.skipped` and shown
  apart, and all-skipped is not met. `scenarios-pass` still decides only from plan approval, the scenario hash and the
  result; scenario records keep optional `source` and `heads` shown in `status` (`agent reported at <commit>`,
  `(HEAD moved since)`, `source not recorded`), with waivers shown as `waived`; old records without them read.
- `WORKFLOW_VERSION`, `recordReviewApproval`, `validateWorkflowSection`, `settingsFrom`, `parseWorkflow`, `CONDITIONS`, `parsePlan`,
  `chooseJava`, `ACTION_NAMES`, `TOOL_NAME`, `GATE_NAME`, and their types. `parseWorkflow` returns `warnings` beside a
  valid workflow: a last stage with exits loads, never runs those exits, and gets the migration message naming the empty
  final stage to add. `loadWorkflows` carries warnings beside failures in `Loaded`, `list` and `status` show them, and
  `advance` at that stage answers `not done: <warning>` with `done: false`. A stage's optional `models` is 1 to 20
  distinct patterns (1 to 200 chars of `[A-Za-z0-9._:/@*-]`, at most 5 `*`); an empty list or one on the last stage
  is refused. `status` and `describeStage` (start/advance/back replies) and the advance preview show
  `Models for this stage: ...`.
- **Actions** (`usesFolder: true`, so the gateway adds `dir`; `sequential`): `list`, `status` (reads: files and git, `gh` for pull requests, one GET for the ticket's status); `start`
  (`always: "ask"` with `replace`), `bind`, `unbind` (`always: "ask"`), `submit_plan` and `review` (`always: "ask"`, review screen), `test`
  (`atLeast: "ask"` when no sandbox can run it or a `tests` entry is `outside`, so session allow and user rules apply), `scenario`, `waive` (`always: "ask"`),
  `advance` (`always: "ask"` when the stage lists `you-approve`), `back`. All local writes.

## Layout

- `next-steps.ts` summarizes the current stage's missing evidence in a ticket's `status` reply. It consumes
  condition results and the following stage's metadata without making calls. `data.nextSteps` contains the same
  advice as the text. `data.coverage` groups the approved stage's scenario numbers, when evaluated as an exit.
  Neither field participates in approvals, holds, recorded evidence or the decision to advance.
- The tool: `connector.ts`, `tool.ts` (classify, preview, execute), `schema.ts`, `planned.ts` (plan, preview, run).
- Actions: `actions-read.ts` (list, status), `actions-start.ts` (start, bind, unbind), `actions-plan.ts` (submit_plan,
  scenario, waive), `actions-checks.ts` (test, review), `actions-stages.ts` (advance, back).
- Decisions: `definition.ts`, `load.ts`, `plan.ts`, `conditions.ts`, `holds.ts`, `gate.ts`.
- `onStart`: `on-start.ts` (parsing a stage's calls, the placeholders and filling them) and `on-start-run.ts` (making the
  calls and writing what they came to).
- Facts: `store.ts` (state files and `updateState`), `lock.ts` (state and holds locks), `ticket.ts` (the ticket folder), `repos.ts` (git), `forge.ts` (`gh pr view`),
  `ticket-status.ts` (the ticket's status from the issue tracker), `tests.ts` and `java.ts` (test commands and the JDK
  for Gradle), `config.ts`, `work.ts`, `values.ts`.

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,policy,runtime}` and `node:` modules. No Pi, no MCP, no other
  connector. The hook bundle never takes this package on.
- **The ticket's status is read through Jig's HTTP, from another connector's section, without importing it.**
  `ticket-status.ts` reads `jig.config.section("jira")` as data, as `forge.ts` reads `git`'s, and sends one GET with
  `jig.http.request`, naming where the credential comes from (a secret reference, a sign-in service or a transport from the
  section's `auth`). Jig reads the credential and sends the request: this connector never holds a value, and refuses a
  section whose `auth` is not a reference, a name or a transport. It is a read, bounded to 10 s (a locked secret store
  included), and never asks the person. It copies the section's few auth shapes (the jira connector's `http.ts`): change
  both together. With no `jira` section nothing is sent and `ticket-closed` is not met.
- **`ticket-closed` is met only by a read that worked.** The stored `ticketStatus` keeps the last `name` and `category`
  with the time they were read; a failed read adds `error` and keeps them for the workbench, but the condition is not met
  while the latest attempt failed. The category's key is compared, never the name.
- **A stage's `onStart` calls are not made here.** `on-start-run.ts` hands each to `jig.calls.run` after the new state is
  written, so the runtime judges, asks, runs, cleans and records them with the origin `workflow`; this connector holds no
  credential and no rule for them. A call that is refused, declined, fails or has a missing value is reported and kept in
  `state.onStart`; none undoes the move or stops the next call. A placeholder is `{ticket}` or `{values.NAME}`, checked
  when the file is read; `{{` and `}}` write a brace. A file only names calls: the person's rules decide which run.
- **A merge stands.** `pull-request-merged` is not a condition about HEAD. A merge read for the ticket's branch is not
  replaced by a reading of another branch with no merge (the person went back to `main`).
- **No claim of the agent's counts.** Every condition is decided from a record this connector made (a test run, an
  approval through Jig's question) compared with the repository or the plan as it is now: a test or review result
  belongs to a full commit, a plan approval to a SHA-256 fingerprint, a scenario result to the hash of its text. A test
  record says `command succeeded (exit 0)`, adds `no output` for empty output and keeps `outputLines`, the lines Jig kept from the run (the tail of a long
  one): it proves exit 0, not that tests ran. A scenario result's `source` is set by Jig from the call path (`agent` today), with `heads` the
  bound repositories' commits when recorded; these labels are shown but do not change the gate and a reported pass is not
  a verified current deployment.
- **What the person approves is what runs.** `execute` plans again and refuses (`RefusedError`) when the fingerprint
  differs from `call.seen`, or when an action that needs a yes was not asked.
- **Holds are cross-process.** `holds.ts` writes `<stateDir>/workflow-holds.json` (policy's `WorkflowHoldsFile`) after
  every change and on `status`; `@clawdbuilder/jig-policy`'s `checkWorkflowHolds` matches calls against it in every
  `evaluateOperation`, and the gate uses the same function. Commit-bound conditions carry `metAt`, so a moved HEAD
  brings a hold back without this connector running. The `workflow` tool is never held. The same file carries
  `models` for every active workflow whose current stage lists models, even one with no holds, including entries with
  no bound repository (the ticket still matches); the list is left out when no stage has models. `syncHolds` still
  returns only the holds, and publishes holds and models together under the holds lock so an overlapping refresh cannot
  restore an earlier stage's limits.
- **Optional new state fields**: test `outputLines`, scenario `source`/`heads` and check `skipped` are optional, so a
  state file written before them still reads.
- **Protected state**: the state folder's `workflows/` and `workflow-holds.json` are guarded by the policy's defaults;
  the workflow folders by `addProtectedPaths` here and by `evaluateOperation` for the hook. Files are private (0600 in
  0700 folders) and replaced through a rename. The ticket folder is the agent's to write.
- **State and holds writes are coordinated across processes.** `updateState` changes a ticket's `workflow.json` under
  `workflows/<KEY>/.lock` (O_CREAT|O_EXCL, 0600, pid/time; dead-pid or old locks are taken over; a state lock still busy
  after a few seconds fails with "call it again"). The lock is held only for synchronous file work: network reads, test
  runs, git calls and people's answers happen before it. Every writer goes through it or `withStateLock` (`start` archives
  and writes a replacement under the same lock after checking the state is the one planned against; moves check the stage
  they were planned from). `saveReadings` rereads inside the lock, skips a ticket whose `startedAt` or `workflow` changed,
  merges only `pullRequests` entries and `ticketStatus`, never replaces a newer `at`, and leaves stage, history, tests,
  reviews, scenarios and `onStart` from disk. `syncHolds` computes and writes under `workflows/.holds.lock`; its compute
  is `live: false` (files and git only), so the last publisher uses the latest states, and its asynchronous wait lasts
  about a minute so a slow publisher does not fail an action whose state is already written. Raw `writeState` callers
  outside these locks (tests, and the history archive file) are not covered; readers see whole files through the rename.
- **Programs** run only through `jig.exec.git` and `jig.exec.run` (`gh` with the `git.accounts` credential; `/bin/sh` for
  tests outside a sandbox, after approval) or `jig.sandbox.run`.
- **No state between calls**: settings, workflow files and state are read on every call.

## Side effects

Writes the ticket folder (on `start`), the state files and the holds file; runs git, `gh` and test commands; may add a
worktree (`bind` with `worktree`). `status` (and `advance`, from a stage that needs `ticket-closed`) sends one HTTPS GET
to the `jira` section's site through `jig.http.request`. Makes the `onStart` calls of the stage a ticket enters, which may write anywhere the person's rules let those tools write. Emits `JIG_EVENTS.stageDone` on `jig.events` for each start, advance and back, and
sets the session's ticket (`setTicket`). Listens for `JIG_EVENTS.reviewApproved` and writes the state and holds files
when it covers a bound repository.

## Verification

- Run: `node --test connectors/workflow/test/*.test.ts` (real git; `gh` and the sandbox are made up)
- Run: `npm run check`
- Not run by any test of this folder: a real `gh` against GitHub, a real Jira (its answer is made up, and so is Jig's
  HTTP), or a real sandbox.
