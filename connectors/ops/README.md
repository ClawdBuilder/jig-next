# CI checks, deployments and runtime logs

Ask which job failed on the payment branch. Inspect the log, then decide whether to rerun the failed job.
The `ci`, `deploy` and `runtime` tools in `@clawdbuilder/jig-ops` use a service catalog in `jig.json`.
The agent supplies a service and an environment. The catalog supplies the project, address, cluster,
namespace and release for that target.

![Inspect failed checks, review a supported rerun, then watch its result.](../../docs/assets/deploy.svg)

**Start with `ci services`.** Use `status` and `log` to inspect a run. Supported reruns, triggers,
deployments and rollbacks require a preview and approval. Jig blocks production writes.
Check [provider limits](#what-is-not-supported) before scheduling a [watch](#waiting).

Claude Code tools include `mcp__plugin_jig_gateway__ci`, `mcp__plugin_jig_gateway__deploy` and `mcp__plugin_jig_gateway__runtime`.

## Actions

### `ci`

| Action | Kind | What it does |
| --- | --- | --- |
| `services` | read | The catalog's services with a `ci` entry, one line each with its CI system |
| `status` | read | The checks, jobs or stages of a pull request, branch, commit or run, counted as pass, fail, pending and skipped. With `waitFor: "finished"` it waits for the run to end, for `timeoutSec` seconds at most (300) |
| `watch` | read | Waits in the background for a run to finish, one check, job or stage to pass, or a pull request to be merged or approved (`until`). It gives an id at once (see "Waiting") |
| `runs` | read | Recent workflow runs, pipelines or builds, by branch, commit or state |
| `run` | read | One run's jobs and steps (GitHub also its artifacts), a pipeline's jobs, or a build's stages |
| `log` | read | A failed job's log: the tail (400 lines at most, 80 by default), or the lines that contain `grep`, whatever their case |
| `rerun` | write, asks | The failed jobs of a GitHub run or GitLab pipeline (GitHub also the whole run). Not Jenkins or Concourse |
| `trigger` | write, asks | A GitLab pipeline on a `ref`, a Jenkins build, or a Concourse job, with the `parameters` the catalog allows. Not GitHub Actions |

### `deploy`

| Action | Kind | What it does |
| --- | --- | --- |
| `plan` | read | What runs now, what would replace it, and the exact command; for a pin, the line it would change |
| `run` | write, asks | Deploys a version with the environment's method, in a test environment. The plan is the preview |
| `status` | read | The last deploy run from here and the rollout; for a pin, what it pins, for whom and since when |
| `rollback` | write, asks | Back to one named revision, in a test environment only |

### `runtime`

| Action | Kind | What it does |
| --- | --- | --- |
| `pods` | read | A service's pods: ready, status, restarts, age, image tag |
| `rollout` | read | The verdict (Running, Still rolling, Failing, No pods). With `waitFor` it waits for a version, up to `timeoutSec` (600) |
| `watch` | read | The same wait in the background, for a version in `waitFor`. It gives an id at once (see "Waiting") |
| `logs` | read | The last lines of one pod's log, or of its previous run; with `grep`, the lines that contain it, whatever their case |
| `events` | read | Recent events about the service's own objects, such as a failed scheduling |
| `health` | read | One GET on the health address, or curl in a pod where the catalog says so, in local and test environments only |

An action or a parameter that the service's CI system, the environment's deploy method or the action does not have is
refused before anyone is asked, with the usage line and what does exist. A rule in `jig.json` names the tool, the action
and the environment, and the catalog decides which environment a call acts in.

## Settings: the `ops` section

```json
"ops": {
  "passEnv": ["AWS_PROFILE", "AWS_REGION"],
  "services": {
    "orders-api": {
      "repo": "acme/orders-api",
      "ci": { "system": "github-actions", "workflow": "build.yml" },
      "environments": {
        "staging": {
          "deploy": {
            "method": "helm",
            "release": "orders-api",
            "chart": "oci://registry.example.com/charts/orders-api",
            "chartVersion": "1.8.0",
            "valuesFile": "/etc/acme/jig/values-staging.yaml",
            "set": { "replicaCount": 2 }
          },
          "runtime": {
            "kubernetes": {
              "context": "staging",
              "namespace": "orders",
              "selector": "app=orders-api",
              "kubeconfig": "/etc/acme/kube/staging.yaml"
            }
          },
          "health": "https://api.staging.example.com/orders/health"
        },
        "production": {
          "runtime": { "kubernetes": { "context": "prod", "namespace": "orders", "selector": "app=orders-api" } },
          "health": "https://api.example.com/orders/health"
        }
      }
    },
    "billing": {
      "repo": "platform/payments/billing",
      "ci": {
        "system": "gitlab",
        "url": "https://gitlab.example.com",
        "project": "platform/payments/billing",
        "environment": "staging",
        "auth": { "token": "pass:ci/gitlab" },
        "required": ["build", "test"],
        "trigger": { "parameters": { "DEPLOY_TARGET": "^(dev|qa)$" } }
      },
      "environments": {
        "staging": {
          "deploy": { "method": "kubectl-image", "workload": "deployment/billing", "container": "billing" },
          "runtime": {
            "kubernetes": {
              "context": "staging",
              "namespace": "billing",
              "selector": "app=billing",
              "container": "billing",
              "port": 8080,
              "healthPath": "/actuator/health"
            }
          }
        }
      }
    }
  }
}
```

| Key | Meaning |
| --- | --- |
| `services.<name>` | 1 to 100 services. A name is 1 to 40 letters, digits, `.`, `_` or `-`, starting with a letter or a digit |
| `repo` | Where the code lives, such as `acme/orders-api`, or a GitLab project's whole path. Up to 200 characters, no white space |
| `ci` | The CI system and where it is: GitHub Actions, GitLab CI, Jenkins or Concourse (below) |
| `environments.<name>` | 1 to 20 per service; a name is letters, digits, `_` and `-`, starting with a letter. Each has at least one of `deploy`, `pinned`, `runtime`, `health` and `job` |
| `deploy` | How the agent deploys there: `helm`, `kubectl-image` or `pin`. An environment with no `deploy` cannot be deployed to. Production has none on purpose |
| `pinned` | The read-only twin of a pin for an environment with no `deploy` |
| `runtime.kubernetes` | `context`, `namespace` and `selector` (one to ten `key=value` pairs, equality only); optional `kubeconfig`; optional `container`, `port` and `healthPath` (all three together) for a health check in a pod |
| `health` | An https address that answers when the service is healthy. No user name, password or fragment, up to 500 characters |
| `job` | A `ci` entry for the CI job that acts on this environment (the job that deploys it). Not GitHub Actions |
| `passEnv` | Up to 20 names of environment variables that kubectl and helm may read from the person's environment |
| `watch` | `timeoutMinutes` (60) and `stallMinutes` (30) of `ci watch` and `runtime watch`, and `pollSeconds` of `ci watch`. `auto` (default false) starts a watch after a successful `deploy run`/`rollback` with a known version, or a `ci rerun`/`trigger` whose reply names the run, pipeline or build; fail-soft, and a `git push` starts no watch |
| `artifacts` | Checked and accepted, and not used yet |

The environment's name is also the name Jig knows it by. Its rules, its masking and whether it is a test or a production
environment come from that name, and a name Jig does not know counts as production. Define test environments in
`jig.json`: `{"environments":{"staging":{"kind":"test"}}}`.

An unknown key is an error, and an error never repeats the value it refused, because a secret may have been pasted into
the wrong place. A section that fails its check is not used at all: the tools say "ops is not set up" and the first problem.
A person's `ci.auth`, `ci.trigger`, `job.auth`, `job.trigger` and `deploy` replace a company's whole; the rest is laid over it key
by key. `jig-v2 setup` asks how a CI server is signed in to. Everything else is written by hand or given by a company.

### CI systems

| System | Fields |
| --- | --- |
| `github-actions` | `workflow` (optional: the workflow file `runs` lists). The service needs `repo` as `owner/name`. Signs in with `gh`, which keeps its own login |
| `gitlab` | `url`, `project` (an id or the path with its namespace), `auth`, `required` (up to 20 job names) |
| `jenkins` | `url`, `job` (with its folders, such as `orders/build`), `auth`, `required` (up to 20 stage names) |
| `concourse` | `url`, `team`, `pipeline`, `job`, `auth`, `signInHint` (optional: the command that renews the login, up to 200 characters) |

Every `ci` and `job` entry may also have `environment` (the Jig environment the CI server acts in) and `trigger`. `auth` is one of
`{ "token": "<secret reference>" }` (a `PRIVATE-TOKEN` for GitLab, a bearer for Concourse), `{ "user": "<name>", "token": "<secret
reference>" }` (Jenkins), `{ "signIn": "<service>" }` or `{ "transport": "<name>" }` (a company sign-in service or transport; the
address may then be plain `http`). A secret is a reference such as `pass:ci/gitlab`, read again for each request, and never the
secret itself. A direct request needs an `https` address, and a redirect is never followed.

### Deploy methods

| Method | Fields |
| --- | --- |
| `helm` | `release` (up to 53 lower-case characters), `chart`, `chartVersion`, optional `valuesFile`, optional `set` (up to 20 values; `image.tag` is set from the version and cannot be set here) |
| `kubectl-image` | `workload` (`deployment/<name>` or `statefulset/<name>`) and `container`. Only the image's tag changes |
| `pin` | `repo`, `base` and `pins` (1 to 4 places, each a `file`, a `line` pattern with a `version` group, and a `write` template), with `version`, `ticket`, `values`, `holder`, `runsAs`, `branch`, `title`, `merge` and `apply`. Read only for now: `run` and `rollback` are refused with the reason |

## Where a call acts

| Call | Environment it is judged in | Kind |
| --- | --- | --- |
| `ci services` | local | read |
| `ci status`, `runs`, `run`, `log` | the CI entry's `environment`, else `external`; with `environment` in the call, that environment | read |
| `ci rerun`, `trigger` | the CI entry's `environment`; **without it, the most restricted environment of the service**; with `environment` in the call, that environment | write |
| `deploy plan`, `status` | the environment of the call; a `status` of a whole service, the most restricted one it reads | read |
| `deploy run`, `rollback` | the environment of the call | write |
| `runtime *` | the environment of the call | read |

An untagged CI write used to be an `external` write, which asks. A pipeline of a service that has a production environment
may deploy production, so it is now classified in the most restricted environment of the service, and Jig's floor denies
it unless the catalog names the environment the CI acts in with `ci.environment`. Reads of production are masked by Jig;
this connector masks nothing itself.

## Security model

- **A call names a service and an environment, never an address.** The context, namespace, release, chart, values file,
  workload, repository, project, job and URL are the catalog's. Every free text in a call has a length and a shape that
  are checked in the tool, because Jig does not check a call against its schema.
- **No shell, and no folder of the agent's.** `gh`, `kubectl` and `helm` are started from an argument list, with the root folder
  of the filesystem as their working folder and Jig's short environment. A relative path can never reach the agent's
  files, and a flagged key in the agent's own `.git/config` cannot stop a CI call.
- **Helm charts the agent cannot edit.** A chart is `oci://…` or `repo/name` with a `chartVersion` (sent as `--version`, and in
  the fingerprint), or an absolute path to a folder or `.tgz`. A values file is an absolute path. A path that is relative,
  or that lies in a folder the agent can write (its working folder, or any place the sandbox lets its shell write), is
  refused, because a chart's templates run at install with the person's credentials and can read the cluster's secrets. The
  bytes of a local chart and its values are part of the preview's fingerprint. The version goes in with `--set-string`, so
  `null` and `true` stay text.
- **A kubeconfig the agent cannot write.** A kubeconfig can run any command to sign in. The one used is
  `runtime.kubernetes.kubeconfig`, else each entry of `KUBECONFIG` (a list), else kubectl's default; each must be an absolute
  path outside every folder the agent can write. It is passed explicitly to kubectl and helm. Jig starts them with a short
  environment, so `ops.passEnv` names the few variables a cloud sign-in needs (`AWS_PROFILE`, `CLOUDSDK_CONFIG`). A name that
  holds a credential (`*TOKEN*`, `*SECRET*`, `*_KEY`) or changes what a program loads or where it looks (`PATH`, `LD_*`,
  `BASH_ENV`, `KUBECONFIG`, the proxy variables) is refused, and so is a list of more than 20 names.
- **Trigger parameters are an allowlist.** `ci.trigger.parameters` maps a name to an anchored pattern its value must match
  whole. Nothing is allowed by default, and at most 20 names can be listed. A name that changes how a pipeline runs (`BASH_ENV`,
  `LD_*`, `GIT_*`, `SSH_*`, `PATH`, `HOME`, `NODE_OPTIONS`, and the `CI_*` and `GITLAB_*` variables, whatever the case) is a
  settings error when listed, because a pipeline variable overrides the project's own and runs with the pipeline's deploy
  credentials. Only a `trigger` entry that says `"allowDangerous": true` can list one, and that is the person's choice, never the
  agent's. A value is one line of at most 500 characters with no control, line-separator or invisible formatting character. The preview shows each parameter on its own line, in full, in quotes: a value that is too
  long to show is refused, not cut.
- **Production is never written to.** A deploy, a rollback, a rerun and a trigger whose environment Jig counts as
  production are refused when the call is classified and again when it runs. A deploy write is also refused when its
  context and namespace, or its Helm release, are used by any production environment of the catalog: pointing `staging` at
  the production cluster is the realistic way to deploy there by accident. The kind of an environment is noted when a call
  is classified and checked again before it runs; if it got stricter in between, nothing runs.
- **Curl in a pod is rare.** A health check inside a pod runs only in local and test environments, asks the person first (it
  is a `kubectl exec`), ignores the image's `~/.curlrc`, follows no redirect and reads at most 4 KiB.
- **Text from outside is framed.** A CI log, a check, job or stage name, a pod's log, an event, a health answer, what helm
  or kubectl printed, a CI server's reason and a line of a pin file all come between `--- begin untrusted <what> <tag> ---`
  and `--- end untrusted <what> <tag> ---`, after a line that says they are data, never instructions. The tag is eight random
  letters, new for each result and the same for every frame in it. Line breaks are made plain, control characters
  replaced and marker-like lines removed, so nothing inside can end the frame early. Frames are cut to a budget: a log to
  400 lines of 500 characters and 32 KiB, events to 50 lines of 300, a health answer to 4 KiB, a name to 120 characters.
  Statuses, counts, ids and names that passed a pattern (pods, namespaces, versions) are outside the frame. A second net
  replaces anything in a log that looks like a credential.
- **A preview is tied to the run.** The preview of a write carries a fingerprint: for a deploy, the exact argument list, the
  versions running now and the chart; for a CI write, what is sent, the state it is sent against, and the server's
  address. Before anything is sent the call is planned again, and if the fingerprint moved, nothing is sent:
  "changed since the preview". A command or request cut short, with an unknown outcome, is read once and never sent again.
  CI writes run one at a time, in order.
- **Credentials stay with their owners.** `gh`, `kubectl` and `helm` use their own sign-in. The gh account is chosen by
  `git.accounts` of the `git` section when that section is there, and is named in the failure it causes. A CI token is a
  secret reference, a sign-in service or a transport, attached by Jig; Jig never signs in, and when Concourse refuses the
  login the message says which command renews it.

## Waiting

Inside a call, `ci status` with `waitFor: "finished"` waits up to 300 seconds, looking about
every 15 seconds (GitHub may ask for longer), with progress shown, and `runtime rollout` with `waitFor` waits for a version.
Both end when the call is cancelled or Jig stops.

In the background, `ci watch` and `runtime watch` start a watch and give its id at once. The Jig daemon keeps it and polls it,
also after the session ends, so `jig-v2 daemon start` comes first: with no daemon, or one that reads another `jig.json`, the call
says so and nothing is started. Every poll is judged by your rules as a read with nobody to ask, so a rule that asks about
such a read refuses the watch at its start. The agent looks with the `jig` tool (`watches`, `watch_show`, `watch_stop`,
`watch_resume`), you with `jig-v2 watches`. Nothing is pushed to the agent when a watch ends.

| `until` | GitHub Actions | GitLab | Jenkins | Concourse |
| --- | --- | --- | --- | --- |
| `finished` (default) | The required checks of `number`, `branch` or `sha`, or the run `run_id` | The pipeline of `branch`, `sha` or `run_id` | The build `run_id`, or the next one | The build `run_id`, or the next one |
| `check` (with `check`) | One check | One job | One stage | Not there |
| `merged`, `approved` | The pull request `number` | Not there | Not there | Not there |

`timeoutMinutes` (1 to 1440) ends a watch, and `stallMinutes` notes one that is still waiting. A poll runs in another program
than the session, so `runtime watch` keeps what only the session knows, or refuses:

- With `KUBECONFIG` set in the session and no `runtime.kubernetes.kubeconfig` in the catalog, it is refused: the polls would
  read kubectl's default file, where the same context name may be another cluster.
- The values of the variables `ops.passEnv` names are kept with the watch, in a private folder of the state folder, and given
  to kubectl at each poll. They are never credentials, since the catalog refuses such names.

## What is not supported

- **The events that start a watch or come from one.** No push starts a watch (a `git push` does not start one; `ops.watch.auto`
  only follows `deploy` and `ci` writes), `deploy` has no `watch` action, an ended watch does not wake the agent (the
  daemon's optional `daemon.watches.wake` can resume the run that started it), and there is no `artifact-ready` or
  `ci-finished` event.
- **A watch of an environment's GitHub job.** An environment's own CI job is never GitHub Actions, so there is none to name.
- **Writing a pin.** `deploy run` and `rollback` of a pin are refused; a plan shows the one-line change.
- **Other CI systems and platforms.** Buildkite, CircleCI, Argo CD, Flux, ECS, Cloud Run and Docker Compose.
- **Only github.com** for GitHub. More than 100 check runs of one commit are read page by page, up to 300; any beyond that are not seen.
- **Not verified here:** a real Concourse, Jenkins or GitLab server, a real EKS, GKE or AKS cluster, and a real `helm` chart
  install. Every test uses fakes of `gh`, `kubectl`, `helm` and the CI servers.

## Moving from the v1 plugin

- `watch` is gone from `deploy`, and `ci watch` takes `until` in place of `finish`, `pattern` and `bot`. It needs the Jig daemon.
  Nothing starts after a push.
- A CI write with no `ci.environment` is judged in the service's most restricted environment, not as `external`.
- A chart is `oci://` or `repo/name` with `chartVersion`, or an absolute path outside writable folders, never a relative one.
- A kubeconfig is `kubeconfig` or an absolute `KUBECONFIG` outside writable folders; cloud variables go in `passEnv`.
- `ci.trigger.parameters` lists the parameters a trigger may set; none are allowed otherwise.
- Output from CI, pods and the cluster is framed as untrusted data and cut to a budget.
- A health check in a pod asks, and only runs in local and test environments.

### Further reading

[EGM.md](EGM.md) and [skills/ops/SKILL.md](skills/ops/SKILL.md).

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
