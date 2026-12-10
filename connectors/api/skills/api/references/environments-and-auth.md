# Environments, hosts and sign-in

## Two names for an environment

A collection names its environments its own way, such as `Staging`. The person's `api.environments` maps each name to a Jig
environment (`staging`) and pins the hosts it may reach. Jig's rules work on the Jig name: a read runs, a write to a test
environment asks, a write to production is denied, and production results are masked.

- **A name nobody mapped counts as production.** A typo or a forgotten mapping makes the rules stricter. There, writes
  are denied, `call` is refused, and no request runs because the environment has no host.
- **`show` with `environment`** ends with `Hosts jig.json pins for Staging: ...`. Read it before you run.
- An OpenAPI collection runs only in the environments its configuration lists, and in production only for reads when it
  says `allowProductionReads`.

## Hosts

A request goes only to a host pinned for its environment, and so does every token address of an OAuth sign-in. Hosts are
not variables: you cannot give one, and a collection's files cannot add one.

- `... goes to api.other.example.com, which is not a pinned host of Staging (api.staging.example.com): ask the person to add it
  to api.environments.Staging.hosts in jig.json if it belongs there`. The host may be wrong or may belong there; that is the
  person's call. Say what the message says, once. Do not try another environment, an ad-hoc `call` or an edit of the
  collection to get around it.
- `api.environments does not map Staging, so it has no hosts`: the person has to map that name first.
- Everything is https. Plain `http` works only for `127.0.0.1` and `localhost`, on a port the person listed in
  `allowPlainLocal` and pinned in `hosts`: `is this machine, which needs its port 8080 in "allowPlainLocal"`.
- These are never called, whatever the settings say: link-local and cloud metadata addresses, other forms of this machine,
  and an address with a user name or password.
- Before a request is sent, its host name is looked up. `points at ... which is never called`, `points at this machine` and
  `could not be looked up` mean nothing was sent. The name or its DNS record is the person's to fix.

## Sign-in

A request signs in as its collection says; you never give a credential.

| Form | Sent as |
| --- | --- |
| none | Nothing |
| Bearer | `Authorization: Bearer <token>` |
| Basic | `Authorization: Basic`, from a user name and a password |
| API key | The key in the header the collection names. A key in the query string is refused |
| OAuth 2.0 | A token from the token address, sent as a Bearer token, for client credentials or a password grant |
| Sign-in service | The headers a company service gives, asked for on every request: `"signIn"` of the environment |
| Transport | The whole request goes through a company transport: `"transport"` of the environment |

A `signIn` or a `transport` on the environment replaces the request's own sign-in for every request there. A transport
carries `GET`, `POST`, `PUT`, `PATCH` and `DELETE` with a text body; a `HEAD`, an `OPTIONS`, a file or a multipart form is refused.

## Secrets

A variable is a secret when an environment file declares it, when Bruno names it `process.env.NAME`, or when an OpenAPI
security scheme needs it. Its value comes from `api.secrets`, by variable name, and from nowhere else.

- `X is a secret, but api.secrets has no reference for it in Staging`: the person must add `"X": "<reference>"`, or one
  reference for each environment. A value typed in a file is ignored. Ask once, and do not look for the value yourself.
- `could not sign in (...)`: a secret could not be read, or a sign-in failed. Nothing was sent. It is the person's to fix.
- A `401` or `403` is an answer, not a retry: the credential is not replaced. `The server rejected a newly issued token`
  means the account lacks access to that path.
- `header Authorization is set by the sign-in, so the request cannot have it too`: the request names a header that the
  sign-in sets. Tell the person; do not rebuild the request.

## What to tell the person

| The tool says | Say |
| --- | --- |
| `not a pinned host of <label>` | the host to add to `api.environments.<label>.hosts`, if it belongs there |
| `api.environments does not map <label>` | the label to map to a Jig environment, with its hosts |
| `api.secrets has no reference` | the variable and the environment that need a reference |
| `call is not allowed in <label>: add "staging" to api.adHoc` | that `call` needs `adHoc`; prefer a saved request meanwhile |
| `call is never allowed in production` | nothing to change: use a saved read |
| `does not run in Production ... allowProductionReads` | that the spec runs in production only with `allowProductionReads` |
| `no server is mapped to it` | the environment to add to `servers` of that OpenAPI collection |
| `api is not set up` or `api's settings have a problem` | the message, which says what to add or fix in `jig.json` |

State it once, with the exact name from the message, and stop. Never ask the person to widen a rule so your call goes
through: whether a host, a secret or an environment belongs there is their choice.
