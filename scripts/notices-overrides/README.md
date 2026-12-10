# Notices overrides

Texts that `scripts/notices.mjs` cannot read from `node_modules`:

- `<name>@<version>.txt` (a scoped name with `+` for its `/`): the license of a bundled package that ships no license
  file, copied from its upstream repository at that version. A new version of the package needs the file again.
- `ui-web-notices.txt`: the notices of the workbench page (`packages/ui/web/dist`), which Vite builds from packages that are
  not installed here. Its "Packages" list is checked against `packages/ui/web/package-lock.json`
  (`noticesDrift` in `scripts/notices.mjs`), so a dependency bump of the page fails the build until this file says the
  new version, with its license text read again.
