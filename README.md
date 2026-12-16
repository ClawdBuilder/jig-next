# Jig

**Policy, approvals and audit for coding agents.** Jig judges every tool call an agent makes before it runs: file reads
and writes, shell commands and MCP tools. Reads go on. Writes that matter ask a person, who sees the real change.
A floor holds whatever the settings say: production writes, credential files and Jig's own configuration.

Jig is plain configuration (`jig.json`) plus a small engine that any agent can host. It ships with adapters for
**Claude Code**, **Pi** and **OpenCode**, and with connectors for **GitHub and GitLab**, **log stores**, **Jira**,
**ticket workflows**, **code review**, **MongoDB**, **saved API requests**, and **CI, deploys and Kubernetes**.

`v0.2.0-beta.1` (beta) · MIT · Node.js 22.19 or newer

## Why Jig

- **One policy engine, every agent.** A hook and a gateway judge with the same engine and the same `jig.json`. One
  CLI sets up, checks and reads every agent.
- **A floor no setting lowers.** Production writes are denied. Credential folders are closed to the file tools and to the
  sandboxed shell. Jig's configuration cannot be edited by the agent it governs. A company layer can only tighten it.
- **Approvals that show the real change.** A pull request, a release or a Jira comment is previewed as it will be sent.
  What the person approved is fingerprinted (SHA-256). If the target changed in the meantime, the write is refused.
- **Secrets never reach the model.** Settings hold references (`pass:`, `env:`, `op://`, …), not values. Jig
  attaches credentials itself. Results from production are masked before the agent sees them.
- **Records, not transcripts.** Every decision is logged without arguments or output. `jig lens` reads the records,
  and can export them as OpenTelemetry logs.
- **What your agents cost.** Each agent records its model turns as it works, with cached and not cached tokens apart.
  `jig usage` and the workbench's Usage page show a month per model, agent, session and ticket.
- **A read-only workbench for any agent.** `jig ui` opens a local browser page with the active tickets and their notes,
  the records as they arrive, and the plugins, upstream pins and agents. It changes nothing: every change is a command
  it shows you to run.

## How it works

```mermaid
flowchart LR
    agent["Coding agent<br/>Claude Code · Pi · OpenCode"]
    hook["Hook<br/>stateless policy"]
    sandbox["OS sandbox"]
    gateway["Jig gateway<br/>MCP server"]
    config[("jig.json<br/>+ extends")]
    connectors["Connectors<br/>git-forge · logs · jira · workflow · review · mongo · api · ops"]
    upstreams["Upstream MCP servers<br/>pinned"]
    person(("Person"))
    systems["GitHub · GitLab<br/>log stores · Jira"]

    agent -- "every tool call" --> hook
    agent -- "shell commands" --> sandbox
    agent -- "MCP tools" --> gateway
    hook --> config
    gateway --> config
    gateway --> connectors
    gateway --> upstreams
    gateway -. "asks" .-> person
    connectors --> systems
```

- **The hook** judges every built-in tool call (`Read`, `Write`, `Edit`, `Bash`, …). It loads only the policy
  engine. It keeps nothing between calls, and it blocks the call if anything goes wrong.
- **The OS sandbox** confines what a shell command can reach, from the same protected paths the hook uses. For Claude
  Code, `jig setup` writes Claude Code's own sandbox and deny rules. For Pi and OpenCode, Jig runs the shell itself in
  [jig-sandbox](packages/sandbox/README.md): bubblewrap on Linux, Seatbelt on macOS. A sandbox that cannot start refuses
  the command and says how to fix it.
- **The gateway** is an MCP server. It runs Jig's connectors and proxies vendors' MCP servers, whose tools it pins by
  SHA-256. It asks the person through the agent's native MCP form or a local browser page.
- **Adapters** set up an agent (`jig setup`), check it (`jig doctor`) and copy skills into it (`jig skills sync`).
- **The workbench** (`jig ui`) shows tickets, the trace and the setup in a browser page on `127.0.0.1`, whichever agent
  and terminal you use, and can set a detected agent up or remove its setup after a reviewed profile choice.

[Architecture](docs/architecture.md) explains the layers in depth.

## Quickstart

### Install from npm (beta)

```bash
npm install -g @clawdbuilder/jig-cli@beta   # one package, nothing else to install
alias jig=jig-v2                            # the beta's command is jig-v2, which leaves Jig v1's jig alone
jig --version && jig doctor
```

Claude Code. Setup writes the settings; Claude Code installs the plugin from its npm package, which is also its
marketplace:

```bash
jig setup claude-code --yes --allow-gateway-tools
npm install -g @clawdbuilder/jig-claude-code@beta
claude plugin marketplace add "$(npm root -g)/@clawdbuilder/jig-claude-code"
claude plugin install jig@clawdbuilder
```

Pi. Setup lists Jig for Pi at the CLI's own version, last among Pi's packages:

```bash
jig setup pi --yes
pi install npm:@clawdbuilder/jig-pi@0.2.0-beta.1   # installs it now; the version is the one jig --version prints
```

OpenCode. Setup points OpenCode at the plugin and gateway inside the installed CLI, so install the CLI globally
rather than run it through `npx`:

```bash
jig setup opencode --yes
```

Then `jig doctor` checks every agent, and `jig ui` opens the read-only workbench.

### From a checkout

```bash
git clone https://github.com/ClawdBuilder/jig-next.git && cd jig-next
npm ci --ignore-scripts
alias jig="node $PWD/packages/cli/src/main.ts"
```

#### Claude Code

```bash
npm run build:claude                                 # bundles the hook and the gateway into adapters/claude-code/dist
jig setup claude-code --dry-run                      # shows what would change
jig setup claude-code --yes --allow-gateway-tools    # writes jig.json, the sandbox and the deny rules
claude --plugin-dir "$PWD/adapters/claude-code"      # starts Claude Code with the Jig plugin
jig doctor && jig status
jig ui                                               # the read-only workbench in your browser; Ctrl+C stops it
```

#### Pi

```bash
jig setup pi --dry-run
jig setup pi --yes        # lists npm:@clawdbuilder/jig-pi, the Jig for Pi extension, last among Pi's packages
pi install npm:@clawdbuilder/jig-pi                  # installs it now
jig doctor                # says whether Jig's OS sandbox works here (Linux: sudo apt install bubblewrap)
```

#### OpenCode

```bash
npm run build:opencode                               # the plugin, gateway, sandbox shim and proxy bundles, from a checkout
jig setup opencode --dry-run
jig setup opencode --yes  # writes plugins/jig.js, jig-sh and the jig MCP server in OpenCode's opencode.json
jig doctor                # says whether Jig's OS sandbox works here
```

[Getting started](docs/getting-started.md) covers installation, removal and trying Jig in an isolated profile.

## Connectors

| Connector | Tool | Works with | Writes |
| --- | --- | --- | --- |
| [`git-forge`](connectors/git-forge/README.md) | `pr`, `release` | GitHub (`gh`), GitLab (`glab`) | Ask with a preview; a merge only goes through at the head commit the person saw |
| [`logs`](connectors/logs/README.md) | `logs` | Elasticsearch, OpenSearch, a Dashboards or Kibana console proxy, Loki | None: read-only. Production results are masked |
| [`jira`](connectors/jira/README.md) | `jira` | Jira Data Center and Jira Cloud | Ask, with the text rendered as Jira will show it |
| [`workflow`](connectors/workflow/README.md) | `workflow` | Jig's state folder | Holds that stop writes and pushes in a ticket's repositories until its conditions are met |
| [`review`](connectors/review/README.md) | `review` | git, a local page in the person's browser | Line comments handed to the agent round by round; approval only by the person's passkey, which a workflow counts as `review-done` |
| [`mongo`](connectors/mongo/README.md) | `mongo` | MongoDB, directly or through an SSH forward or a company tunnel | Ask with a preview and a count, in test environments only. Reads go through allow or deny lists, and production reads must use an index |
| [`api`](connectors/api/README.md) | `api` | Saved requests in Postman, Bruno, OpenAPI and `.http` collections, on the hosts `jig.json` pins | Ask with the exact request as a preview; production is read-only |
| [`ops`](connectors/ops/README.md) | `ci`, `deploy`, `runtime` | GitHub Actions, GitLab CI, Jenkins and Concourse; Helm, `kubectl` and version pins; Kubernetes | Ask with the exact request or command as a preview, in test environments only; production is never deployed to |

A connector is configured by a section of `jig.json` named after it: `git`, `logs`, `jira`, `workflow`, `review`, `mongo`, `api` or
`ops`. A company can add its own connectors through the `connectors` section ([Company extensions](docs/company-extensions.md)).

## Security guarantees

- **Fail closed.** A call that cannot be judged is denied. If the configuration has a problem, only reads go on.
- **Production is read-only.** No rule, extended file or session answer allows a production write.
- **Protected paths.** Credential stores (`~/.ssh`, `~/.aws`, `gh` and `glab` logins, the password store, …) are
  secret, and Jig's configuration and state are guarded, for the file tools and the sandboxed shell alike.
- **Masking and redaction.** Production and unknown environments are masked for personal data. Credentials are
  redacted from results, records and errors.
- **Defense in depth.** The hook, the OS sandbox and the gateway each enforce the same policy. None depends on the
  model behaving well.

The threat model and its limits are in [SECURITY.md](SECURITY.md).

## Documentation

| Read | For |
| --- | --- |
| [docs/getting-started.md](docs/getting-started.md) | Installing and checking Jig in Claude Code, Pi and OpenCode |
| [docs/configuration.md](docs/configuration.md) | Every key of `jig.json` |
| [docs/approvals.md](docs/approvals.md) | How reads, writes and questions work |
| [docs/company-extensions.md](docs/company-extensions.md) | Layering an organization's policy, connectors, workflows and skills |
| [docs/architecture.md](docs/architecture.md) | The layers and how a call flows through them |
| [docs/relay-protocol.md](docs/relay-protocol.md) | The HTTP relay contract (protocol 1) |
| [EGM.md](EGM.md) | The engineering map of this repository |
| [CONTRIBUTING.md](CONTRIBUTING.md) · [AGENTS.md](AGENTS.md) | Working on Jig |

## License

[MIT](LICENSE)
