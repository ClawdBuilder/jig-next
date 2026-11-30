# Jig (v2)

Zero-trust governance, policy hooks, and MCP gateway for coding agents.

## Workspaces

- `packages/protocol` — shared contracts (`Operation`, `EngineTool`, `ConnectorModule`, `AgentAdapter`, `RecordLine`)
- `packages/policy` — stateless policy engine (`~/.config/jig/jig.json`, declarative `extends`, protected paths, shipped rules, redact, records)
- `packages/runtime` — stateful execution engine (vault secrets, relays, masking, capping, clickable browser preview server)
- `packages/gateway` — MCP server with native approval forms + clickable browser Look, external connectors, and upstream MCP proxy with SHA-256 tool pinning
- `packages/cli` — cross-agent CLI (`doctor`, `setup`, `status`, `skills sync`, `pin`, `lens` + OpenTelemetry JSON export)
- `connectors/git-forge` — GitHub & GitLab `pr` and `release` connector
- `connectors/logs` — read-only Elasticsearch, OpenSearch, Dashboards proxy, and Loki connector
- `connectors/jira` — Jira Data Center & Cloud connector with rendered wiki previews and fingerprint checks
- `adapters/claude-code` — self-contained Claude Code plugin (bundled hook + gateway) and `AgentAdapter`
- `adapters/pi` — Pi `AgentAdapter`

## Quick Verification

```bash
npm ci --ignore-scripts
npm run check
npm test
npm run check:claude
```
