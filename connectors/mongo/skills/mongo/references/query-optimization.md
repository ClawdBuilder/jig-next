# Query optimization: counts, plans and indexes

## Count before you find

`count` with your filter is exact. If it says 40000, narrow the filter before you `find`, and give `find` a `limit`
and a `projection`. A result at its limit says "possibly partial".

## Reading explain

Run `explain` with the same `filter` and `sort` as the slow query (or the same `pipeline`). It prints lines such as:

```text
plan: SORT > COLLSCAN
warning: COLLSCAN reads the whole collection. Filter on an indexed field, or add an index (indexes lists them)
warning: the sort runs in memory (no index gives this order)
warning: 48210 documents examined for 20 returned (2411 per document returned)
consider an index with keys in equality, sort, range order: status 1, createdAt -1, total 1 (check mongo indexes first; create it only in a test environment)
executed: returned 20 documents, 0 index keys examined, 48210 documents examined, 312 ms
```

- `IXSCAN(name)` means an index was used; `COLLSCAN` means every document was read.
- **Documents examined for each one returned** is the measure of fit. Close to 1 is good. A large ratio means the index
  does not match the filter, or there is none.
- **A sort in memory** means no index gives the order you asked for.
- **The hint** orders an index's keys by the ESR rule: fields you compare for **e**quality first, then the fields you
  **s**ort by, then the fields you compare as a **r**ange (`$gt`, `$lt`, `$in` with a sort, `$regex`, ...). It is worked
  out from the filter and sort you wrote. There is no hint for `$or`, `$expr`, `$text` or `$where`.

Check `indexes` before you suggest an index: one may already lead with the right fields. Say what you found ("the query
reads every document because no index leads with status"), not "the database is slow". Create an index only in a test
environment, and only when the person asked for it.

## Production: a read must use an index

Before a `find`, `count`, `distinct`, `sample` or `schema` with a filter, or an `aggregate` runs in production, the
planner is asked how it would run (nothing is executed). A plan that scans the whole collection is refused, naming the
fields an index leads with, and the same ESR hint. Rewrite the query to filter on one of those fields, or start the
pipeline with a `$match` on one. Do not retry the same query.

- `count` with no filter is refused: use `stats` for the size of a collection.
- To see what documents look like, use `sample` with no filter: it is a bounded random sample, and is not checked.
- `explain` at the default `executionStats` runs the query, so it is checked like a read. Use
  `"verbosity": "queryPlanner"` to see the plan and the hint without running it. Production diagnostics are therefore
  mostly the plan, `COLLSCAN`, a sort in memory and the hint, without the ratio; the ratio shows in test environments.
- A small reference collection the person marked may be read whole. If you think a refused collection is small reference
  data, say so to the person; changing the setting is their choice.
- `access` says whether the index check is on for a connection. If it says OFF, the person turned it off on purpose;
  keep your reads narrow anyway.
