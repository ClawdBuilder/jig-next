<p align="center">
  <img src="docs/assets/banner.webp" alt="Jig. Let agents work. Keep the gates yours. Rules, approvals and records for coding agents." width="100%">
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#supported-agents">Supported agents</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

In a workshop, a *jig* guides the tool so that every cut lands in the right place. This one does the same for coding
agents.

**Jig checks every tool call an agent makes before it runs.** Safe work goes ahead. A change that matters waits for you
and shows you exactly what will be sent. A few things, such as writing to production, are always refused.

> Jig runs on your own machine on Linux (including WSL2) or macOS. The [quickstart](#quickstart) uses a checkout.
> For published versions, see the [npm instructions](docs/getting-started.md#from-npm).

## How it works

![Every call from your agents goes through Jig: reading code runs, opening a pull request asks you, writing to production is stopped, and every decision is recorded](docs/assets/how-it-works.svg)

You write the rules once, in one file, `jig.json`. The same rules then hold in every agent you use.

| Jig | What that means for you |
| --- | --- |
| **Lets safe work through** | Jig doesn't interrupt the agent while it reads and edits code in your project. |
| **Shows the real change** | You see the pull request, release or Jira comment as it will be sent. If its target changes after you approve, Jig refuses to send it. |
| **Protects what matters** | Production is read-only. Credential folders are closed. The agent can't edit Jig's own rules. |
| **Keeps secrets away from the model** | Settings name where a secret lives, never its value. Personal data from production is masked. |
| **Keeps a record** | Every decision is logged without the call's content, and `jig usage` shows what your agents cost. |

## Supported agents

| Agent | Version | Details |
| --- | --- | --- |
| Claude Code | 2.1.295 or newer | [Jig for Claude Code](adapters/claude-code/README.md) |
| OpenCode | 2.0.27 or newer | [Jig for OpenCode](adapters/opencode/README.md) |
| Pi | 1.7.0 or newer | [Jig for Pi](adapters/pi/README.md) |
| Codex | 0.1.0 or newer | [Jig for Codex](adapters/codex/README.md) |

Each agent connects through its own adapter, so support for more can be added without changing your rules.

## What the agent sees

These are Jig's real answers from a demo project. Each one tells the agent why it was stopped, so it can take the right
next step instead of trying again.

```text
Read ~/.aws/credentials
✕ Read is refused: ~/.aws holds credentials, so the file tools neither read nor write it

Edit ~/.config/jig/jig.json
✕ Edit is refused: ~/.config/jig/jig.json is guarded: the file tools can read it but not write it

git push origin feature/SHOP-142
✕ held by workflow feature on SHOP-142 (stage build): git push in orders-api waits for review-done,
  which is not met yet. Next: workflow review.
```

## Take a ticket from idea to done

![A ticket moves from research to plan, build, deliver and done, through gates for notes, your approval, tests and review, and passing checks](docs/assets/ticket-line.svg)

This is one example, for a developer. A workflow gives each ticket stages, with a gate between them. A gate opens on
evidence that Jig records, such as your approval of the plan or tests that passed on the latest commit. The agent can't
just say it is done.

**Every team works differently, so the stages are yours to choose.** For example:

| Role | Stages |
| --- | --- |
| Developer | Research → Plan → Build → Deliver → Done |
| Tester | Understand → Test plan → Verify → Sign-off → Done |
| On-call engineer | Investigate → Fix → Review → Done |

Each workflow is a small JSON file. See [Workflows](connectors/workflow/README.md).

## See it all in one place

`jig ui` opens the workbench, a private page on your own machine. This ticket has an approved plan and passing tests, and
its push is held until someone reviews it. The Plugins page can also set a detected Claude Code, OpenCode or Pi agent up,
or remove its setup, after a reviewed profile choice.

![The Jig workbench with ticket SHOP-142 in the build stage: tests pass, git push is held until review, and the approved plan is open beside it](docs/assets/workbench-ticket.webp)

<details>
<summary><b>Activity: every call, and why it was stopped</b></summary>
<br>

![The workbench's Activity page: a list of calls with their result, and the reason for each one that was denied](docs/assets/workbench-activity.webp)

</details>

## Quickstart

You need Node.js 22.19 or newer. First get Jig:

```bash
git clone https://github.com/ClawdBuilder/jig-next.git && cd jig-next
npm ci --ignore-scripts
alias jig="node $PWD/packages/cli/src/main.ts"
```

Then set up your agent. `--dry-run` shows what would change before anything does. Keep the `jig-next` folder afterwards,
because the agent runs Jig from it.

**Claude Code**

```bash
npm run build:claude
jig setup claude-code --dry-run                      # shows what would change
jig setup claude-code --yes --allow-gateway-tools    # applies it
claude plugin marketplace add "$PWD/adapters/claude-code"
claude plugin install jig@clawdbuilder
```

<details>
<summary><b>OpenCode</b></summary>

```bash
npm run build:opencode
jig setup opencode --dry-run
jig setup opencode --yes
```

On Linux, install the sandbox first: `sudo apt install bubblewrap`.

</details>

<details>
<summary><b>Pi</b></summary>

```bash
npm run build:pi
pi install "$PWD/adapters/pi"
```

On Linux, install the sandbox first: `sudo apt install bubblewrap`.

</details>

**Check that it works:**

```bash
jig doctor    # finds problems and says how to fix each one
jig ui        # opens the workbench
```

Now ask your agent to read `~/.ssh/id_ed25519`. Jig should refuse.

To undo the setup, run `jig setup claude-code --remove`. [Getting started](docs/getting-started.md) covers each agent in
full, and how to try Jig without touching your own settings.

## What it connects to

Jig has its own tools for the systems agents need most. Reading is quick. A write shows you a preview first.

| For | Works with | Writes |
| --- | --- | --- |
| [Pull requests and releases](connectors/git-forge/README.md) | GitHub, GitLab | Ask first. A merge goes through only at the commit you saw |
| [Tickets](connectors/jira/README.md) | Jira Cloud and Data Center | Ask first, shown as Jira will display it |
| [Workflows](connectors/workflow/README.md) | Your tickets and repositories | Hold changes until each gate is met |
| [Code review](connectors/review/README.md) | git, in your browser | Your comments go back to the agent |
| [Logs](connectors/logs/README.md) | Elasticsearch, OpenSearch, Kibana, Loki | None. Production results are masked |
| [Databases](connectors/mongo/README.md) | MongoDB | Ask first, in test environments only |
| [API requests](connectors/api/README.md) | Postman, Bruno, OpenAPI, `.http` files | Ask first. Production is read-only |
| [CI and deploys](connectors/ops/README.md) | GitHub Actions, GitLab CI, Jenkins, Concourse, Helm, Kubernetes | Ask first, in test environments only |

Jig can also stand in front of other MCP servers. It pins their tools, and hides a server whose tools have changed until
you review it.

## For teams

A company can share one `jig.json` with its environments, rules, connections and workflows. Each person's own file adds
to it, and the company can lock the settings that must not change. No file, the company's included, can allow a write to
production.

| Who decides | Without Jig | With Jig |
| --- | --- | --- |
| Which model each stage of a ticket uses | Whoever runs the agent | The workflow names the models for each stage. Under `jig run`'s model proxy, a request for any other model or fallback is refused before it is sent, so it costs nothing. |
| Whether a change goes out | The agent | You, after seeing the change exactly as it will be sent |
| What may never change | Each person's own settings | The company file, which a personal file can tighten but not loosen |
| Where a ticket stands | Whoever you ask | Its workflow stage, and the evidence that opened each gate |
| What happened, and what it cost | The agent's own history, if it was kept | One record of every decision, and `jig usage` |

[Company extensions](docs/company-extensions.md) shows how to set this up without writing code, and
[Models for a stage](connectors/workflow/README.md#models-for-a-stage) shows the workflow setting.

## How far you can trust it

- **If in doubt, it refuses.** A call that can't be judged is denied. If `jig.json` is broken, only reads go on.
- **Protection comes in layers.** A hook checks each call, an OS sandbox limits shell commands, and a gateway guards
  outside systems. None of them relies on the model behaving well.
- **The limits sit outside the model.** Jig enforces its rules on each call instead of asking the model to follow them.
  Some agents now give the model one shell and no approvals, and leave the boundary to you. Jig is that boundary.
- **It has limits.** Jig guards against an agent that is wrong, confused or misled. It can't stop a harmful change that
  you approve, or another program running under your account.

[SECURITY.md](SECURITY.md) has the full threat model, and how to report a problem.

## Learn more

| You want to | Read |
| --- | --- |
| Install Jig, check it or remove it | [Getting started](docs/getting-started.md) |
| Write your rules | [Configuration](docs/configuration.md) |
| Know what asks and what doesn't | [Approvals](docs/approvals.md) |
| Roll it out to a team | [Company extensions](docs/company-extensions.md) |
| Understand the design | [Architecture](docs/architecture.md) |
| Know what runs where, and what CI and local checks cover | [Platforms and tests](CONTRIBUTING.md#platforms-and-tests) |
| Contribute | [CONTRIBUTING.md](CONTRIBUTING.md) and [EGM.md](EGM.md), the map of the code |

## License

[MIT](LICENSE)
