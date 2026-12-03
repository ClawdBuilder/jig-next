# Jig for OpenCode

`@clawdbuilder/jig-opencode` is two things:

- **An OpenCode plugin.** `dist/jig-plugin.js` judges every tool call in an OpenCode session with Jig's policy engine
  before it runs, cleans secrets out of what tools return, and pins Jig's gateway as OpenCode's `jig` MCP server. It
  needs OpenCode 2.0.27 or newer.
- **Jig's `AgentAdapter` for OpenCode**, which the `jig` command uses to detect OpenCode, check and set up its settings,
  and copy skills into it. It never loads OpenCode.

Nothing in this repository needs OpenCode installed.

## Folders

- OpenCode's config folder: `$OPENCODE_CONFIG_DIR` (empty means unset, a leading `~` expands), else
  `$XDG_CONFIG_HOME/opencode` when that is absolute, else `~/.config/opencode`. Its data and state folders follow
  `XDG_DATA_HOME` and `XDG_STATE_HOME` the same way.
- `jig.json`: the same file as every other Jig command ([Configuration](../../docs/configuration.md#where-jigjson-is)).
- Records: `<state folder>/records/YYYY-MM-DD.jsonl`, with `enforcedBy: "hook"` and `agent: "opencode"`.

## Inside OpenCode

`jig setup opencode` writes `<config folder>/plugins/jig.js`, a three-line loader that imports this package's
`dist/jig-plugin.js` and passes it the Node program and gateway to use (OpenCode's own program is not Node). When
OpenCode loads it:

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
  OpenCode's server passwords are taken out of a shell's environment.
- **`execute.after`**: secrets are redacted from text parts, `output` and `metadata`. A failure whose message holds a
  secret becomes `Tool failed (output redacted by Jig).`; a result that cannot be checked is withheld whole.
- **Jig's tools** (`jig_jig`, `jig_pr`, `jig_release`, `jig_logs`, `jig_jira`, `jig_workflow`) run in the gateway,
  which asks through OpenCode's MCP form. `Look in browser` opens a page that only shows the preview; the answer is
  given in OpenCode.

OpenCode has no OS sandbox: file tools and shell rules are enforced, but a command that runs can reach the files you can.
OpenCode's own `permission` settings can auto-approve calls and a repository's `.opencode/` can load plugins; Jig's
plugin still judges those calls, and `jig doctor` says so. `connectors` and `upstreams` in `jig.json` are loaded by the
gateway; the `review` connector is not offered yet.

## Commands

```bash
jig setup opencode --dry-run              # show what would change
jig setup opencode --yes                  # apply
jig setup opencode --yes --allow-gateway-tools
jig doctor --agent opencode
jig skills sync --agent opencode
jig setup opencode --remove
```

### `setup`

- Puts `jig` under `mcp.servers` in `<config folder>/opencode.json`, or beside the other servers when the file lists them
  flat under `mcp`. An entry already named `jig` is kept and put back on removal. `opencode.jsonc` is never written.
- Writes `<config folder>/plugins/jig.js`, unless a file there is not Jig's loader: then nothing is written.
- With `--allow-gateway-tools`, appends one `allow` rule per gateway tool, by exact id, to `permissions`.
- Creates `jig.json` as `{}` when there is none, and records everything in `<state folder>/setup-list.json` under
  `opencode`.
- `--allow-domain` is refused: OpenCode has no sandbox to allow a host in.

The settings file keeps its indentation, byte-order mark, line endings, final newline and key order. A file that is not
a JSON object, or whose `mcp`, `mcp.servers` or `permissions` has the wrong shape, is never written.

### `--remove`

Takes out only what setup added and is unchanged since, restores a replaced `jig` entry, and deletes the loader only
while it still carries the `// Managed by Jig:` mark.

### `doctor`

- OpenCode is installed, at 2.0.27 or newer (`opencode --version`, without a shell, with a 5-second limit).
- Two warnings wherever OpenCode is found: it has no OS sandbox, and its auto-approve settings and repository plugins.
- `plugins/jig.js` is Jig's loader, and the bundle and gateway it names are there.
- `opencode.json` or `opencode.jsonc` lists the `jig` server, and no permission rule denies Jig's tools.

### `skills sync`

Writes `<config folder>/skills/<name>/` for each source, with overlays appended
([Company extensions](../../docs/company-extensions.md#skills-and-overlays)). A folder without the `.jig-skill` mark that
holds another skill is never written to.

## As a library

`src/index.ts` exports `createOpenCodeAdapter(options)` (`runProgram`, `home`, `env`, `skillsDir`, `allowGatewayTools`,
`nodePath`, `bundleDir`, `now`), `readOpenCodeSetupManifest`, `opencodeConfigDir`, `opencodeDataDir`,
`opencodeStateDir`, `opencodeProtectedPaths`, `detectOpenCode`, `MINIMUM_OPENCODE`, `mergeOpenCodeConfig`,
`unmergeOpenCodeConfig` and `OpenCodeSettingsError`. It reaches none of the plugin or the gateway.

## Building

```bash
npm run build:opencode    # adapters/opencode/dist/jig-plugin.js and jig-gateway.mjs; npm pack runs it too
npm run check:opencode    # packs the package, speaks MCP to the gateway, and drives the plugin against a fake OpenCode
```

## Not covered by tests

OpenCode itself. The plugin is tested against a fake OpenCode API written from OpenCode 2.0.27's plugin interface. After
changing it, or what setup writes, check it with a real OpenCode in an isolated profile (`OPENCODE_CONFIG_DIR`,
`XDG_DATA_HOME`, `XDG_STATE_HOME`). Internals: [EGM.md](EGM.md).
