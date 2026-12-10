# Writes

Only in a test environment, and only after the person sees a preview. In production every write is refused before anyone
is asked; if production data needs fixing, write down the exact filter and change for a person to run, and say you did
not run it.

## Before you write

1. Read first: `count` and `find` the documents you mean to change.
2. Say what you are about to change, and why.
3. Make one write: `update`, `replace`, `delete`, `insert`, `bulk`, `create_index`, `drop_index`, or an `aggregate`
   that ends in `$out` or `$merge`.
4. After it, read the documents again and check the change.

## The preview

The person sees the filter, the change, and how many documents match, counted just before the preview. An `insert` shows
its first documents; an index change shows the keys and the indexes there are. Make the filter as narrow as the task
needs, usually an `_id`.

## Guards

- An empty filter in `update`, `replace`, `delete` or a bulk operation is refused: it would change every document.
- Use `which: "one"` unless the task is a real change to many. `which: "many"` may touch 1000 documents; `limit` raises
  that on purpose, up to 2000. A filter that matches more, or nothing at all, is refused.
- Upserts, array filters and collations are not supported.

## Changed since the preview

The count is read again just before the write is sent. If it moved while the person was reading, nothing is sent and the
tool says "changed since the preview". Look again, then make the write again so the person sees the new count.

## No answer

A write is sent once and never again. If its reply is lost, the tool reads once to tell what happened (the documents by
`_id`, the filter's matches, the indexes) and says what it found. Do not send the write again: read the data first, and
only write again when the read shows the write did not happen.
