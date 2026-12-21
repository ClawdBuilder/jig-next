# Jig for Pi

Use Jig’s bundled extension for **Pi 1.7.0 or newer**.
It adds Jig's tools, checks Pi tool calls and confines Bash commands when the sandbox is enabled.

```text
Pi extension
  ├─ Tool call   →  check policy  →  allow, ask or deny
  ├─ Bash        →  OS sandbox   →  stream command output
  └─ End of turn →  usage record →  inspect with jig usage
```

## Get started

Install Jig once and register the bundled extension in the Pi profile you choose.

```sh
npm install -g @clawdbuilder/jig
jig setup pi --dry-run
jig setup pi
jig doctor --agent pi
```

Restart Pi and check the footer for warnings. If your profile has an older `npm:@clawdbuilder/jig` entry,
choose a separate profile or remove that entry before setup. Keep the global Jig installation in place.

With a [ticket workflow](https://github.com/ClawdBuilder/jig-next/blob/main/connectors/workflow/README.md), a call can wait for evidence such as a reviewed commit. The following example shows one possible sequence.

![An example workflow can require notes, plan approval, passing tests and a review before delivery.](https://raw.githubusercontent.com/ClawdBuilder/jig-next/main/docs/assets/ticket-line.svg)

## Folders

- Pi's agent folder: `$PI_CODING_AGENT_DIR` (empty means unset, and a leading `~` expands), else `~/.pi/agent`.
  Setup and doctor use `--profile <dir>`, else `agents.pi.configDir` in `jig.json` when set, else that folder; the
  workbench's separate default is `~/.pi/jig-next-agent`.
- `jig.json`: the same file as every other Jig command ([Configuration](https://github.com/ClawdBuilder/jig-next/blob/main/docs/configuration.md#where-jigjson-is)),
  inside Pi too. A `jig.json` in Pi's agent folder is a Jig v1 file that is not read.
- Records: `<state folder>/records/YYYY-MM-DD.jsonl`, with `enforcedBy: "pi"` and `agent: "pi"`. Each turn is also a `turn` record
  (tokens, and Pi's cost, else the price from Jig's table) for `jig usage`.

## Inside Pi

When Pi loads the extension it registers `jig`, `pr`, `release`, `logs`, `jira`, `workflow` and `review`, and its own
`bash` in place of Pi's, with plain JSON Schema. At `session_start` it makes Jig's runtime and OS sandbox for the
session's folder and id; a call that comes before that is refused.

- **`tool_call`**: every call of a tool that is not Jig's own is judged before it runs. Pi's `read`, `write`, `edit`,
  `grep`, `find` and `ls` are judged by the path Pi will really open (`@`, `~` and `file://` resolved as Pi does), `bash`
  and `powershell` by their command, and any other tool by its name and arguments. A denied call is blocked with its
  reason. A call that needs a person is asked about in Pi's terminal (`Allow once`, `Allow for this session` when it may
  be remembered, `Deny`), one question at a time; in `print`, `json` and `rpc` mode nobody is asked and it is blocked.
  The arguments of an allowed call of Pi's own tools are frozen, so a later extension cannot change what was judged.
  A tool is Jig's own only when Pi says it came from this package's file. `codemode` is not judged itself; each tool its
  script calls is.
- **`tool_result`**: secrets are redacted from text, `details` and `structuredContent`, and results of a masked
  environment are masked. A result that cannot be checked is withheld whole.
- **`turn_end`**: one turn record with the model, tokens and cost.
- **Jig's tools** run through the runtime: judged, asked about (`Go ahead`, `Allow for this session`, `Look in browser`,
  `Don't`), run, cleaned and recorded. `Look in browser` opens a page that only shows the preview; the answer is given in
  Pi.
- **`bash`** runs every command in Jig's OS sandbox (bubblewrap on Linux, Seatbelt on macOS;
  [jig-sandbox](https://github.com/ClawdBuilder/jig-next/blob/main/packages/sandbox/README.md)): it writes only in the session's folder and a `/tmp` of its own,
  reads no credential store, sees no credential variable, and has the network `sandbox.network.mode` gives it (none by
  default). Output streams as it comes; past 2000 lines or 50 KiB the end is kept and the whole of it is saved, redacted,
  to `<state folder>/spills/<session>/<call>.log`. When the sandbox cannot start, `bash` refuses every command and
  says how to fix it, and the footer says so; it never runs one outside. With `"sandbox": { "enabled": false }` it runs
  commands without the sandbox, credential variables still stripped, and says `[jig: bash not sandboxed]`.
- **`review`** is registered only while the sandbox is active and its network is not `open`: the review page approves
  on `127.0.0.1`, and the sandbox is what keeps a command away from it. Otherwise it is left out, with the reason.
- **The footer** says the sandbox's state, `jig: config changed — run /reload` when `jig.json` changed, and `jig: config problem (read-only)
  — run jig doctor` when it has a problem, in which case only reads go on. With the installed CLI, run `jig doctor`.
- `session_shutdown` dismisses open questions and stops the runtime.

What the sandbox does not cover: commands you type yourself with `!` (Pi's `user_bash`) run outside it, and a `bash`
that another extension registers after Jig's is judged as running outside it (`action: "outside"`), which a read-only
role refuses. `connectors` and `upstreams` in `jig.json` are not loaded inside Pi yet.

## Commands

Preview the target files first.

```bash
jig setup pi --dry-run
```

If the paths look right, apply setup interactively, check the result and sync skills.

```bash
jig setup pi
jig doctor --agent pi
jig skills sync --agent pi
```

To undo setup later, run `jig setup pi --remove`.

### `setup`

- Adds the absolute path of Jig's `dist/pi` folder to the end of `packages` in the profile's `settings.json`.
  A checkout uses `adapters/pi` after `npm run build:pi`. An existing extension entry stays as written.
- Creates `jig.json` as `{}` when there is none.
- Records both in `<state folder>/setup-list.json` under `pi`.
- Runs no `pi install` and reaches no network.

The settings file keeps its indentation, byte-order mark, line endings, final newline and key order. A file that is
not a JSON object, or whose `packages` is not a list, is never written.

### `--remove`

Takes out only the entry setup added, as it was written. It deletes `settings.json` only when setup created it and it
is now empty, and `jig.json` only while it still holds exactly `{}`.

### `doctor`

- Pi is installed, at 1.7.0 or newer. It runs `pi --version` without a shell, with relative `PATH` entries left out
  and a 5-second limit.
- Pi OS sandbox: `ok` with the backend, its version and the network mode; an error with the reason and the fix when it
  cannot start (Jig's `bash` then refuses every command); a warning when `jig.json` switches it off.
- The bundled Pi extension is listed last. A different source triggers a warning.
- A legacy `npm:@clawdbuilder/jig` entry conflicts with the bundled extension. Use one per profile.
- `$JIG_HOME` set: a warning, since it moves where `jig.json` is read.
- Names any other `jig.json` it finds: in Pi's agent folder, `~/.jig` or `$JIG_HOME`. With `jig-pi` listed they are
  unused v1 files; move what you still want into the shared `jig.json`.

### `skills sync`

Writes `<pi folder>/skills/<name>/` for each source, with overlays appended and the frontmatter synced
([Company extensions](https://github.com/ClawdBuilder/jig-next/blob/main/docs/company-extensions.md#skills-and-overlays)). A folder without the `.jig-skill` mark that
holds another skill is never written to. Every skill is checked before the first one is written.

## As a library

`src/index.ts` exports `createPiAdapter(options)` (`runProgram`, `home`, `env`, `skillsDir`, `packageSpec`,
`now`, `probeSandbox`), `readPiSetupManifest`, `piAgentDir`, `piProtectedPaths` (Pi's logins as secret; its settings,
`models.json`, `jig.json` and installed code as guarded; skills, prompts, agents and instruction files as asking),
`detectPi`, `MINIMUM_PI`, `mergePiSettings`, `unmergePiSettings`, `listedJigSource`, `listedLegacyJigSource` and
`isJigLastInPackages`. It reaches none of the extension.

## Building

```bash
npm run build:pi    # adapters/pi/dist/jig-pi.mjs and the review page in dist/review-web/; npm pack runs it too
npm run check:pi    # packs the package, and runs one session of the packed bundle against a fake Pi, bash in the sandbox
```

## Not covered by tests

Pi itself. The extension is tested against a fake Pi API. After changing it, or what setup or skill sync writes, check it
with a real Pi in an isolated profile (`PI_CODING_AGENT_DIR`). Internals: [EGM.md](https://github.com/ClawdBuilder/jig-next/blob/main/adapters/pi/EGM.md).

[Jig guides](https://github.com/ClawdBuilder/jig-next/blob/main/docs/README.md) · [Project home](https://github.com/ClawdBuilder/jig-next/blob/main/README.md)
