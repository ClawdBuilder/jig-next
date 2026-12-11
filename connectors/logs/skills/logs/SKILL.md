---
name: logs
description: Searching logs with the logs tool - start from an exact identifier in a narrow window, then widen step by step. Use when a ticket, an error report or a question needs evidence from the logs.
---

# Searching logs

The `logs` tool reads one log backend and never changes anything. `{"action": "sources"}` lists the environments that are
configured. A search (the default action) names an `environment`, what to find and a time window; the result is a header
(window, status, hits found, fetched and shown, buckets) and one line per hit.

## The order of work

1. **Pin down the event.** Get the environment, an approximate time and the best identifier: a trace or request id, an
   account or order id, or the exact text of an error. Ask for what is missing. If you do not know the environment's
   name, list the sources. For production, start from a confirmed environment, time and identifier.
2. **Search the strongest identifier first.** `phrase` finds an exact phrase in the message; use it when one identifier
   will do. `query` is in the backend's language: Lucene for Elasticsearch and OpenSearch (`AND`, `OR`, `NOT`,
   `timeout*`, `level:ERROR AND payment`), a LogQL pipeline for Loki (`|= "timeout" | json | level="error"`). Loki's
   stream selector is configured, so a query starts with `|` and never names one.
3. **Start narrow.** `window: "30m"` or `"2h"` around the event, or `from` and `to` with a timezone (`to` is
   exclusive). Widen step by step (`1d`, then `7d`) instead of going straight to the widest. One call reads at most the
   configured longest window (7 days by default); for older logs search consecutive slices.
4. **Follow the trail.** Take new identifiers from the lines you read, and search them the same way.

## Reading the lines

- `size` is how many hits are fetched (50 by default, at most 200); a page shows up to 20. `order: "asc"` fetches the
  oldest hits of the window, `"desc"` the newest.
- `match` keeps the hits that contain all its texts, `exclude` drops the ones that contain any, ignoring case. On
  Elasticsearch and OpenSearch both look only at the hits already fetched; Loki also gets them as line filters. To find a
  line by an identifier, put the identifier in `phrase`.
- `offset` pages through the hits; the line above them says which `offset` comes next.
- `around` shows each hit around a term, for a long message. `chars` sets how wide a line is, up to 4000.
- `{…}` or `[…]` is a JSON body cut for length, not hidden. Rerun with `chars: 4000`, or with `around` and a term from
  inside it.

## Reading the result

- `complete` means every part of the window was searched. `partial` means some parts were not: search the gaps again,
  narrower, and name them in your answer. `failed` means nothing was searched; the `Next:` line says what to change.
  A gap named `not_answering` means the backend did not answer even a one-minute count: a narrower window will not
  help, so check the service and report logs as unreachable.
- "at least N hits" is a lower bound. Loki cannot count, so a search that fills `size` reads "at least".
- No hits proves nothing about retention. Check the identifier, the environment and the window first. The availability
  line only says whether the window holds any documents at all.
- Production results are masked: personal values become tokens such as `email#3fa9c1`. Other identifiers are kept, and
  the same value gets the same token all day, so you can follow it across searches. Never call a masked value
  unavailable, and do not try to unmask it.
- Quote the time of a line with any conclusion, so the person can check it.

## Examples

```json
{"action":"sources"}
```

```json
{"environment":"staging","phrase":"order 123","window":"2h"}
```
