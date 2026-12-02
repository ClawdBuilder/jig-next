# adapters/opencode

## Overview

`@clawdbuilder/jig-opencode` is three parts that never import each other. The adapter (`src/*.ts` but `plugin-main.ts`
and `gateway-main.ts`) is Jig's `AgentAdapter` for OpenCode: it detects OpenCode, checks and sets up its user settings,
and syncs skills, without loading OpenCode. The plugin (`src/plugin-main.ts`, `src/plugin/`), bundled to
`dist/jig-plugin.js`, is what OpenCode loads through the `plugins/jig.js` loader setup writes. The gateway
(`src/gateway-main.ts`), bundled to `dist/jig-gateway.mjs`, is the `jig` MCP server. Parent: [root](../../EGM.md).

## Interface

`src/index.ts` names every export of the adapter.

- **Adapter** (`createOpenCodeAdapter(options)`): `detect`, `doctor`, `planSetup`, `applySetup`, `removeSetup`,
  `syncSkills`. `OpenCodeAdapterOptions`: `runProgram`, `home`, `env`, `skillsDir`, `allowGatewayTools`, `nodePath`
  (default `process.execPath`), `bundleDir` (default this package's `dist/`), `now`. `readOpenCodeSetupManifest(stateDir)`
  gives what `removeSetup` takes.
- **Folders** (`paths.ts`): `opencodeConfigDir`, `opencodeDataDir`, `opencodeStateDir`, and
  `opencodeProtectedPaths({ configDir, dataDir, stateDir, cwd, home, database?, ownFiles? })`: the database, `auth.json`
  and `service.json` are secret; settings, plugins, themes, prompt history, project `opencode.json(c)` and `.opencode/`
  up to the home folder, and Jig's own bundles are guarded; a write to skills, commands or agents asks.
- **Settings** (`settings.ts`, `mcp-entry.ts`, `jsonc.ts`): `jigServerEntry`, `mergeOpenCodeConfig(text, { entry,
  allowGatewayTools })`, `unmergeOpenCodeConfig(text, applied)`, `jigServerOf`, `denyRulesForJig`, `gatewayToolRules`,
  `parseJsonc`, `OpenCodeSettingsError`.
- **Loader** (`loader.ts`): `loaderText`, `isJigLoader`, `loaderBundle`, `PLUGIN_FILE_NAME` (`jig.js`: OpenCode 2.0.27
  loads `.js` and `.ts` from `plugins/`, not `.mjs`).
- **Plugin** (`plugin-main.ts`): `createOpenCodePlugin(options)` and its default export `{ id: "jig", setup(ctx) }`.
  `plugin/opencode-types.ts` writes out the parts of OpenCode's API it uses.

## Invariants

- **Zero OpenCode.** Nothing imports `@opencode/*`, `effect`, `@earendil-works/*` or `typebox`. The plugin bundle holds
  the policy engine and `node:` modules other than HTTP and nothing else (`check-opencode.mjs`, `test/bundle.test.ts`);
  `src/index.ts` reaches none of `src/plugin/`, `plugin-main.ts` or `gateway-main.ts` (the CLI's module audit).
- **Fail closed.** A call that cannot be translated or judged is blocked; an `ask` is a block (`hasUI: false`); a
  result that cannot be checked is withheld whole; a permission that cannot be checked is denied.
- **Jig's tools are trusted only by provenance.** A tool is skipped only when `ctx.tool.list()` gives it the `jig`
  namespace and the `mcp.transform` pin has run. A failed list clears what was known.
- **The pinned server is Jig's.** `mcp.transform` replaces any `jig` entry with the gateway next to the bundle,
  `codemode: false`, so codemode cannot wrap Jig's tools in `execute`.
- **No Look approval in OpenCode.** The gateway runs with `--no-look-approval`: `Look in browser` opens a view-only page
  and asks again without `look`; the answer comes only from OpenCode's form. A plugin's agent shell runs as the same
  user, so a browser page must not be able to approve ([gateway](../../packages/gateway/EGM.md#residual-risk-of-look)).
- **Setup takes only what it added.** The same rules as Pi: formatting kept, a changed entry left, a foreign
  `plugins/jig.js` refused, `opencode.jsonc` never written. `files.ts` and `skills.ts` repeat Pi's: change both.

## Side effects

The adapter writes `opencode.json`, `plugins/jig.js` and skills in OpenCode's config folder, `jig.json`, and
`setup-list.json`; it runs `opencode --version`. The plugin writes decision records and reads `jig.json` and the
workflow holds on every call; it starts nothing. OpenCode starts the gateway.

## Verification

`npm test` (`adapters/opencode/test/`: translation, patches, settings, setup and doctor, the plugin against a fake
OpenCode, and the bundles) and `npm run check:opencode`. A real OpenCode is not run by either.
