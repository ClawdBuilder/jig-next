<p align="center">
  <img src="docs/assets/jig-workbench.svg" width="100%" alt="Jig by ClawdBuilder. One set of rules for your coding agents.">
</p>

<p align="center">
  <a href="#why-jig">Why Jig?</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#supported-agents">Agents</a> ·
  <a href="#what-it-connects-to">Connectors</a> ·
  <a href="docs/README.md">Guides</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

# Jig Workbench for coding agents

Jig gives Claude Code, Codex, OpenCode and Pi a shared set of rules and a local workbench.
Preview a pull request before it opens, keep production databases read-only and see why a ticket is waiting.

## Why Jig?

One agent fixes a payment bug. The tests pass. A second agent changes the retry logic and asks to push.
**Did those tests run on the commit you're about to approve?**

<picture>
  <source media="(max-width: 720px)" srcset="docs/assets/why-jig-mobile.png">
  <img src="docs/assets/why-jig.png" width="100%" alt="Three agents working on one repository. Separate setups repeat a rule in three places. With Jig, all three use the same jig.json configuration.">
</picture>

In the [example workflow](connectors/workflow/README.md#a-workflow-file), Jig's Git tool **checks the commit before asking for approval**.
A new commit puts the push on hold until the test command passes again.
You define the rule once in `workflows/` beside [`jig.json`](docs/configuration.md). Both agents follow it on the same local ticket.

## Quickstart

You need Node.js **22.19 or newer** and npm on Linux, WSL2 or macOS. Preview setup before changing an agent's settings.

**From a checkout** · Works before the first npm release. Run in Bash.

```bash
git clone https://github.com/ClawdBuilder/jig-next.git
cd jig-next
npm ci --ignore-scripts
node packages/cli/src/main.ts setup claude-code --dry-run
```

**From npm** · For a published release, install the CLI globally.

```bash
npm install -g @clawdbuilder/jig-cli
jig-v2 setup claude-code --dry-run
```

Look for `Dry run: nothing was changed.` The preview lists the files Jig would create or update.
Replace `claude-code` with `opencode`, `pi` or `codex` for your agent.
The installed command is `jig-v2` so it can coexist with Jig v1.

**[Finish setup for your agent →](docs/getting-started.md)** The guide covers plugin installation, sandbox
requirements, a disposable profile and removal. After setup, run `jig-v2 doctor` to check it and `jig-v2 ui` to
open the workbench. From a checkout, substitute `node packages/cli/src/main.ts` for `jig-v2`.

## What needs your attention?

A payment timed out. The agent has written a fix and wants to open a pull request.
On **ORDERS-12**, you can read the plan, check the test result and answer the request without leaving the ticket.

[![Jig ticket ORDERS-12. The agent requests permission to open a pull request. Tests passed, one scenario is pending and the workflow holds the merge until review.](docs/assets/workbench-approval.png)](docs/assets/workbench-approval.png)

*Example ticket from a local test run. Approving the pull request allows the agent to open it. Merging requires a separate decision.*

<details>
<summary><b>See the same ticket in Operations</b></summary>

Operations groups runs, approvals and recorded evidence by ticket. Select a ticket to open its files
or a run to inspect its state. The view reads Jig's daemon records, so an external terminal session does
not appear automatically.

![Operations shows the running agent, pending question, recorded test result, missing review and links to plan.md and notes.md.](docs/assets/workbench-operations.png)

</details>

## How it works

A workshop jig guides a tool along a set path. Here, the [agent adapter](#supported-agents) and
gateway check what the agent wants to do against your rules.

![The gateway allows a Jira read, asks you before opening a pull request and denies a production write.](docs/assets/how-it-works.svg)

| When the agent asks to… | What Jig does |
| --- | --- |
| Read a ticket | Checks the configured connection and returns the permitted fields. |
| Open a pull request | Shows the target and proposed change. If the approved details change, the original approval no longer applies. |
| Write to a production database | Refuses the write. A personal rule cannot override that decision. |

These are examples of calls routed through Jig. Rules can be stricter, and a ticket's workflow can hold
an otherwise permitted action. See [approvals](docs/approvals.md) and [what each adapter covers](#supported-agents).

## Take a ticket from idea to done

![Example workflow from research through planning, implementation and delivery. The next stage can require written notes, plan approval, tests and review at the current commit, or passing checks.](docs/assets/ticket-line.svg)

Choose the [stages and evidence](connectors/workflow/README.md) your team needs. For a payment fix, you might
require tests on the current commit, a [review of the diff](connectors/review/README.md) and a scenario proving
a retry creates only one charge. A new commit can make an earlier test result stale.

Use **Runs** to start, stop or resume a supported agent through the daemon. Use **Activity** to see why a call
was blocked. [The workbench guide](packages/ui/README.md) explains which actions need a daemon or a passkey.

## Supported agents

| Agent | Minimum version | How Jig participates | Setup |
| --- | --- | --- | --- |
| [Claude Code](adapters/claude-code/README.md) | 2.1.295 | A plugin checks tool calls and supplies the gateway. Claude Code supplies its shell sandbox. | [Install the plugin](docs/getting-started.md#claude-code) |
| [OpenCode](adapters/opencode/README.md) | 2.0.27 | A plugin checks calls, sandboxes shells and connects the gateway. | [Configure the plugin](docs/getting-started.md#opencode) |
| [Pi](adapters/pi/README.md) | 1.7.0 | An extension checks calls and provides Jig tools inside Pi. | [Install the extension](docs/getting-started.md#pi) |
| [Codex](adapters/codex/README.md) | 0.1.0 | `jig-v2 run codex` wraps the session in an OS sandbox. Jig checks gateway calls. Codex has no Jig per-call hook. | [Configure Codex](docs/getting-started.md#codex) |

Adapter support and daemon launch support differ. Check the agent named in the run preview before starting.
[Platform requirements and test coverage](CONTRIBUTING.md#platforms-and-tests) include sandbox prerequisites.

## What it connects to

| Connector | Try asking your agent | What requires a decision |
| --- | --- | --- |
| [GitHub and GitLab](connectors/git-forge/README.md) | “Show me the PR checks.” | Remote changes, including pushes, releases and merges, need approval. |
| [Jira](connectors/jira/README.md) | “Read ORDERS-12 and draft a comment.” | Posting the comment needs approval. Cloud and Data Center are supported. |
| [Logs](connectors/logs/README.md) | “Find the first timeout in staging.” | Read-only search of configured sources. |
| [MongoDB](connectors/mongo/README.md) | “Explain this query plan.” | Test writes need approval. Production writes are denied. |
| [HTTP APIs](connectors/api/README.md) | “Find the saved refund request.” | Jig checks the configured host and environment before a request runs. |
| [CI and deployments](connectors/ops/README.md) | “Which check failed on this branch?” | A rerun or test deployment needs approval. Production deployments are denied. |
| [Review](connectors/review/README.md) | “Show me what changed in this commit.” | You sign off on the diff using a passkey. |
| [Workflow](connectors/workflow/README.md) | “What is holding this ticket?” | Each stage specifies the evidence required to advance. |

Jig can also front [upstream MCP servers](docs/configuration.md). When a pinned tool definition changes,
Jig hides that server's tools until you review the change.

## For teams

Share a base configuration and [lock settings](docs/company-extensions.md) that personal files must preserve.
Store references to credentials in configuration. Use [model limits for a stage](connectors/workflow/README.md#models-for-a-stage)
with the model proxy, and inspect recorded costs with `jig-v2 usage`.

## How far you can trust it

Jig applies rules at the boundaries described above. An agent running outside those boundaries, another program
under your account or a change you choose to approve can still cause harm.
Read the [threat model and reporting instructions](SECURITY.md) before connecting real systems.

## Learn more

[Guides](docs/README.md) · [Configuration](docs/configuration.md) · [Architecture](docs/architecture.md) ·
[Code map](EGM.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
