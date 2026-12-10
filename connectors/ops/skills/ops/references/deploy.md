# Deploy

## The order of work

1. **See what runs.** `runtime rollout` shows the versions and whether the pods are ready. A rollout that is already
   failing hides the cause of the next one.
2. **Plan.** `{"action":"plan","service":"orders-api","environment":"staging","version":"1.4.3"}` says what runs now, what
   would replace it, the exact command, and whether the version already runs. Where a `run` would be refused it says why.
   It asks nobody.
3. **Run.** `deploy run` with the same version. The person sees the plan and decides. If they decline, stop and ask what
   they want. If it says the plan changed since the preview, nothing was run: `plan` again and show what is different.
4. **Wait.** `runtime rollout` with `waitFor` set to the version, then `runtime health`.
5. **Go back** with `rollback` only in a test environment and only when the person asks.

## The version

An image tag: 1 to 128 letters, digits, `.`, `_` and `-`, not starting with `.` or `-`. It is the only text of a call that
reaches a command line, so it can never be read as a flag, a digest or a second argument. YAML words such as `null`, `true`,
`false` and `~` are refused. You never name a release, chart, values file, context, namespace or flag: those are the
catalog's.

## What the person sees

The service; the environment and its kind; the method; what runs now and what would run; and the command, with the context,
the namespace, the release and the chart (and its version). "The command runs once, without a shell. If it is cut short,
whether it took effect is unknown, and it is not run again." A preview is tied to the run: if what runs now, the command or
the chart changed before the person answered, nothing is run.

## Methods

- **helm**: `helm upgrade --install`. The chart is `oci://…` or `repo/name` with a `chartVersion` (sent as `--version`), or an
  absolute path to a chart folder or `.tgz` outside every folder you can write. The values file follows the same rule. A
  relative path is refused: it would be read from your own working folder, where you could have edited the templates. The
  chart's bytes are part of the preview, so a chart edited after it is "changed since the preview". The version is set last
  with `--set-string image.tag`, and the chart must take it as `image.tag`.
- **kubectl-image**: `kubectl set image`. Only the tag changes: the image is read from the workload, its tag or digest is
  taken off, and the version put on, so a deploy cannot move a service to another registry.
- **pin**: the version is a line of a control repository. `deploy status` and `deploy plan` read it; `deploy run` is refused for
  now, with the reason. The change a plan shows is a one-line pull request that a person can make.

## Rollback

Test environments only, and only when the person asks. It goes back to one named revision, shown in the preview ("revision
4, which ran 1.4.2"): `helm rollback <release> <revision>` or `kubectl rollout undo --to-revision`. A release with one
revision has nothing to go back to.

## Production, and look-alikes

Nothing is deployed to production. A `run` or `rollback` is refused for an environment Jig counts as production, for an
environment with no deploy method, and for any environment whose context and namespace, or whose Helm release, a production
environment of the catalog also uses. That last one is almost always a copy-paste error in the catalog: tell the person
which two environments clash, once, and stop.

## When the outcome is unknown

If `run` or `rollback` says its outcome is unknown, the command was cut short and may have reached the cluster. Do not run it
again: a second deploy on top of an interrupted one can leave a Helm release locked. The tool has read the rollout once and
shows it. Check `deploy status` and `runtime rollout`, tell the person, and let them decide.

## Status

`deploy status` says what the last deploy or rollback run from here did, then the rollout, judged against that version. For
an environment with a pin it says what the control repository pins, for which ticket, who changed it last, the open pin
pull requests, and what the pods run; without `environment` it reads every pinned environment of the service. A line of the
repository's own text in the result sits between untrusted markers.
