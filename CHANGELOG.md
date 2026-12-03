# Changelog

Every change that matters to someone using Jig is written here. Versions follow [Semantic Versioning](https://semver.org/).

## Unreleased

### Skills

- `jig skills sync` copies the built-in connectors' skills with no `skills.sources` line: `git-forge`, `workflow` and
  `review` always, `jira` and `logs` while `jig.json` (or a file it extends) has their section. They are found in
  Jig's install, so a company config no longer needs paths into a clone of Jig. An overlay for one needs no source.
- `skills.sources` takes `{ "name", "builtIn" }`, a built-in skill under another name, in place of the built-in one.
  `skills.builtIns` turns each built-in skill on or off (`false` turns them all off).
- A built-in skill nobody named never fails the sync: where an agent's folder holds a skill of the person's by that name,
  it is left out with a warning (`skipped` in `--json`). `--json` gives each source's `origin`.
- A path source that copies a built-in skill under another name is warned of, since both would be synced.
- `jig ui` lists the built-in skills too (`origin` on `status.skills.sources`, optional for older readers).
- Claude Code: a sync no longer writes into an unmarked folder that holds files but no `SKILL.md`; it is the person's,
  as Pi and OpenCode already held.

### OS sandbox

- `@clawdbuilder/jig-sandbox`: Jig's own OS sandbox for agents' shells, with no npm dependency. Bubblewrap on Linux
  (namespaces, a private `/tmp`, read-only `.git/config` and hooks, no host sockets, Windows interop blocked on WSL) and
  Seatbelt on macOS. Commands write only in the session's folder, read no credential store and see no credential
  variable; guarded paths a command plants are moved out after it ends. A sandbox that cannot start refuses commands
  with the fix, and a bubblewrap setup failure is never taken for the command's own exit code.
- `jig.json` `sandbox` key: `enabled`, `required`, `allowWrite`, `denyRead`, `denyWrite`, `network` (`off`, `ask`,
  `filtered` through a domain-allowlist proxy, `open`), `env.keep` and `programs`. Extended files only tighten it.
- The gateway's `runGatewayMain` takes `prepare` (a sandbox, more connectors, startup notes), and `workflow test` runs
  in the sandbox with the repository writable.
- CI: `sandbox-linux` and `sandbox-macos` jobs run the escape tests against the real sandbox (`JIG_REQUIRE_SANDBOX=1`).

### OpenCode

- Every shell runs in Jig's OS sandbox: `jig setup opencode` writes `jig-sh`, and the plugin hands each shell to it,
  leaving the command as OpenCode's permission rules saw it. The plugin still holds no network code; `filtered` mode
  starts the proxy as a separate process. `review` is offered while the gateway's sandbox is active.
- `jig doctor`: whether the OS sandbox works (an error with the fix when it does not), and `jig-sh`.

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

- Jig's `bash` replaces Pi's and runs every command in the OS sandbox, with Pi's output shape, streaming, and the full
  output saved when it is cut. It refuses every command when the sandbox cannot start. `review` is offered while the
  sandbox is active. `jig doctor` says whether the sandbox works.
- Jig for Pi: `@clawdbuilder/jig-pi` is now a Pi package (`npm:@clawdbuilder/jig-pi`, Pi 1.7.0 or newer). Its extension,
  bundled to `dist/jig-pi.mjs`, reads the canonical `jig.json` and judges every call of Pi's file tools, shell and other
  extensions' tools with the policy engine before it runs (blocking, or asking in Pi's terminal), freezes the arguments
  it judged, redacts secrets in tool results (failing closed), records decisions and turns with `enforcedBy: "pi"`,
  and registers `jig`, `pr`, `release`, `logs`, `jira` and `workflow`. "Look in browser" only shows a preview; the
  answer is given in Pi.
- `jig setup pi` lists `npm:@clawdbuilder/jig-pi` instead of `npm:@clawdbuilder/jig`.
- `jig doctor` for Pi: an error when both the v1 and v2 packages are listed, warnings for the v1 package alone, for
  `jig-pi` not being last among the packages, and for `$JIG_HOME`. A `jig.json` in
  Pi's agent folder is named as an unused v1 file once `jig-pi` is listed.
- `npm run build:pi` and `npm run check:pi`.

### Workbench