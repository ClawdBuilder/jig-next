# Changelog

Every change that matters to someone using Jig is written here. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

### OpenCode

- Jig for OpenCode: `@clawdbuilder/jig-opencode` (OpenCode 2.0.27 or newer). Its plugin, `dist/jig-plugin.js`, loaded
  through `plugins/jig.js`, judges every tool call with the policy engine before it runs (`patch` by every file of its
  V4A patch, codemode's `execute` and other MCP tools by name), blocks what would need a person, tightens
  `permission.evaluate`, strips credentials from shells, redacts results (failing closed), records decisions with
  `agent: "opencode"`, and pins the `jig` MCP server to Jig's gateway with `codemode: false`.
- `jig setup opencode` (with `--allow-gateway-tools`), `jig doctor` and `jig skills sync` for OpenCode.
- `npm run build:opencode` and `npm run check:opencode`.

### Gateway

- `--no-look-approval` (`lookApproval: false`): `Look in browser` opens a view-only page and asks again without it,
  for hosts whose agent shell runs beside the gateway.

### Policy

- `SECRET_ENV_VARS` and `isSecretEnvVar`: the credential variables an agent's shell should not inherit.

### Pi

- Jig for Pi: `@clawdbuilder/jig-pi` is now a Pi package (`npm:@clawdbuilder/jig-pi`, Pi 1.7.0 or newer). Its extension,
  bundled to `dist/jig-pi.mjs`, reads the canonical `jig.json` and judges every call of Pi's file tools, shell and other
  extensions' tools with the policy engine before it runs (blocking, or asking in Pi's terminal), freezes the arguments
  it judged, redacts secrets in tool results (failing closed), records decisions and turns with `enforcedBy: "pi"`,
  and registers `jig`, `pr`, `release`, `logs`, `jira` and `workflow`. "Look in browser" only shows a preview; the
  answer is given in Pi.
- `jig setup pi` lists `npm:@clawdbuilder/jig-pi` instead of `npm:@clawdbuilder/jig`.
- `jig doctor` for Pi: an error when both the v1 and v2 packages are listed, warnings for the v1 package alone, for
  `jig-pi` not being last among the packages, for `$JIG_HOME`, and that Pi has no OS sandbox yet. A `jig.json` in
  Pi's agent folder is named as an unused v1 file once `jig-pi` is listed.
- `npm run build:pi` and `npm run check:pi`.

### Workbench

- `jig ui` (`@clawdbuilder/jig-ui`): a read-only browser workbench for any agent. Tickets with their workflow stage,
  holds, repositories, scenarios and notes; the records, live; and the connectors, upstream pins, skills, agents and
  doctor lines, with each change shown as a command to run. It listens on `127.0.0.1` only, sets no cookie (a one-time
  fragment token is swapped for a bearer session), allows only `GET` besides that swap, and reads ticket files with
  `O_NOFOLLOW` and a one-link check.
- `WorkflowStateFile` in `@clawdbuilder/jig-protocol`: the read contract of a ticket's `workflow.json`.
- `CliOptions.signal` stops a long-running command.

## 0.1.0

The first standalone release of Jig v2. It needs no Pi, no Jig home folder and no company code.

### Policy

- One stateless policy engine for every agent: environments (`local`, `external`, `production`, plus your own
  `test` and `production` names), classification, first-match rules and a floor no setting lowers.
- Declarative `extends`: a company's policy as files. Production stays production, masks stay on, protected paths and
  mask fields add up.
- Protected paths by default: credential stores are secret, Jig's configuration and state are guarded, and paths moved by
  environment variables are followed.
- Shipped shell rules point `gh` and `glab` writes at Jig's `pr` and `release` tools.
- Workflow holds read across processes from `workflow-holds.json`, so a hold stops a shell `git push` as surely as a
  tool call.
- Records without arguments or output.

### Runtime

- One call from judgement through question, run, redaction, masking and capping to record.
- Secret backends: `pass`, `env`, `keychain`, `op`, `cmd` and `file`.
- Relays and transports configured in `jig.json` (relay protocol 1).
- Masking of personal data in production results, with stable daily tokens.
- A loopback preview server for "Look in browser", with a CSP, a single-use CSRF token and a time limit.

### Gateway

- An MCP server with native approval forms (`allow`, `allow-session`, `look`, `decline`).
- Connectors built in or loaded from the `connectors` section.
- Upstream MCP proxy: allowlisted tools, secrets in the environment only, SHA-256 tool pins (`strict` or `tofu`).

### Connectors

- `git-forge`: `pr` and `release` on GitHub (`gh`) and GitLab (`glab`), with `git.accounts`, `git.forges`,
  previews, fingerprints and merges pinned to the head commit.
- `logs`: read-only search over Elasticsearch, OpenSearch, a Dashboards or Kibana console proxy, and Loki.
- `jira`: Jira Data Center and Cloud, with rendered wiki-markup previews and `updateFields`.
- `workflow`: staged work per ticket, with holds the policy engine enforces.

### Agents

- Claude Code plugin: a pure policy hook (`PreToolUse` blocks on failure), the bundled gateway
  (`mcp__plugin_jig_gateway__*`) and a `jig` skill. Setup writes the OS sandbox and deny rules.
- Pi adapter: detect, doctor, setup of Pi's packages, skill sync.
- `jig` CLI: `doctor`, `setup` (with `--dry-run` and `--remove`), `status`, `lens` (table, JSON, JSON lines,
  OpenTelemetry), `skills sync` with overlays, and `pin`.
