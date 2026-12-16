# Architecture

Jig is four layers, each a package that depends only on the ones below it. Around them sit the connectors (tools for
outside systems), the adapters (one per agent) and the CLI.

```mermaid
flowchart BT
    protocol["protocol<br/>types and contracts"]
    policy["policy<br/>one call, judged"]
    runtime["runtime<br/>one call, run"]
    gateway["gateway<br/>MCP server"]
    protocol --> policy --> runtime --> gateway
```

| Layer | Holds state? | Does |
| --- | --- | --- |
| [`protocol`](../packages/protocol/EGM.md) | No | The shapes everything shares: `Operation`, `EngineTool`, `ConnectorModule`, `AgentAdapter`, decisions, record lines. No dependencies |
| [`policy`](../packages/policy/EGM.md) | No | Reads `jig.json` and what it extends, and judges one operation: allow, ask or deny. No network, no child process |
| [`runtime`](../packages/runtime/EGM.md) | Yes | Runs one call: judge, ask, run, clean, record. Secrets, HTTP, relays, programs, masking, the preview server |
| [`gateway`](../packages/gateway/EGM.md) | Yes | Speaks MCP. Hosts connectors and upstream MCP servers, and asks through MCP forms or the browser |

## The policy layer: one call, judged

`evaluateOperation(op, context)` takes one `Operation` and returns a decision. An operation is `file.read`,
`file.write`, `file.search`, `shell.exec` or `tool.call`, in terms no agent owns. It never throws. A call it cannot
judge is denied. The steps run in this order, and each one after the decision can only make it stricter:

1. **Protected paths.** A file tool aimed at a secret path is denied. A write to a guarded path is denied, or asks for
   the few paths a person may allow, such as an agent's skills.
2. **Classification.** What environment the call acts in, and whether it reads or writes. A tool classifies its own
   calls. `classify` rules in `jig.json` classify tools Jig did not write. Nothing classified means unknown.
3. **The decision.**
   1. The table: `local` allows everything; `external` and `test` allow reads and ask for writes; `production`
      allows reads and denies writes. An unknown call asks.
   2. The tool's own minimum (`atLeast`), which only tightens.
   3. The first matching rule of `jig.json`, then the shipped shell rules when that rule names no command.
   4. A session allow ("Allow for this session"), which turns an ask into an allow.
   5. **The floor**, which nothing lowers: production writes, an unknown tool allowed by a wildcard, a shell command
      outside its sandbox without a rule naming it, a call that always asks, a question with no screen to ask on, a
      file tool aimed at a protected path.
4. **Role policy.** A child agent can be given a role (`JIG_ROLE_POLICY`) that forbids writes or limits actions.
5. **Workflow holds.** A hold in force denies the calls it names (below).
6. **The configuration check.** While `jig.json` or a file it extends has a problem, only reads go on.

## The runtime layer: one call, run

`executeCall` takes a call from a host and runs it all the way through:

```mermaid
flowchart LR
    judge["Judge<br/>policy + gates"] --> ask{"ask?"}
    ask -- "no" --> run
    ask -- "yes" --> question["Question<br/>preview + digest"] --> run["Run<br/>tool.execute"]
    run --> clean["Clean<br/>redact · mask · cap"] --> record["Record"]
```

- The input is cloned before it is judged, so the tool runs on exactly what was judged.
- A yes holds for one question only: the same tool, input, folder, classification and gate reason. A no never runs.
- Results are redacted for credentials, masked when the environment masks, and capped. An oversized result goes to a
  spill file in the state folder.
- One record line per call, with no arguments and no output.

A host that asks between two separate requests, as the gateway does, calls `assess` first. That judges the call and
builds the question and its digest without running anything. It then calls `executeCall` again with the answer.

## The gateway layer: MCP

The gateway is a long-lived MCP server started by the agent (`jig-gateway --config-dir … --agent …`). It lists:

- **Jig's own tool**, `jig`, whose one action is `status`;
- **connector tools**, built in by the host (the Claude Code plugin builds in `git-forge`, `logs` and `jira`) or
  loaded from the `connectors` section of `jig.json`;
- **upstream tools** from vendors' MCP servers, limited to `readTools` and `writeTools` and pinned by SHA-256.

A call that asks is answered with an MCP form. The form's state is signed and bound to the question. The person
chooses `allow`, `allow-session`, `look` or `decline` ([Approvals](approvals.md)). While the workbench is open and a
passkey is registered, the call waits for the answer there instead, and the gateway verifies the passkey itself. A
broken connector or upstream becomes a line in `jig status`, and the rest starts.

## Stateless hook, stateful gateway

An agent's built-in tools (file reads and writes, the shell) never pass through MCP, so Jig judges them with a hook.

| | Hook | Gateway |
| --- | --- | --- |
| Lifetime | One process per tool call | One process per agent session |
| Loads | The policy engine only | Policy, runtime, MCP, connectors |
| Judges | The agent's built-in tools | Connector and upstream tools |
| Can ask | Through the agent's own prompt (`ask`) | Through an MCP form, the browser or the workbench, with a preview |
| Keeps | Nothing | Session allows, pending questions, the preview server, what a connector learned about a site |
| On error | Denies the call | Refuses the call; a broken part becomes a status line |

Both read the same `jig.json`, run the same `evaluateOperation` and append to the same records. The hook is bundled
on its own (`dist/jig-hook.mjs`), so starting it costs only the policy engine.

The OS sandbox is the third leg. The hook reads a shell command to point the model at better tools, but a script or an
alias hides what a command does. `jig setup` writes the agent's sandbox and deny rules from the same protected paths,
so a shell command cannot read what the file tools cannot.

## State across processes

Anything one process must tell another goes through a file under the state folder (`$JIG_STATE_DIR`, else
`${XDG_STATE_HOME:-~/.local/state}/jig`). Jig alone writes these files. They are guarded, so no file tool of the agent
can change them.

| File | Written by | Read by |
| --- | --- | --- |
| `records/YYYY-MM-DD.jsonl` | hook, runtime | `jig lens`, `jig usage`, `jig status`, `jig` status tool |
| `usage/claude-code/<session>.json` | the Claude Code hook, `jig usage import` | the same two, so a transcript is read from where it was left and no message is counted twice |
| `workflow-holds.json` | the `workflow` connector, in the gateway | every judgement, in the hook and the gateway |
| `review/` | the `review` connector, in the gateway: reviews, page settings, passkeys | the `review` connector; the gateway (passkeys) |
| `approvals/` | the gateway (questions), `jig ui` or the daemon (where it is open, answers) | `jig ui`, the gateway ([Approvals](approvals.md#the-workbench)) |
| `connector-pins/<name>.json` | `jig pin --accept`, the gateway (`tofu`) | the gateway |
| `settings-history/<time>-jig.json` | `jig ui` or the daemon, before it changes `jig.json` for a reviewed change (a copy of the old file) | the person |
| `setup-list.json` | `jig setup` | `jig setup --remove` |
| `mask/` | the runtime | the runtime (the per-machine mask key) |
| `daemon/` | the daemon (`jig serve`): its lock, control socket, token, `state.json` and log | `jig ui`, `jig daemon`, `jig status`, `jig doctor` ([design](designs/daemon.md)) |
| `watches/<id>/` | the daemon: each background watch, what its polls remember and its events (secret: the sandbox hides it from every agent's shell) | the gateway and Jig for Pi (the `jig` tool), `jig watches`, `jig status`, `jig doctor` ([design](designs/daemon.md#phase-3-watches)) |
| `spill/`, `spills/` | the runtime, Jig for Pi's `bash`: the whole of a cut result | the agent, on demand; the daemon deletes them after `daemon.maintenance.spillDays` |

### Workflow holds

A workflow takes a ticket through stages. A stage can **hold** some calls until a condition is met: no `git push`
until the tests pass at the current commit, or no `pr create` until a review is done. The `workflow` connector
([README](../connectors/workflow/README.md)) decides conditions and writes the holds in force to
`workflow-holds.json`:

```json
{
  "version": 1,
  "holds": [
    {
      "ticket": "ABC-1",
      "workflow": "feature",
      "stage": "build",
      "until": "tests-pass-at-head",
      "calls": ["git push", "pr create"],
      "repos": ["/home/me/src/orders-api"],
      "metAt": { "/home/me/src/orders-api": "<40-character commit>" }
    }
  ]
}
```

The policy engine only matches a call against the file. It decides no condition, runs nothing and reaches no network.
Because the hook reads the same file, a hold stops a shell `git push` as surely as a tool call.

- The words of `calls`: `write` or `edit` (every file write), `bash` (every shell command), a git subcommand such as
  `git push` (also after `cd <dir> &&`, through `git -C` and inside `sh -c`), `pr create` or `release create`
  (also `gh` and `glab`'s own commands), or any `<tool>` or `<tool> <action>`.
- A hold applies only inside the repositories bound to the ticket. When a command's folder cannot be read for sure,
  for example because it is built from a variable, the call is held.
- For a condition about a commit (`tests-pass-at-head`, `review-done`, `checks-pass`), `metAt` lifts the hold while
  HEAD is still the commit it was met at. Once HEAD moves, the hold is back.
- Conditions about the outside world (the pull request and its checks, whether it is merged, whether the ticket is
  closed) are read when `workflow status` or `advance` runs and stored in the ticket's state. The holds file is written
  from the stored readings, so it never waits on the network. `pull-request-merged` is not about a commit: a merge
  stays. `ticket-closed` reads Jira's status category through Jig's HTTP, using the `jira` section's own sign-in, so the
  workflow connector holds no credential and uses no other connector.
- Reads are never held. When the file exists but cannot be read, every call that is not a read is denied until
  `workflow status` writes it again. The `workflow` tool itself is never held, so it can always mend the file.
- Workflow definitions are JSON files in `workflows/` beside `jig.json`, plus any `workflow.folders`. Those folders
  are guarded, because changing a workflow file changes what is held.

## Connectors and adapters

- A **connector** is a `ConnectorModule`: a name, its `EngineTool`s, the `jig.json` sections it reads, and its
  skills. Each tool classifies its own calls, builds a preview for a write, and runs through the API the runtime gives
  it. A connector never reads a credential itself, with two exceptions: `mongo` has the runtime resolve a database
  password and hands it to the MongoDB driver, which needs it to sign in, and never returns or records it; `api` has
  the runtime resolve a secret that a saved request names as a variable (in a header, a query or a body), puts it in
  that one request, and removes it from the answer. A connector
  that holds connections has `close()`, which the runtime's `stop()` calls, each with a grace period.
- An **adapter** is an `AgentAdapter`: `detect`, `doctor`, `planSetup`, `applySetup`, `removeSetup` and
  `syncSkills`. It never loads the agent. The Claude Code adapter's folder is also the Claude Code plugin.
- The **CLI** finds every adapter it knows, and no command names an agent.

See [CONTRIBUTING.md](../CONTRIBUTING.md) to add either.
