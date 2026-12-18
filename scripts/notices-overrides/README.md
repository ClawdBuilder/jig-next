# Maintain third-party notices

The notice builder needs a matching license for each bundled dependency.
Use this directory when a package omits its license file or when the workbench bundles dependencies
from its own installation.

![Match upstream license text to an exact version, compare the package list and build the notices.](../../docs/assets/notices.svg)

## Choose the file

- `<name>@<version>.txt` (a scoped name with `+` for its `/`): the license of a bundled package that ships no license
  file, copied from its upstream repository at that version. A new version of the package needs the file again.
- `ui-web-notices.txt`: the notices of the workbench page (`packages/ui/web/dist`), which Vite builds from packages that are
  not installed here. Its "Packages" list is checked against `packages/ui/web/package-lock.json`
  (`noticesDrift` in `scripts/notices.mjs`), so a dependency bump of the page fails the build until this file says the
  new version, with its license text read again.

## Verify the change

From the repository root, run `npm run build:cli` and inspect
`packages/cli/dist/THIRD-PARTY-NOTICES.txt`. Check that the changed dependency, version and license appear.
If the workbench inventory differs, compare its lockfile with `ui-web-notices.txt` before rebuilding.

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
