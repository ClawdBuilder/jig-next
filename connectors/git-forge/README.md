# Pull requests and releases on GitHub and GitLab

Read checks and review a merge without passing a shell command to an agent.
Jig uses `git` for the repository, `gh` for GitHub and `glab` for GitLab.
The `git`, `pr` and `release` tools in `@clawdbuilder/jig-git-forge` ask before changing the remote.

![A merge reviews a specific commit. Jig checks the head again before sending it.](../../docs/assets/forge.svg)

**Try a read first.** Ask for the current pull request and its checks. If someone pushes a new
commit while you review a merge, inspect the new head and approve a fresh preview.

In Claude Code the tools are built into the plugin's gateway as `mcp__plugin_jig_gateway__git`,
`mcp__plugin_jig_gateway__pr` and `mcp__plugin_jig_gateway__release`. Jig's shipped shell rules refuse `gh` and `glab`
writes in the shell (`gh pr merge`, `glab mr create`, `gh release create`, …) and point the agent at these tools instead.

## Requirements

- `git`, and `gh` and/or `glab` signed in.
- The repository's `origin` decides the forge: `github.com` and `gitlab.com` are known, and any other host needs a
  `git.forges` entry. An unknown host is refused before any program that signs in runs.
- Push the branch with `git push` (from the `git` tool) before `pr create`.

## `git`

| Action | Effect | Notes |
| --- | --- | --- |
| `fetch` | read | Fetches remote refs (`origin` or named `remote`, optional `branch`) outside the sandbox without touching local branches or the working tree |
| `push` | write | Pushes the local branch with `--set-upstream`; asks with a fingerprinted preview of URL, branch and commits; refuses protected branches (`git.protected`), broken branch names (`git.branchName`), non-fast-forward updates and deletes; honours `"git push"` workflow holds |

## `pr`

| Action | Effect | Notes |
| --- | --- | --- |
| `view`, `list`, `comments`, `files`, `diff` | read | Run at once; `diff` takes an optional `path` (file or folder prefix) |
| `create` | write | Checks that the branch is pushed at its tip and is not the base, and that the title follows `git.prTitle` when set; a refusal says the rule in words |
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
  "ticketKeys": ["ABC", "XYZ"],
  "prTitle": { "startsWith": "ticket" },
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
| `ticketKeys` | The project keys a ticket may start with (`["ABC", "XYZ"]`). With none, any capital-letter key counts |
| `prTitle` | The rule every pull request title must follow: a template (`{ "startsWith": "ticket" }`) or a custom pattern, a regular expression as text |
| `prTemplate` | A Markdown file for the body template. Without it, a template in the repository is used, which must resolve inside the repository |
| `cloneHost` | The host a bare `owner/name` refers to. Default `github.com` |
| `forges` | Hosts other than `github.com` and `gitlab.com`: `"github"`, `"gitlab"`, or `{ "forge", "host" }` for an SSH alias of a real host |
| `accounts` | Which `gh` account a remote is used with (below) |

The section is shared with other git tooling, so these keys are also accepted and checked: `protected` (branch names,
`*` for any characters), `branchName` and `commitMessage` (rules, as `prTitle` is) and `watchComments` (`"after-create"` or
`"off"`) and `watchBots`. `pr` and `release` act only on `prTitle`; **Jig's hook enforces `protected`, `branchName` and
`commitMessage` on the agent's shell** (see [Git rules](../../docs/configuration.md#git-rules)), so what is written here
is what the Git page of the workbench shows and edits. An unknown key, or a bad value, makes the whole section unused, and
the tool says why.

### Rules: `branchName`, `commitMessage`, `prTitle`

A rule is a **template** that Jig compiles to a regular expression, or a **custom pattern**: a plain string that is a
regular expression. Templates are read the same way by the tool, the hook, `jig-v2 doctor` and the workbench, so each rule
can be said as a sentence with names that fit and names that do not:

```json
"branchName": { "formats": ["feature/{ticket}[-{word}]", "INTEG_{ticket}[-{number}]..."] },
"commitMessage": { "startsWith": "ticket", "forbid": ["Co-authored-by"] },
"prTitle": { "startsWith": "ticket" }
```

A format is text with `{ticket}`, `{number}`, `{word}` and `{words}`; `[ ... ]` is optional and `[ ... ]...` may repeat;
`forbid` text is refused anywhere in a message, in any case. The full grammar, what the hook refuses and when, and how
the rules layer are in [Git rules](../../docs/configuration.md#git-rules).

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

### Further reading

[EGM.md](EGM.md) (internals) and [skills/git-forge/SKILL.md](skills/git-forge/SKILL.md) (how an agent uses it).

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
