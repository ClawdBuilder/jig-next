# connectors/git-forge

## Overview

`@clawdbuilder/jig-git-forge`: Jig's first native v2 connector. It brings the `git`, `pr` and `release` tools for GitHub
(through `gh`), GitLab (through `glab`) and remote git over SSH/HTTPS as a `ConnectorModule` that any host of
[`packages/runtime`](../../packages/runtime/EGM.md) can register. It knows no agent. See [README](README.md) for usage
and configuration. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- `createGitForgeConnector()`: the connector (`name` `git-forge`, tools `pr`, `release` and `git`, section `git`,
  `skillsDir` `skills/`). Make one for each runtime: `register(api)` keeps that runtime's API for the previews, and a
  second runtime is refused.
- `GIT_FORGE_VERSION`, `validateGitSection`, `settingsFrom`, `resolveRepo(repo, cwd, jig, signal)`, `parseRemote`,
  `parseRemotePath`, `GIT_ACTIONS`, `PR_ACTIONS`, `RELEASE_ACTIONS`.
- **`git` actions**: `fetch` (external read); `push` (external write with fingerprinted preview of URL, branch, remote
  tip and commits; enforces `git.protected` and `git.branchName`, refuses force/delete, sets upstream tracking, and
  automatically matches `"git push"` workflow holds).
- **`pr` actions**: `view`, `list`, `comments`, `files`, `diff` (external reads); `create`, `edit`, `ready`, `comment`,
  `reply`, `resolve`, `review`, `merge` (external writes; the ones that send text use the review screen). There is no
  `watch`.
- **`release` actions**: `tags` (local read), `releases` (external read), `tag_create` (local write), `tag_push` and
  `release_create` (external writes).
- Both are `usesFolder` and `sequential`. Inputs are plain JSON Schema (`pr-schema.ts`, `release.ts`, `schema.ts`).

## Settings (`jig.json`)

The `git` section, the same one jig-git reads, so every key of it is accepted. These tools read `base`, `prTitle`,
`prTemplate`, `cloneHost`, `forges` and `accounts` (an ordered map, `first`). `ticketKeys`, `protected`, `branchName` and
`commitMessage` are checked here (`validateGitSection` asks the policy package's `gitSectionProblems`, the one reading of a
rule, which the hook, `jig doctor` and the workbench use too) and enforced by Jig's hook on the agent's shell, not by these
tools. `prTitle` is a template or a custom pattern (`GitSettings.prTitle` is a compiled `GitRule`); a title that breaks it is
refused with the rule in words (`pr-template.ts`). An invalid section is not used at all, and the host reports why.

## Layout

- `connector.ts`, `tool.ts` (an `EngineTool` from a table, `classify` and `plan`), `call.ts` (`Call`, `Planned`, digests).
- Which repository and forge: `repo.ts`, `origin-host.ts`, `forge.ts`, `branches.ts`, `run.ts`.
- GitHub: `github.ts`, `pr-read.ts`, `pr-diff.ts`, `pr-comments.ts`, `pr-write-basic.ts`, `pr-write-review.ts`,
  `pr-merge.ts`.
- GitLab: `gitlab.ts`, `gitlab-mr.ts`, `gitlab-pr-*.ts`, `gitlab-release.ts`, `api-output.ts`.
- Releases & remote git: `git.ts`, `release.ts`, `release-read.ts`, `release-tags.ts`, `release-create.ts`. Shared:
  `pr.ts`, `diff-format.ts`, `pr-template.ts`, `sent.ts`, `checks.ts`, `kit.ts`, `accounts.ts`, `config.ts`, `names.ts`,
  `text.ts`.

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,policy,runtime}` and `node:` modules. No Pi, no `typebox`, no
  MCP, no plugin, no other connector (checked by `npm run check`).
- **No state between calls.** No module-level mutable value, no `process.cwd()`, no global `jig()`. Every lookup gets the
  call's folder and Jig API through `Call`. Only the connector instance keeps the registered API.
- **A preview never guesses a folder.** Without the call's `cwd` it fails.
- **Plan, compare, run.** `execute` plans again and refuses (`RefusedError`, "changed since the preview") when `call.seen`
  has a SHA-256 `fingerprint` that differs. A fingerprint names the target (GitHub `[host/]owner/name`, GitLab host and
  project, or `git remote get-url --push` for `tag_push`) as well as the text and the head, and `run` sends to the target
  the plan found. When a preview failed ("preview unavailable"), there is nothing to compare.
- **Merges are pinned** to the head shown: `--match-head-commit` on GitHub, `sha` on GitLab. `review` cannot approve.
- **Sent once.** A write with a lost reply is checked with one read (`sent.ts`).
- **The origin picks the forge**, never the call. An unknown host is refused before any program that signs in runs.
- **Programs** run only through `jig.exec` (`git`, `gh`, `glab`, `ssh -G`), as argument lists. A `gh` account's token is
  attached by Jig (`credential`); this code never reads it. Credentials in URLs are cut from all that comes out (`scrub`).
- **Repository files**: the only ones read are body templates, and a template found in the repository must resolve inside
  it. `git.prTemplate` is the person's own and may point anywhere.
- A `TypeError` (`InputError`) from a preview blocks the call without asking; a preview is cut to 200 characters by the
  runtime, so the template's file name comes first in "pr create needs body".

## Side effects

Reads the repository through git. Writes to the forge through `gh` and `glab`. `tag_create` makes a local tag and
`tag_push` pushes it. Nothing is written to disk by this code, and nothing runs in the background.

## Verification

- Run: `npm run test:engine` (no Pi loaded; includes `connectors/*/test/*.test.ts`: `git`, `gh` and `glab` are made up
  except in the repository lookup tests, which run real git)
- Run: `node --import ./test/support/host.mjs --test plugins/jig-core/test/boundaries.test.ts`
- Run: `npm run check`
- Not run by any test: a real GitHub or GitLab.
