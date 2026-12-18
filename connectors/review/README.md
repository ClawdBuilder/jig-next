# Review a diff with your agent

Open the diff in a browser, leave comments on individual lines and see how the agent responds in the next round.
The `review` connector in `@clawdbuilder/jig-review` asks for your passkey to approve the covered changes.

![Review the diff, resolve comments and use a passkey to sign off.](../../docs/assets/review.svg)

## Ask about a changed line

Ask the agent to start a review. In the [missing receipt example](../../docs/privacy.md), the fix
changes the recipient on line 4. Click **+** beside that line, type your question and choose **Ask**
or press **Shift+Enter**. **Add comment** saves a draft instead.

![The comment box for the new side of src/receipt.ts line 4 asks why the retry uses the checkout email.](../../docs/assets/review-ask.png)

The agent receives the location with your question. Read the reply under the line. When the agent
starts another round, the same tab shows the updated review.

![In round two, the reply explains that the account email can change after checkout.](../../docs/assets/review-answer.png)

These screenshots use a sample repository and a scripted reply. Asking a question leaves approval
pending. [Workflow evidence](../workflow/README.md#the-conditions) can tie your approval to the reviewed
commit. With [Pi](../../adapters/pi/README.md) or [OpenCode](../../adapters/opencode/README.md), the review
tool requires an active Jig sandbox with a network mode other than `open`.

## A review

1. **The agent calls `review start`.** The connector collects the diff, starts a server on `127.0.0.1` and opens your
   browser at the review page. The call waits, saying so every 15 seconds.
2. **You comment.** **Ask** sends one comment now; **Finish review** sends every draft. The waiting call returns your
   comments to the agent, each with an id (`c1`), its file, line and side.
3. **The agent answers.** For each comment it changes the code or explains, and records it with `review resolve`
   (`fixed`, `answered` or `wont-fix`, a note, and optionally a small diff and the lines it touched). The page shows the
   answer at once.
4. **The next round.** `review start` again: a new commit, or answers, make a new round, and the page shows what changed.
5. **You approve** with your passkey. The call returns the approval and what it vouches for, and
   `JIG_EVENTS.reviewApproved` is announced. The workflow connector then counts `review-done` at the covered commits.

`review status` shows the open review: its round, open comments, approval, and whether the page is open. `review close`
ends it and stops the server.

### What a review covers

| Parameter | Meaning |
|---|---|
| `ticket` | the repositories the `workflow` tool bound to the ticket |
| `repo` | one repository, by path (or by folder name among the ticket's); default: the call's folder |
| `scope` | `branch`: everything since the branch left `develop`, `main` or `master`, committed or not; `staged`; `unstaged` (with untracked files). Default: `branch` with a ticket or on a feature branch, else `unstaged` |
| `path` | only this path inside each repository |

## Approving

- **With a passkey.** The page asks the server for a challenge bound to this review and the diff it shows, your device
  signs it, and the server verifies the signature (`node:crypto`, no library). If the review moved on in between, the
  approval is refused.
- **Registering a passkey.** The first time, the page creates a key on your device. It is not trusted yet: the agent is
  told, calls `review passkey`, and Jig asks **you** in its approval prompt, showing the key's SHA-256 fingerprint. Say yes
  only if you just made it. Removing a key is confirmed the same way.
- **Without a passkey.** "Approve without a passkey" approves nothing. It is noted on the review and the agent is told to
  finish the approval where Jig asks you: `workflow review` for a ticket.

What an approval **vouches for** (`covered`): for a `branch` review, each repository's HEAD of the round, if the diff is
still the one you approved, HEAD has not moved and no uncommitted change to tracked files sits beside the commits (one
could hide part of them). A `staged` or `unstaged` review vouches for no commit.

## Security

The agent's shell shares this machine's network, so the server assumes the agent can send it any request.

- It listens on `127.0.0.1` and a random port. A request needs the Host `localhost:<port>` or `127.0.0.1:<port>`.
- The browser is opened at an address with a **one-time token**, good for five minutes, which is swapped for an
  `HttpOnly; SameSite=Strict` cookie. Every request needs the cookie; every write needs this server's own `Origin`.
- **The address, port, token and cookie never appear in a tool result or a Jig record.** The address can be seen in the
  opener's arguments while it runs, which is why the token works once and why approving needs your passkey.
- Every answer carries a strict Content-Security-Policy, `nosniff`, `no-referrer` and `no-store`.
- Reviews, settings and passkeys live in `<stateDir>/review/`, private and guarded from the agent's file tools: if the
  agent could write `passkeys.json` it could add its own key.

## Configuration

```json
{ "review": { "openBrowser": true } }
```

`openBrowser: false` starts the server without opening a browser, for a machine where nobody looks. The page's diff view
and theme are saved from its settings page in `<stateDir>/review/settings.json`.

On WSL the page opens in the Windows browser with `cmd.exe /c start`, reaching the server through WSL's localhost
forwarding. If no browser can be opened, `start` says so and nothing waits.

## The page

`web/` is the page's own package (React, Vite), built to `web/dist/`, which is committed so an install needs no build.
The Claude Code plugin, Jig for Pi and Jig for OpenCode each ship it as `dist/review-web/` beside the code that serves
it. Pi and OpenCode offer `review` only while Jig's OS sandbox is active with a network that is not `open`, since a
shell command could otherwise reach its page on `127.0.0.1`.

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
