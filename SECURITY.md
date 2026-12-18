# Security

Jig stands between a coding agent and the systems it can change. This page says what Jig protects against, how it does
it, where it stops, and how to report a vulnerability.

## Threat model

**What Jig defends against:** an agent that is wrong, confused or steered by untrusted text (a README, an issue, a log
line, a tool result) and tries to:

- read credentials: SSH keys, cloud logins, forge tokens, the password store, `.netrc`, `.npmrc`;
- change what governs it: `jig.json`, the files it extends, the agent's own settings, hooks or plugins, Jig's state;
- write to production, or make a write the person did not see;
- send a change other than the one the person approved;
- carry personal data from production systems into the conversation;
- use a vendor's MCP server whose tools changed since they were reviewed.

**What Jig trusts:** the person at the keyboard, the operating system, the agent program itself (Claude Code, Pi), the
OS sandbox it provides, and the programs Jig is configured to run (`gh`, `glab`, `pass`, a secret command, an
upstream server's command).

**Out of scope:** a malicious local program running as the same user outside the sandbox, a compromised agent binary,
and a person who approves a harmful change after seeing it.

## The fail-closed floor

No setting, extended file, rule, session answer or connector lowers these.

- **Production is read-only.** A write classified in a production environment is denied. An environment nobody defined
  counts as production, so a typo makes the rules stricter. A rule that would allow a production write is rejected when
  the configuration is loaded.
- **Protected paths.** Credential stores are *secret*: no file tool reads or writes them. Jig's configuration and state,
  and the agent's settings, hooks and installed code, are *guarded*: no file tool writes them. Paths moved by
  environment variables (`PASSWORD_STORE_DIR`, `GNUPGHOME`, `AWS_SHARED_CREDENTIALS_FILE`, `KUBECONFIG`, …) are
  followed. Configuration can add protected paths but never remove one.
- **Unknown tools ask.** A tool nothing classified asks the person. A wildcard rule cannot allow it.
- **Shell outside the sandbox** is allowed only by a rule that names `bash`, the action `outside` and a concrete
  command pattern.
- **Broken configuration.** While `jig.json` or a file it extends has a problem, only reads go on.
- **A call that cannot be judged** is denied. In the Claude Code hook, unreadable input or an error while judging
  prints a deny, and the hook is registered with `onFailure: "block"`.

## Masking and redaction

- **Masking.** Results from a production or unknown environment, and from a test environment configured with
  `mask: true`, are masked before the agent sees them. Emails, phone numbers, names, user names, personal fields and
  IP addresses become stable tokens (`email#3fa9c1`). Card numbers keep their last four digits. Identifiers are kept,
  so the agent can follow a trail. Each state folder uses a different key per UTC day. The short labels can
  collide. Use them for investigation, never as proof of identity. `maskFields` adds field names.
  See [how to compare labels and what reaches a model provider](docs/privacy.md).
- **Redaction.** Credential shapes (tokens, keys, passwords in URLs) are redacted from results, records and error
  messages. A result that cannot be redacted or masked is withheld, not passed through.
- **Secret references.** Settings name where a secret lives (`pass:`, `env:`, `keychain:`, `op://`, `cmd:`,
  `file:`), never the value. A value written where a reference belongs is refused and never repeated. Error messages
  never repeat a reference or a value.

## Defense in depth

| Layer | Enforces | Survives |
| --- | --- | --- |
| **Hook** (stateless, per call) | The policy for built-in file and shell tools, before they run | A model that tries another tool, spelling or path form |
| **OS sandbox** | Shell commands cannot read secret paths or reach denied variables, and cannot leave the sandbox | A script, an alias or a command built from variables, none of which the hook can read |
| **Gateway** (stateful MCP server) | The policy for connector and upstream tools, with approvals, previews and fingerprints | A preview that no longer matches what would be sent |
| **Agent permission rules** | Deny rules written by `jig setup` from the same protected paths | A hook that fails to start |

The hook reads a shell command to point the model at Jig's own tools (a `gh pr merge` is refused in favour of `pr`).
That reading is a pointer, not a boundary: the OS sandbox is what confines a shell command. `jig doctor` reports
an error when the agent's sandbox is off.

## Approvals

- A question shows a preview built from the same plan the write will send. The plan's SHA-256 fingerprint is checked
  again just before sending. A difference refuses the call ("changed since the preview"), and nothing is sent.
- MCP form state is signed (HMAC-SHA256, a per-process secret), single-use, bound to the tool, arguments, folder and
  preview, and expires after 10 minutes.
- The browser page listens on `127.0.0.1` only, on a random port. It checks `Host` against DNS rebinding and the
  `Origin`, and needs a single-use CSRF token compared in constant time. It sends a strict Content Security Policy and
  `frame-ancestors 'none'`, and expires after 5 minutes by default.
- **The workbench.** While `jig ui` is open and a passkey is registered, a gateway question waits there. A yes is a
  WebAuthn assertion that the gateway verifies itself. It must be over a fresh challenge for that question and that
  answer, made at the workbench's own origin, with the person verified, by a key the person confirmed. The question
  and the answer travel through private files in the guarded `approvals/` folder. `jig ui` only relays the answer.
- **Known limit.** The page's address is a capability, not proof of a person. A program of the same user that can read
  the browser opener's arguments could answer it. Hosts keep the address out of tool results, records and logs, and the
  sandbox keeps the agent's shell from seeing it. See [docs/approvals.md](docs/approvals.md).

## Agents the daemon starts

`jig work` has the Jig daemon start Claude Code on a ticket, headless, in a checkout; it goes on after the command and
after the daemon. No person is at a screen, so the launch is fixed and checked:

- **Only the user's settings.** Claude Code runs with `--setting-sources user`: a checkout's own `.claude/settings.json`
  (its hooks, its `disableAllHooks`) and `.mcp.json` (its servers) are not read, since under `-p` they would run as you,
  outside any sandbox, with no question. A checkout's `CLAUDE.md`, skills, agents and commands still load: they are text
  the model reads, not code it runs, and Jig's hook judges every call they lead to.
- **A pinned settings layer** (`--settings`) keeps hooks on, Jig's plugin enabled, and the sandbox on with no way out.
  Managed settings beat it, so the daemon refuses to start when they turn hooks off or allow only managed ones.
- **No terminal prompts.** Claude Code uses `--permission-mode acceptEdits` and `--permission-prompts none`.
  The hook refuses a built-in tool call that would ask and records `no-screen`. Claude Code allows Jig's gateway
  tools at its own level (`--allowedTools mcp__plugin_jig_gateway__*`). The gateway applies its own checks and
  can ask in an [open workbench with a trusted passkey](docs/approvals.md#the-workbench).
  Without a way to obtain a required approval, it refuses the action.
- **Checked before and after the start.** Before every start and resume the daemon checks the profile as `jig doctor`
  does and refuses an error, a plugin not enabled, a sandbox with a way out, missing deny rules or a plugin reading
  another `jig.json`; and `claude` and `node` must be programs of yours or root's, outside the checkout. The run counts
  as running only once Claude Code's first `init` line shows the session, folder, permission mode, sandbox, Jig's plugin
  and gateway it was started with, and no server from the checkout; otherwise it is stopped. That check is a tripwire,
  not the gate: the flags and the preflight are.
- **The checkout and its git settings.** The daemon reads the checkout's git configuration before any other git
  command and refuses a setting that runs a program (`core.fsmonitor`, a filter, ...), since `git status` would run it
  in the daemon. The agent's environment is built from nothing; `agents.claude-code.env` in `jig.json` adds only
  listed names, as plain values. The program is `agents.claude-code.command` or `claude` on `PATH`, never an
  environment variable.
- **Transcripts are secret.** What the agent writes goes to files in `<state>/run-streams/`, a secret folder the sandbox
  hides from every agent, made before any sandbox starts. `<state>/runs/` holds identities, times and numbers only.
- **Signals only to the agent.** A stop goes to the agent's process group, and only after its pid, start time and boot
  are checked again.
- **Not covered.** An agent you start by hand on the same ticket or checkout is not seen. Records carry `runId` and
  `ticket` from the agent's environment: attributed, not proven.

## Upstream MCP servers

Only tools listed in `readTools` or `writeTools` are exposed. Each exposed tool's name, description and input schema
is pinned by SHA-256. Any drift hides the whole server until a person reviews it and runs `jig pin <name> --accept`.
A pin does not cover what a tool does. Secrets go only into the upstream's environment, and its `PATH` drops relative
and agent-owned folders.

## Supply chain

Dependencies are pinned to exact versions and installed from the lockfile with `npm ci --ignore-scripts`. npm does not
pick a release younger than two days. CI actions are pinned by commit.

## Reporting a vulnerability

Please report privately via GitHub: on the repository page, open **Security → Report a vulnerability**. Do not open a
public issue for a vulnerability.

Include what you did, what Jig did, what you expected, and the Jig, Node.js and agent versions. Leave out real
credentials and personal data. We will confirm receipt, keep you updated, and credit you in the changelog unless you
prefer otherwise.
