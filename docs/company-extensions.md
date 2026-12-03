# Company extensions

An organization can roll Jig out with files alone: its policy, its connector defaults, its workflows and its skills. It
writes no TypeScript, ships no plugin, and cannot weaken the floor. Each person keeps a `jig.json` of their own that
extends the company's, and adds only what is theirs: tokens, accounts, local preferences.

Acme is used as the example organization throughout.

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
jig setup claude-code --yes      # or: jig setup pi --yes
jig doctor                       # names any problem in either file
jig skills sync                  # copies the company's skills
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

A company can list the MCP servers it approves, with the environment each acts in and the tools to expose:

```json
"upstreams": {
  "tickets": {
    "command": "npx",
    "args": ["-y", "@example/tickets-mcp@2.1.0"],
    "environment": "external",
    "secretEnv": { "TICKETS_TOKEN": "pass:work/tickets-token" },
    "readTools": ["search", "get"],
    "writeTools": ["comment"]
  }
}
```

Each person reviews the tools and pins them once with `jig pin tickets --accept`. A later change to a tool's
description or schema hides the server until someone reviews it again.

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

`jig skills sync` copies skills into each agent's skills folder. The built-in connectors' skills come on their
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
