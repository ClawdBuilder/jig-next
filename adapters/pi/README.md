# Pi adapter

`@clawdbuilder/jig-pi` is Jig's `AgentAdapter` for the Pi coding agent. It detects Pi, checks and sets up Pi's settings,
and copies skills into Pi. It never loads Pi, and nothing in this repository needs Pi installed.

What enforces Jig inside a Pi session is the Pi package `@clawdbuilder/jig`, published separately. This adapter
registers that package in Pi's settings.

## Folders

- Pi's agent folder: `$PI_CODING_AGENT_DIR` (empty means unset, and a leading `~` expands), else `~/.pi/agent`.
- `jig.json`: the same folder as every other Jig command ([Configuration](../../docs/configuration.md#where-jigjson-is)).

## Commands

```bash
jig setup pi --dry-run    # show what would change
jig setup pi --yes        # apply
jig doctor --agent pi
jig skills sync --agent pi
jig setup pi --remove
```

### `setup`

- Adds `npm:@clawdbuilder/jig` to `packages` in `<pi folder>/settings.json`, unless Jig is listed already: by npm
  name (any version), by a git or web source whose repository is named `jig`, or by a local path whose
  `package.json` is named `@clawdbuilder/jig`.
- Creates `jig.json` as `{}` when there is none.
- Records both in `<state folder>/setup-list.json` under `pi`.
- Runs no `pi install` and reaches no network. Run `pi install npm:@clawdbuilder/jig` to install it now.

The settings file keeps its indentation, byte-order mark, line endings, final newline and key order. A file that is
not a JSON object, or whose `packages` is not a list, is never written.

### `--remove`

Takes out only the entry setup added, as it was written. It deletes `settings.json` only when setup created it and it
is now empty, and `jig.json` only while it still holds exactly `{}`.

### `doctor`

- Pi is installed, at 1.4.0 or newer. It runs `pi --version` without a shell, with relative `PATH` entries left out
  and a 5-second limit.
- Jig is listed among Pi's packages.
- Names any other `jig.json` it finds: in Pi's agent folder, `~/.jig` or `$JIG_HOME`. Inside Pi, the Jig package
  reads the one in Pi's agent folder. Copy what every agent should follow into the shared `jig.json` (or a file it
  extends), and keep Pi's file for Pi.

### `skills sync`

Writes `<pi folder>/skills/<name>/` for each source, with overlays appended and the frontmatter synced
([Company extensions](../../docs/company-extensions.md#skills-and-overlays)). A folder without the `.jig-skill` mark that
holds another skill is never written to. Every skill is checked before the first one is written.

## As a library

`src/index.ts` exports `createPiAdapter(options)` (`runProgram`, `home`, `env`, `skillsDir`, `packageSpec`,
`now`), `readPiSetupManifest`, `piAgentDir`, `piProtectedPaths` (Pi's logins as secret; its settings,
`models.json`, `jig.json` and installed code as guarded; skills, prompts, agents and instruction files as asking),
`detectPi`, `MINIMUM_PI`, `mergePiSettings` and `unmergePiSettings`.

## Not covered by tests

Pi itself. After changing what setup or skill sync writes, check it with a real `pi list`, in an isolated profile
(`PI_CODING_AGENT_DIR`). Internals: [EGM.md](EGM.md).
