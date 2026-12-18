# Jig for Codex

`@clawdbuilder/jig-codex` is Jig's thin, private adapter for Codex. It detects Codex, checks and sets up its TOML
config with a reversible managed block, syncs skills, and builds outer-sandbox sessions and headless launches. It never
loads Codex, the gateway or the runtime. Nothing in this repository needs Codex installed.

Codex has **no** Jig hooks. Its route is separate from the profile setup of Claude Code, Pi and OpenCode: it uses
`CODEX_HOME` (`$CODEX_HOME` when absolute or `~/...`, else `~/.codex`), an optional `--codex-home` on `jig run`, and
`jig setup codex` in place of a workbench profile choice.

## Folders

- Codex's home: `$CODEX_HOME` (absolute or starting with `~/`), else `~/.codex`.
- `jig.json`: the same file as every other Jig command ([Configuration](../../docs/configuration.md#where-jigjson-is)).
- Setup writes the marked `[mcp_servers.jig]` block in `<codex home>/config.toml` and records what it changed in
  `<state folder>/setup-list.json` under `codex`.
- Skills go in `<codex home>/skills/<name>/`, marked `.jig-managed`.

## Commands

```bash
jig setup codex --dry-run     # show what would change
jig setup codex --yes         # apply
jig doctor --agent codex
jig skills sync --agent codex
jig setup codex --remove
jig run codex --headless      # inside Jig's outer OS sandbox
```

`jig setup codex` has no `--profile` option. It writes the managed MCP block for Jig's gateway, creates `jig.json` when
there is none, and leaves every other line of `config.toml` byte for byte. An existing `[mcp_servers.jig]` outside the
managed markers is refused rather than overwritten. Removal takes out only the marked block and the recorded manifest
entry.

`jig skills sync --agent codex` copies skills and overlays into Codex's home, marks the folders Jig writes, prunes stale
marked folders, and never replaces or deletes a user-owned folder without the mark.

## Outer sandbox

`jig run codex` runs Codex inside Jig's outer OS sandbox (bubblewrap on Linux, Seatbelt on macOS) with a one-shot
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

`jig doctor --agent codex` checks the installed version (0.1.0 or newer), the marked `[mcp_servers.jig]` block, managed
skills, and whether Jig's OS sandbox starts. It also prints `Codex no hooks` as information, never claiming per-call
ask parity with Claude Code.

## Verification

`npm test` (`adapters/codex/test/codex.test.ts` and `launcher.test.ts` with `fixtures/fake-codex.mjs`). A real Codex is
not run by the tests; paid-provider smoke tests are manual.
