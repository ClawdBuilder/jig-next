# Configuration

Jig reads one file, `jig.json`, and every file it extends. This page lists every key.

## Where `jig.json` is

The first of these that is set:

1. `--config-dir <dir>` on the command line, or the Claude Code plugin's `jig_config_dir` option;
2. `$JIG_CONFIG_DIR`;
3. `$JIG_HOME`;
4. `${XDG_CONFIG_HOME:-~/.config}/jig`.

Without a file the defaults apply, and that is not a problem. State (records, pins, the setup list) goes to
`$JIG_STATE_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/jig`. That includes `settings-history/`: each time the
workbench changes your `jig.json`, the file as it was is copied there first, as `<time>-jig.json` (private to you, and no
file tool of an agent can write it). Jig never removes these copies.

`jig doctor` checks the file, and `jig status` shows what was read. Every problem names its file and key. A wrong
entry is left out and the valid ones are kept. **While there is any problem, only reads go on.**

## An example

```json
{
  "extends": "~/.config/acme/jig.json",
  "environments": {
    "staging": { "kind": "test" },
    "uat": { "kind": "test", "mask": true },
    "prod": { "kind": "production" }
  },
  "rules": [
    { "tool": "pr", "action": "merge", "decision": "deny" },
    { "tool": "jira", "action": "comment", "environment": "external", "decision": "allow" },
    { "tool": "bash", "action": "outside", "command": "docker compose *", "decision": "ask" }
  ],
  "classify": [
    { "tool": "db_query", "param": "database", "pattern": "^prod-", "environment": "prod", "effect": "read" }
  ],
  "protectedPaths": { "secret": ["~/.config/acme/tokens"], "guarded": ["~/work/deploy-keys.md"] },
  "maskFields": ["customerRef"],
  "secrets": { "backends": ["pass", "cmd"], "commands": { "gh": ["gh", "auth", "token"] } },
  "git": { "base": "main", "accounts": { "github.com:acme/*": "acme-work" } }
}
```

Top-level keys the policy engine knows: `extends`, `environments`, `rules`, `classify`, `protectedPaths`,
`maskFields`, `secrets`, `locks`, `sections` and `$schema`. **Every other key is a section**, read by the part of Jig it
names (`git`, `logs`, `jira`, `workflow`, `review`, `mongo`, `api`, `ops`, `transports`, `upstreams`, `connectors`, `skills`). Sections can
also be nested under `"sections": { … }`. Because any key may be a section, a misspelt policy key is not reported as
one: check `jig status`.

## `agents`

The `agents` section holds per-agent profile folders for Claude Code, Pi and OpenCode:

```json
"agents": {
  "claude-code": { "configDir": "~/.claude-jig" },
  "pi": { "configDir": "~/.pi/jig-next-agent" },
  "opencode": { "configDir": "~/.config/opencode-jig" }
}
```

Each `configDir` is an absolute folder or one starting with `~/`. `jig setup <agent>` and `jig doctor` use it when set,
unless `--profile <dir>` chooses another folder for that setup; the workbench's Plugins page shows it as the saved
profile and, on apply, saves the reviewed folder or removes it when setup is removed. `agents.claude-code` also
accepts `command` (an absolute program path) and `env` (the launch variables the Claude Code launcher allows).
`agents.pi` and `agents.opencode` accept only `configDir`. Codex does not use this section: its home comes from
`CODEX_HOME` or `--codex-home`, and `jig setup codex` writes its marked `config.toml` block instead.

## `extends`

A path, or a list of paths, to files to build on: absolute, starting with `~/`, or relative to the file that names
them. An extended file can extend others, up to 8 deep. A missing file and a cycle are problems.

| Setting | How layers combine |
| --- | --- |
| `environments` | Only tighter: production stays production, and a mask stays on |
| `protectedPaths`, `maskFields`, `locks` | Add up. Nothing removes one |
| `rules`, `classify` | First match wins, **your file's first**, then the extended ones (a later file in a list before an earlier one) |
| `secrets.backends`, `commands`, `pass` | Defaults you can change. Only your own file can turn a backend off (`disabledBackends`) |
| sections | The extended files' are defaults, and yours is laid over them key by key. Some keys replace or add up instead (each connector's README says which) |
| `startChecks` | Only your own file |

[Company extensions](company-extensions.md) shows how an organization uses this.

## `locks`

A company file locks what a person's own file may not change. Without it, a person's value is laid over the company's
(see the table above), so a company that must keep a value, such as the Jira site or a log store's sign-in, locks it:

```json
"locks": ["jira", "logs.backend", "mongo.connections.prod"]
```

- An entry is the name of a section, or a dotted path into one. Locks add up across every extended file.
- **Only a company file locks**, one that `jig.json` extends. A `locks` key in your own `jig.json` is a problem, so a
  person cannot lock (or unlock) anything for another file.
- A value of yours under a locked path is a problem, whether the section is written at the top level or under
  `sections`, and while there is a problem only reads go on. That covers a value set at or under the path, a `null` at or
  above it (which would delete it), a value that replaces a parent object whole (a person's `jira.auth` replaces a
  company's, so locking `jira.auth.token` locks `auth` for you), and a sibling that takes its place where a section
  accepts one of several forms (the company locks `logs.backend.auth`, and your `logs.backend.transport` would replace it).
- Taking a connection out of your own file is never refused for a lock: it only makes your file say less.
- The workbench shows a locked value with a lock and gives no control to change it, and its forms leave it out.
- The hook and the gateway read it too, so a hand edit is held to it as a page's save is.

## `environments`

Where a call acts. Three are built in and cannot be redefined:

| Name | Kind | Reads | Writes |
| --- | --- | --- | --- |
| `local` | local | allow | allow |
| `external` | external | allow | ask |
| `production` | production | allow | **deny** |

Add your own as `test` or `production`:

```json
"environments": { "staging": { "kind": "test" }, "uat": { "kind": "test", "mask": true }, "prod": { "kind": "production" } }
```

- A `test` environment allows reads and asks for writes.
- **An environment nobody defined counts as production.** A typo makes the rules stricter.
- `mask`: results from this environment are masked for personal data. Production always masks. `"mask": false` on
  production is a problem.

A tool that calls an outside system (a connector, an upstream) says which environment a call is in. Jira is
`external` by default. A log source's `jigEnvironment` defaults to its own name.

## `rules`

An ordered list. The first rule that matches a call decides it, above the floor.

| Key | Required | Matches |
| --- | --- | --- |
| `tool` | yes | The tool's name; `*` matches any run of characters. `bash` matches every shell command |
| `action` | | The tool's action, such as `merge` or `comment`. For `bash`, `outside` is a command run outside the sandbox |
| `environment` | | The environment's name |
| `effect` | | `read` or `write` |
| `command` | | A shell command pattern. `*` matches anything except `;`, `&`, `\|`, `<`, `>`, backquotes, `$(` and line breaks |
| `origin` | | Who made the call: `agent` (a call the agent makes, which is every call unless said otherwise), `workflow` (a call a workflow's `onStart` makes) or `person` (a connection test you ask for in the workbench, which is a read). A rule with an origin matches only that origin; one without matches all |
| `decision` | yes | `allow`, `ask` or `deny` |
| `approval` | | The screen a question uses: `dialog`, `review` or `form` |

A rule that would lower the floor is rejected when the file is read:

- a rule for a production environment must have `decision: "deny"` or `effect: "read"`;
- only a rule with `tool: "bash"`, `action: "outside"` and a `command` that names something may allow a shell command
  outside its sandbox.

And for every call, a wildcard `tool` never allows an unknown tool. Only a rule that names it exactly can.

`origin` lets you allow what a workflow does for you without allowing the agent the same call. This lets every
`transition` that a workflow's `onStart` makes run without a question, while the agent's own `transition` still asks:

```json
"rules": [{ "tool": "jira", "action": "transition", "origin": "workflow", "decision": "allow" }]
```

The origin is set by Jig from the tool that is making the call, never read from a call's arguments, so neither the agent
nor a workflow file can claim one. The floor holds for every origin: a write to production is denied, and a wildcard
never allows an unknown tool. A rule for `workflow` covers the calls of every workflow file, so allow only what you
would allow from any of them. See [Approvals](approvals.md#calls-a-workflow-makes).

## `classify`

Tells Jig the environment and effect of a tool Jig did not write, from one of its parameters. A tool that classifies its
own calls is not overridden.

```json
"classify": [
  { "tool": "db_query", "param": "database", "value": "orders", "environment": "staging", "effect": "read" },
  { "tool": "db_query", "param": "database", "pattern": "^prod-", "environment": "prod", "effect": "read" }
]
```

`tool`, `param`, `environment` and `effect` are required, and so is exactly one of `value` or `pattern` (a
regular expression). `action` narrows the rule to one action. A classification rule cannot turn a file write or a
shell command into a read. A tool nothing classifies is `external`, `write`: it asks.

## `protectedPaths`

```json
"protectedPaths": { "secret": ["~/.config/acme/tokens"], "guarded": ["/srv/shared/policies"] }
```

- `secret`: no file tool reads or writes it, and `jig setup` closes it to the sandboxed shell.
- `guarded`: no file tool writes it.

Each path is absolute or starts with `~/`, up to 200 per list. A folder covers what is inside it. These add to the
defaults, which nothing removes:

- **Secret:** `~/.ssh`, `~/.gnupg`, `~/.password-store`, `~/.aws`, `~/.kube`, `~/.azure`, `~/.config/gcloud`,
  `~/.config/gh`, `~/.config/glab-cli`, `~/.docker/config.json`, `~/.netrc`, `~/.git-credentials`, `~/.npmrc`,
  `~/.pypirc` and more, and wherever `PASSWORD_STORE_DIR`, `GNUPGHOME`, `AWS_SHARED_CREDENTIALS_FILE`,
  `KUBECONFIG`, `GH_CONFIG_DIR`, `DOCKER_CONFIG` and similar variables point. Every file a `file:` secret
  reference reads is secret too.
- **Guarded:** `jig.json` and every file it extends, Jig's state files, workflow folders, the agent's settings, hooks
  and installed code, and files that run later outside a sandbox (git hooks, shell start-up files and the like). A write
  to an agent's skills, prompts or instruction files asks instead.

## `maskFields`

Extra field names that hold personal data, such as `["customerRef"]`. Fields with these names are masked in results
from masked environments, on top of Jig's built-in list (emails, phone numbers, names and more). Identifiers are
never masked, so an agent can follow a trail.

## `secrets`

Settings never hold a secret, only a **reference** to where it is:

| Reference | Reads |
| --- | --- |
| `pass:<entry>` | The first line of a [pass](https://www.passwordstore.org/) entry |
| `env:<NAME>` | An environment variable of the process Jig runs in |
| `keychain:<service>/<account>` | The macOS Keychain |
| `op://<vault>/<item>/<field>` | The 1Password command-line tool |
| `cmd:<name>` | The trimmed output of a command declared in `secrets.commands` |
| `file:<path>` | The first line of a file (absolute, or `~/`). That file becomes secret |

```json
"secrets": {
  "backends": ["pass", "env", "cmd"],
  "commands": { "gh": ["gh", "auth", "token"] },
  "pass": { "storeDir": "~/.password-store", "gnupgHome": "~/.gnupg", "unlockAtStart": false }
}
```

- `backends`: the backends that are on. Default: `["pass"]`. A reference to a backend that is off fails.
- `disabledBackends`: backends to turn off. Only your own `jig.json` may say this.
- `commands`: a name for a program and its arguments, run without a shell. It gets only a short list of environment
  variables, and never your tokens.
- `pass`: the store and GnuPG folders `pass` runs with. These are protected as secret.

Errors never repeat a reference or a value, because a mistaken reference may be a pasted secret.

## `sandbox`

What Jig's OS sandbox locks around an agent's shell: Pi's `bash`, OpenCode's shells and `workflow test`. Claude Code
uses its own sandbox, which `jig setup claude-code` writes from the same protected paths.

```json
{
    "sandbox": {
        "enabled": true,
        "allowWrite": ["~/.cache/my-build"],
        "denyRead": ["~/notes/private"],
        "denyWrite": ["deploy/"],
        "network": { "mode": "filtered", "allowedDomains": ["github.com", "*.npmjs.org"], "deniedDomains": [] },
        "env": { "keep": ["BUILD_TOKEN"] },
        "programs": { "bwrap": "/opt/bubblewrap/bin/bwrap" }
    }
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Shell commands run only inside the sandbox; when it cannot start, they are refused with the fix. `false` (your own file only) runs them outside, with credential variables still stripped |
| `required` | `false` | In an extended file: `enabled` cannot be turned off |
| `allowWrite` | `[]` | More folders a command may write, absolute or `~/...`. Never `/` or the home folder |
| `denyRead`, `denyWrite` | `[]` | More paths a command may not read, or write even inside a writable folder |
| `network.mode` | `off` | `off`, `ask` (works as `off` for now), `filtered` (only `allowedDomains`, through Jig's proxy, never a private or loopback address) or `open` |
| `network.allowedDomains`, `deniedDomains` | `[]` | Host names, `*.` for subdomains. A denied domain always wins |
| `env.keep` | `[]` | Variables kept although their name looks like a credential. Your own file only |
| `programs` | | Where `bwrap` or `sandbox-exec` is when not in a system folder. Your own file only |
| `llmAuth` | `"proxy"` | How the agent gets model credentials. `proxy` keeps the real credential on the host and sends model requests through an auth proxy outside the sandbox; `scoped-credential` and `direct` are explicit opt-ins. An extended file's `proxy` cannot be loosened |

Extended files set a floor: `denyRead`, `denyWrite` and `deniedDomains` add up, `network.mode` is the strictest any
file says, and an extended file's `allowedDomains` is a ceiling yours can only narrow. `review` is offered only while
the sandbox is active and `network.mode` is not `open`, since a command could otherwise reach its page on
`127.0.0.1`.

Under `llmAuth: "proxy"`, `jig run` starts a host LLM auth proxy. It also enforces each workflow stage's `models`
list from the [workflow connector](../connectors/workflow/README.md#models-for-a-stage): every model request is
checked against the current stage, including any fallback models in its `models` list, a model outside the list gets
HTTP 400 before anything goes upstream, and a stage change takes effect at the next request. When `jig run` does not
use the proxy and a stage at the start lists models, it warns that they are not enforced. A subscription login cannot
use the proxy; set an API key or Bedrock credentials for a stage-limited workflow.

## `transports`: relays

A **relay** is a program that holds your session for a system and makes HTTP requests for Jig, so Jig never holds that
system's credentials. It speaks the [relay protocol](relay-protocol.md).

```json
"transports": {
  "corp": {
    "kind": "relay",
    "url": "http://127.0.0.1:8700",
    "token": "pass:work/relay-token",
    "client": "jig",
    "services": { "jira": "jira", "logs": "logs" },
    "fields": { "tenant": "orders" }
  }
}
```

| Key | Meaning |
| --- | --- |
| `kind` | `relay` |
| `url` | The relay's base address. `https`, or `http` for `127.0.0.1`, `localhost` or `[::1]` only. No user, path, query or fragment |
| `token` | A secret reference to Jig's token for the relay. A company default may leave it out for you to add |
| `client` | The label sent as `client` (default `jig`) |
| `services` | Which of the relay's services each tool's system uses |
| `fields` | Fixed extra request fields. Protocol fields cannot be set here |

A connector uses a relay by name: `"jira": { "auth": { "transport": "corp" } }` or
`"logs": { "backend": { "transport": "corp", … } }`.

## `upstreams`: vendors' MCP servers

The gateway can run a vendor's MCP server behind Jig's policy. Only the tools you list are exposed, and only while they
match their pin.

```json
"upstreams": {
  "db": {
    "command": "npx",
    "args": ["-y", "@example/db-mcp@1.4.2"],
    "environment": "staging",
    "secretEnv": { "DB_TOKEN": "pass:work/db-token" },
    "readTools": ["query", "list_tables"],
    "writeTools": ["execute"],
    "pin": "strict"
  }
}
```

| Key | Required | Meaning |
| --- | --- | --- |
| `command` | yes | The program, started without a shell |
| `environment` | yes | The environment every call acts in. An unknown name is production |
| `args`, `cwd`, `env` | | Arguments, working folder (default: the folder of `jig.json`) and plain environment variables |
| `secretEnv` | | Environment variables from secret references. Only the server gets them |
| `readTools`, `writeTools` | | The tools to expose, classified as reads or writes. Every other tool is hidden |
| `prefix` | | Put in front of each tool's name. Without it, a name already in use gets `<upstream>_` |
| `pin` | | `strict` (default): a pin must exist. `tofu`: the first connection writes the pin, and later drift fails |

An unknown key is a problem, so a misspelt `readTool` cannot expose nothing silently.

### Pins: `jig pin`

A pin is a SHA-256 of each exposed tool's name, description and input schema. If anything drifts, or a pin cannot be
read, the gateway hides the whole server.

```bash
jig pin                 # every upstream and the state of its pin; starts nothing
jig pin db --check      # start the server, compare its tools with the pin; exits 1 when they differ
jig pin db --accept     # start the server and pin its tools as they are now
```

Review a change before you accept it. Changing `readTools` or `writeTools` needs a new pin too. A pin covers what a
tool says, never what it does. `--check` and `--accept` run the server's command with its secrets, as the gateway does.

## Git rules

The `git` section can say how an agent names a branch, words a commit message and titles a pull request, and which
branches it may not change. A rule is written as a **template**: a few readable words that Jig turns into a regular
expression itself, so the same rule is shown on the Git page of the workbench in a sentence, with names that fit and
names that do not, and can be edited there. The reference for the connector's other keys is
[connectors/git-forge](../connectors/git-forge/README.md).

```json
"git": {
  "ticketKeys": ["ABC", "XYZ"],
  "protected": ["main", "release/*"],
  "branchName": { "formats": ["feature/{ticket}[-{word}]", "INTEG_{ticket}[-{number}]..."] },
  "commitMessage": { "startsWith": "ticket", "forbid": ["Co-authored-by"] },
  "prTitle": { "startsWith": "ticket" }
}
```

| Key | Meaning |
| --- | --- |
| `ticketKeys` | The project keys a ticket may start with, such as `["ABC", "XYZ"]`: capital letters and digits, starting with a letter. With none, any capital-letter key counts (`ABC-123`) |
| `protected` | Branch names an agent may not change, `*` for any characters (`release/*`) |
| `branchName` | `{ "formats": [...] }`: a branch name must match one of the formats (up to 10, 200 characters each) |
| `commitMessage` | `{ "startsWith": "ticket", "forbid": [...] }`: what a message must start with, and text it must not contain anywhere, in any case (up to 10) |
| `prTitle` | `{ "startsWith": "ticket" }`: what a pull request title must start with |

**Formats.** A branch format is plain text with these parts. Everything else is the text itself (letters, digits and
`. _ / + # = @ , -`), so a name must match whole.

| Part | Matches |
| --- | --- |
| `{ticket}` | A ticket: a key of `ticketKeys`, a dash and digits (`ABC-123`) |
| `{number}` | Digits |
| `{word}` | Letters and digits |
| `{words}` | Letters, digits and dashes |
| `[ ... ]` | An optional part |
| `[ ... ]...` | An optional part that may repeat. It starts with a separator (`-`, `_`, `.` or `/`) and holds only `{number}` or `{word}`, so a name can only be matched one way |

`feature/{ticket}[-{word}]` is `feature/ABC-123` and `feature/ABC-123-login`. `INTEG_{ticket}[-{number}]...` is
`INTEG_ABC-7` and `INTEG_ABC-7-14-3`. Together, the two formats above, with the keys `ABC` and `XYZ`, are the
expression `^(?:feature/(?:ABC|XYZ)-\d+(?:-[A-Za-z0-9]+)?|INTEG_(?:ABC|XYZ)-\d+(?:-\d+)*)$`. `"startsWith": "ticket"` is `^(?:ABC|XYZ)-\d+\b`, and
`"forbid": ["Co-authored-by"]` refuses a message that has that text anywhere, whatever its case.

**A custom pattern.** A rule may also be a plain string, which is a regular expression tested against the whole name,
message or title (`"prTitle": "^[A-Z]+-\\d+ .+"`). It is called a *custom pattern* and shown as such, with the expression
folded away and a box to try a name against it. A template is better where it can say the rule, because it can be read
and shown in a sentence; a custom pattern has no sentence and no examples.

A rule that cannot be read (an unknown placeholder, an unclosed `[`, a bad expression) is a configuration problem:
`jig doctor` says which key and why, the connector refuses the section, and the hook below refuses the git it would
have judged, naming the key, rather than letting it through.

Layering follows the other sections: your `protected`, `ticketKeys` and `formats` replace a company's list, a rule
object is laid over the company's key by key, a string replaces an object, and `null` takes a rule out of what you inherit.

### What Jig enforces

The pull request tool checks `prTitle` and says the rule in words when it refuses. For the agent's **shell**, the
hook that judges every command also reads the git it asks for, in the folder the command works in (it follows
`cd`, `git -C`, `sh -c` and `bash -c`, and a worktree has a branch of its own). A rule applies only when the
section sets it. Your own terminal is never affected: this holds the agent, and it is not a sandbox. A command that is
a script, an alias or a name built from variables is not read, and where a message or name is not in the command
(`"$MESSAGE"`, `-F` of a file outside the repository, a standard input) Jig asks, which with no screen is a refusal.

| Command | What is checked |
| --- | --- |
| `git commit -m`, `--message`, a here-document message, `-F`/`--file` of a file inside the repository | The whole message against `commitMessage` (paragraphs joined, as git does) |
| `git commit` with no message of its own (it would open an editor), `--amend`, `-c` | Refused when `commitMessage` is set: give the message with `-m` or `-F` |
| `git commit --amend --no-edit`, `-C`, `--fixup`, `--squash` | The message is one that exists and was judged when it was made, so it goes |
| `git checkout -b/-B`, `git switch -c/-C`, `git branch <name>`, `git worktree add -b` (or a new folder's name) | A new branch name against `branchName`. Existing names, lists and deletions are not judged |
| `git push <remote> <ref>:<name>` | A new name on the remote against `branchName`; a branch pushed as it is is not judged |
| `git commit` while HEAD is on a protected branch | Refused, whatever the message |
| `git merge`, `rebase`, `cherry-pick`, `revert`, `am` (and `--continue`) on a protected branch | Refused. `--abort`, `pull` and `fetch` go |
| `git push` to a protected name (explicit, `HEAD:name`, or the current branch with no branch given), `--force` to one, `--delete` or `:name` of one, `--all`, `--mirror`, a pattern refspec | Refused |
| `git branch -d/-D/-m/-M/-f` and `checkout -B`, `switch -C` of a protected name | Refused |
| Reading, `checkout` and `switch` to a protected branch | Fine |

A refusal is one plain sentence with the rule in words and an example, such as *"Jig refuses this commit: a commit
message starts with a ticket, such as ABC-123 Fix login. A ticket is ABC-123 or XYZ-123. Yours starts with 'wip'."*, and is
recorded like any other refusal (the record names the gate). Claude Code, OpenCode and the pi extension all get it from
the same hook; a run that `jig work` starts has it too.

## `connectors`

Connectors beyond the built-in ones, by any name:

```json
"connectors": { "billing": "@acme/jig-billing", "local-tool": "./connectors/local-tool.mjs" }
```

A value is a package name or a path, resolved from the folder of `jig.json`, never from the agent's working folder.
Loading a connector runs its code. One that fails to load becomes a line in `jig status`, and the rest starts.

## `skills`

What `jig skills sync` copies into each agent. The skills of Jig's built-in connectors come without a line here:
`git-forge`, `workflow` and `review` always, and `jira`, `logs`, `mongo`, `api` and `ops` while `jig.json` or a file it extends has
that section. The `skills` section adds
to them:

```json
"skills": {
  "sources": [
    { "name": "deploy", "path": "skills/deploy" },
    { "name": "acme-review", "builtIn": "review" }
  ],
  "overlays": [{ "skill": "git-forge", "displayName": "Acme", "path": "overlays/git-forge-acme.md" }],
  "builtIns": { "workflow": false }
}
```

- **`sources`**: each has a `name` and either a `path` (a skill folder or a single file) or `builtIn`, the name of a
  built-in skill to copy under that name. A source with a built-in's name, or one that names it with `builtIn`, takes
  that built-in's place, so it is never copied twice.
- **`overlays`**: a company's rules appended to a skill, a built-in one included, by the name it is synced under.
- **`builtIns`**: turns each built-in skill on (`true`) or off (`false`); `"builtIns": false` turns them all off. Your
  `jig.json` has the last say for each one. It never removes a source that names a built-in with `builtIn`.

A path is relative to the folder of your `jig.json` (`~/` is your home folder), even in an extended file.
[Company extensions](company-extensions.md#skills-and-overlays) explains overlays.

A built-in skill that nobody named never fails a sync: when an agent's skills folder already holds a skill of yours
with that name, the built-in one is left out of that agent with a warning. A source you name is still refused there,
and nothing is copied into that agent. Sync never removes a folder: after renaming a source, delete the old folder
yourself. The built-in skills come from the CLI's own install; an agent whose Jig plugin is another version may have
tools that differ a little from what its skills say, until both are updated.

## `usage`: prices

`jig usage` and the workbench's Usage page price each model message from Jig's own table, in dollars per million tokens,
unless the agent counted the cost itself (Pi and OpenCode do). A model Jig has no price for adds its tokens and no cost, and
is named as unpriced. Give it one here, or give one a better price than the default:

```json
{
  "usage": {
    "prices": {
      "acme-model-1": { "input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75, "cacheWrite1h": 6 }
    }
  }
}
```

- **Keys** are model names, as the agent writes them. A name that matches exactly wins; otherwise the name is compared
  with a provider prefix (`anthropic/`, `us.anthropic.`), a Bedrock version (`-v1:0`), `[1m]`, `-global` and a date taken off.
- **`input`** and **`output`** are needed. **`cacheRead`**, **`cacheWrite`** (5 minutes) and **`cacheWrite1h`** are optional: left
  out, they are 0.1, 1.25 and 2 times `input`. For a model Jig already prices, a field you leave out keeps the default.
- Every number is a non-negative, finite number, and there are at most 200 models. An entry that is wrong is left out and
  `jig doctor` says which key; it never makes the rest of `jig.json` fail.
- A company's `usage` section in an extended file is read first and yours is laid over it, model by model. Prices only add or
  replace; they never remove a default.

## Connector sections

| Section | Connector | Reference |
| --- | --- | --- |
| `git` | `pr`, `release` | [connectors/git-forge](../connectors/git-forge/README.md) |
| `logs` | `logs` | [connectors/logs](../connectors/logs/README.md) |
| `jira` | `jira` | [connectors/jira](../connectors/jira/README.md) |
| `workflow` | `workflow` | [connectors/workflow](../connectors/workflow/README.md) |
| `review` | `review` | [connectors/review](../connectors/review/README.md) |
| `mongo` | `mongo` | [connectors/mongo](../connectors/mongo/README.md) |
| `api` | `api` | [connectors/api](../connectors/api/README.md) |
| `ops` | `ci`, `deploy`, `runtime` | [connectors/ops](../connectors/ops/README.md) |

An invalid section is not used at all: the tool says what is wrong instead of running half configured.
