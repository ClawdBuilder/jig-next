# Jig for OpenCode

The plugin checks tool calls in **OpenCode 2.0.27 or newer**, runs shells in Jig's OS sandbox,
cleans tool results and pins the gateway as the `jig` MCP server.

![The OpenCode plugin checks a command before an allowed shell runs in the OS sandbox.](../../docs/assets/open-plugin.svg)

**First check.** With the installed CLI, run `jig-v2 setup opencode --dry-run` and inspect the loader path.
Use a global install to keep that path stable. [Complete setup](../../docs/getting-started.md#opencode)
and verify the result with `jig-v2 doctor --agent opencode`.

The `@clawdbuilder/jig-opencode` adapter inspects settings and copies skills without loading OpenCode.

## Folders

- OpenCode's config folder: `$OPENCODE_CONFIG_DIR` (empty means unset, a leading `~` expands), else
  `$XDG_CONFIG_HOME/opencode` when that is absolute, else `~/.config/opencode`. Setup and doctor use `--profile <dir>`,
  else `agents.opencode.configDir` when set, else that folder; the workbench's separate default is
  `$XDG_CONFIG_HOME/opencode-jig` (usually `~/.config/opencode-jig`). Its data and state folders follow
  `XDG_DATA_HOME` and `XDG_STATE_HOME` the same way.
- `jig.json`: the same file as every other Jig command ([Configuration](../../docs/configuration.md#where-jigjson-is)).
- Records: `<state folder>/records/YYYY-MM-DD.jsonl`, with `enforcedBy: "hook"` and `agent: "opencode"`. Each model step is also a
  `turn` record (tokens and OpenCode's own cost), counted from OpenCode's event stream for `jig-v2 usage`; a version of OpenCode
  without that stream is not counted.

## Inside OpenCode

`jig-v2 setup opencode` writes `<config folder>/plugins/jig.js`, a three-line loader that imports this package's
`dist/jig-plugin.js` and passes it the Node program, the gateway and the sandbox shell to use (OpenCode's own program
is not Node), and `<config folder>/jig-sh`, the sandbox shell. When OpenCode loads the plugin:

- **`mcp.transform`** sets the `jig` MCP server to Jig's gateway, with `codemode: false` and `--no-look-approval`, over
  whatever a project's settings or another plugin named `jig`. A tool counts as Jig's own only when OpenCode's tool list
  says it came from the `jig` namespace, and only after that pin ran; until then, or when the list cannot be read, every
  tool is judged.
- **`execute.before`**: every other call is judged before it runs. `read`, `write` and `edit` by their path; `patch` by
  every file its V4A patch adds, deletes, updates or moves to (a patch Jig cannot read is refused); `glob` and `grep` by
  the folder they search; `shell` by its command and workdir; anything else, `execute` (codemode), `webfetch` and other
  MCP servers' tools included, by its name, which asks unless a rule in `jig.json` allows it. Nobody can be asked
  inside a plugin, so a call that would ask is blocked with its reason. A call that cannot be judged is blocked.
- **`permission.evaluate`**: a permission OpenCode would grant for a protected path, or for a write a workflow hold
  stops, is turned into a deny. This is defence in depth; `execute.before` already decided.
- **`create.before`**: the credential variables in [`SECRET_ENV_VARS`](../../packages/policy/src/secret-env.ts) and
  OpenCode's server passwords are taken out of a shell's environment. Then the shell is handed to `jig-sh`, which runs
  the command in Jig's OS sandbox ([jig-sandbox](../../packages/sandbox/README.md)): bubblewrap on Linux, Seatbelt on
  macOS. The command itself is left as it is, so OpenCode's permission rules, and Jig's tightening of them, judge the
  real command. `jig-sh` audits the workspace after every command, background shells included. The shell is refused,
  with the fix, when the sandbox cannot start, `jig-sh` is missing, the shell is not a POSIX shell, or the workspace
  is remote. In `filtered` network mode the plugin starts Jig's proxy as a separate Node process
  (`dist/jig-sandbox-proxy.mjs`); the plugin itself holds no network code.
- **`execute.after`**: secrets are redacted from text parts, `output` and `metadata`. A failure whose message holds a
  secret becomes `Tool failed (output redacted by Jig).`; a result that cannot be checked is withheld whole.
- **Jig's tools** (`jig_jig`, `jig_pr`, `jig_release`, `jig_logs`, `jig_jira`, `jig_workflow`, and `jig_review` while the
  gateway's sandbox is active with a network that is not `open`) run in the gateway, which asks through OpenCode's MCP
  form and runs `workflow test` in the same sandbox as the shells. `Look in browser` opens a page that only shows the
  preview; the answer is given in OpenCode.

What the sandbox does not cover: `!` templates in OpenCode's commands, its PTY terminals, `opencode_worktree_create`
hooks and codemode run outside it. OpenCode's own `permission` settings can auto-approve calls and a repository's
`.opencode/` can load plugins; Jig's plugin still judges those calls, and `jig-v2 doctor` says so. With
`"sandbox": { "enabled": false }` shells run without the sandbox, credential variables still stripped. `connectors` and
`upstreams` in `jig.json` are loaded by the gateway.

## Commands

Preview the target files first.

```bash
jig-v2 setup opencode --dry-run
```

If the paths look right, apply setup interactively, check the result and sync skills.

```bash
jig-v2 setup opencode
jig-v2 doctor --agent opencode
jig-v2 skills sync --agent opencode
```

To skip the extra OpenCode prompt for Jig gateway tools, add `--allow-gateway-tools` when applying setup.
Jig still requests its own approvals. To undo setup later, run `jig-v2 setup opencode --remove`.

### `setup`

- Puts `jig` under `mcp.servers` in `<config folder>/opencode.json`, or beside the other servers when the file lists them
  flat under `mcp`. An entry already named `jig` is kept and put back on removal. `opencode.jsonc` is never written.
- Writes `<config folder>/plugins/jig.js`, unless a file there is not Jig's loader: then nothing is written.
- Writes `<config folder>/jig-sh` (mode 0755), which runs `dist/jig-sandbox-shim.mjs` with the same Node, both named by
  absolute path; a `jig-sh` that is not Jig's stops setup.
- With `--allow-gateway-tools`, appends one `allow` rule per gateway tool, by exact id, to `permissions`.
- Creates `jig.json` as `{}` when there is none, and records everything in `<state folder>/setup-list.json` under
  `opencode`.
- `--allow-domain` is refused: list the hosts in `sandbox.network.allowedDomains` of `jig.json`.

The settings file keeps its indentation, byte-order mark, line endings, final newline and key order. A file that is not
a JSON object, or whose `mcp`, `mcp.servers` or `permissions` has the wrong shape, is never written.

### `--remove`

Takes out only what setup added and is unchanged since, restores a replaced `jig` entry, and deletes the loader and
`jig-sh` only while they still carry the `Managed by Jig:` mark.

### `doctor`

- OpenCode is installed, at 2.0.27 or newer (`opencode --version`, without a shell, with a 5-second limit).
- OpenCode OS sandbox: `ok` with the backend, its version, the network mode and whether `review` is offered; an error
  with the reason and the fix when it cannot start (Jig then refuses every shell); a warning when `jig.json` switches it
  off.
- A warning wherever OpenCode is found about its auto-approve settings, repository plugins, and what runs outside the
  sandbox.
- `plugins/jig.js` is Jig's loader, and the bundle and gateway it names are there; `jig-sh` is Jig's, and the shim
  bundle it runs is there.
- `opencode.json` or `opencode.jsonc` lists the `jig` server, and no permission rule denies Jig's tools.

### `skills sync`

Writes `<config folder>/skills/<name>/` for each source, with overlays appended
([Company extensions](../../docs/company-extensions.md#skills-and-overlays)). A folder without the `.jig-skill` mark that
holds another skill is never written to.

## As a library

`src/index.ts` exports `createOpenCodeAdapter(options)` (`runProgram`, `home`, `env`, `skillsDir`, `allowGatewayTools`,
`nodePath`, `bundleDir`, `now`, `probeSandbox`), `readOpenCodeSetupManifest`, `shimText`, `isJigShim`, `opencodeConfigDir`, `opencodeDataDir`,
`opencodeStateDir`, `opencodeProtectedPaths`, `detectOpenCode`, `MINIMUM_OPENCODE`, `mergeOpenCodeConfig`,
`unmergeOpenCodeConfig` and `OpenCodeSettingsError`. It reaches none of the plugin or the gateway.

## Building

```bash
npm run build:opencode    # dist/: jig-plugin.js, jig-gateway.mjs, jig-sandbox-shim.mjs, jig-sandbox-proxy.mjs, review-web/
npm run check:opencode    # packs the package, speaks MCP to the gateway, drives the plugin against a fake OpenCode,
                          # and runs a shell through the packed jig-sh in the OS sandbox
```

## Not covered by tests

OpenCode itself. The plugin is tested against a fake OpenCode API written from OpenCode 2.0.27's plugin interface. After
changing it, or what setup writes, check it with a real OpenCode in an isolated profile (`OPENCODE_CONFIG_DIR`,
`XDG_DATA_HOME`, `XDG_STATE_HOME`). Internals: [EGM.md](EGM.md).

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
