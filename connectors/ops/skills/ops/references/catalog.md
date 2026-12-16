# The catalog, when a call is refused for the setup

The `ops` section of `jig.json` is the person's, and you cannot change it. When a refusal points at it, say which setting and
what it needs, once.

## The shape

```json
{"ops": {
  "passEnv": ["AWS_PROFILE"],
  "services": {"orders-api": {
    "repo": "acme/orders-api",
    "ci": {"system": "github-actions", "workflow": "build.yml"},
    "environments": {"staging": {
      "deploy": {"method": "helm", "release": "orders-api", "chart": "oci://registry.example.com/charts/orders-api",
                 "chartVersion": "1.8.0"},
      "runtime": {"kubernetes": {"context": "staging", "namespace": "orders", "selector": "app=orders-api"}},
      "health": "https://api.staging.example.com/orders/health"}}}}}}
```

A service has a `repo`, a `ci` entry (`github-actions`, `gitlab`, `jenkins` or `concourse`) and `environments`. An environment has at least
one of `deploy`, `pinned`, `runtime`, `health` and `job`. An unknown field is an error, and while the section has an error the tools
say "ops is not set up" and do nothing.

## What a refusal points at

| The message says | The setting |
| --- | --- |
| ops is not set up | an `ops` section with `services` in `jig.json` (`/jig` lists the problems) |
| no service named …, has no environment … | none: the names there are are in the message |
| counts as production, or an environment is refused as production | Jig's own `environments`, such as `{"environments":{"staging":{"kind":"test"}}}`. A name Jig does not know is production |
| no deploy method | `deploy` of that environment. Production has none on purpose |
| needs runtime.kubernetes | `runtime.kubernetes`: `context`, `namespace`, `selector` |
| a kubeconfig that is relative, or inside a folder you can write | `runtime.kubernetes.kubeconfig`, or `KUBECONFIG` |
| `runtime watch` is refused because `KUBECONFIG` is set | `runtime.kubernetes.kubeconfig` |
| a cloud sign-in fails (AWS, GCP, Azure) | `ops.passEnv` |
| a chart or values file that is relative, or inside a folder you can write | `deploy.chart`, `deploy.chartVersion`, `deploy.valuesFile` |
| a trigger parameter that is not allowed | `ci.trigger.parameters` of the service, or of the environment's `job` |
| a trigger or rerun refused as production | `ci.environment` of the service's `ci` |
| a health check in a pod refused | a `health` address, or a test environment |

## The rules behind them

- **The environment's name is the name Jig knows it by.** Its rules, its masking and whether it is test or production come
  from that name, and a name Jig does not know counts as production.
- **A kubeconfig can run any command** to sign in (`users[].user.exec`), with the person's credentials and outside the sandbox.
  So it is read only from an absolute path that you cannot write: `runtime.kubernetes.kubeconfig` of the environment, or each
  entry of `KUBECONFIG`. A project's own `.kube/config` is refused for that reason.
- **`ops.passEnv` lists variable names** (`AWS_PROFILE`, `CLOUDSDK_CONFIG`) that kubectl and helm may read from the person's
  environment, because Jig starts them with a short one. Names only, at most 20. A name that holds a credential or changes
  what a program loads or where it looks (`*TOKEN*`, `*SECRET*`, `PATH`, `LD_*`, `KUBECONFIG`) is refused.
- **A chart is `oci://…` or `repo/name` with a `chartVersion`, or an absolute path outside every folder you can write.** A
  repository chart with no version would deploy whatever is newest when the command runs, not when it was approved.
- **`ci.trigger.parameters` maps a name to an anchored pattern**, such as `{"DEPLOY_TARGET": "^(dev|qa)$"}`. Nothing is allowed
  by default, and names that change how a job runs (`BASH_ENV`, `LD_*`, `GIT_*`, `CI_*`) cannot be listed unless the entry
  says `allowDangerous: true`.
- **`ci.environment` names the Jig environment the CI server acts in.** Without it a read is `external`, and a rerun or trigger
  is a write in the most restricted environment of the service.
- **`watch`** sets how `ci watch` and `runtime watch` wait: `timeoutMinutes` (60), `stallMinutes` (30), `pollSeconds` for CI.
  `watch.auto` and **`artifacts`** are checked and accepted, and do nothing yet: no push starts a watch.
