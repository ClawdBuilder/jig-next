# adapters/pi

## Overview

`@clawdbuilder/jig-pi`: Jig's `AgentAdapter` for Pi. It detects Pi, checks and sets up Pi's user settings, and syncs skills
into Pi's skills folder. It never loads Pi. It is not a Pi plugin: what judges a call inside Pi is the root package's
[`jig-core`](../../plugins/jig-core/EGM.md). Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export.

- **Adapter** (`createPiAdapter(options)`): `detect`, `doctor`, `planSetup`, `applySetup`, `removeSetup`, `syncSkills`.
  `PiAdapterOptions`: `runProgram`, `home`, `env`, `skillsDir`, `packageSpec`, `now`. `readPiSetupManifest(stateDir)` gives
  what `removeSetup` takes. `ctx.configDir` is the folder of `jig.json`, never Pi's folder.
- **Folders** (`paths.ts`): `piAgentDir(env, home)` is `PI_CODING_AGENT_DIR` (empty is unset, a leading `~` expands), else
  `~/.pi/agent`. `piProtectedPaths({ piDir, home })` is what to add to the policy engine's defaults: logins are secret;
  settings, `models.json`, `jig.json` and installed code are guarded; a write to skills, prompts, agents or instruction
  files asks. No code in this repository calls it yet. `legacyJigConfigPaths(env, home, piDir, canonicalFile)` lists the
  other `jig.json` files that are there: in Pi's folder, `~/.jig` and `$JIG_HOME`.
- **Program** (`install.ts`): `detectPi(env, run?, home?)`, `MINIMUM_PI`, `compareVersions`, `meetsMinimum`,
  `PiProgramRunner`, `PI_AGENT_NAME`. `MINIMUM_PI` equals the root package's `jig.agents.pi.minimum` (a test compares them).
- **Settings** (`settings.ts`): `PI_PACKAGE_SPEC`, `mergePiSettings(text, spec?, { piDir, home }?)`,
  `unmergePiSettings(text, addedSpec, created?)`, `PiSettingsError`. Jig counts as listed by npm name (any version), by a
  git or web source whose repository is named `jig`, or by a local path whose `package.json` is named `@clawdbuilder/jig`;
  an entry is a string or `{ source }`. Without the location, a relative path starts in the default agent folder.

## Invariants

- **Zero Pi.** `src/` imports its own files, the protocol, the policy engine and `node:` modules other than the HTTP ones
  (`boundaries.test.ts`). No `@earendil-works/*`, MCP, `marked`, plugin or other adapter. What it shares with
  [`claude-code`](../claude-code/EGM.md) (`files.ts`, `skills.ts`, the setup list) is repeated: change both together.
- **Settings are the person's.** A merge only adds one entry, and only when Jig is not listed. Removal takes out only the
  string setup added, as it was written. The file goes only when setup made it and it ends up empty; an empty `packages` goes
  only when setup made it. A layout survives: indent, byte-order mark, line endings, final newline and key order. JSON is
  written again, so a list written on one line inside a longer file is expanded. A file that is not a JSON object, or whose
  `packages` is not a list, is never written.
- **One setup list.** `<stateDir>/setup-list.json` is `{ version: 1, agents: { <name>: SetupManifest } }`, shared with the
  other adapter. Only the `pi` entry is changed, from a copy read just before the write; the file goes when no entry is
  left. A setup done again keeps one record of each change. A list that cannot be read stops setup before any write.
- **`jig.json`** is created as `{}` only when absent, and removed only while it still holds exactly that.
- **Skills**: a folder without the `.jig-skill` mark that holds another `SKILL.md`, or files but none, is never written to.
  A skill of the person's with the very same text stays unmarked. Names are letters, digits, `-` and `_`. Every skill is
  checked before the first is written. An overlay loses its frontmatter and is appended as `## <displayName> rules`.
- **Legacy files are only named.** Jig's Pi plugins read `jig.json` from the session's agent folder, not from the canonical
  folder, and follow no `extends`. So the doctor hint says to copy shared settings and keep Pi's file, never to move it.
  It is `info` when the canonical file exists, else `warn`.

## Side effects

- **`applySetup`**: writes `jig.json` when there is none, adds the package to `<piDir>/settings.json`, and records both in
  `<stateDir>/setup-list.json`. It runs no `pi install` and reaches no network.
- **`detect` and `doctor`**: run `pi --version` without a shell, with relative `PATH` entries left out, its input closed and a
  5 second limit. Reading a local package of the settings reads its `package.json`. They write nothing.
- **`syncSkills`**: writes `<piDir>/skills/<name>/`.

## Verification

- Run: `npm run test:engine` (no Pi loaded; includes `adapters/*/test/*.test.ts`)
- Run: `node --import ./test/support/host.mjs --test plugins/jig-core/test/boundaries.test.ts`
- Run: `npm run check`
- Not run by any test: Pi itself. After a change to what setup or skill sync writes, check it with a real `pi list`.
