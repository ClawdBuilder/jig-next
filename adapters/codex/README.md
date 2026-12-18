# Jig for Codex

Run Codex inside a session sandbox and route Jig tools through a host gateway.
**Codex has no Jig tool hook.** Its own shell and file operations do not receive per-call Jig approvals.

![Jig launches Codex in an outer OS sandbox. Jig tools connect back to a gateway on the host.](../../docs/assets/outer.svg)

**First check.** Preview the managed MCP entry with `jig-v2 setup codex --dry-run`.
Review the target home before applying setup. Start the protected session with `jig-v2 run codex`.
Starting Codex directly skips this outer sandbox.

The private `@clawdbuilder/jig-codex` adapter detects Codex, manages the TOML block, syncs skills and
prepares launches without importing Codex, the runtime or the gateway.
[Setup and removal](../../docs/getting-started.md#codex) use `CODEX_HOME`. A launch can override the home
with `--codex-home`. Codex has no workbench profile picker.

## Folders

- Codex's home: `$CODEX_HOME` (absolute or starting with `~/`), else `~/.codex`.
- `jig.json`: the same file as every other Jig command ([Configuration](../../docs/configuration.md#where-jigjson-is)).
- Setup writes the marked `[mcp_servers.jig]` block in `<codex home>/config.toml` and records what it changed in
  `<state folder>/setup-list.json` under `codex`.
- Skills go in `<codex home>/skills/<name>/`, marked `.jig-managed`.

## Commands

Preview the target files first.

```bash
jig-v2 setup codex --dry-run
```

If the paths look right, apply setup interactively, check the result and sync skills.

```bash
jig-v2 setup codex
jig-v2 doctor --agent codex
jig-v2 skills sync --agent codex
```

Launch a headless session with `jig-v2 run codex --headless` when you are ready to start work.

To undo setup later, run `jig-v2 setup codex --remove`.

`jig-v2 setup codex` has no `--profile` option. It writes the managed MCP block for Jig's gateway, creates `jig.json` when
there is none, and leaves every other line of `config.toml` byte for byte. An existing `[mcp_servers.jig]` outside the
managed markers is refused rather than overwritten. Removal takes out only the marked block and the recorded manifest
entry.

`jig-v2 skills sync --agent codex` copies skills and overlays into Codex's home, marks the folders Jig writes, prunes stale
marked folders, and never replaces or deletes a user-owned folder without the mark.

## Outer sandbox

`jig-v2 run codex` runs Codex inside Jig's outer OS sandbox (bubblewrap on Linux, Seatbelt on macOS) with a one-shot
per-session MCP gateway on the host and the host LLM credential proxy:

- secrets such as `auth.json` (in `proxy` mode) and pending approvals are hidden, and `config.toml`, `prompts/`,
  `skills/`, `rules/` and workspace `.codex/` config stay read-only;
- `--codex-home <dir>` chooses the home, and `--llm-auth proxy|scoped-credential|direct` is still held to any tighter
  floor in `jig.json`;
- Codex's own inner sandbox is disabled only inside the outer sandbox; bare `codex` keeps the user's config and sandbox;
- there are no per-call file or shell ask approvals, no shell git rules and no shell workflow holds, because Codex has no
  hooks. The host MCP gateway still enforces its own tool policies, previews, workflow holds and records. Server-side
  branch protection is the backstop.

Interactive Linux sessions check `legacy_tiocsti == 0`; use `--headless` otherwise.

## Doctor

`jig-v2 doctor --agent codex` checks the installed version (0.1.0 or newer), the marked `[mcp_servers.jig]` block, managed
skills, and whether Jig's OS sandbox starts. It also prints `Codex no hooks` as information, never claiming per-call
ask parity with Claude Code.

## Verification

`npm test` (`adapters/codex/test/codex.test.ts` and `launcher.test.ts` with `fixtures/fake-codex.mjs`). A real Codex is
not run by the tests; paid-provider smoke tests are manual.

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
