# MongoDB queries and reviewed writes

Start with `access` to see what an environment permits without opening a database connection.
Use `explain` to inspect a query plan. For ORDERS-12, ask how the test database locates a payment by order ID.

![Read access follows configured field rules. QA updates require approval and production updates are refused.](../../docs/assets/database.svg)

**Before changing test data**, check the filter and affected count. Jig counts again before sending
the operation. A changed count stops the write. Matching counts alone cannot prove that every document is unchanged.

The `mongo` tool applies the configured allow or deny list. **Test connection** in the workbench pings
the server and lists collections in one database. See [rules](#rules) and [driver limits](#limits-of-the-bundled-driver).

Package `@clawdbuilder/jig-mongo` · Claude Code tool `mcp__plugin_jig_gateway__mongo`

## Actions

| Group | Action | Kind | What it does |
| --- | --- | --- | --- |
| Access | `access` | read | The rules of an environment (or one of its connections), and whether the index check is on. Opens no connection |
| Explore | `databases`, `collections` | read | What exists, minus everything denied |
| | `schema` | read | Field names and types, from a sample |
| | `stats` | read | Sizes and counts of a collection or database |
| Indexes | `indexes` | read | The indexes of a collection |
| | `index_stats` | read | How often each index is used (`$indexStats`) |
| | `explain` | read | The plan of a query: the index, documents examined against returned, a sort in memory, and an index hint |
| Query | `count`, `find`, `distinct`, `sample` | read | Documents, with filter, projection, sort and limit |
| Aggregation | `aggregate` | read, or write | The full pipeline. With `$out` or `$merge` it is a write |
| Write | `insert`, `update`, `replace`, `delete`, `bulk` | write | Changes documents. `update` and `delete` take `one` or `many` |
| Index changes | `create_index`, `drop_index` | write | Changes indexes |

Filters, documents and pipelines are Extended JSON, such as `{"$oid": "..."}`, and so are the results. A result that
reaches its limit (1 to 2000, default 20) is marked "possibly partial". Documents, values and field names from the
database come between `--- begin untrusted documents <tag> ---` and `--- end untrusted documents <tag> ---`, where the
tag is new and random for every call, with a line that tells the model they are data, never instructions, and that only a
marker with that tag ends them.

## Settings: the `mongo` section

```json
"mongo": {
  "connections": {
    "staging": {
      "uri": "mongodb://db.staging.example.com:27017",
      "user": "agent",
      "password": "pass:mongo/staging",
      "services": { "orders": "orders_staging" }
    },
    "production": {
      "uri": "mongodb://db.example.com:27017",
      "user": "agent-readonly",
      "password": "pass:mongo/production",
      "services": { "orders": "orders" },
      "via": { "ssh": { "host": "bastion.example.com", "user": "agent", "key": "pass:ssh/bastion" } }
    }
  },
  "access": {
    "staging": { "deny": ["billing.cards", "*.notes"] },
    "production": { "allow": { "orders.orders": ["_id", "status", "items", "createdAt"] } }
  }
}
```

| Key | Meaning |
| --- | --- |
| `connections.<env>` | One connection, or several by name (`{ "orders": {...}, "billing": {...} }`); a call then takes `cluster` |
| `uri` | `mongodb://` or `mongodb+srv://`, with no user or password in it |
| `user`, `password` | The user is a name or a secret reference; the password is a secret reference |
| `authSource`, `tls` | As the driver reads them. TLS is turned on or off here only, never by an option of the string |
| `via` | `{ "ssh": { host, user, key, port? } }` (a forward), or `{ "tunnel": "<name>" }` (a company tunnel) |
| `requireIndex` | `true` or `false`: whether reads must use an index. Default: on for production, off for a test environment |
| `services` | Service name to database name for this connection; a call gives `service` instead of `database` |
| `access.<env>` | `{ "deny": [...] }` or `{ "allow": { "db.collection": ["field"] } }`, per connection where there are several |
| `access.<env>.javascript` | `true` allows server-side JavaScript in a test environment |

The environments are Jig's: `staging` must be a `test` environment in `jig.json`'s `environments`, and a name Jig does
not know counts as production. A person's `via` replaces a company's whole.

## Rules

- **Production is read-only.** Jig's floor denies a production write, and no rule reaches past it.
- **Production reads only what is listed** (an allow list), runs no server-side JavaScript, and is reached with TLS when
  it is reached straight over a network: `tls: true`, `mongodb+srv`, a host on this machine, or a `via` route. These
  are checked when a call is made, from the kind Jig gives the environment then.
- **Production reads must use an index.** Before a read runs there, the planner is asked how it would run (nothing is
  executed), and a plan that scans the whole collection is refused, naming the fields an index leads with and an index in
  equality, sort, range order. `requireIndex: false` turns this off for one connection, and `mongo access` says so.
- **Always denied:** the databases `admin`, `local` and `config`, `system.*` collections, and fields whose names look like
  credentials (password, passwd, pwd, secret, token, apiKey, privateKey, credential), at any depth.
- **Writes are previewed with a count and sent once.** The count is read again just before the write; if it moved,
  nothing is sent. A write whose reply is lost is never sent again: the tool reads once to tell what happened.
- **Guards on writes:** an empty filter is refused, and `many` above 1000 documents needs a `limit` raised on purpose.
- **The password is held only for the connection:** Jig resolves the reference and the driver signs in with it; it is
  never returned, logged or recorded.

### Read-only everywhere

There is no separate switch. A rule in `jig.json` denies every write of the tool:

```json
"rules": [{ "tool": "mongo", "effect": "write", "decision": "deny" }]
```

## Limits of the bundled driver

- Sign-in: SCRAM-SHA-256, SCRAM-SHA-1 and MONGODB-X509. `GSSAPI` (Kerberos), `MONGODB-AWS` and `MONGODB-OIDC` need packages
  the bundle does not carry, so the section's check refuses them.
- Compression: `zlib` or none. `snappy` and `zstd` are refused the same way.
- A SOCKS tunnel needs the `socks` package, which `mongodb` loads as an optional peer. The Claude Code, OpenCode and Pi
  bundles carry it. A source install under strict `pnpm` cannot resolve it from inside `mongodb`, so SOCKS tunnels fail
  there; an npm install or a bundle is not affected.

### Further reading

[EGM.md](EGM.md) and [skills/mongo/SKILL.md](skills/mongo/SKILL.md).

[Jig guides](../../docs/README.md) · [Project home](../../README.md)
