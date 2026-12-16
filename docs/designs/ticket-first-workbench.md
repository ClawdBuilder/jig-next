# Ticket-first workbench

* **Author:** Jig maintainers
* **Date:** 2026-12-03
* **Status:** the daemon, `jig work` and `jig runs` are built. The workbench side of the smallest first version is built
  too: steps 5 and 6 (the runs list, each ticket's runs, a run's last message, errors and profile, Stop, Reply, and the
  reviewed Start form that calls the same start as `jig work`). Step 4 (Claude Code's own questions sent to the page) is
  not.

## Overview

A developer types a tracker ticket key, such as ORDERS-12, into Jig's workbench. Jig then starts the company's chosen
coding agent on it (Claude Code first), inside the employer's rules for environments, permissions and data masking. The
agent does the work: plan, code, review, test, pull request, deploy to dev.

The developer reads plans, diffs, test results and questions in the page and answers there, and every answer goes back
to the agent. After the ticket goes to QA it stays open: the developer watches the deploy, helps QA, and can bring an
agent back to the ticket days later.

The unit is the ticket, not the agent session. Most agent tools manage agents; Jig manages the company's work and uses
agents to do it. Employers set the limits, and employees automate their manual work inside them.

- **Now:** local, one developer on their own laptop, any agent.
- **Later:**
  - a scheduler that starts the developer's assigned tickets;
  - reaching the workbench from another machine;
  - a company server where agents run, users sign in and have their own space, and people send work to each other for
    review.

Today's workbench does the opposite in four ways:
- **It starts nothing.**
- **It keeps no conversation.** Records hold no arguments or output.
- **Its only write is a yes signed with a passkey.**
- **A question lasts 10 minutes.** It is a held tool call, passed through files on one machine.

So this changes what the product is, not just what the page shows. `packages/ui/PRODUCT.md` says "one write only" and "a
single developer", and calls Jig "zero-trust governance". That file, `SECURITY.md`, `docs/approvals.md`,
`packages/ui/README.md` and `packages/ui/EGM.md` must change in the same change that adds each new write.

Six reviewers read the repository at v0.1.2 (`72dfacd`): design, codebase details, scope, comprehension, implementation
readiness and structure. I checked their key claims against the code and corrected four that were wrong.

## Analysis

### Blockers

**1. An agent started from the page has nowhere to ask its questions.** Only questions from the gateway's own tools
 reach the page. Everything else assumes a terminal:

- **Claude Code's own tools.** The hook answers "ask", which means Claude Code's prompt in its terminal
  (`adapters/claude-code/src/hook-runtime.ts:118-120`). Each hook runs as one process per call with a 10-second timeout,
  so it cannot wait for the page.
- **Network.** The sandbox prompt for a new host, for example during `git push`, also appears in the terminal.
- **Other agents.** Pi asks only in its terminal mode. OpenCode blocks anything that needs a person.
- **Gateway questions need a passkey.** The gateway sends a question to the workbench only while a trusted passkey
  exists (`packages/gateway/src/workbench.ts:169`). Otherwise it falls back to the agent's form. An agent with no
  terminal has no form, so the call is refused (`calls.ts:265-271`).
- **Registering a passkey has the same problem.** Today it needs a yes inside an agent session.

So on a fresh install, "type ORDERS-12 and answer only in the page" stops at the first plan approval. Decision 3
(launched agents never ask; the rules decide) removes most of this. What remains is sending the "needs a person" cases
to the page.

**2. The page can only say yes or no, and a question dies after 10 minutes.**

- **There is nowhere to type information.** The answers are `allow`, `allow-session` and `decline`.
- **The tools' own wording is lost.** "Approve this plan / Not yet" becomes "Go ahead / Don't". A "Don't" tells the
  agent not to try again, so "not yet, change step 3" arrives as a refusal.
- **Ten minutes is too short.** A plan review, a meeting, or a QA question days later does not fit.
- **Older gateways reject new answer fields.** Today's answer reader refuses unknown fields. New kinds of answers must
  go in new files, not as new fields in today's answers.

Three reviewers proposed the same fix: two kinds of wait.
- **Short approvals** keep today's held call.
- **Decisions and requests for information are parked.** The agent ends its turn, and the answer becomes its next
  message or starts its next run.

**3. Nothing owns an agent run.**

- **Adapters cannot start anything.** An adapter only detects, checks, sets up and syncs skills.
- **The UI package forbids it.** Its own rules say no route runs a program.
- **Closing the terminal stops `jig ui`,** and agents started as its children would die with it.
- **A restart breaks waiting questions.** `jig ui` gets a new random port each time, and questions tied to the old
  address count as gone.
- **Getting back in needs the terminal.** Sessions live only in memory.
- **Resuming days later is impossible.** Nothing records which agent session worked a ticket.

**4. Turning passkeys off by default removes the only check, and it is not a simple switch.** On a one-person laptop,
 the passkey is what tells the developer apart from any program running as the developer.

- **What can run as the developer outside the agent's sandbox:** tests set to run outside it (after approval), vendor
  MCP servers the gateway starts, and parts of OpenCode.
- **The repository already refuses unsigned buttons on a local page.** It does so for "Look in browser", for this
  reason.
- **The passkey is required in four layers:** the question format, the gateway, the UI server and the page.
- **The only existing switch turns workbench approvals off completely.** It does not allow a yes without a passkey.
- **With a Start button and no passkey,** anyone who gets the page's session can start an agent on any ticket and
  approve its writes.

No reviewer supports "off" as a personal default. The owner's view has one point in its favour: with passkeys off, the
deadlock in blocker 1 goes away. The reviewers agreed on these middle grounds:

1. The employer sets it and can force it on; it is not a personal default.
2. A yes without a passkey is allowed only while the agent's shell is sandboxed with loopback closed. This rule already
   applies to "Look in browser".
3. Where a passkey is registered it stays in use, unless the person turns it off on purpose.
4. Every answer records how it was proven: passkey, page session or terminal.
5. The page says plainly what is and is not protected.

The scope reviewer's alternative: keep passkeys on, register one during setup (you are in a terminal then anyway), and
let one yes cover a whole ticket stage, so there are fewer touches.

### Major risks

1. **Nothing ties a ticket, a run and a person together.**
   - Only some records carry a ticket.
   - One Claude Code session writes records under two unrelated ids.
   - Questions carry no ticket, so the page guesses it from the folder.
   - No record, question or answer names a person.

   Adding these fields now is cheap. Filling them in after a server exists is not.
2. **A ticket is only a bare key.**
   - Five files check the key, with different rules for upper and lower case, so `orders-12` and `ORDERS-12` can become
     two tickets.
   - Nothing records which tracker the key belongs to.
   - There is no Linear connector.
3. **Several tickets at once break the shared files.**
   - `workflow-holds.json` and `workflow.json` are rewritten without a lock.
   - Holds are matched by folder, so two tickets in one checkout block each other.
4. **The question channel is small and fails silently.**
   - Each gateway can have at most 20 questions waiting.
   - The page reads at most 200 question files, in no set order.
   - When a question falls back to the agent's form, nothing records it.
5. **Readable output needs content the records deliberately leave out.**
   - Test output goes only to the agent.
   - The time a PR reading was taken is dropped.
   - The page never reads review rounds.

   This needs a separate store: masked, kept for a set time, and kept apart from the audit records.
6. **Cost.**
   - Token counts come only from Pi, so Claude Code's cost per ticket is unknown.
   - A scheduler multiplies spend.
   - Resuming an old session after QA sends the whole conversation again at full price, because the prompt cache has
     expired.
7. **"Localhost" is built in at four points:** the listen address, the Host check, the allowed origin, and the passkey
   site. Over Tailscale the Host check fails, and passkeys need HTTPS. There are also three local web servers with three
   login schemes: the workbench, the review page and the preview page.
8. **Nothing supports the developer after hand-off to QA.**
   - The last workflow stage holds nothing.
   - Reopening a ticket archives its state.
   - Watches have a format, but nothing runs them.
   - There is no deploy connector.
   - Tickets never leave the list, which is cut at 200 without notice.
   - Old records are never deleted: the cleanup functions exist, but nothing calls them.
9. **A ticket's stages live inside an agent tool.**
   - Stages move only when the agent calls `workflow`.
   - `workflow.json` is read in two places and its type is defined three times, already differently.
   - A developer workflow and a QA workflow cannot both exist on one ticket.
10. **The person's rules come before the employer's** above Jig's fixed floor, which no setting can loosen. That
    contradicts "employers set the rules".
11. **A page that starts agents is a bigger target.**
    - Sessions never expire while the server runs.
    - The one-time address passes through the browser opener's command line.
    - Ticket text written by others becomes instructions to the agent, and a scheduler would act on it before anyone
      reads it.
12. **Smaller gaps.**
    - There are no notifications apart from the tab title.
    - "Any agent" is not true yet: there is no Codex adapter, Pi asks only in its terminal, and OpenCode blocks.
    - Error messages are written for the agent, not the person.
    - "Session" means three different things.

### Strongest counter-argument

Jig's value is the rules layer, and that works however the agent is started. Agent vendors already offer headless modes
and apps that start work from a ticket. A launcher inside Jig has to be built again for every agent, and it pulls Jig
into storing conversations and managing processes.

Where this fails: a company server for employees who have no terminal is impossible unless Jig starts the agents. So
build the launcher, but keep it thin and outside `packages/ui`.

### What "no terminal" can honestly mean

Some things will stay in the terminal or editor for now:
- setup, and signing in to the agent and the forge;
- secret stores, VPN and company sign-in;
- starting the workbench, until a background service exists;
- local services such as `docker compose`;
- merge conflicts, and close reading of a diff.

A defensible line: no terminal for the ticket loop; a terminal for setup, credentials and local services. The page
should say so where it applies.

### Still open in the picture

- **Money:** who pays for tokens (a company key or each employee's subscription), budgets per ticket and per day, and
  how many tickets a laptop runs at once.
- **Waiting:** how long a question may wait, and what happens when nobody answers, especially overnight.
- **After QA:** when a ticket counts as done, when it leaves the list, and how QA's requests reach the developer's
  ticket.
- **Tracker updates:** whether Jig comments on or moves the tracker ticket, and who wins when a person edits it at the
  same time.
- **Unmasked data:** whether the developer may see unmasked data to help QA. What is stored and for how long is
  decision 5.
- **Failures:** laptop sleep, reboot, VPN drop, agent crash, a full context window, expired sign-ins, and the person
  editing the agent's checkout.
- **Repositories:** which repositories a ticket maps to, where they are cloned, and tickets that span several
  repositories.
- **Identity:** how Jig knows who "me" is in the tracker and the forge.
- **Dev deploys:** whether a deploy to dev counts as a `test` environment, where writes ask, or `local`. How to deploy
  is decision 9.
- **Measures of success:**
  - the share of tickets that reach a PR with no terminal use;
  - developer minutes per ticket;
  - how long questions wait;
  - cost per ticket;
  - the rate of refusals.

## Goals vs. Non-Goals

* **In-Scope Goals (now, local):**
  * Start work on a ticket from its key.
  * Every question the agent has reaches the page.
  * Answers can carry the tool's own labels, a reason, or typed information, and they reach the agent.
  * Plans, diffs, test results, checks and logs are readable in the page.
  * Each ticket shows its run state, and the developer can stop a run or send it a message.
  * The ticket keeps its full history across runs and days.
  * After hand-off to QA, the ticket stays open, and an agent can be brought back from its history.
  * Plain words on why something was blocked.
  * Desktop notices when a ticket needs the developer.
  * Limits on runs and cost.
* **Out-of-Scope Non-Goals (for now):**
  * Company server, logins, a space per user, and peer review between people.
  * Scheduler.
  * Reaching the workbench over Tailscale.
  * QA workflows.
  * Setup and credentials in the page.
  * A raw conversation viewer.
  * Replacing the tracker or GitHub's pull request review.
  * Codex and Linear support (next stage).

## Key Decisions & Staging

### Decisions, in the order they block work

Decided by the owner on 2026-12-03:

1. **Passkeys: off for now, to keep friction low.**
   - A yes in the page is trusted on the page's session alone.
   - Each answer still records how it was proven (page session, passkey or terminal), so the employer can turn passkeys
     on later without changing the answer format.
2. **Who owns a run: the Jig daemon** (`jig serve`, already planned). It starts, stops and resumes agents, survives the
   tab and the terminal closing, and keeps one fixed address.
3. **Launched agents never ask for permission themselves. The rules decide.**
   - Every action is allowed silently, blocked with a reason, or marked "needs a person" by Jig's rules.
   - The agent's own prompts are switched off. Claude Code 2.1.335, the installed version, has `--permission-mode
     dontAsk` and `--permission-prompts none` for this: anything not pre-approved is denied, never prompted.
   - Only what the rules mark "needs a person" reaches the developer, and it comes to the page through Jig's gateway.
   - Pi and OpenCode need the same no-prompt mode in their Jig adapters.

Proposed defaults, waiting for the owner:

4. **The wait model (proposed).**
   - Short approvals stay held calls, as today: the agent's call stays open while it waits.
   - Decisions and requests for information are parked: Jig records the question on the ticket, the agent's turn ends
     and it may exit, and the answer starts its next turn hours or days later.
   - After a long wait, Jig starts a fresh session from the ticket's record, because resuming an old session sends the
     whole conversation again at full price.
5. **Stored run events (revised after the owner pointed out that tickets can take two to three months to reach
   production).**
   - Store the run's events, not the raw conversation, masked when written.
   - Keep them for the whole life of the ticket, including verification after production.
   - The retention clock starts only when the ticket is archived. The employer sets the period; the default is 90 days.
   - Bulky output (test logs, log excerpts) is kept per ticket up to a size limit.
   - Jig never copies a service's logs. It keeps the searches it ran and the excerpts it showed, and runs a search again
     when asked.
6. **Ticket identity.** Tracker plus key, compared in upper case. The daemon fetches the ticket through the tracker's
   connector before the agent starts.
7. **Working copies: a per-user setting** (the owner prefers branches).
   - `branch`, the default: the ticket's branch in the developer's own checkout.
   - `worktree`: a folder of its own for each ticket, so tickets can run side by side.
   - In branch mode, Jig refuses to start a ticket in a checkout that already has a running ticket or uncommitted
     changes, and offers a worktree instead.
8. **Agents per ticket: one running agent per ticket at a time** (decided).
   - Each user sets a default agent.
   - Starting a run shows a menu of every agent Jig has detected and the employer allows, with the default first.
9. **Deploy to dev: port `jig-ops` from Jig v1 into jig-next** (owner's decision).
   - It has three tools: `ci`, `deploy` and `runtime`.
   - A service catalog describes each service once: its repository, its CI system, and for each environment the deploy
     method, where the service runs, and its health address.
   - A deploy asks the person first. Production has no deploy on purpose.
   - It needs a watch runner, which jig-next does not have yet (feature 20).
   - "Test locally" remains `workflow test`.
10. **After QA.** The developer stays involved, and the ticket stays open in "handed to QA, watching". QA's requests
    come in as tracker comments.
11. **Cost.** At most 2 runs at once by default, and a run stops after 5 refusals in a row.
12. **Employer rules lockable against personal files.** Later, at the company-server stage.

### Smallest first version

1. Add ticket, run and "who acted" fields to records, questions and answers.
2. Add a CLI command, `jig work ORDERS-12 --repo <path>`. It starts a detached, headless Claude Code run with the ticket
   in its environment and writes one run file.
3. Settle decision 1, passkeys.
4. Send Claude Code's own questions to the page, or refuse them and have the agent report it.
5. **Built.** In the page, show the run's last message with a reply box that starts the next run, and a Stop button.
6. **Built.** Then add a page form that calls the same function as the CLI command (`jig work` and the workbench share
   `work-start.ts`), with a review of what it will start before its single-use token starts it.

Matching a workflow by key, plan approval, sandboxed tests, the review page, pull requests and checks already exist.

### Feature list

"Costly later" means the current design (localhost only, the file channel, one state folder, no accounts) makes the
feature expensive to change after it is built.

#### Now (local)

| # | Feature | What the developer gets | Exists today | Missing | Needs | Costly later |
|---|---|---|---|---|---|---|
| 1 | Ticket, run and person on everything | Everything about ORDERS-12 can be found from the ticket, weeks later | Optional `ticket` and `session` fields on records; `setTicket` in the workflow and review tools | One ticket reference type (tracker, site, key, case rule); a run id; who acted and who owns the ticket on every record, question and answer; the agent's own session id; a format version | none | Yes |
| 2 | Run owner and run list | Agents keep working when the tab or terminal closes; one fixed address; "stopped, can resume" | `jig ui` (stops on SIGHUP); `jig serve` planned in PRODUCT.md | The process; a list of runs (ticket, agent, working copy, process, times, exit reason, how to resume); recovery after sleep or crash; a lock on the workflow files | 1 | Yes, if built inside `packages/ui` |
| 3 | Starting agents, Claude Code first | Jig starts, stops and resumes the agent on a ticket | Adapters only detect, set up and check | Start, events, deliver answer, stop and resume, beside the adapter interface; events not tied to one agent; the Claude Code version; a fake Claude Code for tests | 1, 2 | Moderate |
| 4 | Branch or worktree per ticket | One ticket at a time on its branch in your checkout (default), or tickets side by side, each in its own worktree | `workflow bind` with an optional worktree | A worktree per launched ticket; a map from ticket to repositories; clone and cleanup; repository identity apart from the folder path | 2, 3 | Yes |
| 5 | How a yes is proven (setting) | Knows what a "Go ahead" rests on; registers a passkey in the page | Passkey check in the gateway; registration only through the review connector | A setting the employer can lock; a no-passkey path under the sandbox rule; the proof method recorded on each answer; registering in the page; one readiness check shared by page and gateway | 1 | Yes |
| 6 | Every question reaches the page | Gateway questions, Claude Code's own prompts, network prompts and plan approval all appear in the Inbox and on the ticket | The gateway's workbench channel; the approval row | The hook and network prompts of launched runs; refuse-and-report where they cannot come; a record of where each question went; ticket and run on each question; one channel interface used by both sides | 3, 5 | Yes |
| 7 | Questions with labels, reasons and typed answers | "Approve this plan / Not yet, because ..." and missing values typed in; sees "sent, received, result" | Three fixed answers; 10-minute held call | New question kinds (approve with a comment, choose, free text) in new files; parked questions; an "ask the person" tool for any agent. First version: the run's last message plus a reply box | 2, 3, 6 | Yes |
| 8 | Setup checklist | One ordered list: agent, company rules, tracker, forge, repositories, test command, passkey if required. Start stays disabled, with the reason shown, until it passes | Plugins view; `jig doctor` | Connection tests; checks for repositories and test commands; one shared readiness check | 5 | No |
| 9 | Start from a ticket key | Type ORDERS-12, see title, status, assignee, workflow, repositories and what the rules will ask, pick the agent (your default first), then Start | Key check; `jig work`; Jira connector; the workbench's Start form (ticket, checkout quick picks, optional first message) with a review of the agent, real checkout, Claude Code profile and source and what will happen, bound to a single-use five-minute token | Fetching the ticket's title, status, assignee, workflow and linked repositories from the tracker before Start; choosing among detected agents (Claude Code only); a shared setup checklist; proof beyond the page session (a passkey); showing what the rules will ask before Start | 1-8 | Yes |
| 10 | Run status and controls | One state per ticket (Needs you, Working, Waiting on a check, Stopped, Failed, Handed off, Done); Stop and Send a message now; Pause and Take over next | Run states (`starting`, `running`, `finished`, `failed`, `stopped`); the workbench's Runs list with a going count, each ticket's runs, a run's page with facts, last words, errors, profile, usage and refused calls, Stop while running, Reply after it ended with a cache warning, and copyable commands with no daemon; an Inbox count that includes things the developer cannot act on | One combined state per ticket (Needs you, Waiting on a check, Handed off, Done); Send a message to a running run (Reply only continues one that ended); Pause and Take over next; a file of calls in progress; records of Claude Code's own tool calls; an Inbox count of actionable items only | 2, 3, 7 | Moderate |
| 11 | The ticket's full history | Stages, plan versions, questions and answers, blocks, test runs with output, PR readings with their age, review rounds, deploys and QA notes, across runs and days | A timeline built from workflow state only; Markdown rendering | An append-only, masked log per ticket, kept apart from the audit records; ticket and run filters in Activity and `jig lens`; an index; pushed updates | 1, 2, 7 | Yes |
| 12 | Plans, diffs, tests, checks and logs in the page | Judges the work without the terminal; where the page cannot show something, it gives the exact link or command | Previews as plain text; the separate review page, which only the agent can open; one-line test summaries | A "Review the code" link on the ticket (a diff view, or the open review); failing test names and their output; CI check names; log excerpts | 11 | Mild |
| 13 | Why something was blocked | What was blocked, the environment, which rule layer decided (company, personal, Jig's floor), whether it can be asked for, who can change it; a marker where data was masked | The decision source on records; raw condition names on holds | A list per ticket; the deciding layer; masking markers; readable condition names | 1, 11 | No |
| 14 | Notifications and question lifetime | Desktop notices for "needs you", "stopped" and "failed"; "waiting since 10:42"; expired questions stay listed with "ask again" | The count in the tab title | Opt-in desktop notices; a tab badge; a record of expired questions | 7, 10 | No |
| 15 | Usage, budgets and limits | Cost per ticket; a run pauses at its budget and asks; at most N runs at once; a run stops after repeated refusals | Turn records from every agent (Claude Code on its Stop events, OpenCode from its event stream, Pi, the daemon's runs); `jig usage` and the workbench's Usage page: a month by model, agent, session, day and ticket, cached tokens apart, with prices a person can set in `usage.prices` | Budgets; a run limit the employer sets; stopping repeated refusals; a fresh run from a short summary once the cache has expired | 2, 3 | High, if the scheduler comes first |
| 16 | Back to a ticket after QA | The ticket shows "handed to QA, watching"; days later, the developer reads its history and starts a new run from an editable summary (plan, decisions, PRs, deploys, QA notes), with the working copy re-attached | Per-ticket state, `notes.md`, `plan.md`; `workflow back`; `workflow status` | A "handed off" stage; run history with resume details; a rule: resume a recent session, otherwise start fresh from the summary; the summary itself | 1-4, 7, 11, 15 | Moderate |
| 17 | Archive and done | Finished tickets leave the list and stop costing anything | A silent cap of 200 tickets; cleanup functions nothing calls | An archived state; a definition of done; retention counted from when the ticket is archived, never from each event; export per ticket | 11, 16 | Moderate |
| 18 | Words and docs | One meaning per word (Ticket, Run, Needs you, Decision, Question, Rules, Blocked); docs that match the page | Voice rules in PRODUCT.md | A glossary; docs rewritten in the same change as each new write | none | No |

#### Next

| # | Feature | What the developer gets | Missing | Needs | Costly later |
|---|---|---|---|---|---|
| 19 | Port `jig-ops` (ci, deploy, runtime) as a connector | Pushes, waits for CI, deploys the ticket's branch to dev, checks health, with evidence such as "commit X on dev at 10:42". A deploy asks first; production is never deployed to | The port into `connectors/ops`; a deploy record and evidence type; the service catalog as a `jig.json` section | 1, 11, 20, 21 | Yes, if deploy is built into the workflow instead of the connector |
| 20 | Watching after deploy, helping QA | Deploy status, CI, log problems and new tracker comments since the last visit; a watch can wake the agent | Something that runs watches (the format exists, nothing runs it); watches saved per ticket; QA requests coming in | 2, 16, 19 | Yes |
| 21 | A workflow core any host can use | The page, a scheduler or a server can open and move a ticket without an agent session; developer and QA workflows on one ticket | One schema with migrations; a store; evidence types connectors can add; state keyed by ticket and workflow | 1 | Yes |
| 22 | Code review inside the workbench | Review in the same page, comments sent to the agent, the reviewer recorded | Review as a view; one login scheme instead of three | 5, 7, 11 | Yes |
| 23 | Settings in the page, with employer locks | Change what is allowed from the page | Write routes that need proof; three layers (company-locked, company default, personal) | 5 | Yes |
| 24 | Other agents and trackers | Codex; Pi and OpenCode without a terminal; Linear | Adapters; one shared connector list and one masking function instead of copies | 3, 6 | Moderate |
| 25 | Reaching the laptop from elsewhere | The workbench over Tailscale | A fixed port, HTTPS, configurable host names, origin and passkey site; a login; session expiry | 2, 5, 22 | Yes |
| 29 | Company connectors made easy | A company adds its own systems without waiting for Jig. Already possible: a package or file in `jig.json`'s `connectors` section, or a vendor's MCP server behind Jig's proxy | Publishing the connector kit (protocol, policy, runtime) to npm, which has never been done; a `jig connector new` starter; a way for connectors to put items on the ticket page through generic evidence and records, never their own page code; later, perhaps connectors described as data for plain HTTP APIs | 21 | Moderate |

#### Later (company server)

| # | Feature | Missing | Needs |
|---|---|---|---|
| 26 | Scheduler | A mapping from person to tracker account; skipping tickets that already have a run; a queue and quiet hours; an employer rule for unattended starts; scheduled runs start behind the plan-approval hold; ticket text treated as untrusted | 1-3, 7, 9, 15, 16 |
| 27 | Company server: logins, a space per user, agents on the server | Logins; a separate runner per user (container or OS user, each with its own state folder) behind one web front; a network question channel; secrets and sandboxes on the server; delivery of company policy; an employer stop switch | most of the above |
| 28 | Peer review between people | Reviewer identity; assignment; review records kept outside the author's folder | 1, 22, 27 |

### Cheap steps now that avoid rework later

| Current constraint | Features it affects | Cheap step now |
|---|---|---|
| Localhost only | 5, 6, 22, 25, 27 | Make the origin, allowed host names and passkey site settings; add no new localhost assumptions |
| File channel | 6, 7, 11, 20 | One question-channel interface on both sides; parked questions for long waits; files for short approvals only |
| One state folder | 1, 4, 11, 17, 21, 27 | A worktree per ticket; repository identity apart from its path; one module that owns each part of the folder layout; choose the log format now |
| No accounts | 1, 5, 23, 26-28 | "Who acted" and "owner" fields now; how each answer was proven; employer locks |
| Agents as children of `jig ui` | 2, 3, 10, 14, 26 | Put the run owner and the launcher outside `packages/ui` from the first version |

### Corrections made while checking the reviewers

- **Records are never deleted.** One reviewer said old records are removed after a set time. The cleanup functions
  exist, but nothing calls them.
- **`workflow start` asks only when replacing existing state.** One reviewer said it always asks. On a new ticket, the
  first question is the plan approval.
- **Nothing runs watches.** One reviewer said they run inside the gateway. In fact the runtime refuses to start one, and
  no adapter runs them.
- **Personal rules win only above Jig's fixed floor.** One reviewer said they always override the employer's. Production
  writes and similar cannot be loosened.
