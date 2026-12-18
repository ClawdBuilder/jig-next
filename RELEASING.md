# Releasing Jig

Jig publishes three packages to npm, all at one version:

| Package | What it is |
| --- | --- |
| `@clawdbuilder/jig-pi` | Jig for Pi: the extension Pi loads |
| `@clawdbuilder/jig-claude-code` | Jig for Claude Code: the plugin and its marketplace |
| `@clawdbuilder/jig-cli` | The `jig-v2` command, with Jig for OpenCode inside it |

Each one is a bundle with no dependencies to install. Every other package in this repository is private.
`scripts/published.mjs` lists the three and the rules their tarballs follow.

A tag `v<version>` starts `.github/workflows/release.yml`. The workflow has three jobs:

1. **build** checks the tag and the repository, packs each package once, and checks those tarballs with
   `check:pi`, `check:claude` and `check:cli --tarball`. It then writes their SHA-256 sums.
2. **publish** waits for the `npm-publish` environment's approval. It checks the sums, then publishes the same
   files in the order above.
3. **verify** installs from npm in an empty folder and runs the CLI.

The version decides the dist-tag:

| Version | dist-tag | `npm install @clawdbuilder/jig-cli` gets it |
| --- | --- | --- |
| `1.2.3` | `latest` | yes |
| `1.2.3-beta.N` | `beta` | no: `@beta` does |
| `1.2.3-rc.N` | `next` | no: `@next` does |

Any other prerelease (`-alpha.1`, `-beta`) is refused, so a prerelease never becomes `latest` by a release.
`scripts/release-meta.mjs` decides this, and its tests say exactly what it accepts.

## Once, before the first release

1. **The npm scope.** On npmjs.com, the `clawdbuilder` organization must exist, and you must be an owner of it.
2. **The GitHub environment.** In the repository's Settings, under Environments, create `npm-publish`:
   - Required reviewers: the maintainers who may publish.
   - Deployment branches and tags: "Selected", with the tag rule `v*`.
3. **A token for the first publish only.** Trusted publishing is configured on a package that exists, so the first
   release of each package needs a token:
   - On npmjs.com, create a granular access token. Give it read and write on the `@clawdbuilder` scope, a short
     expiry, and allow it to publish without two-factor authentication.
   - Add it to the `npm-publish` environment (not to the repository) as the secret `NPM_TOKEN`.
4. **After the first release, switch to trusted publishing.** For each of the three packages, on npmjs.com:
   - Open Settings, then Trusted Publisher, and add GitHub Actions. The organization is `ClawdBuilder`, the
     repository `jig-next`, the workflow `release.yml`, and the environment `npm-publish`.
   - Under Publishing access, choose "Require two-factor authentication and disallow tokens".

   Then delete the `NPM_TOKEN` secret and revoke the token. From now on npm takes the workflow's OIDC token, and
   every version carries a provenance statement that names the workflow run.

## Cutting a release

1. **Bump the version on a branch.**

   ```bash
   git switch -c release/0.2.0-beta.2 origin/main
   npm run set-version -- 0.2.0-beta.2
   ```

   `set-version` changes every package, pin, version constant and plugin manifest, refreshes
   `package-lock.json`, and runs `check-versions`.
2. **Write the changelog.** Move what is under `## Unreleased` in `CHANGELOG.md` to
   `## 0.2.0-beta.2 — <date>`, and start a new `## Unreleased`.
3. **Check it all locally.**

   ```bash
   npm run check && npm test
   npm run check:claude && npm run check:pi && npm run check:opencode && npm run check:cli
   ```

4. **Open a pull request and merge it.** CI runs the same checks.
5. **Rehearse it (optional).** In Actions, open Release and use "Run workflow" on `main`. A run started by hand
   only builds and checks; it never publishes.
6. **Tag the merge commit and push the tag.**

   ```bash
   git fetch origin
   git tag -a v0.2.0-beta.2 -m "Jig 0.2.0-beta.2" origin/main
   git push origin v0.2.0-beta.2
   ```

   The build job stops if the tag's commit is not on `main`, or if the tag and `package.json` disagree.
7. **Approve the `npm-publish` deployment** when the build job is green. Its summary lists each tarball's size and
   SHA-256.

## After it is published

The verify job checks the following. To check by hand, run these from a folder outside this repository:

```bash
VERSION=0.3.0  # replace with the exact version being verified
npm view @clawdbuilder/jig-cli dist-tags
npm view @clawdbuilder/jig-pi dist-tags
npm view @clawdbuilder/jig-claude-code dist-tags
cd "$(mktemp -d)" && npm install -g @clawdbuilder/jig-cli@"$VERSION" && jig-v2 --version && jig-v2 doctor
npm audit signatures   # inside a project that installed them: checks the provenance statements
```

- **`min-release-age`.** This repository's `.npmrc` sets `min-release-age=2`, so npm run inside the checkout
  refuses a version less than two days old. That includes the one you just published. Run installs from outside the
  checkout. A user who sets `min-release-age` will also not get a new version until that many days have passed.
- **`latest` on a first publish.** npm gives every package a `latest` tag. When the first version of a package is a
  prerelease, `latest` may point at it until the first plain version is published. `npm view <package> dist-tags`
  shows where it points.

## When something goes wrong

- **A job failed before publishing.** Fix it on `main`. Then delete the tag (`git push origin :v<version>`), tag
  the new commit and push the tag again.
- **Publishing stopped partway.** Re-run the failed jobs. The publish job skips each package already on npm at this
  version, and publishes the rest from the same tarballs.
- **A published version is bad.** Never unpublish. Point the dist-tag back at the last good version, then publish a
  fixed version:

  ```bash
  npm dist-tag add @clawdbuilder/jig-cli@<good version> beta
  ```
