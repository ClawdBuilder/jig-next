# Jig guides

**[Install Jig](getting-started.md)** → **[Choose an agent](#choose-an-agent)** → **[Open the workbench](getting-started.md#the-workbench)**

Start with a [missing receipt](privacy.md#try-it-offline). Run an offline example that lets an agent spot
an email mismatch without seeing either address. Then [check what leaves your machine](privacy.md#what-leaves-your-machine)
before connecting a real service.

![In the workbench, one ticket links a running agent, a pending request, tests and a plan.](assets/workbench-operations.png)

## Choose an agent

| Agent | Start here | Understand the integration |
| --- | --- | --- |
| Claude Code | [Plugin and settings](getting-started.md#claude-code) | [Hooks and gateway](../adapters/claude-code/README.md) |
| OpenCode | [Plugin setup](getting-started.md#opencode) | [Shell isolation and tools](../adapters/opencode/README.md) |
| Pi | [Extension setup](getting-started.md#pi) | [Events and built-in tools](../adapters/pi/README.md) |
| Codex | [Managed configuration](getting-started.md#codex) | [Outer sandbox and gateway](../adapters/codex/README.md) |

## Choose a task

| Task | Guide |
| --- | --- |
| Share approved MCP tools and masking rules | [One policy across laptops](company-extensions.md#one-policy-across-laptops) |
| Ask about a changed line without switching to the terminal | [Line comments and replies](../connectors/review/README.md#ask-about-a-changed-line) |
| See why a run is waiting | [Workbench](../packages/ui/README.md) · [CLI commands](../packages/cli/README.md) |
| Read the issue and define what counts as done | [Jira](../connectors/jira/README.md) · [Workflows](../connectors/workflow/README.md) |
| Investigate an incident | [Logs](../connectors/logs/README.md) · [MongoDB](../connectors/mongo/README.md) · [Saved API requests](../connectors/api/README.md) |
| Review the diff and open a pull request | [Review](../connectors/review/README.md) · [GitHub and GitLab](../connectors/git-forge/README.md) |
| Check a build or deployment | [CI and runtime](../connectors/ops/README.md) |
| Inspect usage or remove Jig | [Costs](getting-started.md#see-what-your-agents-cost) · [Remove setup](getting-started.md#take-it-out-again) |

## Set the rules

[Configuration](configuration.md) covers `jig.json`. [Approvals](approvals.md) explains what you sign.
[Company extensions](company-extensions.md) covers shared settings and locks. Read the
[sandbox guide](../packages/sandbox/README.md) and [threat model](../SECURITY.md) before widening access.

## Build and extend

Start with [architecture](architecture.md), the [code map](../EGM.md) and [contributing](../CONTRIBUTING.md).
For integration work, see the [relay protocol](relay-protocol.md) and the
[remote HTTP MCP design](designs/remote-http-mcp.md). The [ACP trial](../scripts/acp/README.md) and
[supervisor benchmark](../scripts/bench/supervisor/README.md) are opt-in experiments.

[Jig Workbench](../README.md) · [Logo](assets/jig-mark.svg) · [Release history](../CHANGELOG.md) · [Notice maintenance](../scripts/notices-overrides/README.md)
