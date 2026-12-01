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
- `WORKFLOW_VERSION`, `recordReviewApproval`, `validateWorkflowSection`, `settingsFrom`, `parseWorkflow`, `CONDITIONS`, `parsePlan`,
  `chooseJava`, `ACTION_NAMES`, `TOOL_NAME`, `GATE_NAME`, and their types.
- **Actions** (`usesFolder: true`, so the gateway adds `dir`; `sequential`): `list`, `status` (local reads); `start`
  (`always: "ask"` with `replace`), `bind`, `submit_plan` and `review` (`always: "ask"`, review screen), `test`
  (`atLeast: "ask"` when no sandbox can run it or a `tests` entry is `outside`, so session allow and user rules apply), `scenario`, `waive` (`always: "ask"`),
  `advance` (`always: "ask"` when the stage lists `you-approve`), `back`. All local writes.

## Layout

- The tool: `connector.ts`, `tool.ts` (classify, preview, execute), `schema.ts`, `planned.ts` (plan, preview, run).
- Actions: `actions-read.ts` (list, status), `actions-start.ts` (start, bind), `actions-plan.ts` (submit_plan,
  scenario, waive), `actions-checks.ts` (test, review), `actions-stages.ts` (advance, back).
- Decisions: `definition.ts`, `load.ts`, `plan.ts`, `conditions.ts`, `holds.ts`, `gate.ts`.
- Facts: `store.ts` (state files), `ticket.ts` (the ticket folder), `repos.ts` (git), `forge.ts` (`gh pr view`),
  `tests.ts` and `java.ts` (test commands and the JDK for Gradle), `config.ts`, `work.ts`, `values.ts`.

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,policy,runtime}` and `node:` modules. No Pi, no MCP, no other
  connector. The hook bundle never takes this package on.
- **No claim of the agent's counts.** Every condition is decided from a record this connector made (a test run, an
  approval through Jig's question) compared with the repository or the plan as it is now: a test or review result
  belongs to a full commit, a plan approval to a SHA-256 fingerprint, a scenario result to the hash of its text.
- **What the person approves is what runs.** `execute` plans again and refuses (`RefusedError`) when the fingerprint
  differs from `call.seen`, or when an action that needs a yes was not asked.
- **Holds are cross-process.** `holds.ts` writes `<stateDir>/workflow-holds.json` (policy's `WorkflowHoldsFile`) after
  every change and on `status`; `@clawdbuilder/jig-policy`'s `checkWorkflowHolds` matches calls against it in every
  `evaluateOperation`, and the gate uses the same function. Commit-bound conditions carry `metAt`, so a moved HEAD
  brings a hold back without this connector running. The `workflow` tool is never held.
- **Protected state**: the state folder's `workflows/` and `workflow-holds.json` are guarded by the policy's defaults;
  the workflow folders by `addProtectedPaths` here and by `evaluateOperation` for the hook. Files are private (0600 in
  0700 folders) and replaced through a rename. The ticket folder is the agent's to write.
- **Programs** run only through `jig.exec.git` and `jig.exec.run` (`gh` with the `git.accounts` credential; `/bin/sh` for
  tests outside a sandbox, after approval) or `jig.sandbox.run`.
- **No state between calls**: settings, workflow files and state are read on every call.

## Side effects

Writes the ticket folder (on `start`), the state files and the holds file; runs git, `gh` and test commands; may add a
worktree (`bind` with `worktree`). Emits `JIG_EVENTS.stageDone` on `jig.events` for each start, advance and back, and
sets the session's ticket (`setTicket`). Listens for `JIG_EVENTS.reviewApproved` and writes the state and holds files
when it covers a bound repository.

## Verification

- Run: `node --test connectors/workflow/test/*.test.ts` (real git; `gh` and the sandbox are made up)
- Run: `npm run check`
- Not run by any test of this folder: a real `gh` against GitHub, or a real sandbox.
