# What your agent can see and change

An agent investigating a missing receipt needs to know **whether the email changed on retry**.
It can answer that question without seeing either address. Start with a request ID and a short time window.

<picture>
  <source media="(max-width: 720px)" srcset="assets/receipt-trace-mobile.svg">
  <img src="assets/receipt-trace.svg" width="100%" alt="The retry has a different masked email. A log search runs, a pull request needs approval and a production write is denied.">
</picture>

## Try it offline

From a [checkout with dependencies installed](getting-started.md#from-a-checkout), run this command at the repository root.
It uses the real Jig gateway, a local MCP client and a simulated log store. You need no agent account,
tracker, credentials or network connection for the test.

```bash
node --test --test-name-pattern="email mismatch" connectors/logs/test/gateway-integration.test.ts
```

Compare the event and email label on each line for `req-42`. All three share the IP label `ip#a64cf4`.

```text
checkout  email#682eca
timeout   email#682eca
retry     email#33c621
```

The checkout and timeout entries use different capitalization for the same address. The retry uses a different address.
The next place to look is the code that selects the recipient for a retry. These events alone cannot tell
you whether the mail service delivered the receipt.

The [test](../connectors/logs/test/gateway-integration.test.ts) checks the entire reply for the original addresses
and IP. It also checks that the local audit record omits the search phrase and the returned labels.
It uses a fixed test key in a temporary directory so the example gives the same output every time.

## How the labels work

Jig generates a random key for each **UTC day** in its local state directory. For a recognized email, it trims
surrounding whitespace, lowercases ASCII letters and computes a keyed hash (HMAC-SHA256). The agent sees
`email#` and six hexadecimal digits. The [implementation](../packages/runtime/src/mask/token.ts) uses the type of
value as part of the calculation.

- Two agents sharing the same state directory on the same UTC day get the same label for the same normalized email.
- Different labels within that scope tell you the normalized addresses differ. Two different values can share a
  short label, so use a matching label as a clue. Never use it to verify identity or authorize a change.
- The relevant day is when Jig processes the result. If you repeat yesterday's search today, the labels can change.
  Compare events in one search when possible.

Masking preserves useful context, including request IDs. Other text and identifiers can still be sensitive.
Use a narrow source, search window and query. Avoid entering personal details in your prompt.

## What leaves your machine

| Path | What happens |
| --- | --- |
| Workbench and policy | Jig runs the workbench and evaluates its rules locally. The workbench listens on the loopback interface. |
| Connected service | A search sends the query to the configured log service. Jig processes the service's reply locally before returning it to the agent. A connector may use a configured relay. |
| Agent and model provider | The agent may send your prompt, code, tool results and other context to its provider. Text you paste into chat bypasses Jig's result masking. |
| Local records | Jig records decisions, timing and selected metadata. Its call records omit tool arguments and output. Separate local files can hold run transcripts, review material and large results. See [local state](architecture.md#state-across-processes). |

Jig redacts recognized credentials in tool results. For production and unknown environments it also masks
recognized personal data. A test environment can opt in with `"mask": true`. External services such as Jira
have their own classification. Check [environment settings](configuration.md#environments) and
[additional fields](configuration.md#maskfields) before using a real source. If masking or redaction fails,
Jig withholds the result. Detection can still miss sensitive text.

## Where your approval matters

Ask your agent to search a configured source, trace the code and propose a fix. Those steps can run under
your existing permissions. With the default rules, opening a pull request through Jig needs your approval.
You can review the target and proposed change. A push and a merge are separate decisions.
Jig denies writes it classifies as production, even if a personal rule tries to allow one.

If a required approval cannot reach you or expires, the action does not run. The agent's own prompts and
sandbox still apply. See [approval routes](approvals.md), [adapter coverage](../README.md#supported-agents)
and the [threat model](../SECURITY.md#threat-model).

[Jig Workbench](../README.md) · [Guides](README.md) · [Logs](../connectors/logs/README.md)
