# connectors/ops

## Overview

`@clawdbuilder/jig-ops`: the `ci`, `deploy` and `runtime` tools for the services of an ops catalog, as a `ConnectorModule` that
any host of [`packages/runtime`](../../packages/runtime/EGM.md) can register. A catalog in the `ops` section of `jig.json`
describes each service once; a call names a service and an environment, and the connector finds the cluster, the
project, the release and the address. Reads run, a rerun, a trigger, a deploy and a rollback ask with the exact request or
command, and production is never written to. It knows no agent. See [README](README.md) for usage and configuration.
Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- `createOpsConnector(options?)`: the connector (`name` `ops`, tools `ci`, `deploy` and `runtime`, section `ops`, `skillsDir`
  `skills/`, `close`). Make one for each runtime: `register(api)` keeps that runtime's API for `classify` and `preview`, which get
  none of their own, registers the watch kinds `ops-ci` and `ops-rollout`, and a second runtime is refused. `close()` aborts
  every wait in flight (a `ci status` or `runtime rollout` with `waitFor`), so a stopping runtime waits for none; the runtime
  calls it from `stop()`. `options` are for tests: `now`, `sleep`, `timeoutMs`, `healthTimeoutMs`, `writeTimeoutMs`, `fetch` and `env`
  (where a kubeconfig and `ops.passEnv` are read from).
- `OPS_VERSION`, `OPS_REPLACE`, `readOps(raw)`, `validateOps(raw)`, `CI_KIND`, `ROLLOUT_KIND`, and the types `Catalog`,
  `Service`, `Environment` and `OpsOptions`.
- **`ci` actions**: `services` (a local read), `status`, `watch`, `runs`, `run`, `log` (reads at the CI host) and `rerun`, `trigger` (writes).
  `status` takes `waitFor: "finished"` and `timeoutSec` (at most 300). `watch` takes what names the run, `until` (`finished`,
  `check`, `merged`, `approved`: what a system has is `CiSystemInfo.until`), `check`, `timeoutMinutes` and `stallMinutes`. **`deploy` actions**: `plan`, `status` (reads), `run`,
  `rollback` (writes). **`runtime` actions**: `pods`, `rollout` (with `waitFor`), `watch` (a version in `waitFor`), `logs`, `events`, `health`, all
  reads. A `watch` calls `jig.watches.start` with a spec of the kind `ops-ci` or `ops-rollout` and returns its id. The input of each is plain JSON Schema (`schema.ts`), one flat object whose parameter table (`TAKES`, the
  adapters' `TABLE`) says which parameters each action takes.
- **Classification** reads the catalog on purpose, because the catalog is part of the decision (`classify` has no other way
  to know which environment a CI call acts in). It gives `{ action, environment, effect }`: `ci` reads are in the CI
  entry's `environment` or `external`, a `rerun` or `trigger` in that environment or the most restricted one of the service;
  `deploy` and `runtime` in the call's environment. Invalid input (an unknown service, a parameter the action does not take, a
  bound broken) throws `InputError`, a `TypeError` that Jig reads as "blocked, not asked". A refusal is `RefusedError` and a
  missing section `NotConfiguredError`.

## Settings (`jig.json`)

The `ops` section: `services` (each with `repo`, `ci` and `environments`, whose entries have `deploy`, `pinned`, `runtime`, `health` and
`job`), `passEnv`, `watch` and `artifacts`. A person's `services.*.ci.auth`, `services.*.ci.trigger`,
`services.*.environments.*.job.auth`, `...job.trigger` and `...deploy` replace a company's whole (`OPS_REPLACE`): each is one
choice among several, and merging two would give a mix that is neither. The check (`validateOps`, `catalog.ts`) is of the
shape only and touches no disk: where a kubeconfig, a chart or a values file lies is checked when a call is made. An
unknown field is an error, with no catalog; an error names its key and never repeats the value.

## Layout

- `connector.ts` (the module), `context.ts` (everything one connector holds: see Invariants), `onboarding.ts` (the sign-in
  methods `jig setup` offers, and the setup summary), `schema.ts` (the `Type` builder), `values.ts` (`InputError`, `NEUTRAL_CWD`,
  small helpers), `messages.ts` (sentences more than one tool says), `framing.ts` (untrusted text: `frame`, `budgeted`, the
  budgets), `files.ts` (a file a program reads as code, which the agent must not have been able to write), `catalog.ts`
  (the section, `findService`, `findEnvironment`), `watch.ts` (the `ops-rollout` kind, and the spec of a `runtime watch`),
  `watch-start.ts` (what both `watch` actions share: the times and the answer), `saved.ts` (reading a watch's spec back).
- `ci/`: `tool.ts` (`classify`, `preview`, `execute`), `params.ts` (`parseCall`), `check.ts` (every bound of a value, since the
  engine does not check a schema), `trigger.ts` (what a trigger may send), `wait.ts` (`status` with `waitFor`), `failure.ts` (what
  the outside said about a failure, apart from our words), `adapter.ts` (what a system must do, and the action
  tables), `adapters.ts` (the list of systems), `config.ts` (a `ci` entry), `services.ts`, `environment.ts`, `model.ts` (a check, and
  how checks are counted), `settings.ts` (`watch` and `artifacts`), `request.ts` and `http.ts` (a request to a CI server through
  Jig), `gh.ts` (the one place gh is started), `logs.ts`, `lost.ts` (a lost reply), `pin-line.ts` (the "Deploys" row of a trigger
  preview), `artifacts.ts`, `watch.ts` (the `ops-ci` kind), `watch-call.ts` (a `ci watch` call: its rules and the spec for each system), `watch-spec.ts` (its spec and state, checked), and one family for
  each system: `github-actions.ts`, `github-checks.ts`, `github-target.ts` (the repository and the way gh is asked), `github-read.ts` (status, runs, run),
  `github-log.ts`, `github-rerun.ts`, `github-watch.ts`; `gitlab.ts`, `gitlab-api.ts`, `gitlab-watch.ts`; `jenkins.ts`, `jenkins-api.ts`,
  `jenkins-watch.ts`; `concourse.ts`, `concourse-api.ts`, `concourse-events.ts`, `concourse-watch.ts`.
- `deploy/`: `tool.ts`, `params.ts`, `actions.ts` and `execute.ts` (plan, run, status, rollback), `plan.ts` (the plan and its
  fingerprint), `guard.ts` (what stops a deploy before anyone is asked, such as a context a production environment uses),
  `chart.ts` (where a chart comes from, and its bytes in the plan), `server.ts` (the cluster address in a kubeconfig, for the
  preview), `evidence.ts` (what a deploy leaves for the record), `methods.ts` (the list of methods), `command.ts` (what a method gives the tool), `helm.ts`,
  `kubectl-image.ts`, `records.ts` (the last deploy of each environment, kept for the session), and the pin, which is read
  only: `pin-config.ts`, `pin-read.ts`, `pin-github.ts`, `pin-status.ts`, `pin-plan.ts`.
- `runtime/`: `tool.ts`, `params.ts`, `health.ts` (a health address); `kubernetes/`: `config.ts` (the target), `kubectl.ts` (the
  one place kubectl is started, and where the kubeconfig and the environment are made), `pods.ts`, `rollout.ts`, `wait.ts`
  (waiting for a version), `logs.ts`, `events.ts`, `inpod.ts` (health inside a pod), `failure.ts` (what a failed command says).
- Outside `src/`: `skills/ops/` (the skill and its four references), `test/` (`support/` has the harness over a fake Jig
  API, fake `gh`, `kubectl` and `helm`, and fake GitLab, Jenkins and Concourse servers).

## Invariants

- **Imports**: its own files, `@clawdbuilder/jig-{protocol,runtime,policy}` and `node:` modules; no third-party package. No
  Pi, no `typebox`, no MCP, no global `jig()` (checked by `npm run check`).
- **No module-level mutable state.** What one connector holds is in `context.ts`: the API it was registered with, the parsed
  catalog (read again only when the section object changes), what was learned about the installed `gh`, the queue of CI
  writes, the kinds calls were classified in, and the signal that `close()` aborts. Two connectors, two runtimes or two
  tests never share any of it.
- **A call names a service and an environment, never an address.** The catalog gives the context, namespace, release,
  chart, workload, repository, project, job and URL. A name is a key of a `Map`, so `constructor` is only a name. Every
  bound a schema states is checked again in `parseCall`, because the engine does not validate a call against its schema.
- **Arguments, never a shell, in no folder of the agent's.** `gh`, `kubectl` and `helm` run through `jig.exec.run` with `NEUTRAL_CWD`
  (the filesystem root). `kubectl.ts` builds every kubectl command, `helm.ts` every helm command, `gh.ts` every gh one; the
  verbs are two short lists, so `delete`, `scale`, `apply`, `port-forward` and the rest are not in the code to be refused.
  Context and namespace use the `=` form, and the version is the only text of a call that reaches a command line, after
  a check that it is an image tag.
- **A program's configuration is not the agent's.** A kubeconfig (it can run a command to sign in), a Helm chart and a values
  file must be absolute and outside every folder the agent can write (`files.ts`, using the runtime's `writableFolders` and
  the sandbox's `canWrite`), or the call is invalid input. `kubectl` and `helm` get the checked kubeconfig explicitly, and the
  environment is Jig's short one plus the names `ops.passEnv` lists. A repository or OCI chart has a version, so what is
  installed is what was approved.
- **Production is never written to, and a call is checked twice.** `classify` refuses a deploy, a rollback, a rerun and a
  trigger in production; `execute` refuses it again. A deploy write is also refused when its context and namespace, or its
  release, are used by a production environment of the catalog. The kind an environment had when a call was classified is
  kept (`pinKind`) and compared in `execute` (`checkKind`): a stricter kind refuses the call and asks to run it again.
- **An untagged CI write is judged in the most restricted environment of the service**, so a pipeline that may deploy
  production meets Jig's floor instead of an "ask".
- **Reads run, writes ask.** `run`, `rollback`, `rerun` and `trigger` are writes in the environment; the rest are reads, and a
  production read is masked by Jig, so no tool sets `masksOwnResults`. In-pod health is a read that asks, only in local and
  test environments.
- **Trigger parameters are an allowlist** (`ci.trigger.parameters`: a name and an anchored pattern). Nothing is allowed by
  default, a denylist of names that change how a pipeline runs (`trigger.ts`) makes a listed name a settings error unless the
  entry says `allowDangerous`, and a value is one line of at most 500 characters with no control or invisible characters,
  shown in full in the preview.
- **What the person approved is what runs.** `preview` and `execute` plan a write the same way. The fingerprint holds the exact
  argument list or request, the state it is sent against, the server's address (CI) or the versions running now and the
  chart (deploy). `execute` compares it with `call.seen` and sends nothing when they differ. A command that was cut short is
  read once and never sent again. CI writes go through `ops.serial`, one at a time and in order.
- **Untrusted text is framed with one tag for each result.** A CI log, a check, job or stage name, pod logs, events, health
  answers, what helm and kubectl printed, a CI server's reason and a pin file's line go through `framing.ts` (the runtime's
  `untrusted.ts`), cut to a budget first. A tool makes one tag and uses it for every frame in its result. `clean` and the
  redaction of credential-shaped text in logs stay as a second net.
- **Waits end with the call or the connector.** `ops.joined(signal)` is the call's signal and `close`'s together, and every
  wait (`ci status` and `runtime rollout` with `waitFor`) uses it.
- **A watch's spec is read back strictly.** `parseCiSpec` and `parseRolloutSpec` hold each value to what a call may say (the
  predicates of `check.ts`), refuse a key they do not know, and never repeat a value. A number, a build name or a commit in a
  spec is part of an address. A state that is not what the kind saves is dropped (`parseState`), and the watch starts over. The
  environment of an `ops-ci` poll comes from `ciReadEnvironment`, which the `ci` tool's reads use too.
- **A watch is started by a call, or by `ops.watch.auto` after an ops write when configured.** `ops.watch.auto` is
  off by default; when true, a successful `deploy run`/`rollback` with a known version starts an `ops-rollout` watch and
  a successful `ci rerun`/`trigger` whose reply names the run, pipeline or build starts an `ops-ci` watch. Jenkins
  trigger and lost/replies without an id skip with a note. A `git push` starts no watch, and no connector imports another.
  Every auto-watch attempt is fail-soft: no daemon, a rule refusal, a capacity cap, a session-only `KUBECONFIG` or an
  unkeepable `ops.passEnv` value leaves the write's successful result and appends one short note. A `watch` call and an
  auto-watch both hand the spec to `jig.watches.start`; the poll and the start are judged again by the daemon's program
  with nobody to ask. `ops.artifacts` is checked and not used.
- **What only the session knows is settled when a rollout watch starts.** The program that polls has no `KUBECONFIG`:
  `runtime watch` is refused (`checkSameKubeconfig`, in `classify` and in `execute`) when the session has one and the catalog
  names none. The values of `ops.passEnv` go into the spec (`env`), are held to the catalog's own rule for names when it is
  read back, and reach kubectl only while the catalog still names them. The spec is in no answer and no `WatchInfo`.
- **`runtime/` names no watch and no write**: `connector.ts` hands `createRuntimeTool` what starts one (`deploy-guard.test.ts`).
- **The gh account is chosen for each call** from `git.accounts` when that section is there (read as data, never by importing
  git-forge) and is returned with the failure it may have caused.
- **A catalog message never repeats a value**, because it may be shown to the model and a pasted value may be a secret.

## Side effects

Starts `gh`, `kubectl` and `helm` through Jig's `exec.run`, and sends HTTPS requests to the CI servers and the health addresses
the catalog names, through Jig's `http.request` (so a company transport or sign-in service carries them). Writes only to
what a deploy or a CI call changes, after the person approved a preview: `helm upgrade --install`, `helm rollback`, `kubectl set
image`, `kubectl rollout undo`, a CI rerun or trigger. Keeps the last deploy of each environment in memory, for the session.
Writes no file. Registering reads and sends nothing.

## Verification

- Run: `npm test` (includes `connectors/ops/test/*.test.ts`: no network and no real binaries, everything is a fake)
- Run: `npm run check`
- Not run by any test of this folder: a real GitLab, Jenkins or Concourse server, a real cluster (EKS, GKE, AKS or other)
  and a cloud sign-in plugin of a kubeconfig, or a real `helm` chart install.
