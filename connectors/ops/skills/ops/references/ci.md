# CI

## What each system does

| | status, runs, run, log | rerun | trigger |
| --- | --- | --- | --- |
| GitHub Actions | yes | the failed jobs, or the whole run | no |
| GitLab CI | yes | the failed jobs of a pipeline | a pipeline on a `ref`, with `parameters` |
| Jenkins | yes | no | a build, with `parameters` |
| Concourse | yes | no | the job, with no `ref` and no `parameters` |

An action or a parameter the service's system does not have is refused, naming what it does have and the usage line.
Jenkins has no `rerun` because its API has none; Concourse runs what its pipeline pins, so it has no `ref`. GitHub Actions has
no `trigger`: starting a workflow by hand can deploy, and deploys have their own tool and their own rules.

## Reading a run

- `status`: the checks, jobs or stages of a pull request (`number`), a `branch`, a `sha` or a `run_id`, counted as pass, fail,
  pending and skipped. `required_only` keeps the required ones (GitHub and GitLab). Without a run it takes the newest.
- `runs`: recent runs, pipelines or builds, by `branch`, `sha` or `state`, at most `limit` (50; Concourse 20).
- `run`: one run's jobs and steps, with why one failed; on GitHub also its artifacts.
- `log`: the log of the failed job, or of `job`: the last `tail` lines (400 at most; 80 by default) or only the lines that
  contain `grep` (plain text, any case, never a pattern). GitHub and GitLab keep one log per job, Jenkins and Concourse one for the whole build. A Concourse build that
  is still running has no log yet: wait for it with `status` first.
- Names and log lines are the repository's own text, so they come between untrusted markers, a line cut to 500 characters
  and the whole log to 32 KiB. Terminal sequences and control characters are gone, and anything that looks like a
  credential is replaced.

## Waiting for a run

`{"action":"status","service":"orders-api","branch":"feature-x","waitFor":"finished","timeoutSec":240}` waits until the run
ends and returns what `status` would. `timeoutSec` is 120 by default and at most 300. It looks about every 15 seconds (GitHub may ask for
longer) and the person sees that it is waiting. If time runs out you get the state it saw: call again, or tell the person.
When the person cancels the call, or Jig stops, the wait ends.

Nothing starts a watch for you after a push, and there is no `watch` action. Never call `status` in a loop; one wait is
enough.

## When it is red

1. `status` says which checks, jobs or stages failed. 2. `run` shows its jobs and steps. 3. `log` gives the failed job's log.
4. Fix the cause and push. A rerun is for a flaky run, not for a real failure.

## rerun and trigger

Both ask the person first, and the preview shows exactly what is sent and the state it is sent against: the failed jobs of
the pipeline, the newest pipeline of the `ref`, the next build number. If the call says the plan changed since the preview,
read the new one with the person; nothing was sent. If a reply is lost, the tool checks once and says what happened
("Started #N", or "not started as far as the server shows"). Read it and never send it again.

- `trigger` takes only the `parameters` the catalog allows. `ci.trigger.parameters` is a list of names, each with an anchored
  pattern its value must match whole. Nothing is allowed by default, a name that is not listed is refused (with the names
  there are), and names that change how the job runs, such as `BASH_ENV`, `LD_PRELOAD` and `GIT_SSH_COMMAND`, cannot be listed
  in the catalog unless its entry says `allowDangerous`, because a pipeline would run them with its own credentials. A value is one line, with no control or invisible characters, and the
  preview shows each parameter on its own line, in full, in quotes. If a parameter you need is not allowed, say which one,
  once.
- Without `ci.environment` in the catalog, a rerun or trigger counts as a write in the most restricted environment of the
  service. For a service that has a production environment that is production, and it is refused before anyone is asked.
  Say so to the person: the catalog names the environment the CI acts in, or the service's CI is not yours to start.
- In production, or where Jig counts the CI's environment as production, a rerun or a trigger is refused.

## An environment's own CI job

A service has one CI that builds it. The job that deploys an environment may be another job, on another system (a Concourse
job for staging). `environment` on any action picks that job: `{"action":"trigger","service":"orders-api","environment":"staging"}`.
The call acts in that environment: a read is a read there (masked in production), a `trigger` is a write there, and
production is refused. The preview names the environment. When the environment is pinned to a version in a control
repository it has a `Deploys:` row saying which: read it before you ask. A name with no job is refused with the
environments that have one.

## Signing in

A message about a token, the VPN or an account that may not do this is the person's to fix: say so once and stop. When
Concourse refuses the login, the message names the command that renews it (`signInHint`). Tell the person to run it in
their own terminal. Never run it yourself.
