# Access: what you may read

The person's `jig.json` sets what the `mongo` tool shows, per environment and, where an environment has several
connections, per connection. `{"action":"access","environment":"<name>"}` prints the rules that apply, without opening
a connection.

## The two lists

| | Deny list | Allow list |
| --- | --- | --- |
| Where | test environments, by default | production, always |
| A collection or field is readable | unless a pattern denies it | only if the list names it |
| A new collection | readable at once | hidden until the person lists it |

A deny list names `db.collection`, `db.*`, `*.field` or `db.collection.field`. A field pattern matches wherever its names
appear one after another, so `*.notes` denies `notes` and `customer.notes`.

An allow list names fields per collection: `{"orders.orders": ["_id", "status", "items.sku"]}`. A listed field includes
what is under it. In production a deny list is refused when a call is made: production reads only what is listed.

## Always denied

In every environment, whatever the lists say:

- the databases `admin`, `local` and `config`, and collections named `system.*`;
- any field whose name looks like a credential: password, passwd, pwd, secret, token, apiKey, privateKey, credential, in
  any letter case and at any depth.

## What each action does with the lists

- `find`, `sample`, `distinct`, `schema`: a field you name is checked, a denied one is refused, and denied fields are
  taken out of every result at any depth. With an allow list the request gets a projection of the allowed fields, and
  excluding fields (`{"status": 0}`) is refused.
- `indexes`, `index_stats`: an index on a field you may not see is left out.
- `databases`, `collections`: only what the lists allow.
- Writes: a denied collection is refused, and so is a field a write names that you may not read, because the counts a
  write reports could probe its value.

## Server-side JavaScript

`$where`, `$function`, `$accumulator`, `$code` and `$scope` are refused, unless the person allowed JavaScript for a
test environment. Production never allows it.

## Common refusals

- `X is not in the allow list` or `X is denied by the access list`: use what the message lists.
- `looks like a credential`: a field with that name is always denied. Leave it out.
- `runs JavaScript on the server`: use a filter or pipeline operators instead.
- `X has several connections: add cluster`: use one of the names it lists.
- `is production and its connection is not encrypted`: the person's connection needs TLS or a route; tell them once.
- `cannot reach the ... database`, `the bastion refused the SSH key`, `no tunnel provider`: the route is the person's to
  fix. Say so once, and do not retry.
