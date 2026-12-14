---
name: Jig workbench
description: A private, read-only window on ticket work and agent governance, drawn in the owner's portfolio language.
colors:
  bg: "#131311"
  surface: "#161614"
  raised: "#1b1b18"
  select: "#23241b"
  line: "#2c2d28"
  line-strong: "#4a4a43"
  control-line: "#6a6962"
  ink: "#f0efe9"
  ink-2: "#d9d8d0"
  muted: "#9e9d95"
  accent: "#e6f438"
  accent-ink: "#131311"
  accent-line: "#e6f438"
  accent-text: "#e6f438"
  ask: "#f2dc6d"
  ask-bg: "#322c14"
  ask-line: "#6b5e26"
  deny: "#f49c92"
  deny-bg: "#351c19"
  deny-line: "#6e3530"
  allow: "#8fe3a8"
  allow-bg: "#1b2f21"
  focus: "#f0efe9"
  code: "#1b1b18"
  dot: "#222320"
  light-bg: "#efefe9"
  light-surface: "#e8e8e1"
  light-raised: "#f7f7f2"
  light-select: "#e3e7c2"
  light-line: "#d3d2c8"
  light-line-strong: "#a3a297"
  light-control-line: "#7e7d74"
  light-ink: "#131311"
  light-ink-2: "#2a2a26"
  light-muted: "#56554f"
  light-accent-line: "#6b7300"
  light-accent-text: "#4f5500"
  light-ask: "#6b5500"
  light-ask-bg: "#f6edbf"
  light-ask-line: "#c9b048"
  light-deny: "#9a2a1f"
  light-deny-bg: "#f8dcd6"
  light-deny-line: "#d98f84"
  light-allow: "#1d6234"
  light-allow-bg: "#d4efdc"
  light-focus: "#131311"
  light-code: "#e4e4dc"
  light-dot: "#dcdcd3"
typography:
  display:
    fontFamily: "Bricolage Grotesque Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(32px, 4vw, 48px)"
    fontWeight: 650
    lineHeight: 1.05
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Bricolage Grotesque Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 650
    lineHeight: 1.1
    letterSpacing: "-0.035em"
  wordmark:
    fontFamily: "Bricolage Grotesque Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "23px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.04em"
  title:
    fontFamily: "JetBrains Mono Variable, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1
    letterSpacing: "0"
  reading:
    fontFamily: "Bricolage Grotesque Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.65
    letterSpacing: "-0.005em"
  body:
    fontFamily: "Bricolage Grotesque Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "-0.005em"
  row-title:
    fontFamily: "Bricolage Grotesque Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "14.5px"
    fontWeight: 500
    lineHeight: 1.5
  meta:
    fontFamily: "Bricolage Grotesque Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  data:
    fontFamily: "JetBrains Mono Variable, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: "0"
  label:
    fontFamily: "Bricolage Grotesque Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "0.12em"
rounded:
  none: "0px"
spacing:
  hair: "4px"
  unit: "8px"
  row-y: "12px"
  gap: "14px"
  pane: "22px"
  ticket-gutter: "28px"
  gutter: "32px"
  control-height: "30px"
  nav-height: "34px"
  tile: "36px"
  sidebar: "256px"
  statusbar: "30px"
components:
  button:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.meta}"
    rounded: "{rounded.none}"
    padding: "0 12px"
    height: "30px"
  button-hover:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
  field:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    typography: "{typography.meta}"
    rounded: "{rounded.none}"
    padding: "0 10px"
    height: "30px"
  chip-ask:
    backgroundColor: "{colors.ask-bg}"
    textColor: "{colors.ask}"
    rounded: "{rounded.none}"
    padding: "0 7px"
    height: "20px"
  chip-deny:
    backgroundColor: "{colors.deny-bg}"
    textColor: "{colors.deny}"
    rounded: "{rounded.none}"
    padding: "0 7px"
    height: "20px"
  chip-allow:
    backgroundColor: "{colors.allow-bg}"
    textColor: "{colors.allow}"
    rounded: "{rounded.none}"
    padding: "0 7px"
    height: "20px"
  count-accent:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.none}"
    padding: "0 5px"
    height: "18px"
  count-deny:
    backgroundColor: "{colors.deny-bg}"
    textColor: "{colors.deny}"
    rounded: "{rounded.none}"
    padding: "0 5px"
    height: "18px"
  folder-tab:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    typography: "{typography.title}"
    rounded: "{rounded.none}"
    padding: "0 42px 0 18px"
    height: "38px"
  doc-tab:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.bg}"
    rounded: "{rounded.none}"
    padding: "0 34px 0 14px"
    height: "30px"
  step:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.muted}"
    rounded: "{rounded.none}"
    padding: "6px 10px"
  step-current:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
  gate:
    backgroundColor: "{colors.ask-bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "8px 12px"
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    typography: "{typography.body}"
    padding: "0 10px"
    height: "34px"
  nav-item-current:
    backgroundColor: "{colors.select}"
    textColor: "{colors.ink}"
  tile:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.muted}"
    rounded: "{rounded.none}"
    size: "36px"
---

# Design System: Jig workbench

## Overview

**Creative North Star: "The Gated Line"**

A ticket is one line from its first stage to its last, and the workbench draws Jig's holds as gates on that line that the agent cannot pass. The page is a warm near-black desk in the owner's portfolio hand: off-white ink, square corners, 1 px rules, and one acid lime spent only where the work is moving.

The system is dense and quiet. Everything normal (allowed calls, passing tests, pinned tools, detected agents) is set in plain ink or muted text, so colour and position go to the exceptions: holds, denials, drift and errors. Lime marks the open ticket, its current stage, its line and what changed. Depth comes from four tonal steps and 1 px rules, never from shadow. Pending or not-yet things are dashed. The page is read-only in Phase 1, and every change it can suggest is a command to copy, shown in the slot where a passkey-gated control will later live. The one other control that reaches outward is "Test connection", which only reads.

Dark is the default. The light theme uses the portfolio's paper colours and keeps lime as a fill only, never as text or a thin line.

**Key Characteristics:**
- Warm near-black ground, off-white ink, one acid-lime accent with dark ink on it.
- Ask, deny and allow colour pairs carry decisions; normal states stay uncoloured.
- Bricolage Grotesque for all text with tight negative tracking on headings; JetBrains Mono for keys, commands, hashes and data.
- Square corners everywhere (0 px), 1 px rules, dashed outlines for pending or not yet.
- Two folder tabs: lime for the open ticket, off-white for the open document.
- Motion only on hover and selection, 160 to 220 ms, none under reduced motion.

## Colors

A warm, low-chroma ground with one loud acid lime and three muted decision pairs; the light theme mirrors every role.

### Primary
- **Acid Lime** (accent, #e6f438, same in both themes): a fill, with Ink-on-Lime (#131311) text on it. Used on the open ticket's folder tab, the current stage in the stepper, the "now" node on the timeline, the Inbox count, the text selection highlight and the skip link. Lime on the light ground is 1.05:1, so on light it is never text and never a thin line.
- **Lime Rule** (accent-line; dark #e6f438, light olive #6b7300): the lime as a line. The rule under the ticket tab, the timeline line and its stage nodes, done steps in the stepper, the "changed" outline on a ticket in the tree, the open document's square marker, link underlines, the live dot and the text caret.
- **Lime Text** (accent-text; dark #e6f438, light dark olive #4f5500): the only place lime-family colour is text: the ticket key on a board card, the "changed" word in the tree, the icon of the current nav item, a hovered Jira link and the small "yours" tag on a connection's value. On light it is olive (6.9:1), not lime.

### Secondary (decision pairs)
- **Ask Amber** (ask #f2dc6d on ask-bg #322c14, line #6b5e26; light #6b5500 on #f6edbf, line #c9b048): holds, warnings, blocked calls, running checks, "not pinned", "not there". Hold gates, inbox tiles for held items, ask chips, status counts above zero.
- **Deny Coral** (deny #f49c92 on deny-bg #351c19, line #6e3530; light #9a2a1f on #f8dcd6, line #d98f84): errors, denials, failing tests and checks, drifted or unreadable pins, the alarm banner, error notes, failed timeline nodes and scenario cells.
- **Allow Green** (allow #8fe3a8 on allow-bg #1b2f21; light #1d6234 on #d4efdc): defined with its chip, reserved for a decision a person grants. It is rendered by the tick before a test result the person asked for ("Signed in as ..."), by the added line of a diff, and by the tick before a name that fits a git rule (an example, or a name the person tried): a result they requested, not a normal state. Allowed and ok states are otherwise quiet by rule.

### Neutral
- **Warm Near-Black** (bg; light paper #efefe9): page ground, fields, the status bar, sticky table heads, the timeline column.
- **Sidebar Surface** (surface #161614; light #e8e8e1): the sidebar, the record panel, plugin details, table row hover, Markdown table heads.
- **Raised** (raised #1b1b18; light #f7f7f2): hover fill for buttons, nav and tree rows; tiles and counts; the open document row.
- **Selected** (select #23241b; light lime-tinted #e3e7c2): the current nav item, the open ticket, the selected record row, the chosen theme.
- **Off-White Ink** (ink #f0efe9; light #131311): headings, names, values. **Ink 2** (#d9d8d0; light #2a2a26): Markdown body and long text. **Muted** (#9e9d95; light #56554f): metadata, labels, times, quiet states. Muted is at least 5.7:1 on every surface in both themes.
- **Rule** (line #2c2d28; light #d3d2c8) for dividers and row rules; **Strong Rule** (line-strong #4a4a43; light #a3a297) for stepper boxes, the dashed stub and pending outlines; **Control Rule** (control-line #6a6962; light #7e7d74) for the outline of every button, field, copy command and the theme switch, at 3.1:1 or more against every surface in both themes.
- **Code** (#1b1b18; light #e4e4dc) behind code spans and blocks. **Dot** (#222320; light #dcdcd3) is the 1 px dot grid behind the timeline.

### Named Rules
**The Lime Budget Rule.** Lime goes only to the open ticket, its current stage, its line, what changed, the Inbox count and the live state. It is never a button fill, a heading colour or a decision colour.

**The Quiet Normal Rule.** Allowed, ok, pass, pinned and detected are plain ink or muted text, never a chip. Only ask and deny states earn a colour pair.

**The Fill-Only Lime on Light Rule.** On the light theme lime is a fill under dark ink; lines and text that would be lime become the olive accent-line and accent-text instead.

## Typography

**Display Font:** Bricolage Grotesque Variable (with ui-sans-serif, system-ui), self-hosted with its optical-size axis and `font-optical-sizing: auto`
**Body Font:** Bricolage Grotesque Variable
**Label/Mono Font:** JetBrains Mono Variable (with ui-monospace, SFMono-Regular, Menlo, Consolas), self-hosted

**Character:** a quirky, optically sized grotesque set tight for headings and slightly tight for body, beside a plain mono that marks anything a person could type or match: ticket keys, commands, hashes, paths, times.

### Hierarchy
- **Display** (650, clamp(32px, 4vw, 48px), 1.05, -0.04em): the session page heading only.
- **Headline** (650, 26px, 1.1, -0.035em): view titles (Inbox, Activity, Connections, Plugins). Markdown h1 is 28px, h2 20px, h3 16.5px, all 650 with -0.035em to -0.02em.
- **Wordmark** (700, 23px, -0.04em): "Jig" in the sidebar, beside a muted 13px "workbench".
- **Title** (JetBrains Mono 600, 17px): the ticket key on its folder tab. The document tab is mono 600 at 13px.
- **Reading** (400, 15px, 1.65, max 72ch, Ink 2): the Markdown pane.
- **Body** (400, 14px, 1.5, -0.005em): the page default. Row titles are 14.5px at 500 (names 600); ticket keys in the tree 13.5px at 600.
- **Meta** (400, 12.5px to 13.5px, muted): row details, timeline subtext, counts, the status bar.
- **Data** (JetBrains Mono, 12px to 12.5px, tracking 0): commands, hashes, paths, times, stepper stages.
- **Label** (600, 11px, 0.12em, uppercase, muted): names a group, a column or a day: "Tickets", "Agents", "Held", table heads, "Yesterday". Numbers use tabular figures.

### Named Rules
**The Typed Thing Is Mono Rule.** Anything a person could type, paste or match (keys, commands, hashes, paths, clock times) is JetBrains Mono. Prose and names are Bricolage.

**The Label Names a Group Rule.** An uppercase label is the heading of the group, column or day below it. It never sits above a headline as a kicker.

## Layout

**Shell.** A grid of a 256 px sidebar and the open view, over a 30 px status bar spanning both columns. The main area scrolls within itself; the frame never scrolls. A deny-coloured alarm strip can sit across the top of the main area when the holds file cannot be read.

**Jira link.** The Jira mark at 14 px in a 24 px square that opens the ticket's issue (`<site>/browse/<key>`) in a new tab, titled "Open <key> in Jira". It is muted, and on hover it takes the Lime Text colour, a raised fill and the control edge; it is never Jira's blue. The site is the `site` of jig.json's `jira` section, as the Jira connector reads it; with none, or one that is not a plain https address, there are no links.

**Sidebar.** Surface fill with a 1 px right rule. The wordmark, then five nav items (Inbox, Board, Activity, Connections, Plugins) 34 px tall with an optional count at the right, then a "Tickets" label with its count, then the ticket tree. Each ticket shows its key (mono) and a muted line with the stage and, in ask colour, the number held. The open ticket's documents nest under it, in mono, behind a 1 px left guide; the open document gets a raised fill and a 5 px lime square.

**Ticket view.** A head on a 1 px lime rule: the lime folder tab with the key, the Jira link when jig.json names a Jira site, a meta line (workflow, "in" the stage, time in stage, "plan approved"), and the boxed stepper pushed to the right. Below it, two columns: the timeline at 320 to 440 px on the dot grid (1 px dots every 14 px) with a 1 px right rule, and the document pane (padding 22px 40px) with the off-white document tab on a 1 px ink rule and the Markdown at 72ch.

**Timeline anatomy (newest first).** A short dashed stub, then each hold as an ask gate, then "now" (a 13 px lime square, the stage in 15px, time in stage, a muted "next:" line), then the state block (each repository's tests, review, pull request and checks in a 92 px label column, then the scenario meter of 10 px squares: ink for pass, deny for fail, dashed for waived, empty for open), then events. Each event row has a 52 px mono time column and text; stage nodes are filled lime-rule squares, other events hollow 9 px squares, failures deny squares. Day changes insert an uppercase label row. The line is solid lime-rule from the newest node down; above the first gate it is dashed, because the agent has not gone there.

**Views share one page shape.** Inbox, Activity, Connections and Plugins each have a head (headline title, muted meta, optional right-hand action or toolbar) on a 1 px rule, padded 22px 32px 16px, and a scrolling body with 32 px gutters. Groups are introduced by a label with a count, spaced 26 px apart, max 1180 px wide, and hold rows between 1 px rules.

**Inbox and plugin rows.** A 36 px tile, a main column (title, one muted line) and a right-hand slot. In the Inbox the slot holds the command to copy and "Open" buttons. On Plugins the slot (220 to 420 px, right-aligned) holds the state, quiet text or a chip, and the copy-command; the slot is where a passkey-gated switch or action goes in Phase 2, with no layout change. A plugin name with details becomes a toggle with a chevron that opens a surface panel under the line. On Plugins the tile carries the plugin's mark: the company's own logo where there is one (Claude Code's robot, pi, OpenCode, Jira; paths from Simple Icons), always in the page's colours and never the brand's, a page icon for Jig's own and multi-vendor connectors, and letters for anything else. An agent that is there gets a lime tile with a black logo, whatever its warnings (those are told in its right-hand slot); any other tile's fill says its state: ink fill when it is there and working, the ask or deny pair when it needs you, a dashed outline when it is not there or is only a command. A `jig lens` command is not copied: its row opens Activity with the same filters. The Inbox's "Approvals and reviews" group lists the questions agents are waiting on, oldest first, and comes first while any wait: an ask-pair tile, the gateway's header as the title, its summary, a muted line (agent, tool and action in mono, environment, when it was asked and when it closes) and a "Show details" toggle that opens the preview under the row (markdown through the page's renderer, a diff or text in mono). The slot holds the answers as outlined buttons: "Go ahead" first, set apart by weight and an ink edge, never by lime; "Allow for this session" when offered; "Don't". A line under the row says where the answer stands in words (waiting for your passkey, sent, cancelled, or the gateway's problem in deny). A ticket shows the same rows for its repositories under "Waiting for you". With nothing waiting the group is a dashed box with a dashed tile, last, saying in plain words that questions come here (or that a passkey must be registered first).

**Connections.** An overview of one card per connection, and a page for each that a card opens. The overview is a grid of cards (340 px at least, 16 px apart, 1180 px wide at most) for each thing a person would call a connection: the Jira site, each Mongo database, the log store, git, the workflow, each relay, and one generic card for any other section of jig.json that a connector reads (upstreams, connectors and skills stay on Plugins). A card is one button, so all of it opens the page and the keyboard reaches it: the page ground with a strong 1 px rule, a raised fill and the control edge on hover, 16px 18px of padding. It holds a 32 px tile with the connector's mark where the page has one and the section's letters where not (in the ask or deny pair while a secret needs attention); the title (sans, 600, 15.5px); and the origin said once at the right in muted 12px: "Set by company", "Yours" or "Company · 2 yours", never "Company" on each value. Under it, the address in mono on one line, then up to three muted facts of 13px, each one line (how it signs in, the route, counts of clusters, environments or protected branches), with a secret reference in mono and its state as a chip only when it is not fine. The bottom row holds the environment chip, with its kind spelled out in the tooltip (production in the deny pair; external, test and local a quiet outline; a name nobody defined is shown as production), and a muted "→" that turns ink on hover; a connection with a secret that is not there, a backend that is off or a value held back also gets its ask or deny chip there. The head says how many connections, which files they come from and when they were looked at, with "Look again" as on Plugins. With no connection the page shows a dashed box with `jig doctor` to copy; a jig older than the page gets one line saying to update.

A connection's page opens with a quiet "← Connections" link, then a 44 px tile beside the title in the headline style, the address in mono and the origin in muted text. Errors come first, one note each (a secret that is not there, a value held back). Then "How it connects": a definition list with a 200 px muted label column and values in ink (mono for addresses and references) giving the address, how it signs in with its secret's state, the route, the relay, and the environment with what its kind lets a call do ("Test: reads run, writes ask"). A log store adds an "Environments" table (name, index or selector, filter, Jig environment and its kind) set in mono between 1 px rules, with no zebra; a Mongo connection adds its "Read limits" and "Services" when it has them. "All settings" lists every value under a human label, in mono and wrapping when long, with a small "yours" tag in Lime Text where the value is yours ("yours, over company" where it overrides one) and no mark on the company's; a secret reference carries its state, as quiet text when it is found, set or declared, muted when it is not checked, and as a chip when it needs attention. The page ends with a muted line saying that these values come from jig.json and the files it extends, that Edit changes the person's own jig.json and never the company's (where the workbench cannot change connections: that a change is made by editing the file), and `jig doctor` to copy. A value a company locks carries a small muted lock (13 px, a Lucide outline) after its tag in these lists, with "Locked by your company" for a screen reader and on hover. A secret is never shown: a text at a key that holds credentials and is not a reference is replaced by a note and a deny error, and the user and password of an address by "•••". A page whose connection is no longer in the settings says so and keeps the way back. A connection that can be tested (the Jira site, a Mongo database, the log store) has an outlined "Test connection" button with a refresh icon in the head, under the title block; its tooltip says it asks one small question that only reads and changes nothing. While the test runs the button is disabled and says "Testing…" (another connection's button is disabled too, since one test runs at a time). The answer sits under the button and stays while the page is open, for each connection: on success a 16 px tick in the allow colour, the summary in ink and a muted "· 41 ms · just now"; on failure a deny note (the same as an error at the top of a page) with the summary and, under it in 13px, what to check. The words never say anything changed or was saved. Testing writes nothing.

**Changing a connection.** Where the workbench can, the overview's head holds an outlined "Add connection" beside "Look again"; it opens a quiet row, "Add a" and four outlined buttons (Jira site, Mongo database, Log store, Git rules), and the choice opens the form in place of the grid. A connection's page gets an outlined "Edit" beside "Test connection" in its head; while the form is open it takes the place of the lists and the Test button. The form is one group under an uppercase label, as rows on the "How it connects" grid: a muted 200 px label column and a control column under 1 px rules, with no zebra and no box inside a box. A field is the ordinary 30 px field (560 px at most); an address or a reference is mono. A credential field takes a secret reference and says so under the field in 13px muted text ("A reference to where the secret is kept (pass: env:), never the secret."); a credential the page was never given shows "Kept as it is in jig.json, not shown" with an outlined "Replace". What the company gives shows as the placeholder and as "Your company's: …" in mono; a value it locks has a disabled field at 0.55 opacity, the lock after the label, and the company's value in that line. A new connection marks what it needs with an asterisk (and "(required)" for a screen reader). What is wrong with typed text is said in deny text, 13px, right under the field (an address with a user or password, a pasted secret, a name spelled wrongly), never in a box. A log store's environments are a table of fields (name, index or selector, Jig environment, and a 30 px close button to remove a row) with "Add an environment" under it. The actions sit in one row: "Review changes" first, set apart as the answers are (weight and an ink edge, never lime), "Test this draft" with the refresh icon, "Cancel", and "Remove connection" alone at the far right. "Review changes" opens a group, "Review changes", under the form: problems as deny notes, warnings as an ask note with the alert icon, the diff in mono 12.5px on the code fill between 1 px rules (header and hunk lines muted, a removed line in deny text, an added line in allow text, the sign carrying the meaning as well as the colour), a muted line saying where Save writes and that the old file is copied first, then "Save" (the same set-apart button, disabled until the review is clean and of what the form holds now) and "Back to editing". Any change to the form drops the review. After a save a note in the surface fill with a 1 px rule, an allow tick, what was done in plain words, where the old file is kept in mono and a dismiss icon button, stays at the top of Connections and the connection's page until it is dismissed. A connection that comes from the company's file opens on what is in effect, its fields holding the company's values (with "Your company gives this value. It stays your company's until you enter another." in 13px muted under a field that still holds one); a log store's environments of the company's are rows whose name and close button are disabled, with "Your company's" under the name; a secret only the company holds is "Set by your company, not shown" with "Replace". A form locked whole, or a Mongo environment with several connections by name, says so in a note with a lock and offers only what can still be done (test, remove, cancel).

**The git rules.** The Git connection's page shows the section in words before its plain values. Ticket keys are a row of chips (1 px strong outline, mono 12.5px, 24 px tall, no fill and no colour, since a key is a name and not a state); protected branches are a mono list between 1 px rules with one muted line saying what Jig refuses an agent; the accounts are a table (remote, account, where it came from) set like the log store's environments. Under "Naming rules" each rule is a group between 1 px rules: its title with the "yours" tag and the lock, then one sentence in 13.5px ink, at most 72 characters wide, then the names that fit with a 14 px tick in the allow colour and the names that do not with a 14 px cross in deny text, each in mono 12.5px; the words "Fits:" and "Does not fit:" are there for a screen reader, so the mark is never alone. A rule written as a regular expression is "Custom pattern" and its expression is behind a "Show the regular expression" details element on the code fill, so a person who did not write it never has to read it. Where the workbench can, a "Try a branch name" (or commit message, or pull request title) field sits under the examples and answers with a tick or a cross and one sentence, in the same marks. A rule that cannot be read is a deny note with the problem, and nothing else. No new colour and no chip is added.

**Changing the git rules.** The form has the same shape as the others (rows on the grid, deny text under a field, the actions row, the review) with these rows: the base branch (a mono field), the protected branches and the ticket keys (chips with a 20 px close button each, and a field with "Add" that takes Enter, a comma or leaving the field), then under "Naming rules" one row for each rule and the accounts as a table of fields (remote, account, a close button) with "Your company's" rows read-only under them and "Add an account". A rule is "No rule" with "Add a rule", or a template, or a custom pattern, and "Use a custom pattern instead" / "Use a template instead" and "Remove this rule" sit in one row under it. A branch rule is a list of format fields (mono, a close button each) with "Add a format" and one muted line that explains the placeholders; a commit message or pull request title is "Starts with a ticket" (a checkbox, held on and disabled where the company requires it) and, for a commit message, a list of lines it must not contain. As a format or key is typed, the sentence and the examples of what is typed appear under the row (the same words and marks as on the page, from the server), a format that cannot be read is said in deny text right under its field, and a "Try a ..." field answers for what is in the form and not yet saved. There is no "Test this draft", since there is nothing to ask. "Remove my git settings" is at the far right, as "Remove connection" is.

**Board.** One row of columns per workflow, under a label with the workflow's name and ticket count; tickets with no workflow come last. The columns are the workflow definition's stages in order, as the server reads them with each ticket list, so a changed workflow changes the board. A column is a surface box with a 1 px rule, its head the stage name (600, 13.5px) and a count box; it is 168 to 320 px wide. An empty stage keeps its column, 96 to 160 px wide, with no fill, a dashed edge and its name in muted text, so it reads as a place nothing has reached yet and the stages with tickets get the width. A stage the workflow no longer has keeps its tickets in a dashed column at the end that says so. Cards are buttons on the page background with a strong 1 px rule: the key (mono 600, in Lime Text, never wrapped: a status box beside it shortens instead) with, beside it, a small muted box with the ticket's status in the issue tracker (cut with an ellipsis, its age in the tooltip; no box when it was never read) and, in ask colour, a bold "!" where the ticket and the work disagree (its tooltip says which, such as "PR merged, ticket not closed"; shown only, with no button), a muted line with the time in the stage and, in ask colour, the number held, then under a rule each repository's name (mono) with its pull request or tests in a word or two (deny or ask colour only when they need attention), then the small scenario meter with its count. When jig.json names a Jira site, the Jira link sits in the card's top right corner, beside the card's button rather than in it. In a column, unreadable tickets come first, then held ones, then the longest in the stage. A changed card gets the 1 px lime outline. When a row of columns is wider than the page it scrolls sideways under a thin scrollbar, and its right edge fades while more is out of sight. Cards open their ticket; moving one is the workflow tool's job until Phase 2.

**Activity.** A toolbar of fields in the head, a tally strip of counts on a 1 px rule, then a table (34 px rows, sticky label heads) beside a 380 px record panel in surface with a 1 px left rule.

**Responsive.** At 1180 px and below the timeline narrows to 250 to 300 px, gutters drop to 24 px, plugin slots move under the main column and the record panel is 320 px. At 860 px and below the shell becomes one column with the sidebar on top (max 38vh), the timeline stacks over the document, row slots move under the text and the record panel moves below the table. Designed for desktop widths 1024 to 1920.

## Elevation & Depth

Flat. There is no box-shadow anywhere. Depth is tonal (bg, surface, raised, select) and structural: 1 px rules between regions, rows and fields. The one texture is the 1 px dot grid behind the timeline column, which sets the line apart from the reading pane.

### Named Rules
**The Rule Not Shadow Rule.** Separate with a 1 px rule or a tonal step. No shadow, glow or blur, at rest or on hover.

## Shapes

Square corners at 0 px on every element: buttons, fields, chips, counts, tiles, tabs, steps, gates, panels, timeline nodes, the live dot, scenario cells. Icons are Lucide outlines redrawn with square caps and mitred joins at a 1.75 stroke.

Borders are 1 px. Solid means present: rows, controls, panels. Dashed means pending or not yet: the stub above the first gate, the hold gate's outline, a waived scenario cell, the "later" tile and the Approvals and reviews box.

Two folder tabs, both cut with a diagonal right edge (a clip-path that slants the last 26 px or 20 px to the baseline): the lime tab (38 px, key in mono 17px) sits on the ticket head's lime rule; the off-white ink tab (30 px, document name in mono 13px, background-coloured text) sits on the document's ink rule. The session page reuses the lime tab with the wordmark.

The stepper is a row of boxed stages in mono 12px joined by 14 px 1 px connectors: next steps in a strong-rule box with muted text, done steps on a lime-rule box with ink text, the current step filled lime with bold dark ink.

## Components

### Buttons
- **Shape:** square (0 px), 30 px tall, 1 px strong-rule border, transparent fill, 13px at 500, 12 px side padding, 6 px icon gap. Icon-only buttons are 30 px square.
- **Primary:** there is no filled primary button. Every button is this outlined one; lime is never a button fill.
- **Hover / Focus:** hover fills raised and the border goes to ink, 160 ms. Focus is the global 2 px ink outline at 2 px offset.
- **Disabled:** 0.55 opacity with a not-allowed cursor.

### Chips
- **Style:** 20 px tall, 12px at 600, 7 px side padding, square, a decision pair (ask, deny; allow reserved) with no border.
- **State:** a quiet state is plain text, not a chip. Counts are 18 px mono boxes: raised and muted by default, lime fill for the Inbox count, deny pair for the Plugins error count.

### Copy command
The Phase 1 stand-in for every write: the command in mono 12.5px in a 1 px ruled box on the page ground, with a 30 px copy button behind a 1 px left rule. The copy icon turns to a check for 1.5 s. Only real `jig` commands appear; a hold gate shows none, because no command releases a hold.

### Cards / Containers
- **Corner Style:** 0 px.
- **Background:** surface for panels (record, plugin details), the deny or ask pair for notes and gates.
- **Shadow Strategy:** none (see Elevation & Depth).
- **Border:** 1 px rule; dashed strong rule when pending.
- **Internal Padding:** 10px 12px for notes and details, 16px 20px for the record panel. Containers do not nest inside containers.

### Inputs / Fields
- **Style:** 30 px tall, page-ground fill, 1 px strong-rule border, 0 px radius, 13px, 10 px side padding, muted placeholder. Checkboxes use the lime accent colour.
- **Focus:** the global 2 px ink outline; the caret is the lime rule colour. Hover moves the border to muted.
- **Disabled and select:** a disabled field is the same field at 0.55 opacity with a not-allowed cursor (a value the company locks). A select is the same field with the browser's arrow.

### Navigation
- **Style:** full-width 34 px buttons, 14px at 500, muted with a 16 px icon. Hover: raised fill, ink text. Current: select fill, ink text, lime-text icon, `aria-current="page"`.
- **Tree:** ticket entries hover to raised, the open one is select with `aria-current`, a changed one keeps a 1 px inset lime-rule outline and a "changed" word until opened.

### Hold Gate (signature)
An ask-bg box with a 1 px dashed ask-line border, 13.5px text: "Held" in ask at 600, the held calls in mono, "waits for" and the condition in ask at 600, the repositories in muted. Its node on the line is a 13 by 3 px ask bar, so the line visibly stops at the gate.

### Status Bar
30 px, page ground, 1 px top rule, 12.5px muted. A 7 px square live dot (lime rule when live, ask while connecting, deny when down) with its word, today's UTC counts with numbers in ink (in ask or deny only when above zero), the promise about changes (agents' changes run in your terminal; an approval here needs a passkey), a three-way theme switch (system, light, dark) as a 1 px boxed radio group, and the version in mono.

### Motion
Transitions are 160 ms on background, border and text colour, and 180 ms on the plugin chevron's quarter turn, all on `cubic-bezier(0.22, 1, 0.36, 1)`. Motion is for hover and selection only; nothing enters, pulses or loops. Under `prefers-reduced-motion: reduce` every transition and animation is off.

### Accessibility
WCAG 2.2 AA. Text is at least 4.5:1 in both themes, status text included: muted 5.7:1 or more on every surface, decision text 5.9:1 or more on its own fill in light and 7.5:1 or more in dark, olive accent-text 6.9:1 on light paper. Focus is a 2 px ink outline at 2 px offset on every control. A skip link to the content appears on focus. Every sidebar entry, ticket and document is a button; the open ones carry `aria-current` (page, true, or step in the stepper). Activity rows open from a button in the time cell (`aria-pressed`, the row `aria-selected`), so the keyboard reaches each record. The live state is a polite status region, the alarm and error notes are alerts, the theme switch is a radiogroup, and icons are hidden from assistive technology.

## Do's and Don'ts

### Do:
- **Do** spend lime only on the open ticket's tab, its current stage, its line, changed marks, the Inbox count and the live state.
- **Do** keep normal states quiet: allowed, ok, pass, pinned and detected in plain ink or muted text.
- **Do** give ask and deny states their full pair (text on its own fill, with its line colour when boxed).
- **Do** use square corners (0 px) and 1 px rules on every element, and dashed outlines for anything pending or not yet.
- **Do** set keys, commands, hashes, paths and times in JetBrains Mono, and everything else in Bricolage Grotesque.
- **Do** put a change in a row's right-hand slot as a command to copy wherever the workbench has no control for it (plugins, pins). A connection has a form and a review instead; nothing is saved that the diff did not show.
- **Do** keep motion to 160 to 220 ms on `cubic-bezier(0.22, 1, 0.36, 1)`, on hover and selection only.

### Don't:
- **Don't** put an eyebrow or kicker above a heading; uppercase labels only name the group, column or day below them.
- **Don't** use side stripes thicker than 1 px to mark a row, note or panel.
- **Don't** use glow, shadow or blur on anything.
- **Don't** nest cards or boxed containers inside each other.
- **Don't** use lime as text or as a thin line on the light theme; use the olive accent-text and accent-line.
- **Don't** invent commands: show a command only when a real `jig` command does that thing, and show none on a hold gate.
- **Don't** colour a normal state green or give it a chip.
- **Don't** fill a button with lime or round any corner.