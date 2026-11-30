# git-forge

`@clawdbuilder/jig-git-forge` gives an agent two tools, `pr` and `release`, for GitHub (through `gh`) and GitLab
(through `glab`). Reads run at once. Every change on the forge asks first, with a preview of exactly what will be sent.

In Claude Code the tools are built into the plugin's gateway as `mcp__plugin_jig_gateway__pr` and
`mcp__plugin_jig_gateway__release`. Jig's shipped shell rules refuse `gh` and `glab` writes in the shell
(`gh pr merge`, `glab mr create`, `gh release create`, …) and point the agent at these tools instead.

## Requirements

- `git`, and `gh` and/or `glab` signed in.
- The repository's `origin` decides the forge: `github.com` and `gitlab.com` are known, and any other host needs a
  `git.forges` entry. An unknown host is refused before any program that signs in runs.
- The tools do not push. Push the branch before `pr create`.

## `pr`

| Action | Effect | Notes |
| --- | --- | --- |
| `view`, `list`, `comments` | read | Run at once |
| `create` | write | Checks that the branch is pushed at its tip and is not the base, and that the title matches `git.prTitle` when set |
| `edit`, `ready` | write | |
| `comment`, `reply`, `resolve` | write | |
| `review` | write | Comments or requests changes. **Never approves** |
| `merge` | write | Only at the head commit the person saw (`--match-head-commit` on GitHub, `sha` on GitLab) |

## `release`

| Action | Effect | Notes |
| --- | --- | --- |
| `tags` | local read | |
| `releases` | read | |
| `tag_create` | local write | Makes a local tag |
| `tag_push`, `release_create` | write | `tag_push`'s fingerprint covers the push URL |

Both tools take `dir`, the absolute path of the repository, when it is not the folder the session started in.

## Settings: the `git` section

```json
"git": {
  "base": "main",
  "prTitle": "^[A-Z]+-\\d+ .+",
  "prTemplate": "~/templates/pull-request.md",
  "cloneHost": "github.com",
  "forges": {
    "gitlab.example.com": "gitlab",
    "github.com-work": { "forge": "github", "host": "github.com" }
  },
  "accounts": {
    "github.com:acme/*": "acme-work",
    "github.com:me/*": "my-personal"
  }
}
```

| Key | Meaning |
| --- | --- |
| `base` | The default base branch for `pr create` |
| `prTitle` | A regular expression every pull request title must match |
| `prTemplate` | A Markdown file for the body template. Without it, a template in the repository is used, which must resolve inside the repository |
| `cloneHost` | The host a bare `owner/name` refers to. Default `github.com` |
| `forges` | Hosts other than `github.com` and `gitlab.com`: `"github"`, `"gitlab"`, or `{ "forge", "host" }` for an SSH alias of a real host |
| `accounts` | Which `gh` account a remote is used with (below) |

The section is shared with other git tooling, so these keys are also accepted and checked, though `pr` and
`release` do not act on them: `protected` (branch names, `*` for any characters), `commitMessage` and
`branchName` (regular expressions), `watchComments` (`"after-create"` or `"off"`) and `watchBots`. An unknown
key, or a bad value, makes the whole section unused, and the tool says why.

### `git.accounts`

An ordered map from a remote pattern to a `gh` account name. A pattern is `host:owner/name` or `host:owner/*`, and
`*` matches any characters. It is matched, ignoring case, against the real remote after SSH aliases are resolved. The
first match wins, and your own patterns are tried before a company's. Jig gets that account's token from `gh` and
attaches it to the call. The connector never reads it, and the model cannot choose an account.

## Safety

- **Plan, compare, run.** A write is planned for the preview and again before it is sent. The SHA-256 fingerprint
  covers the target (GitHub `[host/]owner/name`, the GitLab host and project, or the push URL), the text and the head.
  A difference refuses the call ("changed since the preview").
- **Sent once.** A write whose reply was lost is checked with one read, never repeated.
- **No secrets in output.** Credentials in URLs are cut from everything the tools return.
- Programs run as argument lists through Jig (`git`, `gh`, `glab`, `ssh -G`), never through a shell.

More: [EGM.md](EGM.md) (internals) and [skills/git-forge/SKILL.md](skills/git-forge/SKILL.md) (how an agent uses it).
