# adapters/pi

## Overview

The private workspace `@clawdbuilder/jig-pi` has two parts that never import each other. The adapter (`src/*.ts` but `extension-main.ts`) is
Jig's `AgentAdapter` for Pi: it detects Pi, checks and sets up Pi's user settings, and syncs skills into Pi's skills
folder, without loading Pi. The extension (`src/extension-main.ts`, `src/extension/`), bundled to `dist/jig-pi.mjs` and
named by `pi.extensions`, is what Pi loads: it judges every tool call of a Pi session and runs Jig's own tools.
Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export of the adapter.

- **Adapter** (`createPiAdapter(options)`): `detect`, `doctor`, `planSetup`, `applySetup`, `removeSetup`, `syncSkills`.
  `PiAdapterOptions`: `runProgram`, `home`, `env`, `skillsDir`, `packageSpec`, `now`, `probeSandbox` (the doctor's sandbox
  probe; default jig-sandbox's). `readPiSetupManifest(stateDir)` gives
  what `removeSetup` takes. `ctx.configDir` is the folder of `jig.json`, never Pi's folder; `ctx.profileDir`, else
  `agents.pi.configDir`, else `PI_CODING_AGENT_DIR`, else `~/.pi/agent` is the folder setup and doctor use.
- **Folders** (`paths.ts`): `piAgentDir(env, home)` is `PI_CODING_AGENT_DIR` (empty is unset, a leading `~` expands), else
  `~/.pi/agent`. `piProtectedPaths({ piDir, home })` is what the extension adds to the policy engine's defaults: logins
  are secret; settings, `models.json`, `jig.json` and installed code are guarded; a write to skills, prompts, agents or
  instruction files asks. `legacyJigConfigPaths(env, home, piDir, canonicalFile)` lists the other `jig.json` files that are
  there: in Pi's folder, `~/.jig` and `$JIG_HOME`.
- **Program** (`install.ts`): `detectPi(env, run?, home?)`, `MINIMUM_PI` (`1.7.0`: `sourceInfo` on every tool and
  `structuredContent` in `tool_result`), `compareVersions`, `meetsMinimum`, `PiProgramRunner`, `PI_AGENT_NAME`.
- **Settings** (`settings.ts`): `JIG_PI_PACKAGE`, `LEGACY_JIG_PACKAGE`, `PI_PACKAGE_SPEC` (absolute local folder),
  `listedJigSource`, `listedLegacyJigSource`, `isJigLastInPackages`, `mergePiSettings(text, spec?, { piDir, home }?)`,
  `unmergePiSettings(text, addedSpec, created?)`, `PiSettingsError`. A package counts as listed by npm name (any version),
  by a git or web source whose repository is named `jig-pi` (`jig` for v1), or by a local path whose `package.json` is
  named `@clawdbuilder/jig-pi` (`@clawdbuilder/jig`); an entry is a string or `{ source }`. Without the location, a
  relative path starts in the default agent folder. The CLI always supplies a local `packageSpec`. The installed
  extension's private manifest in `dist/pi` points to `dist/jig-pi.mjs` relative to that folder.
- **Extension** (`extension-main.ts`): the default export `(pi) => void` that Pi calls. `createJigPiExtension(options)` in
  `extension/extension.ts` takes `env`, `home`, `now`, `selfSource`, `connectors`, `openBrowser`, `approvalTimeoutMs`,
  `watches` (makes the place a session's watches are kept; default `daemonWatchBackend` of
  `@clawdbuilder/jig-daemon/watch-client`) and `sandbox` (makes the session's `ManagedSandbox`; default `createSandbox` with the proxy) for tests.
  `extension/pi-types.ts` writes out the parts of Pi's API it uses, `outputSchema` included.
- **Jig's `bash`** (`extension/bash.ts`): registered under Pi's name `bash`, with `BASH_OUTPUT_SCHEMA` (`output`,
  `truncated`, `full_output_path`, `exit_code`, …). `runBash` runs a command through `session.sandbox.exec`, or, with the
  sandbox switched off, through the person's shell with credential variables removed; `truncateTail` keeps the last
  2000 lines or 50 KiB, and `spillOutput` saves the whole of it, redacted.

## Invariants

- **Zero Pi.** Nothing imports `@earendil-works/*` or `typebox`; the bundle holds neither (`check-pi.mjs`). The adapter
  imports its own files, the protocol, the policy engine and `node:` modules other than the HTTP ones; `src/index.ts`
  reaches nothing under `src/extension/` (the CLI's module audit). What it shares with
  [`claude-code`](../claude-code/EGM.md) (`files.ts`, `skills.ts`, the setup list, `globFolder`) is repeated: change both.
- **No module state in the extension.** Tools are registered synchronously when Pi loads it; the runtime, the open
  questions, the session allowances and the masked calls live in the session made at `session_start` (a second one stops
  the first) and end at `session_shutdown`. A tool's `execute` never throws, and refuses with `Jig is not active for this
  session yet.` before a session.
- **Fail closed.** A `tool_call` that cannot be judged, or comes without a session, is blocked. A `tool_result` that cannot
  be checked is replaced whole by a withheld note. Asking happens only in `tui` mode; elsewhere an `ask` is a block.
- **What was judged is what runs.** Pi's file tools are judged by the path Pi resolves; the arguments of an allowed call
  of a built-in file or shell tool are deep-frozen (Pi's own tools were read: none changes its arguments). Another
  extension's tool is not frozen. Package order matters: the doctor warns when `jig-pi` is not last.
- **Own tools by source.** A call is Jig's own, and left to the runtime, only when the runtime has the tool and Pi's
  `sourceInfo` for it resolves to the extension's own file. A tool of the same name from elsewhere is judged.
- **`bash` fails closed.** With the sandbox enabled and not active, `bash` refuses every command with the reason and the
  fix; it never runs one outside. `ownsTool` never counts `bash` as a runtime tool, so every `bash` call is judged; only
  Jig's own `bash` (by `sourceInfo`) counts as sandboxed for the role gate, and one another extension registered later is
  judged with `unsandboxed: true` and noted once.
- **`review` only beside an active sandbox** whose network is not `open`; otherwise its tools are left out of the session
  with the reason, and a call of them is blocked.
- **Look only shows.** "Look in browser" opens `runtime.previews.open` without an approval, with `agentFolders` set to
  the session's folder; the page is closed after the next answer.
- **Settings are the person's.** A merge only appends one entry, and only when `jig-pi` is not listed. Removal takes out
  only the string setup added, as it was written. The file goes only when setup made it and it ends up empty. A layout
  survives: indent, byte-order mark, line endings, final newline and key order. A file that is not a JSON object, or whose
  `packages` is not a list, is never written.
- **Local installation.** Setup only accepts an absolute folder containing a package manifest. It refuses
  an npx cache path or any conflicting Jig registry entry at preview and apply time. Doctor reports a
  different source without offering a separate npm installation. Conflicts leave the profile unchanged.
- **One setup list.** `<stateDir>/setup-list.json` is `{ version: 1, agents: { <name>: SetupManifest } }`, shared with the
  other adapter. Only the `pi` entry is changed, from a copy read just before the write.
- **`jig.json`** is created as `{}` only when absent, and removed only while it still holds exactly that.
- **Skills**: a folder without the `.jig-skill` mark that holds another `SKILL.md`, or files but none, is never written to.
  Every skill is checked before the first is written. An overlay is appended as `## <displayName> rules`.
- **Legacy files are only named.** With `jig-pi` listed, a `jig.json` in Pi's folder or `~/.jig` is an unused v1 file;
  without it the hint is to copy shared settings and keep Pi's file. It is `info` when the canonical file exists, else
  `warn`.

## Side effects

- **The extension**: writes `records/` under the state folder (a `turn` record at each turn's end, `agent: "pi"`, with Pi's own cost, else the price of Jig's table, else `priced: false`) and `spills/<session>/` (mode 0600 in a 0700 folder), sets
  and clears the `jig` status in Pi's footer, starts jig-sandbox for the session (a private `/tmp`, `bwrap` or
  `sandbox-exec` per command, the filtered-network proxy when asked) and stops it at `session_shutdown`, may open
  a loopback preview page and a browser, and through its connectors runs `gh`, `glab`, `git` and reaches the services
  `jig.json` names. It reads `jig.json` (and what it extends) at `session_start` only.
  A `ci watch` or `runtime watch` asks the Jig daemon over its socket; the `jig` tool reads `watches/` and asks the daemon to
  stop or resume one.
- **`applySetup`**: writes `jig.json` when there is none, adds the package to `<piDir>/settings.json` (the targeted
  profile folder), and records both in `<stateDir>/setup-list.json`. It runs no `pi install` and reaches no network.
- **`detect` and `doctor`**: run `pi --version` without a shell, with relative `PATH` entries left out, its input closed and a
  5 second limit; `doctor` also runs the sandbox probe (a smoke command in `bwrap` or `sandbox-exec`). They write nothing.
- **`syncSkills`**: writes `<piDir>/skills/<name>/`.

## Verification

- Run: `npm test` (includes `adapters/pi/test/*.test.ts`: the adapter, path translation, the extension in a fake Pi, the
  approval questions, `bash` with a fake sandbox and once in real bubblewrap, and the bundle)
- Run: `npm run check`, `npm run check:pi`
- Not run by any test: Pi itself. After a change to the extension, setup or skill sync, check it with a real Pi in an
  isolated profile.
