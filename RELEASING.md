# Releasing Jig

The public workspace is `packages/cli`. One `@clawdbuilder/jig` archive installs the `jig` command, Workbench,
the Pi extension, the Claude Code marketplace, the OpenCode plugin and the gateway used by Codex.
The adapter workspaces remain private. The installed command needs no additional npm packages.

## Release checks

The [release workflow](.github/workflows/release.yml) packs once and checks the actual archive with
`check:pi`, `check:claude`, `check:opencode` and `check:cli`. It records SHA-256 and saves the archive for
the publish job. A manual run rehearses packaging only. A tag push also checks that the commit belongs to
`main`, waits for approval in `npm-publish`, verifies the checksum, publishes with provenance, then installs
from the registry in a clean prefix.

| GitHub tag | npm version | npm dist-tag |
| --- | --- | --- |
| `v0.1.0` | `0.1.0` | `latest` |
| `v0.2.0-beta.1` | `0.2.0-beta.1` | `beta` |
| `v0.2.0-rc.1` | `0.2.0-rc.1` | `next` |

Other prerelease formats fail validation. Use `npm run set-version -- <version>` to update the root, lockfile,
workspace pins, constants, installation examples and plugin manifests. The [metadata check](scripts/release-meta.mjs) compares them
with the tag before packaging.

## Before publishing the single package

- Check the GitHub environment has a required reviewer and a `v*` tag restriction.
- Verify npm authorizes GitHub Actions in `ClawdBuilder/jig-next` for `@clawdbuilder/jig`, workflow
  `release.yml`, environment `npm-publish`. When the package is absent, confirm npm is ready for its
  first publication and configure publishing access before authorizing the release.
- Check the version is unused on npm. All CI jobs verify local Jig workspace links before `npm ci`.
  The release job packs the local workspace offline. After publication it verifies the dist-tag and
  installs the exact version from the registry with install scripts disabled.
- The original `v0.1.0` tag names an earlier development build. Record its original object and commit before
  any approved replacement. Confirm the new commit, its checks and the release owner's approval before
  replacing an existing tag. Notify anyone who fetched the earlier tag to refresh that local reference.
  Earlier workflow runs retain their original code and artifacts. Do not approve older pending deployments.

## Prepare and verify

Update [the changelog](CHANGELOG.md) and run the repository checks on a branch.

```bash
node scripts/check-versions.mjs
npm ci --ignore-scripts
npm run check && npm test
out=$(mktemp -d)
npm pack --offline --workspace=@clawdbuilder/jig --pack-destination "$out"
version=$(node -p 'require("./package.json").version')
for check in pi claude opencode cli; do
    node "scripts/check-$check.mjs" --tarball "$out/clawdbuilder-jig-$version.tgz" || exit 1
done
```

Review and merge the exact changes, then wait for CI on main. Rehearse the merged revision with
**Actions → Release → Run workflow**. When approved, push the annotated version tag on that commit.
Compare the tag run's archive checksum with the rehearsal before approving publication.

After publication, check the dist-tag and installed command outside this checkout. Its npm configuration
enforces a minimum release age, which can prevent immediate installation.

```bash
npm view @clawdbuilder/jig dist-tags
npm install -g "@clawdbuilder/jig@$version"
jig --version
jig doctor
jig setup pi --dry-run
```

A retry accepts a previously published version only if its registry integrity matches the checked archive.
If an incorrect version was published, restore the previous dist-tag after review and prepare a new version.
A published name and version can never be reused.
