# Collections: names, sources and refusals

The person's `jig.json` names the collections. `list` prints each one, then a line for each of its requests:

```text
orders (http, 12 requests; environments: staging, production)
  smoke/health.http/Health  GET {{baseUrl}}/health  [reads]
  orders.http/Create order  POST {{baseUrl}}/orders  [writes; needs customerId, sku]
```

## Names

- **`request`** is a request's name or its path with its folders (`Orders/Get order`). A name used by more than one
  request is refused with the places it is in: add `collection` or `folder`.
- **`folder`** is a path such as `Orders` or `Orders/Smoke`, with every request below it. In a `.http` collection the last
  part is the file: `smoke/health.http`.
- **`environment`** is the collection's own name for it (`Staging`), as `list` prints it. Names are case-sensitive.
- A wrong name is refused with the near ones (`similar: ...`) or with "use list to see them". `list` shows at most 60
  requests: narrow it with `collection`, `folder` or `text`.

## Reading a list line

- **`reads` or `writes`**, by the method. `reads outside production` is a `POST` or similar that the person listed in
  `reads`, for example a search: it reads in a test environment and is a write, so denied, in production.
- **`needs a, b`** are variables you must give. **`optional c`** are for when the task calls for them; one you leave out is
  left out of the request, with whatever hangs on it.
- **`refused: ...`** says why the request cannot run. Do not rebuild it by hand.
- **`environments: Staging (unavailable: ...)`** says what the person must add before anything runs there.
- **`Problems:`** lines name a file and a key: a file that cannot be read, a secret that has a value in a file (the value
  is ignored and never sent), an unsupported item. They are the person's to fix. Say so once.

## Sources

| Source | A request is named | Refused or left out |
| --- | --- | --- |
| Postman file | by its name, in the folders it sits in | A pre-request script (the request's, a folder's or the collection's) refuses it. Test scripts are ignored |
| `.http` folder | `# @name x`, else the text after `###`, else `<file>#<n>`; its folder path ends with the file | A pre-request script (`< {% %}`), `WEBSOCKET`, `GRPC`, Digest, `{{$random...}}`, a variable that needs another request's answer |
| Bruno | by its name, in the folders the folder files name | A pre-request script, a body of type `sparql`, Digest, NTLM, AWS and OAuth 1 sign-in, a browser OAuth grant, an API key in the query |
| OpenAPI | by its `operationId`, in the folder of its first tag | No `operationId` (listed as `GET /path`, refused), servers of its own, `TRACE`, a body that is not JSON |
| Postman cloud | as a Postman file | A request that uploads a file: the copy has no folder for files |

Every source also refuses WebSocket, gRPC and MQTT, and the methods other than `GET`, `HEAD`, `OPTIONS`, `POST`, `PUT`, `PATCH`
and `DELETE`. Scripts never run, and asserts a collection declares are shown by `show` but not run.

Where the environments come from: a Postman file, the exports the person listed; `.http`, `http-client.env.json` and
`http-client.private.env.json`; Bruno, its `environments/` folder; OpenAPI, the ones its configuration lists; Postman
cloud, the ones the person mapped. A name that is not there is refused with the known ones.

## OpenAPI

- A spec describes what an API can do, so it runs only where the person listed, against the server they mapped to each
  environment. `unavailable: no server is mapped to it` means nothing runs there. In production only reads run, and only
  when they allowed it: `does not run in Production ... allowProductionReads`.
- Path, query and header parameters and the scalar properties of a JSON body are variables. `list` says which are
  needed and which are optional; `show` says what each is (`address.city`, a type, the allowed values). A required
  variable with no value is refused, naming all that are missing.
- Its credentials are secret slots named for the security scheme, such as `bearerAuth` or `basicAuth.password`. They come
  from `api.secrets` only. A missing one is the person's to add.

## Postman cloud

A cloud collection is read from a local copy. Before the first `refresh` it has no requests, and `list` shows
`has not been fetched yet: call api refresh with collection <name>`.

- **`refresh`** (`collection` is optional) fetches the collection and its mapped environments. It writes a file, so the person
  is asked every time and sees the collection, the host and the environments. If they decline, do not retry: say what
  you need it for.
- The report says what changed, as request names (added, removed, changed) and variable names, never values. Run
  `list` again afterwards: names may have moved. A failed fetch keeps the earlier copy.
- `<name> is a secret with a value in Postman; the value is not kept, so give it in api.secrets`: the person must add a
  reference for that variable.
- **`postman_environments`** lists the names and ids of the environments the collection's key can see (`workspace`
  narrows it; `collection` picks the key when there are several cloud collections). The person maps an id under
  `api.collections.<name>.postman.environments` and runs `refresh`.
- Never fetch a Postman environment with another tool, such as the Postman CLI with `--json`: that brings its secret
  values into your context.

## Do not edit a collection to get a call through

Hosts, secrets and sign-in do not come from a collection's files. A request you rewrite is planned again and shown to
the person in the preview, and a file that changes between the decision and the send stops the call.
