# packages/policy

## Overview

`@clawdbuilder/jig-policy`: Jig's policy engine. It judges one operation from its arguments and keeps nothing between calls, so
a hook or a gateway can load it for a single call. It knows no agent. It sits on
[`packages/protocol`](../protocol/EGM.md). Parent: [root](../../EGM.md).

`jig-core`'s `redact.ts` and its kit's `action-names.ts`, `role-policy.ts` and `runs-later.ts` re-export from here, as does the
gate in `jig-agents`' `role-gate.ts`. `jig-core` still has its own `paths.ts`, `environments.ts`, `config.ts`,
`protected-paths.ts`, `classify.ts`, `decide.ts` and `records.ts`, so a fix to that logic has to land in both places until
`jig-core` calls this package.

## Interface

One entry point, `src/index.ts`, which names every export.

- **One call**: `evaluateOperation(op, context)` (`evaluate.ts`) runs the protected paths, classification, the decision, the role
  policy and the configuration check. It never throws: a call it cannot judge is denied.
- **Agent profiles** (`agents-config.ts`): `checkAgentsSection` validates the `agents` section's shape and each
  `agents.<agent>.configDir` (absolute or `~/`; pi and opencode accept only `configDir`), and
  `configuredAgentConfigDir(jig, agent, home)` reads the merged folder from extended files and the person's own
  `jig.json` (for any agent; the adapters use it for setup and doctor).
- **Configuration**: `loadPolicyConfig({ file, text?, maxDepth?, additions? })` (`extends.ts`; checks in `config-parse.ts`) follows
  `extends`. `text` is the person's own file as it would be written, read in place of the file's content, so a workbench
  save can be checked before it is written. `additions` is what code adds, such as a connector: checked like an extended file, weaker than every file, the
  earlier addition's rules first; it can turn a secret backend on, on top of the files' or the default, and never off.
- **The `sandbox` key** (`sandbox-config.ts`): `parseSandbox`, `mergeSandbox` and `defaultSandboxConfig` give
  `LoadedPolicyConfig.sandbox` (`enabled`, `required`, `allowWrite`, `denyRead`, `denyWrite`, `network`, `llmAuth`,
  `env.keep`, `programs`); `normalizeDomain`, `domainMatches`, `SANDBOX_NETWORK_ORDER`, `SANDBOX_LLM_AUTH_ORDER`,
  `programProblem` and `collectSecretReferences` (the `env:` names a sandboxed shell must not see) are what jig-sandbox
  builds on. `llmAuth` is `proxy` (default), `scoped-credential` or `direct`, and a `proxy` floor in an extended file
  cannot be loosened by your own file.
- **Judging**: `classify`, `classifyOperation` (`classify.ts`); `decide` (`decide.ts`; a `Rule` may name an `origin` (`agent`, `workflow` or `person`), and
  `PolicyEvalContext.origin` is who made the call, default `agent`: a rule with an origin matches only that one, and
  `sessionKey` keeps a session yes apart for each non-agent origin); `matchShipped`, `SHIPPED_RULES`
  (`shipped-match.ts`, `shipped-rules.ts`: forge writes with `gh` and `glab` are refused, and `jig` or `jig-v2` with
  `serve`, `daemon`, `ui` or `watches`, and `work`, `runs stop` or `runs resume`, asks a person, since a workbench address can
  answer approvals, a daemon outlives the session, an agent must not start agents, and `jig watches` shows and changes the watches
  of every session (`runs list` and `runs show` do not ask); a rule's `valueFlags`, such as `--config-dir`, are flags whose next word is not a subcommand); `buildEnvironments` (`environments.ts`).
- **Paths**: `defaultProtectedPaths`, `stateFolderPaths`, `earlyStateSecretFolders` (the secret state folders a sandbox
  must find in place, `daemon`, `watches` and `run-streams`) (`protected-defaults.ts`); `checkOperationPath`, `mergeProtected`
  (`protected-paths.ts`; path reading in `path-forms.ts`); `RUNS_LATER` (`runs-later.ts`). The state folder's guarded names
  (no file tool writes them, in every host, with no connector loaded) include `review` (the registered passkeys and the
  reviews), `approvals` (the workbench's questions and answers): a file the agent wrote there could stand in for the
  person's yes), `runs` (the daemon's run list) and `settings-history` (the copies of `jig.json` the workbench makes before it changes the file). Reads stay allowed. Its secret names (no file tool reads or writes
  them, and the OS sandbox hides them) are `mask`, `mask-keys`, `previews`, `daemon` (the daemon's control socket and
  token), `watches` (watch state, never masked) and `run-streams` (what each agent the daemon started wrote and was given:
  its transcript and prompt, never masked, so one ticket's agent cannot read another's).
- **Locks** (`locks.ts`): a company file's top-level `locks` list (`parseLocks`: sections or dotted paths; only an extended file may
  have one). `lockProblems` finds what the person's own file breaks (a value at or under a locked path, a `null` at or above
  it, a parent that replaces the company's whole, a sibling that takes the place of a choice), and `lockOf` says which lock covers a
  path. `REPLACED_WHOLE` and `CHOICES` say how each connector's section is laid over a company's; `adapters/claude-code/test/lock-tables.test.ts`
  holds them to the built-in connectors' rules. A lock stops a set, never a removal, and locks add up across extended files.
- **Folders**: `configDir`, `resolveConfigFile`, `stateDir` and the private file writers (`paths.ts`).
- **Workflow holds** (`workflow-holds.ts`): `readWorkflowHolds(stateDir)` reads `<stateDir>/workflow-holds.json`
  (`WORKFLOW_HOLDS_FILE`, written by `connectors/workflow`), and `checkWorkflowHolds(op, ctx)` matches an operation
  against it: file writes, shell commands (`cd`, `git -C`, `sh -c` followed) and tool calls inside a hold's bound
  repositories. `evaluateOperation` runs it after the role policy (`finalSource: "gate"`). `headOf(repo)` reads a HEAD
  from git's files for holds met at a commit (`metAt`); `workflowFolders` names the guarded folders of workflow files.
  The file may also hold `models: StageModels[]` (`ticket`, `workflow`, `stage`, `allowed`, `repos`): `stageModelLimits`
  selects the entries whose bound repositories contain the session root (links followed) or whose ticket matches (no
  file: []), and `stageModelProblem` refuses a model unless every selected limit allows it, matching patterns against
  the raw id and `normalizeModel(id)` with a linear split-`*` matcher (undefined model refused when any limit exists).
  Model entries are checked as strictly as holds: 1 to 20 distinct patterns of 1 to 200 chars with at most 5 `*`, up
  to 1000 entries, absolute repository paths, `TypeError` when wrong; a file without `models` stays valid.
- **Also**: `SECRET_ENV_VARS` and `isSecretEnvVar` (`secret-env.ts`), role policy and gate (`role-policy.ts`,
  `role-gate.ts`), `createRedactor` (`redact.ts`), record lines
  (`records.ts`: calls, decisions and `settingsRecord` for a change of `jig.json` from the workbench; every line's header takes `runId` from `$JIG_RUN_ID` and `ticket` from `$JIG_TICKET` (canonical; a
  ticket the caller names wins), `parentSession` and `agentRole` from `$JIG_PARENT_SESSION` and `$JIG_AGENT_ROLE`, each
  only when it has its shape; `runIdOf` and `ticketOf` read the first two), renamed actions (`action-names.ts`).
- **Usage** (pure arithmetic over records, no I/O): `usage-prices.ts` holds `DEFAULT_PRICES` (dollars per million tokens by model, with Haiku's
  long-prompt tier), `normalizeModel` (a provider prefix, a region, `-v1:0`, `[1m]`, `-global` and a date taken off), `readPriceOverrides` and
  `usagePricesOf` (the `usage.prices` section of `jig.json`: each field a non-negative finite number, at most 200 models, a company's
  default under yours; a problem names a key and never a value), `priceTable` (an exact name wins, then the normalised one; an override
  adds to or replaces a default and never removes one), `costOf`, `priceTokens` and `costFor` (an agent's own cost when it is more than
  0, else the table's, else marked unpriced). `usage-report.ts`: `turnsToCount` (a message once, the later line; a daemon's `runTotal`
  line left out when its session or run has a line for each message) and `aggregateUsage(records, { month, table })`, the `UsageReport`;
  a turn marked `priced: false` is priced again with the table it is given.
- **Git rules** (the `git` section's naming and protection rules, pure): `git-templates.ts` parses a template (`{ticket}`
  `{number}` `{word}` `{words}`, `[ ]`, `...`) and compiles it to a `RegExp`, says it in a sentence (`describeFormat`) and makes
  names that pass and names that fail (`sampleName`); `git-rules.ts` reads the section (`readGitRules`: a template object or a custom
  pattern string for `branchName`, `commitMessage` and `prTitle`, plus `ticketKeys` and `protected`, with the problems by key
  and never a silent pass), `ruleAllows`/`ruleRefusal`/`ruleBreach` judge a text and say why in words, `explainGitRule` is what the
  workbench shows while a rule is typed, `gitRuleProblems` and `gitSectionProblems` are what `jig doctor`, the connector and
  a save check, and `layerSection` lays a company's section under yours as the runtime does; `git-accounts.ts`
  (`validateAccounts`, moved from the runtime so the CLI can use it). **Enforcement** is `git-enforce.ts`
  (`checkGitRules(op, ctx)`, run by `evaluateOperation` after the workflow hold as a gate, `PolicyEvaluation.gitRule`):
  `shell-walk.ts` (`walkShell`: `cd`, `pushd`, `git -C`, `sh -c` and heredoc-aware substitutions, shared with the workflow
  holds), `git-commands.ts` (a tokenizer that knows what the shell fills in, and the intent of each git command: commit,
  create, delete, rename, switch, push, advance) and `git-files.ts` (a repository's `HEAD`, refs and worktree links read
  from git's own files). It judges only an agent's shell commands, asks where a message or name cannot be seen, and
  never throws.
- **Git settings** (`git-settings.ts`): `isDangerousGitSetting` and `refusalFromList`, the one list of repository git
  settings that run a program or redirect a remote. Pure; the runtime and the daemon read the configuration and ask.

## Invariants

- **One dependency**, `@clawdbuilder/jig-protocol`. No npm package.
- **`src/` imports only** its own files, the protocol, and `node:crypto`, `node:fs`, `node:os`, `node:path`, `node:url`. Never
  `node:http`, `node:https`, `node:net`, `node:child_process`, `marked`, MCP or Pi (`boundaries.test.ts`).
- **No agent's names.** Advice says `agentName` (default `the agent`). What one agent alone must protect comes in as
  `extraPaths` or `extraProtectedPaths`.
- **Strict when unsure.** In `evaluateOperation`, `hasUI` and `sandboxActive` default to false, the shipped rules are on, and
  a configuration with a problem lets only reads go on. The loader leaves out a wrong entry and keeps the valid ones.
- **Only tighter.** Shipped rules, the role policy, the workflow holds and the configuration check never loosen a
  decision. A holds file that is there and cannot be read denies every call that is not a read. A rule that names
  `bash` covers every `shell.exec`. A classification rule cannot turn a file write or a shell command into a read.
- **What `extends` cannot loosen**: production stays production, a mask stays on, protected paths and mask fields add up,
  and no rule lowers the floor. In `sandbox`: `denyRead`, `denyWrite` and `deniedDomains` add up, the network mode and
  `llmAuth` are the strictest any file says, an extended file's `allowedDomains` is a ceiling, `required` locks `enabled`,
  and only your own file may say `enabled: false`, `env.keep` or `programs`. Breaking one is a problem, so callers fail
  closed.
- **What your file can override**: `rules` and `classify` are first match wins with yours first, so yours can loosen an
  extended one above the floor (a classification rule of yours can move a call out of an environment a company one put it
  in). Secret settings, other than turning a backend off in an extended file, and sections are defaults.
- **The origin is the caller's, not the call's.** `evaluateOperation` takes it from its context, never from an operation's
  input. It only picks which rules match, so no rule with an origin lowers the floor: the same checks run for every origin.
- **A key the engine does not know is a section**, never a problem, so that a connector may have one. A misspelled policy
  key is therefore not reported here.
- **The shipped rules are a pointer, not a sandbox**: a script file, an alias or a command built from variables is not seen.
- **Records hold no arguments or output**: each line is built from named fields.
- **Prices only add.** `usage.prices` can give a model a price and change one, never take a default away, and every number is validated
  before it is used; nothing in the table names a company.
- **Type-erasable TypeScript**, an explicit barrel (no `export *`), and shipped inside the root package (`dependencies` and
  `bundledDependencies`, at this package's exact version).

## Side Effects

- Reads `jig.json` and the files it extends; reads folder entries and links to match paths; reads the workflow holds
  file and, for a hold met at a commit, the repository's `HEAD` and refs; for the git rules, the repository's `HEAD`, refs,
  worktree links and a `-F` message file inside the repository (small files only).
- Writes only when a caller asks: the private file helpers, `writeRecord` and `cleanupRecords`.
- No network, no child process.

## Verification

- Run: `npm run test:engine` (these tests, in a process that cannot load Pi).
- Run: `node --import ./test/support/host.mjs --test plugins/jig-core/test/boundaries.test.ts plugins/jig-core/test/surface.test.ts test/package.test.ts`
- Run: `npm run check`
