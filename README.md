<picture>
  <source media="(max-width: 600px)" srcset="docs/assets/jig-cover-mobile.webp">
  <img src="docs/assets/jig-cover.webp" width="100%" alt="Jig. One set of rules for your coding agents. Three keys show the possible decisions — allow, ask or block.">
</picture>

<p align="center">
  <a href="#quickstart"><strong>Quickstart</strong></a> ·
  <a href="#supported-agents">Agents</a> ·
  <a href="#what-it-connects-to">Connectors</a> ·
  <a href="#for-teams">Teams</a> ·
  <a href="docs/privacy.md">Privacy</a> ·
  <a href="docs/README.md">Guides</a>
</p>

# Jig Workbench

Jig is a local workbench for **Claude Code, Codex, OpenCode and Pi**. Let an agent search logs and
prepare a fix. Review the exact pull request before it opens. Jig blocks production writes through its tools.

## Why Jig?

A customer paid, but the receipt never arrived. **Did the retry go to a different address?**
Here’s what the agent sees when it searches the logs for the same request.

<picture>
  <source media="(max-width: 650px)" srcset="docs/assets/receipt-logs-mobile.svg">
  <img src="docs/assets/receipt-logs.svg" width="100%" alt="Plain redaction shows [redacted] three times. Jig shows email#682eca at checkout and timeout, then email#33c621 on retry. The agent can see the change without seeing either address.">
</picture>

Jig gives the same email the same label for the UTC day. The new label on retry points to the code
that picks the recipient. [Reproduce this example offline](docs/privacy.md#try-it-offline) or
[see the fix on the diff](#review-the-fix-on-the-diff).

Your agent can still send prompts, code and masked results to its provider.
[See what leaves your machine](docs/privacy.md#what-leaves-your-machine).

## Quickstart

You need Node.js **22.19 or newer** and npm on Linux, WSL2 or macOS. Preview setup before changing an agent's settings.

**From npm** · After the Workbench release, install Jig once for all four agents.

```bash
npm install -g @clawdbuilder/jig@0.1.0
jig --version
jig setup claude-code --dry-run
```

Until Workbench `0.1.0` is available on npm, use a checkout.

**From a checkout** · Run in Bash.

```bash
git clone https://github.com/ClawdBuilder/jig-next.git
cd jig-next
npm ci --ignore-scripts
node packages/cli/src/main.ts setup claude-code --dry-run
```

Look for `Dry run: nothing was changed.` The preview lists the files Jig would create or update.
Replace `claude-code` with `opencode`, `pi` or `codex` for your agent.
Run the setup command without `--dry-run` to review and apply the changes. Keep Jig installed so each agent can load its files.

**[Finish setup for your agent →](docs/getting-started.md)** The guide covers plugin installation, sandbox
requirements, a disposable profile and removal. After setup, run `jig doctor` to check it and `jig ui` to
open the workbench. From a checkout, substitute `node packages/cli/src/main.ts` for `jig`.

## Review the fix on the diff

The retry used the current account email. The proposed fix uses the address saved at checkout.
[Start a review](connectors/review/README.md#ask-about-a-changed-line), select the changed line and click
**Ask**. Jig passes the file, line and side of the diff to the waiting agent. Its reply appears right there.

<picture>
  <source media="(max-width: 650px)" srcset="docs/assets/review-line-mobile.png">
  <img src="docs/assets/review-line.png" width="100%" alt="Line 4 of receipt.ts changes order.account.email to order.receiptEmail. Asked why, the agent explains that the account email can change after checkout.">
</picture>

*Local demo with a scripted reply. [See the question](docs/assets/review-ask.png) · [Open the full review](docs/assets/review-answer.png)*

## What needs your attention?

On ticket **ORDERS-12**, the agent wants to open a pull request. Check the repository and branches
before choosing **Go ahead**. Merging requires a separate decision.

<picture>
  <source media="(max-width: 650px)" srcset="docs/assets/approval-request-mobile.png">
  <img src="docs/assets/approval-request.png" width="100%" alt="On ORDERS-12, Claude Code is waiting for permission to open a pull request in orders-api from feat/retry into main.">
</picture>

*Local demo. [Open the full ticket](docs/assets/workbench-approval.png) to see the tests, the remaining scenario and the review holding up the merge.*

<details>
<summary><b>See the same ticket in Operations</b></summary>

Operations groups runs, approvals and recorded evidence by ticket. Select a ticket to open its files
or a run to inspect its state. The view reads Jig's daemon records, so an external terminal session does
not appear automatically.

![Operations shows the running agent, pending question, recorded test result, missing review and links to plan.md and notes.md.](docs/assets/workbench-operations.png)

</details>

## How it works

Define your rules in [`jig.json`](docs/configuration.md). The [agent adapter](#supported-agents)
and gateway check calls against those rules. Here are three examples for an agent investigating a bug.

| Decision | Agent request | What happens |
| --- | --- | --- |
| **Allow** | Search connected logs | Jig returns the matching events with sensitive fields masked. |
| **Ask** | Open a pull request | You review the target and proposed change. If the details change, Jig asks again. |
| **Block** | Write to a production database | Jig refuses the write. A personal rule cannot override it. |

These examples cover calls routed through Jig. Your rules can be stricter, and a workflow can hold
an otherwise permitted action. See [approvals](docs/approvals.md) and [what each adapter covers](#supported-agents).

## When the work spans sessions

One agent fixes the bug and the tests pass. A second agent changes the retry logic and asks to push.
**Did those tests run on the commit you're about to approve?**

<picture>
  <source media="(max-width: 650px)" srcset="docs/assets/push-check-mobile.svg">
  <img src="docs/assets/push-check.svg" width="100%" alt="Tests passed on the first commit. A second commit puts the push on hold. After tests pass on the second commit, Jig can ask for push approval.">
</picture>

In the [example workflow](connectors/workflow/README.md#a-workflow-file), Jig's Git tool checks the
current commit before asking for approval. Both agents follow the same rule on the local ticket.
You can also require a [review of the diff](connectors/review/README.md).

Use **Runs** to start, stop or resume a supported agent through the daemon. Use **Activity** to see why a call
was blocked. [The workbench guide](packages/ui/README.md) explains which actions need a daemon or a passkey.

## Supported agents

| Agent | Minimum version | How Jig participates | Setup |
| --- | --- | --- | --- |
| [Claude Code](adapters/claude-code/README.md) | 2.1.295 | A plugin checks tool calls and supplies the gateway. Claude Code supplies its shell sandbox. | [Install the plugin](docs/getting-started.md#claude-code) |
| [OpenCode](adapters/opencode/README.md) | 2.0.27 | A plugin checks calls, sandboxes shells and connects the gateway. | [Configure the plugin](docs/getting-started.md#opencode) |
| [Pi](adapters/pi/README.md) | 1.7.0 | An extension checks calls and provides Jig tools inside Pi. | [Install the extension](docs/getting-started.md#pi) |
| [Codex](adapters/codex/README.md) | 0.1.0 | `jig run codex` wraps the session in an OS sandbox. Jig checks gateway calls. Codex has no Jig per-call hook. | [Configure Codex](docs/getting-started.md#codex) |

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

## For teams

Share a list of approved tools and masking rules through a base [`jig.json`](docs/company-extensions.md#one-policy-across-laptops).
Each laptop keeps its own activity history.

<picture>
  <source media="(max-width: 650px)" srcset="docs/assets/team-policy-mobile.svg">
  <img src="docs/assets/team-policy.svg" width="100%" alt="Two laptops extend the same jig.json. One records an allowed log search and the other records a blocked production write. Each record stays on its laptop.">
</picture>

### We approved log search. Did we just approve the whole MCP server?

No. List the [tools your team reviewed](docs/company-extensions.md#vendors-mcp-servers) and pin their
definitions. Jig exposes only those tools from that server. If a pinned definition changes, Jig hides
the server's tools until the pin matches again.

### How do we apply our data policy across different agents?

Share a [base configuration](docs/company-extensions.md#one-policy-across-laptops). Lock the upstream server
list and mask fields such as `customerRef` in production results. Developers can add fields to that list.
Personal rules can override ordinary approval defaults. Production writes stay blocked.

### Can we see what happened without opening every laptop?

Today, [Activity](packages/ui/README.md#other-views) shows local decisions and blocked calls. Jig has no
central view across laptops and cannot see agents run outside it. Teams that need an independent record
can check access logs at the services they control.

### How do we track model costs?

Set [model limits for a stage](connectors/workflow/README.md#models-for-a-stage)
with the model proxy and inspect recorded costs with `jig usage`.

### Could a team chat mention start an investigation?

**Future idea.** An approved teammate could mention Jig with a request ID. An agent could investigate in
the background, prepare a private summary and wait for your approval before posting it. Jig does not
listen to team chat today.

## How far you can trust it

Jig applies rules at the boundaries described above. An agent running outside those boundaries, another program
under your account or a change you choose to approve can still cause harm.
Read the [threat model and reporting instructions](SECURITY.md) before connecting real systems.

## Learn more

[Guides](docs/README.md) · [Configuration](docs/configuration.md) · [Architecture](docs/architecture.md) ·
[Code map](EGM.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
