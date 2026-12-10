# Aggregation

`aggregate` runs a pipeline when a filter cannot say what you need. The whole pipeline is checked before anything runs,
against the same access lists as any read.

## What is checked

- Every field reference is checked: a `"$path"`, a `"$$variable.path"`, the keys of `$match`, `$sort` and `$project`,
  and the name of every field a stage creates.
- A rename does not hide a field: `{"x": "$password"}`, an `$addFields`, a `$group` accumulator, `$sortByCount`,
  `$bucket`, `$setWindowFields` and `$redact` are all checked.
- `$lookup` and `$unionWith` into another collection are checked against that collection's rules, and their
  sub-pipelines are walked. `$unionWith` reads only the same database.
- `$facet` branches are each walked.
- `$getField` or `$setField` with a computed name, `$objectToArray`, `$jsonSchema` and any operator the check does not
  know are refused: what they read cannot be checked.
- With an allow list, a projection of the allowed fields is put in front of the stages (after the leading `$match`
  stages, which an index can serve), and `$graphLookup` is refused.

## Stages that are writes

A pipeline whose last stage is `$out` or `$merge` is a write: it is refused in production and previewed in a test
environment. Anywhere but last, and inside a sub-pipeline, they are refused.

## Production

The pipeline as it will run is shown to the planner first. Put a `$match` on an indexed field first, and a `$sort` an
index serves right after it. A `$lookup` that matches on a `foreignField` needs an index of the joined collection that
leads with that field (`_id` always does).

## Results

Results are framed as untrusted documents, one line of Extended JSON each, and denied fields are taken out whatever name
the pipeline gave them. A `limit` (default 20) is added as the last stage, so a result that reaches it says "possibly
partial".

## Example

```json
{"action":"aggregate","environment":"staging","database":"orders","collection":"orders","pipeline":[{"$match":{"status":"open"}},{"$group":{"_id":"$customerId","n":{"$sum":1}}},{"$sort":{"n":-1}}],"limit":10}
```
