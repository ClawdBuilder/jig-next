# Jig documentation

Start with the page for what you want to do.

| You want to | Read |
| --- | --- |
| Install Jig in Claude Code, Pi, OpenCode or Codex and check it works | [Getting started](getting-started.md) |
| See tickets, the trace and the setup in a browser | [Getting started: the workbench](getting-started.md#the-workbench) and [jig-ui](../packages/ui/README.md) |
| Write or change `jig.json` | [Configuration](configuration.md) |
| Understand what asks, what runs at once, and how a question is answered | [Approvals](approvals.md) |
| Roll Jig out across an organization without writing code | [Company extensions](company-extensions.md) |
| Decide how a remote HTTP MCP provider would fit | [Remote HTTP MCP](designs/remote-http-mcp.md) |
| Understand how the pieces fit, or change the engine | [Architecture](architecture.md) |
| Build a relay that makes requests for Jig | [Relay protocol](relay-protocol.md) |

Each connector and adapter has its own README:
[git-forge](../connectors/git-forge/README.md) · [logs](../connectors/logs/README.md) ·
[jira](../connectors/jira/README.md) · [workflow](../connectors/workflow/README.md) ·
[review](../connectors/review/README.md) · [mongo](../connectors/mongo/README.md) ·
[api](../connectors/api/README.md) · [ops](../connectors/ops/README.md) ·
[Claude Code](../adapters/claude-code/README.md) · [Pi](../adapters/pi/README.md) ·
[OpenCode](../adapters/opencode/README.md) · [Codex](../adapters/codex/README.md).

The threat model is in [SECURITY.md](../SECURITY.md). Contributors start with [CONTRIBUTING.md](../CONTRIBUTING.md)
and [EGM.md](../EGM.md).
