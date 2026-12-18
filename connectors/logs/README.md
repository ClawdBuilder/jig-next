# Investigate an incident with Logs

Search **Elasticsearch**, **OpenSearch** or **Grafana Loki** using the read-only `logs` tool.
OpenSearch Dashboards and Kibana console proxies are supported for clusters behind those interfaces.

**Start with a source, then a time window.** A payment service log can show a timeout.
Answering which client sent the request requires an access log that recorded the client.

```mermaid
flowchart TB
    S["Select a configured source"] --> W["Search a short interval"]
    W -->|Complete| R["Inspect matching lines"]
    W -->|Partial| P["Check missing coverage"]
    W -->|Failed| F["Check the connection"]
```

Ask the agent to search staging for “timeout” in the last 30 minutes. Check coverage before treating
an empty result as evidence. **Test connection** in the workbench counts one minute of logs.
It verifies a read against the store. It cannot establish that a specific access log exists.

Source `@clawdbuilder/jig-logs` · Claude Code tool `mcp__plugin_jig_gateway__logs`

## Trying the separate package

The full distributions include logs. For a gateway built with `--minimal`, you can install the same tool
as a private package beside a separate `jig.json`. A native module executes in the gateway process. Use only
an artifact you have built or reviewed. Upstream MCP tool pins do not cover native modules.

This trial uses the **Jig host repository** on Linux or macOS. Run it from the host root after installing
workspace dependencies. The host builds both the minimal gateway and its connector here.

```sh
trial="$(mktemp -d)"
node scripts/build-claude-plugin.mjs --minimal --out "$trial/gateway"
node scripts/build-logs-connector.mjs "$trial/logs"
archive="$(cd "$trial/logs" && npm pack --ignore-scripts --silent)"
mkdir "$trial/config"
npm install --prefix "$trial/config" --ignore-scripts --offline --no-save --no-audit --no-fund "$trial/logs/$archive"
printf '%s\n' '{"connectors":{"logs":"@clawdbuilder/jig-connector-logs"}}' > "$trial/config/jig.json"
```

Point an MCP client at `node "$trial/gateway/jig-gateway.mjs" --agent claude-code --config-dir "$trial/config"`,
substituting the actual paths. The tools are `jig` and `logs`. Add the `logs` settings below to search a store.
The package includes its skill and probe. This trial does not change skill sync or the default adapter catalogs.
Remove the connector entry and restart the minimal gateway to return to `jig` alone. When switching back to
a full distribution, keep the settings and omit the duplicate connector entry.

## Actions

| Action | What it does |
| --- | --- |
| `sources` | Lists the configured environments, from the settings alone. Shows no address, sign-in or filter value |
| `search` (default) | One search in one environment |

A search takes `environment`, one of `phrase` (an exact phrase) or `query` (Lucene, or a LogQL pipeline starting
with `|`), and `window` (`30m`, `2h`, `1d`) or `from`/`to`. It can also take `size` (default 50, at most 200),
`order`, `match`, `exclude`, `around`, `chars` (up to 4000) and `offset`. The answer says whether the window was
searched `complete`ly, `partial`ly (naming the gaps) or `failed`.

## Settings: the `logs` section

### Elasticsearch or OpenSearch

```json
"logs": {
  "backend": {
    "url": "https://search.example.com:9200",
    "auth": { "apiKey": "pass:work/es-api-key" }
  },
  "environments": {
    "staging": { "index": "app-staging-*", "filter": { "service": ["orders", "billing"] } },
    "prod": { "index": "app-prod-*", "timeField": "@timestamp", "messageField": "message" }
  },
  "maxWindow": "7d",
  "timeoutSeconds": 30
}
```

### Through a Dashboards or Kibana console proxy

```json
"backend": {
  "url": "https://dashboards.example.com",
  "consoleProxy": "/api/console/proxy",
  "auth": { "username": "svc-logs", "password": "pass:work/dashboards" }
}
```

Each search is sent as a `POST` to the proxy path, naming the inner method.

### Loki

```json
"logs": {
  "backend": { "type": "loki", "url": "https://loki.example.com", "tenant": "orders", "auth": { "token": "env:LOKI_TOKEN" } },
  "environments": {
    "staging": { "selector": "{app=\"orders-api\", env=\"staging\"}" },
    "prod": { "selector": "{app=\"orders-api\", env=\"prod\"}", "filter": { "region": "eu" } }
  }
}
```

### Keys

| Key | Meaning |
| --- | --- |
| `backend.type` | `elasticsearch` (default; also OpenSearch) or `loki` |
| `backend.url` | The base address. `https` when a credential travels with it |
| `backend.auth` | Exactly one: `username` + `password`, `apiKey`, `token` (bearer), or `signIn` (a sign-in service the host registered). Values are secret references |
| `backend.transport` | Instead of `auth`: a transport or [relay](https://github.com/ClawdBuilder/jig-next/blob/main/docs/relay-protocol.md) that signs each request in |
| `backend.consoleProxy` | Elasticsearch only: the console proxy path, starting with `/` |
| `backend.tenant` | Loki only: sent as `X-Scope-OrgID` |
| `environments.<name>.index` | Elasticsearch: an index pattern |
| `environments.<name>.timeField`, `messageField` | Elasticsearch: defaults `@timestamp` and `message` |
| `environments.<name>.selector` | Loki: a LogQL stream selector |
| `environments.<name>.filter` | Fields (or Loki labels) that must equal a value, or any of a list |
| `environments.<name>.jigEnvironment` | The Jig environment the search is classified in. Default: the environment's own name. Never `local` |
| `maxWindow` | The longest window one call searches: `1h` to `90d`, default `7d` |
| `timeoutSeconds` | One request's timeout: 5 to 120, default 30 |

A person's `backend.auth` replaces a company's whole, and `auth` and `transport` exclude each other.

## Production masking

The Jig environment of a search decides masking. A **production** environment, or a name `jig.json` does not define,
is masked: personal values become tokens such as `email#3fa9c1`, stable for the day, so an agent can follow them
across searches. Identifiers are kept. Name your log environments as in `jig.json`'s `environments`, or set
`jigEnvironment`, so that a test environment is not masked as production by mistake.

## Safety and limits

- **The model's text is one value.** It never becomes an index, a selector, a field or a path. Those come from the
  settings only. A Loki `query` must be a pipeline with no `{` outside quotes.
- No redirect is followed, and no error repeats a reply's body.
- Bounded: 200 hits, 20 lines a page, 16 MiB a reply, 64 requests, and no new request after 80 seconds. What was not
  searched is named as a gap.
- **A backend that does not answer.** A request that times out (or loses its connection) is normally retried on
  smaller windows. But when the first request of a call gets no reply at all, one request counts the last minute of
  the window first. If that gets no reply either, nothing is listening: the search stops, every window is a gap with
  the reason `not_answering`, the status is `failed` and the call is an error. The `Next:` line says that a
  narrower window will not help, and to check that the service is reachable and signed in. If the count answers, the
  backend is up and the query was heavy, so the windows are halved as before. This check is made once a call, and
  only before any request has answered.

### Further reading

Read the [agent instructions](skills/logs/SKILL.md) for supported requests. The source tree also contains `EGM.md`.
