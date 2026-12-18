# Company extensions

An organization can roll Jig out with files alone: its policy, its connector defaults, its workflows and its skills. It
writes no TypeScript, ships no plugin, and cannot weaken the floor. Each person keeps a `jig.json` of their own that
extends the company's, and adds only what is theirs: tokens, accounts, local preferences.

Acme is used as the example organization throughout.

## One policy across laptops

Suppose the team approves searching production logs for a request ID. You need to mask a customer
reference in the results, and developers need the same search when they switch agents.

<picture>
  <source media="(max-width: 720px)" srcset="assets/team-policy-mobile.svg">
  <img src="assets/team-policy.svg" width="100%" alt="Two laptops extend the same jig.json. Each keeps its own record of allowed and blocked calls.">
</picture>

Put the following in the **shared** file and have each developer extend it.

```json
{
  "locks": ["upstreams"],
  "maskFields": ["customerRef"],
  "upstreams": {
    "observability": {
      "command": "example-observability-mcp",
      "environment": "production",
      "readTools": ["query_logs"],
      "pin": "strict"
    }
  }
}
```

The command is fictional. Use a reviewed server with read-only credentials. [Review and pin its tool
definition](#vendors-mcp-servers) on each installation. Other tools on that server stay hidden. If the
definition of `query_logs` changes, the gateway stops offering it until the pin matches again.

- **What gets masked?** Jig masks recognized personal data and the additional field `customerRef`
  in production results. Personal files can add fields. Test representative results before connecting a
  service. Free text and [what someone pastes into a prompt](privacy.md#what-leaves-your-machine) need
  separate consideration.
- **Who can change the rules?** A [lock](configuration.md#locks) on `upstreams` flags a personal
  override as a configuration problem. Jig blocks writes while configuration problems remain.
  Reads can continue. Personal rules take precedence over ordinary approval defaults.
- **Who can see decisions?** The local [Activity view](../packages/ui/README.md#other-views)
  records which calls ran, needed a decision or were blocked. Each installation keeps its own records.
  Jig does not collect them into an organization-wide dashboard.

Jig [trusts the person running it](../SECURITY.md#threat-model). Someone who controls the laptop can
choose a different configuration or run another client. If a restriction must hold for every client,
enforce it at the service or a company-managed gateway and use its access logs for independent review.

## What a company ships

A folder, usually a git repository each person clones to the same place:

```text
~/src/acme-jig/
├── jig.json              # policy and connector defaults
├── workflows/
│   └── feature.json      # staged work per ticket
├── skills/
│   └── review/SKILL.md   # a skill to copy into each agent
└── overlays/
    └── review.md         # Acme's rules, appended to a skill
```

Each person's own `~/.config/jig/jig.json`:

```json
{
  "extends": "~/src/acme-jig/jig.json",
  "jira": { "auth": { "token": "pass:work/jira-token" } },
  "git": { "accounts": { "github.com:me/*": "my-personal" } }
}
```

Then each person runs:

```bash
jig-v2 setup claude-code --yes      # or: jig-v2 setup pi --yes
jig-v2 doctor                       # names any problem in either file
jig-v2 skills sync                  # copies the company's skills
```

`extends` takes one path or a list, absolute, from `~/`, or relative to the file that names it. A company file may
itself extend others, such as a shared base and a team file (up to 8 deep).

## Policy

The company's file holds the same policy keys as anyone's ([Configuration](configuration.md)):

```json
{
  "environments": {
    "staging": { "kind": "test" },
    "uat": { "kind": "test", "mask": true },
    "prod": { "kind": "production" }
  },
  "rules": [
    { "tool": "pr", "action": "merge", "decision": "ask", "approval": "review" },
    { "tool": "bash", "action": "outside", "command": "docker compose *", "decision": "ask" }
  ],
  "classify": [
    { "tool": "db_query", "param": "database", "pattern": "^prod-", "environment": "prod", "effect": "read" }
  ],
  "protectedPaths": { "secret": ["~/.config/acme/tokens"] },
  "maskFields": ["customerRef", "accountHolder"],
  "secrets": { "backends": ["pass", "cmd"], "commands": { "acme-sso": ["acme-sso", "token", "--print"] } }
}
```

What the layers can do:

| The company can | A person can | Nobody can |
| --- | --- | --- |
| Define test and production environments | Make a test environment production, or turn its mask on | Lower production to test, or turn a production mask off |
| Add protected paths and mask fields | Add more | Remove one |
| Write rules and classification rules | Write rules that match first, so they override the company's above the floor | Allow a production write, or an unnamed shell command outside the sandbox |
| Turn secret backends on, declare commands | Turn a backend off (`disabledBackends`) | — |
| Set section defaults | Lay their own values over them | — |

A company rule can tighten as well as loosen. A rule that asks for every `pr merge` holds until a person writes one of
their own.

## Connector defaults

Every section in the company's file is a default. The person's section is laid over it key by key. A few keys combine
differently, because an object there is one choice, or a list must add up:

| Section | Key | How it combines |
| --- | --- | --- |
| `logs` | `backend.auth` | The person's replaces the company's whole |
| `logs` | `backend.auth` / `backend.transport` | Exclude each other: setting one drops the other |
| `jira` | `auth` | The person's replaces the company's whole |
| `jira` | `privateNames` | Add up, the company's first |
| `git` | `accounts` | Ordered: the person's patterns are tried before the company's |
| `git` | `protected`, `ticketKeys`, a rule's `formats` or `forbid` | The person's list replaces the company's; a rule is laid over key by key. A company can [lock](configuration.md#locks) `git.branchName` and the others so a person cannot weaken them |
| `workflow` | `folders`, `disabled` | Add up, the company's first |

So the company says where things are, and the person says who they are:

```json
{
  "git": {
    "base": "main",
    "prTitle": "^[A-Z]+-\\d+ .+",
    "forges": { "gitlab.acme.example": "gitlab" },
    "accounts": { "github.com:acme/*": "acme-work" }
  },
  "logs": {
    "backend": { "url": "https://logs.acme.example", "consoleProxy": "/api/console/proxy" },
    "environments": {
      "staging": { "index": "app-staging-*" },
      "prod": { "index": "app-prod-*", "jigEnvironment": "prod" }
    },
    "maxWindow": "7d"
  },
  "jira": {
    "site": "https://jira.acme.example",
    "projects": ["ABC", "OPS"],
    "updateFields": ["summary", "description", "labels", "priority", "assignee", "Story Points"],
    "privateNames": ["acme-internal", "build-host-01"]
  }
}
```

Each person then adds `logs.backend.auth` and `jira.auth` with their own secret references.

### A relay instead of tokens

When people sign in through a relay ([relay protocol](relay-protocol.md)), the company gives its address and services.
Each person adds only Jig's token for it:

```json
"transports": { "acme": { "kind": "relay", "url": "http://127.0.0.1:8700", "services": { "jira": "jira", "logs": "logs" } } },
"jira": { "auth": { "transport": "acme" } },
"logs": { "backend": { "url": "https://logs.acme.example", "transport": "acme" } }
```

```json
"transports": { "acme": { "token": "pass:work/relay-token" } }
```

### Vendors' MCP servers

Use `upstreams` in `jig.json` to put a company-approved MCP server behind Jig. The agent calls Jig. Jig starts
the server as a local process, discovers tools with `tools/list` and forwards permitted calls with `tools/call`.
Each server keeps its own tool names and input schemas.

This example uses the `prod` and `staging` environments and the `pass` backend defined above. Substitute your
approved executables and secret references. The example commands are fictional. Install and review each program
before starting it, since the program runs with your user permissions and receives its configured secrets.

```json
{
  "upstreams": {
    "observability": {
      "command": "example-observability-mcp",
      "environment": "prod",
      "secretEnv": { "OBSERVABILITY_TOKEN": "pass:work/observability-token" },
      "readTools": ["query_logs", "service_status"]
    },
    "tickets": {
      "command": "example-tickets-mcp",
      "environment": "staging",
      "secretEnv": { "TICKETS_TOKEN": "pass:work/tickets-token" },
      "readTools": ["ticket_search", "ticket_read"],
      "writeTools": ["ticket_comment"]
    }
  }
}
```

Use a read-only account for observability. Give the ticket server only the permissions it needs in staging.
Jig trusts the configured environment and the read/write lists. A misleading tool name, an incorrect classification
or credentials that reach other targets can invalidate those assumptions. Use separate entries and credentials
for different targets.

**Review and pin the tools.** Inspect the provider and its tool definitions before accepting them. Each command
below starts the named server and saves a pin for the selected tools.

```bash
jig-v2 pin observability --accept
jig-v2 pin tickets --accept
```

| Concern | Contract |
| --- | --- |
| Launch | `command` and `environment` are required. Optional `args`, `cwd` and `env` configure the process. The default working directory is the settings folder. Use `secretEnv` for secret references. |
| Visibility | Jig exposes only tools listed in `readTools` or `writeTools`. A name in both lists makes the section invalid. An optional `prefix` applies to every exposed tool. By default, Jig tries the server name as a prefix on collision. |
| Pins | The default `strict` mode needs an accepted pin. Optional `"pin": "tofu"` trusts the first discovery. Pins cover the selected names, descriptions and input schemas. They cannot verify the executable or its behavior. |
| Failures | If a provider fails to start or its tools differ from the pin, Jig reports it in status and keeps healthy providers available. Invalid configuration can prevent the entire section from starting. |
| Writes | In this example a staging comment asks for approval. Its preview shows the tool, environment and JSON arguments. It does not fetch a remote diff. Jig refuses production writes before forwarding the call and treats unknown environments as production. |
| Results | Jig redacts known secrets, applies the environment's masking rules and caps output. Call records include the tool, decision and outcome. |

The [remote HTTP MCP decision](designs/remote-http-mcp.md) covers company-managed bridges and their limits.

## Workflows

Workflow definitions are JSON files. Jig reads them from `workflows/` beside the person's `jig.json`, and from every
folder in `workflow.folders`: the company's, then the person's.

```json
"workflow": { "folders": ["~/src/acme-jig/workflows"] }
```

A workflow names stages, and the calls each stage holds until a condition is met. For example, no `git push` until
the tests pass at HEAD, or no `pr create` until a review is done. Jig enforces the holds in the hook and the gateway
alike. The workflow folders are guarded, so an agent cannot edit its way past a hold. The file format and the
conditions are in [connectors/workflow](../connectors/workflow/README.md).

## Skills and overlays

`jig-v2 skills sync` copies skills into each agent's skills folder. The built-in connectors' skills come on their
own: `git-forge`, `workflow` and `review`, and `jira` and `logs` once their section is set up. A company adds
**overlays** (its own rules, appended to a skill) and **sources** (whole skills of its own, or a built-in one under the
company's name):

```json
"skills": {
  "sources": [
    { "name": "acme-deploy", "path": "~/src/acme-jig/skills/deploy" },
    { "name": "acme-git-forge", "builtIn": "git-forge" }
  ],
  "overlays": [
    { "skill": "jira", "displayName": "Acme", "path": "~/src/acme-jig/overlays/jira.md" },
    { "skill": "acme-git-forge", "displayName": "Acme", "path": "~/src/acme-jig/overlays/git-forge.md" }
  ]
}
```

The overlay for `jira` needs no source: it is appended to the built-in `jira` skill. `acme-git-forge` takes the
place of the built-in `git-forge`, so the agent gets one git skill, with the company's name. `"builtIns"` turns
built-in skills off (`{ "review": false }`, or `false` for all), and on (`{ "jira": true }`).

**Upgrading from paths into a Jig clone.** A source such as
`{ "name": "git-forge", "path": "~/src/jig-next/connectors/git-forge/skills/git-forge" }` can go: the built-in is
found in Jig's install. Under another name, write `{ "name": "acme-git-forge", "builtIn": "git-forge" }` instead of the
path. A path copy of a built-in skill under another name is synced beside the built-in, and the sync warns of it.

What a sync does with each source:

1. Copies the folder to `<agent skills folder>/<name>/`, so `acme-review` lands in `acme-review/`.
2. **Syncs the frontmatter:** sets `name:` to the source's name, and adds "Includes Acme rules." to `description:`
   for the overlays applied. A generic skill becomes `acme-review` in the agent's list, and the description says it
   carries the company's rules.
3. Appends each overlay without its frontmatter, under `## Acme rules`.
4. Marks the folder with `.jig-skill`. A folder without the mark that holds a different skill is the person's own,
   and the sync stops before writing anything into that agent. A built-in skill nobody named is the exception: it is
   left out of that agent with a warning, and the rest is synced.

Naming each source `{company}-<skill>` keeps the company's version beside the original. It also tells the person, at a
glance, which skill carries the company's rules.

**Paths** in `skills` resolve from the folder of the person's `jig.json`, even when they are written in the
company's file. Write them from `~/`, and say where people should clone the company's folder. The same holds for
`workflow.folders` and `connectors`.

## When code is needed

Only to reach a system no connector covers. A connector is a package that exports a `ConnectorModule`, listed in the
`connectors` section:

```json
"connectors": { "billing": "@acme/jig-billing" }
```

Loading it runs its code, so treat it like any dependency you install. Everything else on this page is configuration.
[CONTRIBUTING.md](../CONTRIBUTING.md#add-a-connector) says how to write one.

### The connector contract in the beta

The packages on npm (`@clawdbuilder/jig-cli`, `@clawdbuilder/jig-pi`, `@clawdbuilder/jig-claude-code`) are bundles. The
packages inside them, such as `@clawdbuilder/jig-protocol` and `@clawdbuilder/jig-runtime`, are not published, so
there is nothing of Jig's for a connector to import when it runs. The contract for a connector outside this
repository is:

- **Types only from Jig.** Write `import type { ConnectorModule, EngineTool, JigApi } from "@clawdbuilder/jig-protocol"`
  and nothing else from `@clawdbuilder/*`. `import type` is erased when the connector is compiled, so no Jig package
  has to be there when it loads. For the types, point a devDependency at a checkout of Jig at the same version, as in
  `"@clawdbuilder/jig-protocol": "file:../jig-next/packages/protocol"`.
- **Everything at run time through `JigApi`.** The runtime hands each tool call its `jig`, and `register(api)` gets
  the same API: `jig.http.request` and `jig.exec` for the network and programs (they resolve secret references and
  clean what comes back), `addFacts`, `events`, `stateDir` and `configDir`. A capability the API does not have is
  one the connector does not have.
- **A kind of watch checks what it is given.** `jig.watches.registerKind` takes a `WatchKind` with a `tool`, a `parseSpec`
  and an `environment`. A spec is read back from a file before every poll, so `parseSpec` refuses whatever it does not
  know; `environment` names the Jig environment the poll reads in, and Jig's rules judge each poll as a read there. A
  kind without them is named in `jig-v2 status` and never run. `watches.start`, `list`, `get`, `stop` and `resume` return
  promises; `JigApi.version` is still 1, because no earlier version could start a watch.
- **A refusal is an error named `RefusedError`.** Jig tells it by its name (`isRefusal`), not by its class, so define
  your own: `class RefusedError extends Error { override name = "RefusedError" }`.
- **JavaScript, with its dependencies.** Ship ES module JavaScript, compiled or bundled. Node does not strip types from
  a `.ts` file under `node_modules`, so a package that ships TypeScript fails to load. Bundle what the connector
  needs, or list it in the connector's own `dependencies`.
- **Installed beside `jig.json`.** A package name in `connectors` is looked for from the folder of `jig.json`, so
  install it there (`npm install --prefix ~/.config/jig @acme/jig-billing`) or name a file by its path. The CLI and
  the agents' bundles have no `node_modules` of their own to find it in.

`jig-v2 status` and the gateway's `jig` tool (`status`) say when a connector does not load, and why. This contract may change
before 1.0: `JigApi.version` says which one a runtime has.
