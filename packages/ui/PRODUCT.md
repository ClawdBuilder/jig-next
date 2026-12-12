# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One developer who runs several coding agents (Claude Code, Pi, Codex CLI, OpenCode, Cursor) through Jig on ticket work, on their own machine, and keeps the workbench open in a full browser tab beside the terminals.

Daily jobs, in priority order (confirmed 2026-12-02):

1. **Ticket progress:** for each active ticket, see the workflow stage, the holds in force, tests, review, pull request and checks, scenarios, and read the ticket's `plan.md`, `notes.md` and other notes.
2. **Approve and review:** decide on what agents ask for and review their changes. Live approvals are answered here with a passkey while the workbench is open (built 2026-12-03); review sessions open their own page.

Agent activity (the records) and the health of agents, connectors, upstreams and skills are opened when something looks wrong, not as a daily routine.

## Product Purpose

Jig is zero-trust governance for coding agents: policy hooks, an MCP gateway, workflow holds, pinned upstream tools and a record of every call. The workbench (`jig ui`) is its one private window on 127.0.0.1: tickets and their notes, the records, and the plugins, upstreams and agents, for every agent and every terminal.

Success: at a glance the person knows where each ticket stands, what is holding an agent, and what needs their decision, without switching to a terminal to ask.

## Positioning

- Agent-agnostic and terminal-agnostic: no dependency on Herdr, Pi or Claude Code.
- It shows governance state (stages, holds, pins, decisions, blocks), not chat transcripts.
- One write only: the answer to an agent's approval question, where a yes is signed by the person's passkey and the gateway verifies it. Every other change is a command the person runs in their own terminal; later, passkey-gated writes go in the same places. The page may also ask a saved connection one question that only reads ("Test connection"); it changes nothing there or here.

## Operating Context

- Started with `jig ui` in a terminal, which prints a one-time address (works once, for five minutes). The page updates live while it is open.
- A ticket folder holds agent-written Markdown: `plan.md`, `notes.md`, `evidence/…`, questions. Workflows move through ordered stages (for example research, plan, build, review, deliver, qa); holds read like "`git push` waits for tests-pass-at-head".
- Typical volume: a handful of active tickets; a few hundred records a day, most of them allowed decisions; a few blocked calls and errors.
- The reference for plugin control is dsh (DeepSeek Harness web): one row shape per plugin with its control at the far right, and detail one level at a time.

## Capabilities and Constraints

- Phase 1 (built): GET API (the one write is an approval's answer, below), live section updates, Markdown reader confined to the ticket folder, records with filters, status of agents, doctor lines, connectors, upstream MCP servers with tool pins (pinned, unpinned, drifted, unreadable), skills and overlays, and the connector sections of jig.json with each value's origin and a passive check of each secret reference (looked at, never resolved). Changes are shown as copyable commands (`jig setup <agent>`, `jig pin <name> --check`, `jig pin <name> --accept`, `jig skills sync`).
- Plugin control (confirmed 2026-12-02): plugin rows reserve a right-hand control slot. In Phase 1 it holds state and a copy-command action; in Phase 2 a passkey-gated switch or action takes the same slot. This work adds no write route.
- Approvals (built 2026-12-03, user choice: "workbench when open"): while `jig ui` runs and a passkey is registered, a gateway's question waits in the Inbox and on its ticket instead of in the agent's form. Go ahead and Allow for this session need the passkey; Don't needs none. No daemon: `jig ui` and the gateways meet through private files in the state folder.
- Test connection (built 2026-12-11): a saved Jira, Mongo or log-store connection can be tested from its page. The test is one read, judged and recorded by Jig as a call by a person, run in the gateway's `--probe` mode; the page shows the answer, how long it took and when, and keeps the last answer of each connection while it is open.
- Phase 2 (planned): `jig serve` daemon, review sessions in the workbench, passkey-gated plugin and pin management, passkey registration from the workbench.
- Technical: React 19 + Vite + Tailwind 4, built into a committed `web/dist`; strict CSP (same-origin scripts, styles, fonts and images only); no runtime npm dependency in `packages/ui`; no cookies.
- Public repository: no company, team, person or internal host names anywhere in code, docs or fixtures.
- Open: how Phase 1 shows past reviews (the source has no review data yet).

## Brand Commitments

- **Design language: the owner's portfolio** (clawdbuilder.github.io; user choice 2026-12-02, replacing the earlier jig-lime pick). Warm near-black ground `#131311` with surfaces `#161614` / `#1b1b18`, warm off-white ink `#f0efe9`, muted `#9e9d95`, 1 px lines `#2c2d28` / `#4a4a43`, acid-lime accent `#e6f438` with `#131311` text on it; decision pairs allow `#8fe3a8` on `#1b2f21`, ask `#f2dc6d` on `#322c14`, deny `#f49c92` on `#351c19`. Bricolage Grotesque for all text with tight negative tracking on headings; JetBrains Mono for keys, commands and data. Square corners (0–2 px), 1 px rules, dashed outlines for pending things, small uppercase tracked labels, folder tabs sitting on a lime rule, and a boxed S1…Sn state-machine stepper. Easing `cubic-bezier(.22,1,.36,1)` at 160–220 ms. Jig is featured on that portfolio, so the workbench should read as the same hand. The browser review page should follow.
- Name: "Jig"; page title "Jig workbench".
- Voice: plain, literal English that says what a thing does ("waits for", "held", "not there"); no hype.

## Evidence on Hand

- Real local data for every view: active tickets with workflows and holds, a day of records, doctor lines, built-in connectors.
- Screenshots of the current workbench and of dsh, and an audit of the workbench (2026-12-02), are kept outside the repository with the user's design notes.
- No approvals or review records exist yet; do not invent them as if they were real.

## Product Principles

1. **The ticket is the unit of work.** Everything else (holds, activity, reviews, approvals) is reachable from the ticket it belongs to.
2. **Show exceptions, not inventory.** Colour and position go to holds, denials, drift and errors; normal allowed and ok states stay quiet.
3. **Never imply a write the page cannot do.** Until a passkey gates it, a change is a command to copy, shown in the very slot where its control will live.
4. **One private window for every agent.** No assumption about which agent or terminal is in use.

## Accessibility & Inclusion

WCAG 2.2 AA: everything reachable and operable by keyboard; text contrast at least 4.5:1 in every theme, including status text.