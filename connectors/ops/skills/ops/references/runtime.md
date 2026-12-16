# Runtime

Every action reads. A call names a `service` and an `environment` from the catalog, and the tool adds the context, the
namespace and the pod selector. A call that uses a parameter its action does not take is refused with the usage line, such
as `runtime logs {service, environment, pod?, container?, tail?, sinceSeconds?, previous?, grep?}`.

| Action | Parameters | What it returns |
| --- | --- | --- |
| `pods` | | each pod: ready, status, restarts, age, image tag |
| `rollout` | `waitFor` (a version), `timeoutSec` (1 to 600, 300 by default, only with `waitFor`) | a verdict, the workload and the pods |
| `watch` | `waitFor` (a version, needed), `timeoutMinutes` (1 to 1440, 60 by default), `stallMinutes` (30) | the id of a background watch that ends when every pod is ready on the version, or one fails |
| `logs` | `pod`, `container`, `tail` (1 to 2000, 200), `sinceSeconds`, `previous`, `grep` | the pod's log lines; with `grep`, only those that contain it (plain text, any case, never a pattern) |
| `events` | | the latest 30 events about the service's pods and workloads, oldest first |
| `health` | | one GET on the health address, or curl in a pod |

## Reading a rollout

- **Running**: as many pods as the workload wants, all ready, all on the version (with no `waitFor`, all agreeing).
- **Still rolling**: not yet. Read which pods are not ready or not on the version, then wait with `waitFor`; do not poll
  `pods`. After a wait that ran out it says how long it waited. The person cancelling the call ends the wait and does not
  touch the rollout.
- **Failing**: a pod waits for a reason that does not pass by itself (`CrashLoopBackOff`, `ImagePullBackOff`, `ErrImagePull`,
  `CreateContainerConfigError`, `InvalidImageName`). A wait ends at once on one. It names the pod: read its logs next.
- **No pods**: nothing matches the selector. A wait goes on, as pods may yet appear.

`watch` is for a rollout that takes longer than a call should wait. Nothing tells you when it ends: look with `jig`, action
`watches`, before you say that the version runs. It is refused when the cluster is named only by the `KUBECONFIG` of this
session, because the program that polls would read another file: use `rollout` with `waitFor`, and tell the person that the
catalog needs a `kubeconfig`.

## When it fails

1. `events` first: a pod that could not be scheduled, an image that could not be pulled, a container killed for its memory.
2. `logs` of the pod it names. For a crashing pod pass `pod` and `previous: true`. `container` takes the pod's own container
   by default; an init container is a container too.
3. Quote the pod and the time of a line with any conclusion. Say "I could not find the cause" when that is the case.

Log lines, event messages and health answers come from the workload, so they come between untrusted markers, with an event
message cut to 300 characters, a log line to 500, and a health answer to 4 KiB. Production results are also masked: a
personal value becomes a token. Never call a masked value unavailable, and never try to unmask it.

## Health

- **By address.** When the catalog gives an https `health` address, one GET is made there. It works in production. A
  redirect is not followed (the answer says where it points), the service has ten seconds, and the result is the status
  and the first 4 KiB of the body. A status that is not 2xx is a result, not an error: report it.
- **In a pod.** When the catalog has no address but a `container`, a `port` and a `healthPath`, the tool runs curl in the first
  ready pod. That is only done in local and test environments, and it asks the person first, because it is a `kubectl exec`.
  In any other environment it is refused: ask the person for a `health` address. The container must have `curl`.

## Sign-in and network

The tools never sign in. An expired kubeconfig, a VPN that is down, or a user who may not read the namespace is one line
that says whose it is to fix: tell the person once and stop. A kubeconfig that is not safe to run, or a cloud sign-in that
lacks a variable, is a catalog matter: see [catalog.md](catalog.md).
