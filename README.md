<p align="center">
  <img src="docs/assets/jig-workbench.svg" width="100%" alt="Jig by ClawdBuilder. Let agents work without “Allow all”.">
</p>

<p align="center">
  <a href="#why-jig">Why Jig?</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="docs/privacy.md">Privacy</a> ·
  <a href="#for-teams">Teams</a> ·
  <a href="#supported-agents">Agents</a> ·
  <a href="#what-it-connects-to">Connectors</a> ·
  <a href="docs/README.md">Guides</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

# Jig Workbench

**How much access should an agent need to fix one bug?**

Jig is a local workbench for Claude Code, Codex, OpenCode and Pi. Choose which tools your agents can
use, which fields to mask and when to ask for approval. Let an agent investigate production issues
and prepare a fix on its own. Production writes through Jig stay blocked.

## Why Jig?

A customer paid, but the receipt never arrived. **Can your agent spot an email mismatch without seeing either address?**

<picture>
  <source media="(max-width: 720px)" srcset="docs/assets/agent-comparison-mobile.svg">
  <img src="docs/assets/agent-comparison.svg" width="100%" alt="In a manual CLI workflow you configure each agent, paste redacted logs and copy a file and line back into the terminal. With Jig the same agents share an approved tool list, see different masked email labels on retry and answer your question on the diff.">
</picture>

Replace every address with `[redacted]` and the clue disappears. Jig gives the same email the same label
for the day. The label changes on retry, so the agent knows to check how the code picks the recipient.
[Try the log search offline](docs/privacy.md#try-it-offline).

The standalone example shows a manual workflow. Each agent has its own controls. Jig adds
[one shared policy for your team](#for-teams) and [a place to review the fix](#why-copy-a-line-number-back-into-a-terminal).
Your agent can still send prompts, code and masked results to its provider.
[See what leaves your machine](docs/privacy.md#what-leaves-your-machine).

## Quickstart

You need Node.js **22.19 or newer** and npm on Linux, WSL2 or macOS. Preview setup before changing an agent's settings.

**From npm** · After the Workbench release, install Jig once for all four agents.

```bash
npm install -g @clawdbuilder/jig
jig --version
jig setup claude-code --dry-run
```

The Workbench release starts at `0.1.0`. If npm still serves the earlier Pi-only `0.5.11` release, use a checkout.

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

## Why copy a line number back into a terminal?

Ask your agent to [start a review](connectors/review/README.md#ask-about-a-changed-line). On the local review page, select the
changed line and click **Ask**. The waiting agent receives your question with the file, line and side of
the diff. Its answer appears under the code. You can reply there or inspect the next round in the same tab.

![The agent explains on line 4 of receipt.ts why a retry uses the original checkout email. The second review round is ready.](docs/assets/review-answer.png)

*Local demo with a sample order and a scripted reply. [See the question before sending it](docs/assets/review-ask.png).*

## What needs your attention?

**Five agents are running. Which one needs you?** The workbench groups plans, runs and decisions
by ticket. Here **ORDERS-12** is waiting for permission to open a pull request.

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
gateway check what the agent wants to do against your rules. Define them once in [`jig.json`](docs/configuration.md)
and share them across agents.

<picture>
  <source media="(max-width: 720px)" srcset="docs/assets/why-jig-mobile.png">
  <img src="docs/assets/why-jig.png" width="100%" alt="Three agents working on one repository. Separate setups repeat a rule in three places. With Jig, all three use the same jig.json configuration.">
</picture>

| When the agent asks to… | What Jig does |
| --- | --- |
| Read a ticket | Checks the configured connection and returns the permitted fields. |
| Open a pull request | Shows the target and proposed change. If the approved details change, the original approval no longer applies. |
| Write to a production database | Refuses the write. A personal rule cannot override that decision. |

These are examples of calls routed through Jig. Rules can be stricter, and a ticket's workflow can hold
an otherwise permitted action. See [approvals](docs/approvals.md) and [what each adapter covers](#supported-agents).

## When the work spans sessions

![Example workflow from research through planning, implementation and delivery. The next stage can require written notes, plan approval, tests and review at the current commit, or passing checks.](docs/assets/ticket-line.svg)

One agent fixes a bug. The tests pass. Another agent changes the retry logic and asks to push.
**Did those tests run on the commit you're about to approve?**

In the [example workflow](connectors/workflow/README.md#a-workflow-file), Jig's Git tool checks the commit before
asking for approval. A new commit puts the push on hold until the test command passes again.
Both agents follow the same rule on the local ticket. You can also require a [review of the diff](connectors/review/README.md).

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

Two developers can use the same tool list and masking rules. Each laptop keeps its own record of
what Jig allowed or blocked.

<picture>
  <source media="(max-width: 720px)" srcset="docs/assets/team-policy-mobile.svg">
  <img src="docs/assets/team-policy.svg" width="100%" alt="Two laptops extend the same jig.json. Laptop A records an allowed read. Laptop B records a blocked production write. Both activity histories stay local.">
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
[Code map](EGM.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
