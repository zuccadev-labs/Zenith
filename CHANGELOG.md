# Zenith — API Changelog

> **Convention:** [Semantic Versioning 2.0.0](https://semver.org/). **Format:**
> `## [version] — YYYY-MM-DD`, then `### Added`, `### Changed`, `### Fixed`,
> `### Removed`, `### Deprecated`, `### Security`.

---

## [Unreleased]

### Before you upgrade

- **Passwords:** without `engineAuth.passwordMinLength`, Zenith now asks for 15 characters, as engine-auth does by default,
  instead of 8. If your engine-auth is set to fewer, put the same number there.
- **Classes:** a script that saves with the master key and then calls `POST /schemas` for that class now gets 103, because the
  class exists. Create it first, or use `PUT /schemas`.
- **Helm, `values-prod.yaml`:** the first update from the old values still needs one spare node, because the old pods refuse to
  share theirs.
- **AI limits:** each `Zen.AI.embed` counts as a call of the user it runs for. For the server's own work pass
  `useMasterKey: true`.

### Changed

- **The master key's first object makes its class**, as in Parse Server, but closed to everybody else until its CLP says
  otherwise. Collections that already existed are left as they are.

### Fixed

- **Notification streams** end when the session that opened them does (checked every five minutes), and send a line every
  25 seconds so that no proxy cuts them.
- **Agents:** two messages at once in the same conversation no longer lose one of them.
- **Comments:** mentioning a user who does not exist is refused.
- **MQTT:** a device no longer gets locked out because somebody else tried wrong tokens with its id.
- **Developer dashboard:** the counter of a view no longer stops at 500.
- **Helm, `values-prod.yaml`:** an update no longer waits for spare nodes. The `ssl-protocols` annotation is gone: ingress-nginx
  only reads it for the whole controller, so TLS 1.2 was accepted all along. Set it there to refuse it.

## [0.21.0] — 2027-01-02

The fixes of a full audit of 0.20.0: security, things that were announced and failed, and gaps with Parse.

### Before you upgrade

- **Finished work expires.** Jobs, webhook messages, their attempts and pushes that ended more than 90 days ago are deleted,
  and so are sessions a day after they expire. To keep the finished work, set `ZENITH_FINISHED_RETENTION_DAYS=0` first.
- **Class permissions and ACLs are checked when you save them.** One that Zenith does not understand is refused (107 for a
  CLP, 123 for an ACL) instead of being stored and not applied.
- **Search indexes:** a `sensitive` or protected field no longer goes into OpenSearch or the semantic index. If you had one
  indexed, rebuild the index: what it already holds stays there until you do.
- **`POST /schemas`** of a class that your project defines in code answers 103. Change it in the code.
- **Plugins:** a server older than 0.21.0 cannot read a trust store that holds one of the new hybrid keys.
- **`zen` in scripts:** commands that failed and exited 0 now exit 1, and a server that redirects `zen` is refused. Use its
  final address.
- **Projects made with an older `zen init`:** take `.zenith/trusted-keys.json` out of `.gitignore` by hand, so that the keys
  you trust travel with the project.
- **Helm chart:** `ingress.tls` is gone, nothing read it. Set `tlsSecretName` in each host.
- **Arduino:** device ids over 19 characters get a new MQTT client id. Adjust the broker rules that name it.

### Added

- **Writes into an `Object` field** (MongoDB): `{"stats.games": {"__op": "Increment", "amount": 1}}` changes only that part,
  as in Parse Server.
- **`SetOnInsert`**, and `GET` and `DELETE /sessions/:objectId` for one's own sessions.
- **Cloud Code, as in Parse:** `functionName` and every log level in functions, `jobName` and the message a job returns,
  `beforeSave` and `afterSave` of `Parse.Config`, and `Parse.Cloud.RateLimitZone`. The boot warns about Parse Server options
  that Zenith does not read.
- **Post-quantum plugin signatures:** `zen plugin keygen` makes a hybrid key (ML-DSA-65 with Ed25519). Keys and signatures
  you already have keep working, and `--alg=ed25519` still makes the old kind.
- **`zen`:** `compile` and `deploy` take `--include`; channels can be made with host and URL; `zen migrate status` tells the
  engine's migrations from yours.
- **`ZENITH_FINISHED_RETENTION_DAYS`:** how long finished work is kept (90 days by default, `0` for ever).
- **Limits on live connections:** 100 per user and 1000 per address.

### Changed

- **A MongoDB that does not answer** gives a 503 (code 100) within seconds, not after half a minute or more.
- **`skipWithMasterKey`** in a trigger's validator skips the trigger, as in Parse Server.
- **`zen migrate rollback`** undoes the last migration of yours that ran, and never one of the engine.
- **Kubernetes from `zen deploy`:** one replica, a ClusterIP service and a startup probe.
- **Views, the timeline and forum replies** are limited by the database. `GET /zen/forum/threads/:objectId` takes `limit` and
  `skip` (1000 at most).
- **SDK 0.15.0:** `each()` pages by `objectId` and refuses `order`, `skip` and `limit`; `notifications.subscribe` passes the
  notification itself, without `.data`; `markAllRead()` returns `{ markedRead }`.

### Fixed

- **Store:** discounts are worked out again on every change and at checkout; `validFrom` and `maxUses` hold; a checkout that
  was cut short is finished or undone; cancelling returns the stock once.
- **CRM, forum and teams:** converting a lead twice makes one deal; a closed thread stays closed; one vote, favourite and tag
  per person; a workspace keeps its last admin.
- **Queue and webhooks:** a stuck job or a slow receiver no longer stops the rest, long jobs are not run twice, and a shutdown
  waits for what is in progress, Cloud Code jobs included.
- **Access control:** roles past the first 1000 keep their permissions.
- **SDK:** saving a signed-in user sends only what changed; several operations on a field add up, and so do conditions on a
  query; `first()` leaves the query as it was; the live hook sees objects that enter and leave; CSV with the master key.
- **Dashboards:** Flags and Devices are read-only for who may not change them; a used code stays used after a restart; long
  lists say when they are cut.
- **`zen`:** `--help` never runs the command; `.env` is read as `zen dev` reads it; licence usage as CSV by customer; the mTLS
  pin; terminal control characters in what a server answers are not printed.
- **Parse:** field aliases by whole segment, `Parse.Config` inside Cloud Code, the address of a file in GraphQL, `add_tag` in
  automations.
- **`$text`:** several first searches at once no longer fail while the index is being made.
- **Limits without a store:** `requestsPerMinute` holds too, and shared limits live in the database that the URI names.
- **Alerts** see the first event of each kind, and the burn rates follow the 99.95 % objective. **Helm:** the certificate is
  for the Ingress host.
- **Logs:** a client that hangs up is no longer an error.
- **Guide:** back-ups of every database, and many pages that did not match the code.

### Removed

- **`/sframe/rooms`** (3 routes), which never gave out a key, and `features.e2ee_mode`, which did nothing.
- **The Postal and Novu adapters** and **`Zen.Plugins.Git`**, which nobody documented. The last one left the token in the
  cloned repository and did not check the cluster's certificate.

### Security

- Live connections ask for the second factor as the API does, and give each reader their own file addresses.
- Search and `$relatedTo` do not reveal fields that the reader may not see, and a write answers only what the writer may read.
- Customer limits on API keys hold under simultaneous requests, and sign-in limits count IPv6 by network.
- A data export never holds what opens a session.
- Changing the encryption keys keeps every copy in step.
- `zen` does not send its credentials to an address it was redirected to.
- The answer of a hook is read up to 10 MiB.

---

## [0.20.0] — 2027-01-01

### Before you upgrade

- Nothing to change.

### Added

- **Segments:** `GET /segments` lists them and `DELETE /segments/:name` deletes one; `POST /segments` takes `refreshInterval`.
- **Development dashboard:** two tabs in Data. Segments: make them by rules, see who is in one, change and delete them. Custom
  classes: make classes and fields while the server runs, with their names and types for your interface.

### Fixed

- **`GET /segments/:name/evaluate`** finds a segment whose name has a `:` when the client encodes it.
- **Guide:** `useParse` is imported from the project's own `@zuccadev-labs/zenith`. The address with `jsr:` could load a second
  copy of the engine, and then the functions would not be found.

---

## [0.19.0] — 2027-01-01

### Before you upgrade

- **If you ran `zen plugin trust` more than once in a project,** look at its `.zenith/trusted-keys.json`: keys may be missing
  (see Fixed).
- **A `beforeSave` that sets an ACL that is not an object** now makes the write fail (123).

### Added

- **Files in a Cloud Function:** `POST /functions/:name` takes `multipart/form-data`, as in Parse: a text is a string in
  `params` and a file `{ filename, contentType, data }`. Up to `files.maxBytes` (100 MiB at most) and 1000 parts. A Cloud
  Code Hook receives the bytes as `{ "__type": "Bytes", "base64": … }`.
- **Cloud Code written for Parse Server runs on Zenith:** `useParse(Parse)` from `@zuccadev-labs/zenith/parse`, with your own
  `npm:parse`. Functions, jobs, object, query and session triggers get `Parse.Object` and `Parse.Query`, and `useMasterKey`
  works inside Cloud Code without the master key over HTTP. `openFunctions: true` opens functions as Parse Server does.
- **SDK (zenith-client):** `ZenithCloud.run(name, formData)`. In 0.14.0; it needs a server 0.19.0 or later.

### Changed

- **An ACL set in a `beforeSave`** may use Parse's `read` and `write`. One that is not valid is refused (123).
- **`POST /functions/:name`** reads the body after checking who calls, so a refused call no longer costs its body.
- **Helm chart:** without `DENO_ENV` and `LOG_LEVEL`, which Zenith never read.

### Fixed

- **`zen plugin trust`** removed the project's other trusted and revoked keys. They stay now: look at your
  `.zenith/trusted-keys.json` if you ran it more than once.
- **`zen plugin revoke`** said a key was revoked when only the global file trusted it, and did nothing. It is revoked in the
  project now, and a key nobody trusts is an error.

## [0.18.0] — 2026-12-31

### Before you upgrade

- **Look at your `beforeFind` triggers:** a query they replace is now applied; it was ignored.
- **`rateLimit` on `beforeSave`, `beforeFind` or `beforeDelete`** now applies, and wrong values stop the start.
- **`allowCustomObjectId: true` already in your configuration** did nothing. It now works as in Parse, so creating an object
  without an `objectId` answers 104.
- **Deleting a row of `_User`** also deletes the person's account.
- **If you imported with `zen parse import`, or saved class permissions in the developer dashboard,** check the permissions of
  those classes (see Security).

### Added

- **`allowCustomObjectId`:** as in Parse, a client chooses the `objectId` of what it creates. Off by default: the one it
  sends is ignored, as before.
- **`POST /events/:eventName`:** `Parse.Analytics.track` no longer fails with a 404. Like Parse Server without an analytics
  adapter, it answers `{}` and stores nothing. A route of your own on that path goes first.
- **`compliance.retentionDays`:** deletes the audit entries older than that, oldest first. They do not read as missing: the
  signed counter keeps the first number still there, and `GET /compliance/audit/check` answers it in `keptFrom`.
- **`apiDocs: "master"`:** closes `/openapi.json` to anyone without master access and removes `/swagger`.
- **Developer dashboard:** sections for feature flags (create, aim, try for a person), IoT devices (register, change the
  token) and data: what a copy of the app takes, and downloading or erasing everything about a person.
- **Business dashboard:** the versions of the apps the business gives out (publish for a percentage of computers, change it,
  withdraw) and the computers they are on, with the order to update one. `/admin/me` lists the `apps` and `devices` pieces.
- **Parse parity:** `response.status()` and `response.header()` in Cloud Functions, `POST /schemas` with the class name in the
  body, and `GET /files/:appId/metadata/:filename` for whoever may read the file.
- **Secrets from Vault on Kubernetes:** `vault.secretPath` in the chart turns the keys of a Vault secret into the variables of the pod.
  Before, `vault.enabled` started the agent and delivered nothing. `VAULT_TOKEN_FILE` reads the token an agent keeps renewed.
- **Audit trail:** with MongoDB or FerretDB each entry of `_AuditLog` has a number, so a deleted one leaves a hole.
  `GET /compliance/audit/check` says which are missing or altered, and the business dashboard warns. An entry recorded inside a
  transaction that is undone now stays.
- **Queries, as in Parse:** `containsAllStartingWith`, `$relativeTime` (`3 days ago`), and subqueries with `limit`, `skip` and
  `order`, which were refused with a 102.
- **SDK (zenith-client):** `containsAllStartingWith`, `ZenithBatch.run(…, { transaction: true })`, and `matchesQuery` keeps the limit
  and the order of the query inside; it dropped them. With a server before 0.18.0, a subquery that has them answers 102.
- **`GET /sessions` and `Parse.Query("_Session")`:** a signed-in user lists their own sessions, without the `sessionToken` (only its
  hash is stored).
- **LiveQuery `watch`** (`query.watch("field")`): an update or a creation is sent only if it touches one of those fields.
- **`readPreference`** on `GET /classes/<Class>` (`query.readPreference("SECONDARY")`): reads and counts from a MongoDB replica.
- **Metadata and tags of a `Parse.File`** (`addMetadata`, `addTag`) are kept, and come back in `GET /zen/files`. Without the Parse
  SDK, the `Zen-File-Data` header.
- **Leaked passwords:** engine-auth 0.6.9 refuses them, and the answer is a 142 with `reason: "breached_password"` and a text a
  person understands, on sign-up and on every change of password.
- **`rateLimit` on `beforeSave`, `beforeFind` and `beforeDelete`**, as on a function: it was ignored with a warning. An app that
  already had one there now applies it (155, 429), and one with wrong values stops the start.
- **Changing a key of the environment without losing anything:** `WEBHOOK_SECRETS_KEY`, `ZENITH_CHANNEL_SECRETS_KEY`,
  `ZENITH_SFU_SECRETS_KEY`, `FILE_SIGNING_KEY` and `AUDIT_SIGNING_KEY` take the one before in `<NAME>_PREVIOUS`; what is stored is
  encrypted again with the new one at boot.
- **The image runs your apps:** `ZENITH_APPS_CONFIG` names a mounted `apps.config.ts`, with `cloud` for its Cloud Code; in the chart,
  `extraConfig`, which was rendered and never mounted.
- **`maxLimit`** in `zen.config.ts`: the most objects a client's query brings (1000 unless you say otherwise).

### Changed

- **`DELETE /classes/_User/<id>`** (and the row deleted in the developer dashboard) also deletes the account in engine-auth, its
  sessions, installations and memberships, as in Parse. Before, the person could still sign in. In a transaction it is refused.
- **The master key gets the `limit` it asks for:** it was cut to 1000 without notice, so `eachBatch` with larger batches ended early.
- **A phone keeps one installation per token:** registering a `deviceToken` deletes the older installations that had it, as in Parse.

### Security

- **`beforeFind`:** a query the trigger replaced (`req.query.where = …`) was ignored, so a trigger that restricts by owner did not.
  It now applies, also in a read by id (`req.isGet`). Check the triggers that relied on it.
- **`zen parse import`:** an operation the class permissions of Parse did not name was closed there and came out open. If you
  imported a database with an earlier version, look at the permissions of each class.
- **Developer dashboard, class permissions:** saving any change on a class with the default permissions opened its writes to
  callers without a session. It now sends only what you change. Look at the classes whose permissions you saved from it.

### Fixed

- **Vault token:** it was never renewed, so Zenith lost Vault when it expired. It is now renewed at 80 % of its life, and every 30
  seconds while that fails.
- **Chart, `values-prod.yaml`:** the MongoDB port was inside the labels.
- **Chart:** a pod has one hour to start instead of 150 seconds, so the migrations of a large database can end.
- **Erasing a person** (`DELETE /gdpr/user/:userId`) also deletes their account in engine-auth, sessions, keys, push
  subscriptions and files, can be repeated after a failure and leaves an audit entry; the export lists their files and no
  longer carries session tokens.
- **SDK (zenith-client):** `ZenithERP`, `ZenithAutomation`, `ZenithCSV.import` and `ZenithCalendar.bookSlot` call routes of the master key
  and never sent it, so they were always refused. A server that has it in `Zenith.initialize` can now use them.
  `ZenithERP.Orders` and `Invoices` read as the signed-in person unless told `{ useMasterKey: true }`.
- **Business dashboard:** a file downloaded from it arrives byte by byte (a CSV or a text could come with parts hidden), and the
  people who hold a permission through an inherited role show in the team.
- **Developer dashboard:** the lists of audit, job runs and pushes say when they are cut, and every API key scope can be chosen.
- **Postal, Novu and SurrealDB** stop waiting after 30 seconds.
- **FerretDB:** many writes of the same unique value at once could answer 500 after half a minute instead of 409: PostgreSQL
  undoes one a second, and Zenith ran it again while the others were still waiting, which never let them finish. It now
  comes back when they are out.
- **`trustedProxies` takes ranges** (`10.0.8.0/24`), so a Kubernetes ingress whose pods change address works; an entry that is
  neither an address nor a range is warned about at boot.
- **The demo image** no longer lets clients create classes in production, and takes `APP1_SERVER_URL` and `APP2_SERVER_URL`.
- **Alerts:** the 99.95 % objective uses its own budget (it used 99.9 %), a cluster with no Zenith to scrape alerts, and
  `ZenithOOMKilled` fires.
- **Terraform for AWS** deleted uploaded files after a year.
- **API keys on a MongoDB without retryable writes** (`retryWrites=false` in the address, as DocumentDB asks): it was ignored.
- **The published image** has an SBOM, and a release that stopped before signing is signed when repeated.
- **Chart, `values-prod.yaml`:** the pods were rejected on a standard cluster (`SysctlForbidden`): it no longer sets
  `net.core.somaxconn`.
- **`/schemas` with a `2dsphere` index on a `GeoPoint` field** answered 500: Zenith already makes that index, and it is now
  taken as the same one.

### Documentation

- **PostgreSQL:** how to move the data from MongoDB, and how fast it is.

## [0.17.0] — 2026-12-30

### Before you upgrade

- **Coming from 0.16.0 with the `authFunctions` piece:** upgrade soon, `getCurrentUser` refuses every session there.
- **Roles you already have** (`admin`, `billing`) do not get the new permissions `accounts:manage` and `payments:refund` by
  themselves: add them where you want them.
- **An app with a limit of its own called `maxMembers`** in its plans: Zenith now enforces it.

### Added

- **`POST /verifyPassword`** (`Parse.User.verifyPassword`): the user of a username and password, without a session. It counts in
  the same limits as `/login`, and the `captcha` piece protects it with `login`.
- **Queries:** `explain` answers MongoDB's plan and `hint` chooses the index, on `GET /classes/<Class>`. Both are the master
  key's: without it `explain` is refused (119) and `hint` has no effect. `Zen.DB.find` takes `hint` too.
- **Other people's accounts:** make one (its owner gets a mailed link to set the password), block it, open it again and delete it,
  with `/account/users…` (master key) or `/admin/users…` and the new permission `accounts:manage`. The business dashboard has it
  in People. Blocking also revokes the keys of the person's devices. An `admin` role made by an earlier version does not have the
  permission: add it.
- **Subscriptions:** move one to another price (`POST /admin/billing/subscriptions/:subscriptionId/price`; the difference is
  charged now or kept as credit, and nothing changes if the card says no) and give back part or all of a paid bill
  (`…/invoices/:invoiceId/refund`), with the new permission `payments:refund`. Both are in the business dashboard. `admin` and
  `billing` roles made by an earlier version do not have the permission: add it. A payments adapter offers them with the
  optional `changePrice` and `refundInvoice`.
- **Licenses:** `maxMembers` caps how many people a customer has; `graceDays` keeps a license working some days past its end,
  and the app reads until when in `request.license.graceUntil`; `subscriptionId` makes its end follow what a Stripe
  subscription has paid. In the business dashboard, `Zen.Licenses.set` and `zen licenses` (`--grace`, `--subscription`). An app
  that already declares a limit called `maxMembers` gets it enforced by Zenith.
- **Company directories (LDAP):** with engine-auth 0.6.8, who is locked out of the directory loses the sessions they have open,
  and who leaves a group, its role. Nothing changes in Zenith's configuration.
- **Documentation:** how to bring a server back after losing it, tried on a real copy, and the threat model.
- **Files:** each customer of `multiTenant` may keep its files in a bucket of its own (`files.tenantStorage`, over syncbin's
  engine-storage): `Zen.Files.tenants`, `/zen/files/tenants/:tenantId/bucket` (master key), `/admin/tenants/:tenantId/bucket` and
  the business dashboard. It is tried before it is saved, and its key is stored encrypted.
- **Cloud Code:** `timeoutMs` in the validator of a function: past it the caller gets 124 (504), and the function can stop
  itself with `request.signal`.
- **Cloud Code:** `rateLimit` in the validator of a function, as in Parse Server: calls per address, user, session or for
  everybody. Past it, 155 (429). Until now it was said in the log and not applied.

### Changed

- **A request without a session where the class asks for one** (`requiresAuthentication`) answers 101 (404), as Parse Server
  does, instead of 119 (403).
- **Cloud Code:** a function that ends in 155 (a limit, or the quota of a micro-app it calls) answers 429 instead of 400.

### Fixed

- **Sessions while engine-auth is away:** a session that has to be renewed and cannot be checked answers 503 ("try again") and
  not 209, which made apps sign their users out during a restart of engine-auth.
- **PostgreSQL (FerretDB):** many first requests at the same moment were counted as a few in the rate limits, and people entering
  a new media room at once could displace each other. MongoDB was not affected.
- **PostgreSQL (FerretDB):** media rooms and presence in channels shared by several replicas failed there, and changing an object
  to a value that a unique index already has answered an internal error instead of 137.
- **`getCurrentUser` and `logoutUser` as functions** (piece `authFunctions`): since 0.16.0 the first refused every session and the
  second ended none unless it was named in the body. `syncbin login` and engine-hub sign in through them.
- **Accounts of a directory (LDAP) or made with engine-auth's CLI** get their e-mail in the `_User` profile when they first sign
  in with a password; it was left out unless they signed in with the e-mail itself.

### Security

- **MCP:** a Cloud Code function called as a tool gets the request's headers without its credentials, as over HTTP.

## [0.16.0] — 2026-12-30

### Security

- **Several replicas:** what works once, or a few times, is now counted for all of them and not in each one's memory: the
  proof of a cookie session, the internal token with `ZENITH_INTERNAL_TOKEN_ONE_TIME`, the wrong passwords of an MQTT
  device, and the attempts of password reset, e-mail and username changes, passkeys, sessions, device codes and session
  handoff. The attempts need `rateLimit.store: "mongo"`, the default in production. One server is not affected.
- **Licenses: one per customer and app.** `POST /licenses` created a second one, and revoking it left the first in force,
  so the customer kept the access. Now a second one is refused with 409 (code 137) while the customer has one that is not
  revoked, `zen licenses grant` included. A database that already holds several starts as before and nobody loses access:
  revoking or suspending any of them, by route, `/admin` or `Zen.Licenses.set`, does it to all of them.
- **Compliance:** `encryptPII` returned a field that must be encrypted in clear when there was neither the
  `fieldEncryption` piece nor Vault, and always when its value was `0`, `false` or empty. Now it throws, or encrypts it.
- **Cloud Code validators:** `fields: ["a"]`, `requireUserKeys` and a function as the validator were ignored without a word, so
  a trigger that used them was not protected. They apply now. An empty role list on a trigger refuses, as in Parse. None
  of them opens a function to users: that still takes `requireUser`, a role list or `public`.
- **`request.headers` in Cloud functions** no longer carries credentials (session token, master key, API keys,
  `Authorization`, cookies).

### Added

- **Several apps in one process** (`serveZenith`, `mountZenith`): `serveZenith([{ path: "/prod", config, cloud }, …])` serves
  each app under its path, with its database, keys and Cloud Code, as two `ParseServer` on one Express app. `mountZenith`
  gives the same as a handler, to put inside `Deno.serve`, Hono or Express. `/prod` does not catch `/production` and the
  longest path wins. Two apps with one `appId` stop the boot; two on one database are warned of.
- **PostgreSQL**, with FerretDB 2 in front: the integration tests run on it too. On a server that speaks MongoDB's protocol
  without capped or time-series collections, LiveQuery between replicas reads an ordinary collection every 250 ms and the
  series go in an ordinary one. A write that PostgreSQL undoes for a deadlock runs again. Inserts with the same value in a
  unique index go one after another in each process: PostgreSQL made them wait for each other for a long time.
- **`zen dev` and `zen compile` with several apps:** `zen.config.ts` can export the list that `serveZenith` takes. A
  different `config.port` in each app gives each its own port, also in `serveZenith`.
- **Cloud Code of one app** (`cloud` there and in `createZenithApp(config, { cloud })`): a function, or a module that exports
  one. What it registers (functions, triggers, jobs, schedules, routes, schemas, cells, micro-apps…) belongs to that app;
  what is registered outside stays shared by all.
- **Traces** (`OTLP_URL`, `OTLP_HEADERS`, `OTEL_SERVICE_NAME`): one span per request to an OpenTelemetry collector, over
  OTLP/HTTP in JSON, in the caller's trace (W3C `traceparent`), which also goes out with `Zen.Cloud.httpRequest` and the
  engine's own calls to outside URLs. By route, never by URL. Off by default.
- **`/batch` with `transaction: true`** stores every operation or none, on a MongoDB replica set; it was ignored. `afterSave`,
  events and LiveQuery wait until it is stored. Where it cannot run (one server, another database, `fieldEncryption`, class
  databases) it answers 108 before writing.
- **Queries:** `include=*`, `includeAll`, `excludeKeys`, and `keys` inside an included object (`keys=author.name`). CLP, ACL and
  protected fields of each class apply as before.
- **`request.context`** goes from `beforeSave` to `afterSave` and from `beforeDelete` to `afterDelete`, and starts with what the
  client sends (`X-Parse-Cloud-Context`, `_context`). Triggers also get `ip`, `installationId` and `headers`, and functions
  `installationId`.
- **SDK for TypeScript:** `set("author", object)` sends a Pointer, `getObject("author")` gives the object of a Pointer to `fetch()`,
  and queries have `includeAll()` and `exclude()`.
- **Runbook:** each Prometheus alert links to its section of a new page: what it means, where to look and what to do.
- **Configuration reference**, generated from `ZenithConfig`: each key with its type, and the ones that nothing reads.
- **Upgrades and support:** a page on what versions mean, how to upgrade and go back, and what the CI tests against.

### Changed

- **Several apps in one process:** `Zen.DB` and the rest of `Zen`, used outside every app, throw and ask for `Zen.App(id)`;
  they worked on the first app, or on the last one. `Zen.App(id)` and `targetAppId` run the triggers and permissions of that
  app. A server with one app is not affected.
- **Pointers:** a whole object (`{"__type": "Object", …}`) saved in a field is stored as its Pointer; it was stored whole.
- **Validators:** `type` also takes a constructor (`String`, `Date`), `options` one value, and a check that returns nothing
  accepts, as in Parse. A key Zenith does not know is said once in the log.
- **Helm chart: several replicas need shared files.** Uploaded files lived in each pod's `emptyDir`: a file sent to one replica
  was missing in the others and lost with its pod. The chart no longer renders with more than one replica unless `env` has
  `ZENITH_FILES_S3_BUCKET`, `persistence.existingClaim` names a volume or `persistence.shared` is `true`. The default is now
  one replica with autoscaling off (it was two, with autoscaling), and `helm install` warns while the files are not kept.
  **Before you upgrade** a release that ran on the default values, set one of those and your `replicaCount` or `autoscaling`.

### Fixed

- **PostgreSQL through FerretDB:** a read inside the server without an order or a limit could give a record twice when there
  were more than 101. No client query was affected: they always have a limit.
- **Media rooms with several replicas:** `participants` in `joined` could come in the order the news reached that replica.
  Now it is always the order in which they entered.
- **`webhookKey`** in the configuration is now sent to the external Cloud Code hooks, as in Parse Server. It was ignored.
- **Several apps in one process:** `Zen.Queue`, `Zen.Config` and other parts of `Zen` reached the app that booted last, from
  whichever one they were called, and credentialed CORS origins were the same for all. Each app has its own.
- **MCP under a path:** the OAuth metadata and the `WWW-Authenticate` of a customer's `/mcp` left out where the app is mounted.
- **Billing:** two simultaneous deliveries of one Stripe event ran its handlers twice. One runs them and the other gets
  409, so Stripe asks again; a handler that fails still lets it retry.
- **Migrations:** two replicas starting together could apply the same one twice. One at a time runs them, under a lease in
  the database that is renewed while it works; the others wait. `POST /zen/migrations/run` and `…/rollback` answer 409
  while any replica runs them, not only this one.
- **Jobs:** a run cut by a restart stayed `running` for ever in `_JobStatus`. A run now renews `leaseUntil` while it works,
  and one that stopped renewing it is marked `failed`. Those left by an earlier version stay as they are.
- **Helm chart, NetworkPolicy:** the services of the cluster that `env` names by URL (engine-auth, an OpenTelemetry collector,
  Redis…) are now reachable, only on their port and namespace; so are the databases in `networkPolicy.egress.redis.hosts`, the
  other replicas by gRPC, and Vault with `vault.enabled`.
- **Helm chart, `values-prod.yaml`:** it sent metrics to an `http` address, which stops the boot in production, and named
  `LOKI_PUSH_URL`, which nothing reads. Prometheus already scrapes the pods; both are now commented examples with `https`.
- The alerts and the Grafana dashboard linked to a site that does not exist.

### Removed

- **Settings that did nothing:** `javascriptKey`, `restApiKey`, `clientKey`, `enableAnonymousUsers`, `zeroTrustMode`,
  `jwtExpirationSeconds`, `rsaKeySize`, `sessionMaxAge`, `logsFolder`, `mediaLiveQuery`, `clusterSecret` and `zmqPort`. Take
  them out of your configuration: TypeScript refuses them. The SDK keeps its own `restApiKey`, which does work.
- **The tracer that did nothing:** `observability` said it exported OpenTelemetry traces, and its functions were empty.
  Gone are the `openTelemetry` option, which nothing read, the `tracer` capability, `observability.otel` and
  `telemetry.withSpan`.
- Unused social sign-in adapters that no entry point exported; the Apple one did not verify signatures. Sign-in
  goes through engine-auth, as before.
- `tools/dr-drill`, a disaster recovery script for servers that do not exist. `zen backup` and `zen restore` are the way to
  rehearse one.

## [0.15.0] — 2026-12-29

### Added

- **Mail and calendar: "connect with Google / Microsoft"** (`channelOAuth`): `POST /zen/email/channels/connect` and `…/finish`, and
  the same under `/zen/calendar` (Google). With PKCE, finished only by the person who started it; the tokens are encrypted,
  renewed by the engine and sent only to the provider's own servers. Gmail, Outlook and Google Calendar no longer need an
  adapter of yours.
- **Mail and calendar through syncbin's engines** (`channelEngines`): `mail` uses engine-mail 0.1.0 and `calendar`
  engine-calendar 0.3.0 instead of Zenith's own IMAP, SMTP and CalDAV adapters, which stay the default. A channel may go
  from one to the other without filing anything twice.
- **SMS through syncbin's engine-push** (`sms.provider: { type: "engine-push" }`, 0.1.9 or later): the service and its
  credential stay in the engine. A message that may have been sent fails with `reason: "unknown_outcome"`.
- **Business dashboard: the AI service of a customer**, on its page: service, model and key, over the new routes
  `/admin/ai/services` and `/admin/tenants/:tenantId/ai` (`tenants:read` and `tenants:manage`). The key is never shown again.

### Fixed

- **Calendar:** when a CalDAV calendar was read again from the start (the server forgot the position), a series that had
  ended was left as cancelled.

## [0.14.0] — 2026-12-29

### Added

- **Licenses:** the refusal of a customer without a license in force carries `reason: "license_required"`, in functions, routes,
  inbound routes and the error of `Zen.Cloud.run`. Code 119 also means other things, and only the text told them apart.
- **Devices:** the 209 of a computer's token that `revokeDevice` ended carries `reason: "device_revoked"`, and its text
  starts with `device_revoked:`. A token replaced by registering again, or that never existed, answers as before.
  Computers revoked before this version have no `reason`.
- **AI: each customer may bring its own service and key** (`aiConfig.tenantConnections`, over syncbin's engine-llm 0.10.0).
  `provider: "tenant"` in `Zen.AI.chat`, `stream`, `run` and `rag` uses the service of the request's customer, never the
  project's. `Zen.AI.tenants` and the master routes `/ai/tenants/…` read, set and remove it; the key is encrypted at rest,
  never comes back and is deleted with the customer. Only public `https` addresses are reached.

### Changed

- `ai_init` is asynchronous.

### Fixed

- **Workspaces:** adding the same person twice at once, or accepting two invitations at once, could leave two memberships.
- The extra fields of a `ZenithError` (such as `reason`) thrown in a Cloud function reach its caller; before, only `code`
  and `error` did.

## [0.13.0] — 2026-12-28

### Added

- **Cells: R2 buckets over the `storage` piece**, on both providers. An `r2:<NAME>` grant, or `r2:<NAME>/<prefix>` for
  some of its keys, gives a class Cloudflare's `R2Bucket`: `head`, `get` with ranges and conditions, `put` with
  conditions, metadata and checksums, `delete`, `list` with `prefix`, `cursor` and `delimiter`, and multipart uploads.
  Contents are streamed, up to `cells.maxObjectBytes` (100 MiB) per call. They need MongoDB, and each app, customer and
  bucket has its own keys. Deleting a customer with its data deletes them. Cells on workerd need the project generated
  again to use them.
- **Cells: D1 databases**, on both providers. A `d1:<NAME>` grant gives a class Cloudflare's `D1Database`: `prepare`, `bind`,
  `first`, `all`, `run`, `raw`, `batch` as one transaction and `exec`. Each database is a cell of its own for each app and
  customer, so it has one writer however many replicas call, and a write whose answer was lost is done once. Deleting a
  customer with its data deletes them.
- **Cells: workflows**, on both providers, with Cloudflare's API: `Zen.Cells.defineWorkflow()` declares a class with
  `run(event, step)`; `step.do` with retries, `step.sleep`, `step.sleepUntil` and `step.waitForEvent`; and a
  `workflow:<NAME>` grant or `Zen.Cells.workflow()` creates, reads, pauses, resumes, restarts, terminates and deletes
  instances and sends them events. After a crash an instance goes on from the last step that finished.
- **Cells: cron triggers**, `cells.crons`: each creates an instance of a workflow or calls `scheduled()` of a cell class, once
  however many replicas there are.
- **Large calls, end-to-end encryption.** `ZenithMediaRoom` and `useZenithMedia` take `e2ee: { key, worker }` in a room with a
  media server: LiveKit's own encryption, with a key of the app that never goes to Zenith or to the media server. Encrypted and
  clear do not mix in a room, and `sfu.requireE2ee` or `permissions.e2ee` in `beforeWatch` refuse whoever enters in clear.
  Zenith cannot check that a client does encrypt.
- **Large calls, recording** (`sfu.recording`, off by default). LiveKit's Egress records the room as an MP4 in the project's
  bucket (`files.s3`), and when it ends it is a file of who started it, with its ACL. For who moderates the room
  (`startRecording()`, `stopRecording()`) and the master key (`/zen/calls/:roomId/recording`, `Zen.Media`). Everybody inside is
  told (`onRecording`, `isRecording`), before publishing too. A room encrypted end to end is not recorded, nor one of a
  customer's own LiveKit.
- **Cells, `env.AI.stream`:** a cell reads the model's reply chunk by chunk, on both providers, as a `ReadableStream` it can
  iterate, send through a WebSocket or answer with. Whoever stops reading aborts the provider's call; a failure half way is a
  `CellError`; 5 minutes and 8 Mi characters at most. Generate the workerd project again to have it.
- **Cells, WebSockets past 5 minutes:** the identity of a WebSocket that a user opened from Zenith is renewed while it is open,
  after looking again at the session, the user, their roles and their customer. When one of them no longer stands, `env` says so
  and the socket is closed: 4001 without a session, 4003 for a change of roles or customer. `cells.identityMs` shortens the
  5 minutes. Generate the workerd project again to have it.
- **Cells, limits and metrics per class:** `cells.limits` caps the requests a minute that a class, or each of its cells, takes
  from Zenith (429, code 155), counted among all the replicas with `rateLimit.store: "mongo"`. `observability` publishes
  `zenith_cells_requests_total` and `zenith_cells_request_duration_seconds` by class, never by cell. CPU is not measured.

### Changed

- **Cells on `local`, `sql.exec()`:** as workerd, a query with fewer values than parameters throws instead of taking NULL for
  the rest, and `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` and `RELEASE` throw inside a transaction, which they ended
  halfway. `raw()` keeps two columns with one name.
- **Cells, KV:** deleting a customer with its data also deletes its entries, which stayed. On workerd the project has to be
  generated again first: with an older one that has KV, deleting a customer fails and says so.
- **Cells:** `env` no longer shows the engine's own namespaces (`__ZenithKV`).
- **`cells.workerd.timeoutMs`** limits, in a `fetch()` of a cell, the time until its answer starts: a streamed body may take
  longer. It used to cut the body too.
- **Client SDK:** the browser tests also run in Firefox and WebKit (`E2E_BROWSER`): offline and post-quantum keys in the CI,
  large calls by hand in Firefox.

### Fixed

- **Cells on `local`, a deadline that reached other requests:** when a cell loaded a module on its first use (the AI SDK, with
  `env.AI`), the requests that came later ran as part of that cell's call, and 5 minutes on their calls to cells with
  `cells.grants` answered 212. A request now starts with a context of its own.

### Removed

- `tests/e2e/`, four files that only tested the doubles written in them.

## [0.12.0] — 2026-12-26

### Added

- **Client SDK, `@zuccadev-labs/zenith-client/pq`:** `sessionSigner()`, the browser key of cookie sessions ready to use,
  with syncbin's `syncbin-sign` (ML-DSA-65 + Ed25519). Optional peer dependency, on JSR.
- **Client SDK, `@zuccadev-labs/zenith-client/pq/e2ee`:** `ZenithPostQuantumE2EE`, messages encrypted from device to device
  with X-Wing (X25519 + ML-KEM-768) over the server's key directory, with syncbin's `syncbin-kem`. Neither package has had an
  external audit.
- **Client SDK:** `rotate()` of a session signer may return the key of the next sign-in, and the new optional `commit(kid)` puts
  it in use once the server accepts it: a refused sign-in no longer costs the open session its key.
- **`$text`, `$containedBy` and `$geoIntersects`** in `where`, and `text`, `containedBy` and `geoIntersects` in GraphQL, with
  the answers of Parse Server 9.11.0. The first `$text` of a class makes its text index, as Parse does; `$score` works in
  `keys` and `order`. A search never tells what a protected field holds (119), and what MongoDB cannot do is a 102.
- **LiveQuery by area:** `$nearSphere`, `$within`, `$geoWithin` and `$geoIntersects`, and `$containedBy`. `$text` is a 102.
- **Refusals of the ERP say why in data.** `reason` next to `code` and `error`, and what it is about: for the lack of stock
  (`not_enough_stock`), each product with what there is and what was asked. The business dashboard tells them in the
  person's language.
- **Mail and calendar work without an adapter.** A mailbox with the provider `imap` is read by IMAP and sends by SMTP, and a
  calendar with the provider `caldav` and a `url` is read and written by CalDAV, with the `credentials` its owner gives. Always
  with TLS and the certificate checked. Only what is new is read (UIDVALIDITY and UID; `sync-token`, or `ctag` and `etag`), by pages:
  a cut neither loses nor repeats anything, and one replica at a time reads a channel. An adapter of the app for `imap` or `caldav`
  still wins. New dependencies, pinned: `imapflow` 2.15.2 (MIT) and `nodemailer` 11.1.0 (MIT-0).
- **`PUT /zen/calendar/channels/:objectId`**, for its owner: name, zone, `url`, `calendarId` and `credentials`.
- **Adapters that read by pages:** `syncMessages` for mail and `syncEvents` for calendars, from a position the engine keeps. The
  answer of a sync may carry `more`, `busy`, `removed` and `skipped`.
- **Mail:** `imapTls` and `smtpTls` in a channel; `truncated` and `rejected` in a message.
- **Business dashboard: customers and money.** Customers with their people, invitations and licences; plans; usage by
  month with its CSV, for all or for one customer; and Stripe subscriptions. By the permissions that already existed.
- **Business dashboard: people and security.** Who has an account and where it is open, by browser and system, and closing
  it; roles made with boxes; and what the team has done, with filters and each signature checked.
- **Business dashboard: automation, messages and community.** Automations of the CRM written with a form (a task or a
  notice for somebody of the team), the runs of the workflows, push messages to everybody or to a saved audience, the
  blog and the forum, paid access given by hand, and the workspaces. New permissions `automation:read`,
  `automation:manage`, `push:read`, `push:send` (no pattern such as `*:send` gives it), `community:read`,
  `community:manage`, `workspaces:read` and `workspaces:manage`, in the base role `admin` of new projects.
- **`/admin/automations`, `/admin/workflows`, `/admin/push`, `/admin/community` and `/admin/workspaces`**, by permission.
- **Business dashboard: the server.** Whether it works, what it answers and what fails, its background jobs and its log, over
  `/admin/system/…` and `/admin/logs`. New permissions `system:read`, `system:manage` (try a failed job again, run a
  scheduled one now) and `logs:read` (no pattern such as `*:read` gives it), in the base role `admin` of new projects.
- **Business dashboard: warehouses.** Create, rename and switch off warehouses; what each one has and where each product is;
  taking units from one to another; the movements of the stock with their filters; and the warehouse of an order, a
  purchase and a change by hand.
- **A notice sent by an automation says what record it is about** (`targetClassName`, `targetId`).
- **`GET /admin/audit`** (new permission `audit:read`, in the base role `admin`; a pattern such as `*:read` does not give
  it). With the `compliance` piece, what is changed through `/admin`, and what is refused to somebody of the team, is a
  signed entry of `_AuditLog`: until now nothing was written there unless Cloud Code did it.
  `compliance.verifyAudit(entry)` says whether an entry is as it was signed.
- **`GET /admin/roles/:role/users`**, by pages, **`GET /admin/users/:userId/roles`**, and `GET /admin/roles?users=0`: how
  many people each role has, all it gives, and whether the caller may change it.
- **`/admin` for the operator's team:** the role of a customer's member and its invitations
  (`/admin/tenants/:id/members/:userId`, `/admin/tenants/:id/invitations`); **erasing a customer**
  (`POST /admin/tenants/:id/erase`), only once it is suspended and with its name in the body; and subscriptions
  (`/admin/billing/*`: list, prices, people, subscribe, cancel at the end of the period, invoices). `tenants:manage` now
  also erases a suspended customer: look at who holds it.
- **One subscription at a time for each person:** two requests at once, on any replica, charge once; the other is a 409.
- **Names in the lists:** `/licenses` and `/metering/usage` answer `names`, what each customer is called. Usage takes
  `by` (only those breakdowns) and its CSV, `tenantId`.
- **Billing adapters** may list prices and a customer's subscriptions, and cancel one (`listPrices`, `listSubscriptions`,
  `cancelSubscription`); the mirror keeps `cancelAtPeriodEnd`.
- **`Zen.Automation.registerAction` and `Zen.Workflows.define`** in Cloud Code, with `zen dev` and in the binary of `zen compile`:
  actions of your own for the rules, run as the server, and workflows written in the code. A workflow the engine does not
  accept stops the boot.
- **`Zen.Cache`, `Zen.Resilience.execute` and `Zen.Compliance.recordAudit`** in Cloud Code, without a `main.ts`.
- **ERP warehouses.** `/zen/erp/warehouses`, the stock of each product in each one, transfers between two
  (`POST /zen/erp/products/:objectId/transfer`) that neither lose nor double a unit with many at once or a server that dies
  half way, and orders that say which `warehouse` they leave from or come into. `stockQty` is still the total. A project
  without warehouses changes nothing; with the first one, all the stock there was is in the main one.
- **Stock movements** (`GET /zen/erp/inventory/movements`): what came in and went out, from where to where, who, when and why,
  with the counts by hand (`POST /zen/erp/products/:objectId/stock`), which had no route of their own.
- **Warehouses for the operator's team:** `/admin/erp/warehouses`, what each one has, transfers and `/admin/erp/movements`, with
  the permissions `erp:read` and `erp:manage`.

### Changed

- **Polygons are stored as GeoJSON**, and read back closed, as Parse does. Migration `004_polygons_as_geojson` converts the ones
  there are, once, at boot. One that is not a polygon is a 111. Code that reads them straight from MongoDB sees the new form.
- **Every message of the ERP, the custom objects, the CSV import, the workspaces and the automations is in English**, as the
  rest of the engine. Some were in Spanish. Their codes and statuses are the same; an app that compared the text has to
  look at `code` or `reason`.
- **An event that repeats counts each time it happens**: in the conflicts, and in a list with a range, where it comes once with its
  `occurrences`. Until now only its first date did. New series keep their hour when the clocks change (`timezone` of their channel),
  and the iCal feed says it with its `VTIMEZONE` and `EXDATE`. The work of one request has a limit, that 2,000 series over a year do
  not reach; past it the answer says `incomplete`, and a conflict check never says that the time is free.
- **Syncing a channel that is already being synced** answers `busy: true` and does nothing, instead of reading it twice.
- **An `imap` channel without `imapHost` or `credentials`** answers 400 instead of 501, where the app has no adapter for it.
- **`messageCount` of a thread** also counts what is sent into it, `lastSyncAt` is when the sync started, and a link to the CRM made
  by hand is not undone by a sync.
- **A `url`, `imapHost` or `smtpHost` written with the master key** may be private, but never the metadata address of a cloud.
- **An order is `fulfilling` while its products move**, and cannot be changed meanwhile. A change of an order that somebody
  moved at the same time is a 409, also with the master key. Update every replica before you fulfil orders: the earlier version
  does not know this status. Orders that were cut before this version are not repaired; guide 65 has the query that finds them.
- **Roles that already exist are not touched.** Add `audit:read` to an `admin` role made by an earlier version, and
  `automation:*`, `push:*`, `community:*`, `workspaces:*`, `system:*` and `logs:read` for the new areas. A `superadmin` has to do it.
- **Signature of the audit trail:** over the fields in a fixed order, so that a database that changes it does not spoil
  them. The entries signed before are still valid.
- **Dashboards:** Zenith knows a session opened from a dashboard by the person's browser.
- **Deleting a customer revokes its licences**, and a customer needs a name of 1 to 200 characters (400 otherwise).
- **`GET /admin/users` takes `q`**, a text looked for in the name and the email, and an order by one of its four fields.
  A `where`, `include` or `keys` is now a 400.
- **Peer-to-peer media rooms check who may stay.** Every 10 seconds, whoever has no session any more is taken out (4001), and
  so is whoever is no longer a member of the room's customer, or whose customer is suspended (4003). They used to stay until
  they left. A database that does not answer takes out nobody. An access token of engine-auth has no session in Zenith: its
  owner leaves when it expires, unless the client sends the next one, as the SDK now does in these rooms too.

### Fixed

- **SurrealDB ignored a query operator it does not have**, and answered objects that did not match. It is a 102.
- **LiveQuery never matched `$geoWithin`**, without an error.
- **The extra fields of an error were lost in the routes of the pieces**: a `ZenithError` with `reason` or other data of its
  own answered only `code` and `error`.
- **An account with too many wrong passwords answers 155**, with its 429, as every other limit. It answered 100 (no
  connection), so an app could say that the server was down.
- **A 500 instead of a 409 when several requests ask at once for something done once** (a subscription, an invoice): if the
  first one had just finished, the others failed. Nothing was done twice.
- **Calls through a media server:** a failure of engine-auth, or a cookie session whose token had just expired, could take a
  member out with their session still alive.
- **`_Session` has indexes.** Every request with a session looked for its token through all the sessions of the app.
- **A job that failed could say its last message instead of its error** in `_JobStatus`, when the message was still being stored.
- **An order whose server died half way** stayed `fulfilled` with some of its products not moved. Now another replica, or the
  same server when it is back, ends it by itself, forwards or giving back, and no product moves twice.
- **An order with not enough stock** is refused before any product is touched, instead of taking units and giving them back.
- **`wonAt` and `lostAt`** are set on the deals that a CSV brings already won or lost: the date of the file, its
  `closeDate` if it has passed, or the moment of the import.

### Security

- **Somebody with `users:manage` could close the sessions of whoever holds more permissions**, a `superadmin` included.
  `POST /admin/users/:id/sessions/revoke` and `DELETE /admin/users/:id/sessions/:sid` now answer 403.
- **A role could be handed out by somebody with fewer permissions** when it took them from another role (its place in the
  `roles` of that one). What it inherits now counts, in `/admin/roles`.
- **The last person who manages the roles stays.** Taking the role away from them, unticking `roles:manage` or deleting
  the role is a 409.
- **`users:read` could ask about what it does not show.** The `where` of `GET /admin/users` ran with the authority of
  the master key, so a filter told whether a hidden field, or a record of another class, matched. It no longer
  takes `where`, `include` or `keys`: a 400.

## [0.11.0] — 2026-12-25

### Added

- **`Zen.Queue`, `Zen.Email` and `Zen.Calendar`** in Cloud Code: register the workers of the queue and the adapters of mail
  and calendar, enqueue a job and read a channel from a scheduled one, with `zen dev` and in the binary of `zen compile`. A
  worker also gets `{ jobId, attempt }`.
- **Business dashboard: content.** Entries with drafts, languages, versions, dates and a link to share a draft; a library
  of files; and the types, made without seeing a name of the code. By the `cms:*` permissions, for the project's own
  content. The panel of the engine (`/zen/cms/panel`) stays, for the editors of a customer.
- **CMS: a library of files** (`/zen/cms/media`) that the editors of a project, or of a customer, share: a file whoever
  can write it puts there can be used by the others in their entries, with a title, search and paging. One in use is not
  deleted. The entries and versions of the project also carry the names of who wrote and published them (`names`).
- **Calls of more than 16 people:** the `mediaSfu` piece (off by default) sends the rooms of `/media/:roomId` through a
  LiveKit that the project runs or hires, or through each customer's own. Zenith decides who enters and signs a
  one-minute token for that room; removing or muting somebody, closing a room, ending a session or a membership takes
  effect in LiveKit too, on any replica. `Zen.Media`, master routes, moderation from the SDK, signed webhooks and the
  seconds of each person in `metering` (`units`). Another media server can be plugged in with `SfuProvider`. End-to-end
  encryption is refused in these rooms.
- **Client SDK:** rooms with a media server work with the same calls once `@zuccadev-labs/zenith-client/livekit` is
  imported (`livekit-client` is an optional peer dependency). New: `setRemoteQuality`, `removeParticipant`,
  `muteParticipant`, `closeRoom`, and the signal `closed`.
- **The operator's CRM and ERP by permission.** With the `admin` piece on, `/admin/crm/*` (`crm:read`, `crm:manage`)
  and `/admin/erp/*` (`erp:read`, `erp:manage`) open the records of every owner to the operator's team, without the
  master key: contacts, companies, leads, deals and activities; products, stock, suppliers, orders and invoices.
  Employees need `employees:read` or `employees:manage`, that a pattern such as `*:read` does not give. Stock, the
  state of an order and the payment of an invoice change only through their own route, and each ERP change leaves an
  `ERP_Audit` record. New installs get these permissions in the base role `admin`; an existing role is not changed,
  but a role with `*:read` (the base `viewer`) now reads the CRM and the ERP, salaries aside.
- **CRM**: routes for companies (`/zen/crm/accounts`) and activities (`/zen/crm/activities`), and totals per currency
  in the pipeline summary (`totals`; `deals=0` leaves the deals out).
- **ERP**: suppliers, orders linked to a company or a supplier, invoices to a company or an order, `count=1` in the
  lists. Fulfilling a purchase now adds what was bought to the stock; it used to take it out.
- **Paging** (`limit`, `skip`, `count=1`) in `/tenants` (also `q` and `status`), `/licenses` and `/zen/tasks`.
- **`GET /admin/me`** lists the pieces that are on (`pieces`).
- **OpenAPI: every route says what it answers.** The 158 operations that answered `2XX` without a schema (IoT, time series,
  workflows, automation, agents, AI, vectors, search, queue, cells, metering, MCP, GraphQL, compliance, the ones of
  `/admin`…) have the schema of what they return, checked against real answers. A new route that does not say it fails a
  test. Corrected on the way: `/zen/export/:className` answers `{results}`, not a list; `lastSeenAt` of a session is a Parse date; the
  limits of a license may be the app's own settings; `/files` answers 206 and 304; the 401 of `/iot/mqtt/*` has a `code`.
- **Sessions: the device.** `GET /account/sessions` says the browser and the system each session was opened from
  (`device: {browser?, system?}`). Only those two words are stored: neither the `User-Agent` nor the IP address.
- **`/account` errors: `reason`.** Every error of these routes carries a word that does not change, for an interface to
  translate; codes and messages are the ones they were (`docs/users/18-errores.md`).
- **Notifications in the user's language.** "New task assigned to you" and the mentions are in the `locale` of the user's
  profile, the one of their last device, or the project's (`notifications.language`, `es` by default). Texts in Spanish
  and English.
- **Guides for the pieces that only had a reference page** (`docs/users/65` to `70`): CRM and ERP, team work, custom objects
  and CSV, mail and calendar, blog and forum, and queue, cache, circuit breaker and audit log. Every example has been run.
- **Guide for React Native and Expo** (`docs/users/56-react-native.md`).
- **Client SDK, offline** (`@zuccadev-labs/zenith-client/offline`): `pin`, `unpin` and `query` on the device;
  `saveEventually` and `destroyEventually`, a queue that survives a reload and goes out in order, once, from one tab at
  a time; new objects and the pointers between them; `conflict` to choose what happens with a newer version on the
  server; `find()`, which answers with what is stored first; and `follow()`, which keeps a query stored with a live
  query. IndexedDB, React Native's AsyncStorage, memory or a store of your own. Each user's data is separate and
  signing out erases it.
- **Guides for Android, iOS and Flutter** with Parse's own SDKs (`docs/users/57` to `59`).
- **GraphQL: Parse Server's typed schema.** `/graphql` serves, next to the generic operations, the types, queries, Relay
  connections, filters and mutations that Parse Server 9 builds from the classes, plus sign-up and sign-in, files, Cloud
  Code functions, class schemas and config. Same CLP, ACL and limits as REST. Without a session it takes one sign-in
  mutation and nothing else. On by default; `graphql.parseSchema: false` leaves only the generic operations.
- **`zen types`:** the TypeScript types of the classes of a server (fields, required ones, pointers and relations with their
  class), always the same bytes for the same classes, with `--check` for a pipeline. In the SDK, `ZenithObject<Fields>` and
  `ZenithQuery<Post>` check names and values; without types both take anything, as before.
- **`zen backup` and `zen restore`:** a whole app (schemas with CLP and indexes, rows, relations, roles, parameters and
  files) in one folder, with a SHA-256 of every part and optional AES-256-GCM (`ZENITH_BACKUP_KEY`). A restore refuses an app
  with data unless `--merge`, compares every row and file at the end, and both go on after a cut. Sessions, keys and secrets
  stay out, and the command says so. New piece `backup` (master key only, on by default), and `@zuccadev-labs/zenith/backup`
  with `openBlocks` to read an encrypted backup.
- **OpenAPI: the body of every route that writes.** 193 of the 235 POST and PUT routes said nothing about the body they
  read; now each one describes its fields, taken from the rules that check it where there are such rules, or says it
  reads none (`x-zenith-no-body`). A test refuses a new route that does neither. The reference shows inner fields and
  curl examples with what each route requires.
- **OpenAPI: what the routes answer.** No route said it, and the document gave each method an invented answer. Now 349 of
  the 507 operations describe theirs, with the status they really use; the other 158 say `2XX` with no schema. A test
  refuses a new route that does not say what it answers.
- **Business dashboard** (`zenith-dashboard-admin/`): the team signs in with their own Zenith account (password, second
  factor, passkeys) and sees customers, licences, usage, people, opportunities, tasks and notifications according to
  their role. There is no master key in it: every request goes as that person and Zenith decides.
- **Sales and operations in the business dashboard:** opportunities on a board by stage or in a list, leads, contacts,
  companies and activities with their history; orders, invoices, products with their stock, suppliers and employees.
  Search, filters, order and pages are Zenith's; lists go out to CSV, and some come in from it. Each list shows only with
  its permission and its piece on.
- **ERP: consecutive numbers.** On MongoDB, invoices and orders take the next number of their series (`ErpSeries`:
  prefix, first number, digits), with no gaps or repeats on several replicas. `GET`/`POST /admin/erp/series` and
  `PUT /admin/erp/series/:objectId` manage them. Existing numbers do not change; other databases keep the old ones.
- **ERP: part payments and refunds.** `POST /admin/erp/invoices/:objectId/payment` takes an `amount`; new
  `POST …/refund` and `GET …/payments`. Invoices answer `paidAmount`, `refundedAmount` and `pendingAmount`. Two payments
  at once never go over the total, nor a refund over what was paid; each leaves its `Payment` and its `ERP_Audit`.
- **`GET /admin/erp/products?low=1`:** only the products at or under their minimum, filtered by MongoDB.
- **Parse Dashboard's scripts, filters, views and charts, whole, in the dashboard:** scripts per field with a
  `validator`, `selectedField`, `executionBatchSize` and forms (`ScriptResponse`); filters through a class that points to
  the open one or that it points to, `unique`, and the constraints and relative dates of a Parse Dashboard configuration;
  views from a Cloud Code function, with a text or a file to ask for, a counter, and `Link`, `Image` and `Video` cells;
  charts of the rows on screen, with calculated values and formulas.
- **The dashboard's import with Parse Dashboard's options** (new ids, skip or refuse rows already there, create the
  missing columns, stop at the first error) **and its whole information panel:** images, video, audio, buttons, nested
  panels, styles, several rows at a time, prefetching and automatic scroll. A button calls this app's Zenith or a host of
  `apps[].actionHosts`; none by default.
- **The dashboard's settings in Zenith** (`apps[].config.className`, `config.editors`): views, filters and charts for the
  whole team and each operator's columns and shortcuts, in a class closed to the app's clients and in the rows Parse
  Dashboard writes. Each row is signed with a key made from `cookieSessionSecret`, which it needs, and one the dashboard
  did not write is not used until an editor reviews it. Without `config.className` they stay in the browser.
- **More of Parse Dashboard in the dashboard:** the configuration as a module, with `masterKey` as a function and
  `masterKeyTtl`; columns fixed up to the chosen one; the field that stands for a pointer; keyboard shortcuts to change;
  class preferences to export; and colours per app. Its `PARSE_DASHBOARD_*` variables work too. A form with changes asks before it closes.
- **`apps[].captcha`** in the dashboard (`provider`, `siteKey`): the widget of Turnstile, hCaptcha or reCAPTCHA when Zenith
  asks for a CAPTCHA to browse as a user. It runs in a frame, the only page whose policy opens to the provider. The
  business dashboard takes it too, for its sign-in.
- **`apps[].mediaHosts`** in the dashboard: the hosts whose images, video and audio it may show. None by default; the
  page's policy opens to them only for whoever is signed in and sees that app.
- **Cells: the same bindings on both providers.** `cells.grants` says what each cell class gets from Zenith: `env.DB`
  (`Zen.DB` as the caller), `env.AI`, `env.FUNCTIONS`, `env.AGENT_RUNTIME`, KV and queues. On workerd they come back to
  Zenith through `POST /zen/cells/bindings`, with a credential signed for one call, class, customer and user, and a write
  that is asked again is done once. `generateWorkerdProject` takes `grants`, `zenithURL` and `agentSessions`.
- **WebSockets with a cell** from `Zen.Cells`, on both providers: `ctx.upgradeWebSocket(request)` in the cell, and
  `response.webSocket` for the caller.

### Changed

- **The peer-to-peer rooms of `/media/:roomId` are of each customer.** With the `multiTenant` piece on, a `join` with
  `tenantId` (the client SDK sends the active one) needs a member of that customer, and it active; the same room id of
  two customers is two rooms. `beforeWatch`, `beforePublish` and `onStreamEvent` get the `tenantId`. Without it, or
  without the piece, nothing changes.
- **`/zen/cells`: `code` is Parse's number** and the word it carried (`not_found`, `remote`…) goes in `reason`. Neither `zen` nor
  the SDK read it. `CellError.code`, in the code, is still the word.
- **Cells on workerd:** generate the project again. RPC now carries dates, bytes, `Map`, `Set` and `bigint`, and the code
  of an error.
- **Cells KV has one space per customer.** Entries that a request of a customer wrote before are in the space without a
  customer, which that customer no longer reads.
- **Queue consumers of cells:** a `Zen.Cells.consume` handler runs as the server in the customer that sent the
  message (`message.tenantId`).
- **ERP invoices on MongoDB have no number until they are sent.** It used to come with the draft, from the date. A
  number the caller gives is kept.
- **ERP `Payment` with the master key** counts towards the invoice: it is paid when its payments reach the total, and one
  payment over what is pending does not count for more.
- **CRM pipeline summary:** each stage brings its newest 100 deals; `count` and the totals are still of all of them. The
  database adds them up, and also pages `/zen/tasks`, which used to be read whole.
- **Client SDK: `ZenithMediaRoom.join()` settles when the room answers.** It resolves once inside and rejects with the
  server's reason; it used to resolve when the socket opened. A socket closed because the session ended, the person was
  taken out or joined from another tab no longer reconnects by itself.
- **`GET /metering/usage.csv` has a last column, `units`.**

### Security

- **Credentials of mailboxes and calendars, encrypted at rest** with `ZENITH_CHANNEL_SECRETS_KEY` (32 characters or more, the
  same in every replica). Those already stored are encrypted when the engine starts with the key, or when the channel is
  used. Without the key, production refuses to store them (503). An adapter's error is kept and logged without them.
- **Cells ran as somebody else.** On the `local` provider, calls that reached a cell together all ran as the user of the
  first one, and an alarm ran as the user who set it. Each call now runs as its caller, and an alarm as the server in the
  customer of the call that set it.

### Fixed

- **Live notifications with several replicas** reach the user connected to another one, with the same fan-out as LiveQuery
  (`liveQuery.fanout: "mongo"`).
- **`Zen.Agents.registerAgent` and `registerTool` at load** stopped a binary of `zen compile` from starting: Cloud Code runs
  there before the engine.
- **`wonAt` and `lostAt` of a deal** are written when it enters `won` or `lost`, and removed when it goes back. Nobody wrote them.
- **Errors without a code:** the 404 of `/cache/:key` is a 101, and a script that fails in `/runner/execute`, a 141.
  `/cache/:key` decodes the key: one with `/`, `:` or spaces could not be read or deleted.
- **`/schemas` and GraphQL** show the fields of the classes of `emailSync`, `calendarSync`, `iot` and `automation`: they came
  without their type, and GraphQL left them out.
- **`Zen.Cloud.beforePublish` changing `request.sdp`** had no effect: the other member got the original description.
- **Custom objects check what they hold.** The class of a custom object had types Parse does not know (`Currency`, `Select`…), a
  required field was not required and a pointer lost its class: a record with anything in it was accepted. Now the class
  has Parse's types (111 and 142). Creating one over an existing class is refused: it replaced its fields and opened its
  permissions. Every instance sees the objects the others create, and a failure to change the class is no longer hidden.
- **CSV import writes records the CRM and the ERP can use.** Numbers, dates and pointers were stored as text, the columns of
  a product were not the ones the ERP reads (`price`, `stock`), and nobody could read what was imported. Each cell now has the
  type of its field, the fields and required ones are those of the class, an unknown column is a 142, and the owner has
  the record.
- **Mail synchronization does not file the same message twice** (by its `messageId`).
- **Two bookings of one calendar slot at once:** only one gets it, and one the provider refuses leaves the slot free.
- **ScyllaDB adapter, on a real node.** Every plain write failed there (`page.rows is not iterable`). Creating a row with a
  repeated id overwrote the one there, and updating one that does not exist created it half empty: now 11000 and nothing.
  A filter it cannot do (`null`, `$exists`, `$ne`, `$or`…) answers 102, where searching for `null` found nothing without
  saying so, and a value that does not fit its column answers 111 instead of being cut. The main database is still MongoDB:
  the user guides no longer suggest otherwise.
- **`emailSync` and `calendarSync` no longer say they did what they did not.** Without an adapter for the provider, sending a
  message or synchronizing answers 501 (it stored the message as sent, or `synced: 0`); when the provider fails, 502, and
  the message or the event is not stored.
- **The client SDK installs in a project with any React 19.** It asked for 19.3.1 or later, and Expo 58 fixes 19.3.0: `npm
  install` stopped with `ERESOLVE`.
- **Queries and deletes of Parse's Android and Apple SDKs.** They send them as a `POST` with the real method in `_method`:
  Zenith answered 105 (`Invalid field name: "_method"`) or 404. It now runs the method they mean.
- **Sign-up from Parse's Flutter and Dart SDKs.** They post to `/classes/_User`, which answered 403. Without the master
  key it is now a sign-up, under the same limits as `POST /users`. The installations of their desktop apps (`Linux`,
  `MacOS`, `Windows`) are accepted too.
- **A device whose installation was deleted on the server** can register again: Parse's mobile SDKs send the old `ACL`
  with it, which was refused with 403. It is ignored, and the server sets the new one.
- **Client SDK in React Native:** `ZenithInstallation` no longer needs `crypto.randomUUID`, which a page without HTTPS
  does not have either.
- **Subqueries on a Relation:** `$inQuery` and `$notInQuery` on a Relation field look at its members. Before, the first
  matched no object and the second matched all of them.
- **CAPTCHA:** a name in `captcha.functions` that is no function's protected nothing and nobody knew. The boot now says it.

## [0.10.0] — 2026-12-25

**Before you upgrade:** passwords older versions kept in `_User` are deleted at boot (accounts live in engine-auth and are
not touched). `Zen.Shell` and `/shell/exec` only run the listed commands, and commands that read files need `shell.roots`.
A node with `grpc` in its topology opens port 50051 and needs certificates in production. `/ai/chat` has one answer
shape, a failed workflow step stops its run, and `/push` without engine-push answers 503.

### Added

- **Writes that run once:** `POST`, `PUT` and `DELETE` on `/classes` with `Zen-Request-Id` (or Parse's
  `X-Parse-Request-Id`) are applied once across replicas. A repeat answers 159 (`Duplicate request`), as Parse Server,
  plus `result` with the `objectId` and dates of the first one. Remembered 30 days; `idempotency` in the app's
  configuration changes it or turns it off.
- **`Zen-If-Updated-At`:** a `PUT` or `DELETE` over an object that changed since is refused with 409 and code 650
  (`OBJECT_CHANGED`) instead of overwriting it.
- **`sms`: text messages from Cloud Code** (off by default): `Zen.SMS.send({ to, text })`, through Twilio, an HTTP endpoint
  of the project's own or an object with `send`. Only the calling prefixes in `sms.countries` are open, each with its
  messages per day, and a number gets 5 an hour and 10 a day unless `sms.perNumber` says otherwise. Replicas share the
  counts, which hold a hash of the number.
- **`captcha`: Turnstile, hCaptcha or reCAPTCHA** (off by default) on sign-up, sign-in, password reset, the verification
  e-mail and the Cloud Code functions the project names. The answer travels in `Zen-Captcha-Token` and is checked on the
  server: site, action, score and single use across replicas. `onUnavailable` says what happens when the provider does
  not respond. A refusal is the new code 450 (`CAPTCHA_FAILED`). In the SDK, `captchaToken` on `signUp`, `logIn`,
  `logInWith`, `requestPasswordReset`, `requestEmailVerification` and `ZenithCloud.run`.
- **`push`: scheduled and expiring pushes** (`push_time`, `expiration_time`, `expiration_interval`), kept in
  `_PushStatus` with their counts and reasons, sent once across replicas and resumed after a restart; `badge` and
  languages (`alert-es`) as Parse; `/push_audiences` as Parse; and `/push_statuses` to list, read and cancel them.
- **`workflow`: an HTTP trigger that works** (`POST /workflow-hooks/:path`, with the workflow's own token and
  `Idempotency-Key`), conditions per step (`when`), `continueOnError`, and routes to list, change, delete and read the
  history of the workflows.
- **Developer's dashboard** (`zenith-dashboard-dev/`), configured like Parse Dashboard: classes, rows, every Parse type,
  relations, schema, class permissions, CSV and JSON, and browsing as a user. The master key stays in the dashboard's
  own server.
- **The dashboard's other sections:** Cloud Code (functions, jobs and their schedules, hooks), logs, Config with its
  earlier values, a class's indexes, a REST, GraphQL and JavaScript console, push with audiences, a user's sessions and
  a review of what your permissions leave open, with Zenith's own `/security` report. It shows only what `/serverInfo`
  announces.
- **What only Zenith has, in the dashboard:** health and live traffic, pieces on and off, API keys, webhook endpoints and
  their deliveries, automations, queue, migrations, cells, rate limits, field encryption, audit, customers, licences and
  usage. Each section shows only when its piece is on.
- **Views, scripts and an assistant in the dashboard:** a question about a class as a table or a chart, Parse Dashboard's
  `scripts` and `infoPanel`, and a model that knows your classes' names and types but not your data.
- **A data agent in the dashboard** (`apps[].agent: true`, off by default): the assistant reads rows and proposes changes,
  and each one waits for you to accept it on screen, with the exact request and how many objects it touches.
- **Job schedules over HTTP, as Parse Server's dashboard uses them:** `GET`, `POST`, `PUT` and `DELETE
  /cloud_code/jobs`, and `GET /cloud_code/jobs/data`, over `_JobSchedule`. The engine runs them itself, once across
  replicas. Also `POST /cloud_code/jobs/:id/run` and `GET /cloud_code/jobs/status`, the runs with their params, message,
  start and finish.
- **`Zen.Cloud.schedule` takes any five-field cron expression** and a `timezone` for `cron` and `at`.
- **`Zen.VectorDB`** (`vectordb` piece): `embed`, `createCollection`, `upsert`, `search` and `delete` from Cloud Code. A
  search runs as the request's user: only the vectors of its customer whose ACL lets it read.
- **`vectordb.store`:** the vectors in Qdrant or SurrealDB 3 instead of the project's MongoDB. New routes list and delete
  collections and delete a vector; `upsert` also takes a `text` to embed, an `ACL` and a `tenantId`.
- **Feature flags** (`/zen/flags`), stored per app and changed at runtime: on or off, a percentage that is stable per
  user, and targeting by user, role, segment or beta channel. `GET /flags` (public) and `ZenithFlags` in the SDK answer
  the caller's, never the rules; `Zen.Flags` reads them in Cloud Code. The fixed list of the `featureflags` piece
  (`FEATURE_FLAGS`, `isEnabled`, `setOverride`) stays exported and is deprecated.
- **Channels and presence over the LiveQuery socket:** messages between connected clients, and who is there, the same on
  every replica. Closed until `Zen.Channels.define(pattern, { join, broadcast, presence })` says who may use them; the
  server sends with `Zen.Channels.broadcast` or `POST /zen/channels/broadcast`. In the SDK, `LiveQueryClient.channel()`.
- **Alert rules for devices:** `/iot/rules` and `GET /iot/alerts`. An alert opens with the first reading that meets a
  rule and resolves with the first that does not, once across replicas. It notifies the users in `notify` and emits
  `iot.alert` and `iot.alert.resolved`, which automations can listen to.
- **`POST /iot/mqtt/message`** takes telemetry from an MQTT broker's HTTP action. With the `timeseries` piece on, each
  measurement is also a point of a series.
- **Events go to a real Kafka** with `events: { kafka: { brokers, topic, names, tls, sasl } }`. They wait in `_Event`
  until the brokers have them, through outages and restarts (at least once). `consume` turns the messages of other
  topics into `kafka.<topic>` events, read by one replica. Off unless configured.
- **`Zen.AI`** (`ai` piece): `chat`, `stream`, `run` (runs the tools the model asks for), `rag` and `embed` from Cloud
  Code, with Claude, OpenAI, Gemini or any server with OpenAI's API. Providers are named in `aiConfig.providers`, with
  their keys in the environment; a missing key stops the boot. `GET /ai/providers` lists them, and `/ai/chat` streams
  with `stream: true`.
- **A limit of model calls per user** (`aiConfig.limits`): 20 per minute by default, and per day if you set it.
- **Read-only master access:** `readonly: true` in `mintInternalToken` and `signInternalToken`, and Parse's
  `readOnlyMasterKey`, under the master key's own loopback rules. It writes nothing (403, code 119, also inside `/batch`
  and GraphQL) and reads no secrets: fields named as one, those declared `sensitive` and every header value come redacted
  and cannot be queried, file links are not signed, and the engine's own classes stay closed. A route declares
  `readOnly` to be reached by it; `Zen.API.defineRoute` takes the same option.
- **`beforeFind` and `afterFind` get `readOnly: true`** when the request may write nothing.
- **`GET /serverInfo` says what the server runs with,** under `zenith`: version, every piece (loaded, on or off), the
  settings a panel needs and the limits in force. Parse's `features` follow the pieces as they are turned on and off, and
  `settings.securityCheck` is there.
- **Pointer permissions in a CLP,** as in Parse: `readUserFields`, `writeUserFields` and `pointerFields` in each
  operation open it only on the objects whose pointer names the user. In `/classes`, `include`, subqueries, relations,
  `/batch`, GraphQL, export, search, LiveQuery and `Zen.DB` as the user. Before, these keys were stored and ignored, so an
  operation closed to everyone else was closed to them too. A list that names a field that cannot hold users is a 107. An
  operation with `requiresAuthentication` and pointer fields now needs both, where it let in anyone signed in.
- **Whole classes in and out** (piece `csv`, master access): `POST /zen/import/:className` takes up to 1000 rows as JSON,
  NDJSON or CSV, keeps their `objectId`, `createdAt` and `updatedAt`, and answers one result per row; `mode=overwrite`,
  `dryRun` and `triggers` are options. `GET /zen/export/:className` streams a class of any size as NDJSON, CSV or JSON,
  with `where` and `keys`, one page in memory at a time.
- **`GET /scriptlog`, as in Parse,** with `level`, `from`, `until`, `size`, `order` and a text `search`. The log now holds
  what Cloud Code writes with `console.*` and `Zen.Logger`, not only the engine's logger, and secrets are redacted before
  an entry is kept. `logs: { store: true, ttlDays, level }` keeps it in MongoDB: it survives a restart and covers every
  replica. `/zen/logs` takes `until` and `search` too.
- **`GET /security`, Parse's security report,** with `security: { enableCheck: true }`: weak or exposed master keys, client
  class creation, development mode, HTTPS and trusted proxies, the database's password and encryption, the bootstrap API
  key, classes anyone can write, secret-looking fields left in the clear and public files. `enableCheckLog` writes what
  fails to the log at boot.
- **`GET /zen/cloud-code` lists what Cloud Code registers:** functions with who may call them and their params, triggers,
  jobs, schedules and routes. With `cloudCodeSource: true`, `/zen/cloud-code/files` and `/zen/cloud-code/file` read the
  source under `cloudCodePath`, to master access only; a compiled binary says it does not carry it.
- **`GET /schemas/:className/indexes` lists the indexes a class really has** in the database, with their options, which ones
  the schema declares, and the declared ones that are missing.
- **Files in any S3 server** (`files.s3`, or `ZENITH_FILES_S3_*`): AWS S3, Cloudflare R2, MinIO, RustFS. Path style or
  virtual host, region, a prefix per app and credentials from the environment. Files uploaded before are still read from
  the directory. If the bucket fails, uploads and downloads answer 503 with code 130.
- **`request.stream()` in `beforeSaveFile`**, with `fileSize`: the content of a file of any size without loading it.
- **Resumable uploads** (`/zen/uploads`, tus 1.0.0 with creation, expiration and termination; `files.resumable`): a large
  file goes on from the last byte after a cut, a restart or on another replica, on disk or S3. Same policy, permissions and
  file triggers as an ordinary upload, with a limit of unfinished uploads and cleaning of abandoned ones. In the SDK,
  `ZenithUpload` with progress, pause, resume and cancel; `ZenithError.status` gives the HTTP status.
- **`images` piece** (off by default): `?width=`, `height`, `fit`, `quality` and `format` on any URL that downloads an
  image give it resized, cropped or as WebP, AVIF, JPEG or PNG. Made once, kept with the files and purged from the CDN with
  the original. Only listed sizes and qualities, with limits of pixels, bytes and time. In the SDK, `ZenithFile.imageUrl`.
- **`GET /zen/files` and `DELETE /zen/files/:filename`:** a user or an API key lists what it uploaded, and deletes a file its
  ACL lets it write. Before, only the master key could. In the SDK, `ZenithFile.list` and `ZenithFile.delete`.
- **`Zen.Agents`** (`agents` piece): your own agents and tools from Cloud Code, run as the request's user and within
  its limit of model calls. `DELETE /agents/:name` deletes a stored agent, and `GET /agents` gives the definitions.
- **The automation action `run_agent` acts as the user whose write fired the rule,** with its permissions and its limit
  of model calls; without a user it reads only what is public. It acted as the server over a text anyone may have
  written. Full access is the rule's choice (`asMaster: true`), it notifies only the people the rule names, and a rule
  runs its agent 60 times an hour at most (`maxRunsPerHour`).
- **A run of an agent has limits:** 8 or 10 model calls, 5 minutes (`timeoutMs`) and 200,000 tokens (`maxRunTokens`).
- **Search by meaning** (`search.semantic`) for users too, and **OpenSearch behind `/zen/search`** (`search.opensearch`).
  Both indexes follow the database by themselves, whoever writes, and the results are read again as the caller. Master
  routes: `GET /zen/search/indexes` and `POST /zen/search/indexes/rebuild`.
  A user or API key may search by meaning 20 times a minute (`search.semantic.perUserPerMinute`), 429 past it.

### Changed

- **`PUSH_MISCONFIGURED` is 115,** as in Parse, in the engine and the SDK; it was 113. A push without `channels`, `where`
  or another target is refused with it. `_PushStatus` replaces `_PushDelivery`, which is no longer written.
- **`workflow`: a failed step stops the run,** which is retried from that step up to `retry.maxAttempts` (5); before, the
  rest ran as if nothing had happened. A non-2xx answer is a failure. `defineWorkflow`, `enable` and `disable` are
  asynchronous now, and Cloud Code functions run with the server's access, as jobs do.
- **`Zen.Cloud.schedule` reads `*/N` as cron does** when N does not divide 60 (`*/7` starts again at each hour), and
  refuses a step longer than its field (`*/90`): use `every: "90m"`.
- **`/ai/chat` answers the same shape for every provider:** `text`, `toolCalls`, `stopReason`, `usage`, `model` and
  `message`. Before, it returned whatever each provider sent.
- **Agents use the project's model.** `provider` in an agent is now a name of `aiConfig.providers`, and `model` is
  optional; the built-in agents no longer name one.
- **`/zen/search?mode=semantic` without `search.semantic` answers 501.** It ran a text search and did not say so.

### Fixed

- `/aggregate` grouped by a pointer answered `"[object Object]"` as the group's `objectId`; now, as Parse, the
  pointer's id, and numbers, dates and objects as they are instead of as text.
- `POST /schemas/_User` (or another class of the system) answered 500; now 103, as for any class that exists.
- `createZenithApp` runs the engine's migrations, as it said; only the whole server did.
- **`PUT /schemas/:className` keeps every field it is sent.** With two or more (or with fields and CLP in one request) the
  last one was lost, though the answer was a 200. Also, `_User`, `_Role` and the engine's other classes no longer
  disappear from `/schemas/:className` after somebody lists `/schemas`.
- **Read-only master access sees the code of an error** when it is text (`ECONNREFUSED`, `EVENT_NOT_FOUND`) beside its
  message. Any other text under `code` stays hidden.
- **`createdBy` of an API key says who used the master access**: `Zen-Operator` names the person, for that field and the
  audit log only. The developer's dashboard sends it.
- **`timeseries` reads what every replica wrote, before and after a restart.** Queries only saw the points of their own
  process. Points now live in a MongoDB time-series collection (`_TimeSeries`), or in ScyllaDB with
  `timeseries: { uri: "scylla://…" }`, with `retentionDays`. Queries take `interval` and `limit`, writes take up to 5000
  `points`, and `GET /timeseries/metrics` lists the metrics. A failed write is an error, not a 201; `avg`, `min` and
  `max` of no points are `null`. The points copied to `_TimeSeriesPoint` by earlier versions are not moved.
- `createScyllaTimeSeriesAdapter` works on current ScyllaDB (`NetworkTopologyStrategy`), deletes a
  device's readings for real and reports the errors, and takes `ttlSeconds` and `replicationFactor`. New `scanDay`.
- **`zen init` works on the day of a release.** Deno skips versions under a day old, so a new project could not find
  the engine its own `zen` had just been published with. Zenith's packages are now exempt; everyone else's still wait.
- **`runner`: a script runs in a process of its own,** with its `memoryMb` and `timeout` enforced. Before, any script
  ended the server, and a busy loop kept running after its deadline. A compiled server needs `runner.deno` and
  `--allow-run`, and answers 501 without them.
- **`POST /shell/exec` applies its `timeout`** (10 seconds by default) and cuts the output at 1 MiB.
- **`vectordb` keeps its vectors in the database** (exact search, 20,000 vectors at most per search). They lived in the
  memory of one process, and the Qdrant adapter was never used. Results carry the vector only with `withVector`, and an
  unknown filter operator is an error instead of being ignored.
- **The Qdrant adapter** takes ids that are not UUIDs, waits for its writes and no longer reads an outage as "it does not
  exist".
- **CRM: a lead's insight holds a real embedding,** one per lead. Without an embedder nothing is stored; before, every
  save added a made-up vector.
- **Erasing a customer (`eraseData`) also deletes its vectors.**
- **`workflow` reads cron expressions:** `*/5 * * * *` ran every 5 seconds and any other every minute. Definitions and
  runs are stored, so a restart loses nothing and each time runs once across replicas; `send-webhook` was ignored.
- **`iot` keeps its devices in the database.** After a restart, or on another replica, `GET /iot/devices` was empty and
  telemetry failed. A repeated `deviceId` is now a 409 (137), an unknown one a 404, and malformed telemetry a 400.
  In code, `iot.listDevices` and `iot.addAlertRule` are now asynchronous.
- **`POST /push` without engine-push answers 503** (115); before, it answered `sent: N` with nothing sent. `sent` is now
  what was delivered to the provider, and `targets` how many installations were tried.
- **`GET /events/replay` reads the stored log,** from every replica and before a restart, with `limit` and `skip`.
  Before, it read the memory of the process. The Kafka connection announced in the log was simulated.
- **`POST /events/emit` fails when the event cannot be stored,** instead of answering `emitted: true`. Fields named
  like a credential (`token`, `password`, `client_secret`…) are kept in `_Event`, and sent, as `[redacted]`. Logs now
  redact `accessKey` and `authData` too. `events.retentionDays` deletes old ones.
- **`grpc` in the topology opens a gRPC server,** on `grpc.port` (50051 by default). Before, the certificates were
  loaded and nothing listened. `zenith.ZenithFederation/Call` runs any route that answers JSON, with the access rules of
  HTTP, and `Ping` says the node is alive. Production requires mTLS; without it, development listens only on
  `127.0.0.1`. **A node that already had `grpc` in its topology now opens that port,** and does not start if it is taken.
- **The `ai` piece can be configured.** `aiConfig` was never read, so no provider was ever registered; system messages
  were dropped for Claude and the context of `/ai/rag` was always empty. Without a provider, 501 (code 502).
- **Names redacted in logs:** `otp` counts as a whole word (`otpCode`, `user_otp`), so `footprint` is no longer hidden.
- **`GET /zen/erp/products` and `/zen/erp/employees`** take `where` and `order` with the rules of `/classes`: `$where`,
  `$expr`, `$not` and other operators a client query does not have are refused, to the full master key too, and paging
  is done by the database. `limit=0` answers an empty list in CRM and ERP.
- **CSV import reads line breaks inside a quoted cell.** `POST /zen/csv/import/:className` cut such a row in two.
- **Files are streamed both ways.** An upload or a download held the whole file in memory. A base64 upload from the
  Parse JavaScript SDK still does, up to 100 MiB.
- **`beforeSaveFile` and `afterSaveFile` receive who uploads** (`user`, `master`). Without them, `requireUser` in their
  validator refused every upload.
- **SVG and XML files can be uploaded when `files.allowedTypes` lists them.** They were refused as HTML.
- **An API key reaches the files it uploaded.** It got a 404 when it asked for their URL or changed their ACL.
- **`beforeDeleteFile` and `afterDeleteFile` receive who deletes** (`user`, `master`).
- **An agent fails when its model does.** It answered with the user's own text; now the run is an error (501 without a
  provider).
- **Agents get their tools,** and only the ones of their list can run. The CRM tools read, create and notify with the
  permissions of whoever asks. A tool whose piece is off says so instead of returning a sample.
- **Agents stored with `POST /agents` live in the database.** They were lost on a restart and unknown to other replicas.
  Their tool calls work with every provider.
- **Agent sessions without the `cells` piece remember the conversation.**
- **The OpenSearch adapter is connected.** No option configured it, and nothing used it.

### Security

- **No password stays in `_User`.** A write with the master key (`/classes/_User`, `/batch`, Cloud Code) kept the
  `password` it was given in the profile, in clear, and any master access could read it. It is refused now (501, naming
  `POST /users`), as `passwordHash` and `sessionToken` are, and migration `003_no_stored_passwords` deletes at boot the
  ones already stored. Sign-up and sign-in never went that way.
- **Request gates see the function name decoded, as the handler does.** Before, the gates (licences, metering, sessions
  limited to a micro-app) compared the name as it was spelled in the URL.
- **`POST /shell/exec` checks the options of each command, not only its name,** and no longer runs `env`. Commands that
  read files need the new `shell.roots`, a list of directories; the command gets no variables of the server.
- **`Zen.Shell` honours `allowedShellCommands`.** The option was read and never applied, so any binary ran. The default
  is `git`, `vault`, `kubectl` and `lux-db`: **list any other one your Cloud Code uses.** An empty list is none.
- **The master key no longer reaches the engine's own collections through class names.** `_SCHEMA`, and the ones that hold
  keys, one-use codes, migrations, replay marks and rate limits (also the collection of the API keys), answer 119 as
  `_GlobalConfig` does, in `/classes`, `/schemas`, `/purge`, `/batch`, GraphQL, LiveQuery, exports, and in the records
  that workflows and automation rules write.
- **`/aggregate` checks the whole pipeline,** nested ones included: every class it names, a closed list of stages, and no
  JavaScript (`$function`, `$accumulator`, `$where`). A pipeline that used another stage now answers 102.

## [0.9.1] — 2026-12-25

### Fixed

- **An embedded engine accepts the master key from localhost.** With `Deno.serve({ port }, handler)`, as the package's
  own example showed, the engine never learned the client's address and refused it. The handler now takes the second
  argument `Deno.serve` gives it.
- **1409 is the default port everywhere.** A server without `port`, the OpenAPI document and the examples still used
  the previous one; without `databaseURI`, the engine now looks for MongoDB on its standard port, 27017.
- **The front page on JSR and the README are new,** with examples that a test compiles.
- **`GET /schemas` lists every stored class.** After a restart, or on another replica, a class made through the API was
  missing until something used it, and a dropped one could remain.
- **`POST /schemas/<Class>` no longer replaces a class that exists:** it answers 103, as Parse does. Changing a field's
  type answers 255.
- **Dropping a field also removes its values** (and a Relation's rows), as in Parse; before, adding it again brought
  them back.

### Security

- **`_GlobalConfig` is no longer readable through `/classes` and `/aggregate`,** not even with master access. The app's
  parameters are in `/config`.

### Changed

- **syncbin-ffi 0.3.2** keeps the engines' libraries mapped until the process ends, so Zenith's own workaround for the
  crash at exit is gone.

## [0.9.0] — 2026-12-25

### Added

- **`cms`: the panel defines content types** (create, change and delete, for whoever holds `cms:types`) and **signs in
  with a passkey**, also as the second factor, when `engineAuth.passkeys` is on.
- **`media`: STUN and TURN servers for the rooms** (`media.iceServers`, `media.turn`). Each person who enters gets a TURN
  credential of their own that expires, signed with the secret shared with the TURN server (coturn's
  `use-auth-secret`). They arrive in `iceServers`, in the room's `joined` message.
- **SDK 0.7.0:** `ZenithMediaRoom` uses those servers by itself, and takes an `iceServers` option.

- **Queries on a Relation by its members**, as Parse has them: `equalTo("likes", user)`, `$in`, `$ne` and `$nin` with
  pointers. The caller can only name members it may read; before, they matched nothing.

### Changed

- **`automation`: a rule changed in one replica counts at once in the others** when LiveQuery's fan-out is `mongo`;
  before, within 5 seconds.

### Fixed

- **`zen parse import` keeps the Relation fields of each object.** Parse Server does not store them, so imported
  objects did not show theirs. Checked against a database written by Parse Server 9.11.0.
- **SDK: calls between three or more people.** When several people entered at the same moment, someone could be left
  without seeing anybody; reconnecting or changing the camera broke the connection. Each pair now negotiates once, and
  when two offers cross one side gives way. An answer to an offer that no longer
  stands is dropped (the room relays a new `offer` number). Older SDKs can still be in the same room.

## [0.8.0] — 2026-12-24

### Added

- **`automation`: rules survive a restart and retry what failed.** A run is
  stored (`_AutomationRun`) before its actions start and deleted when it ends.
  A failed action is tried up to five times over about half a minute, alone: the
  ones that worked are not repeated. A run left halfway by a process that died
  goes on in another replica within a minute, keeping the app and the customer of
  the request, not its user. `AutomationLog` has one entry per run, now with
  `attempts` and `nextAttemptAt`. An action cut in the middle may run twice:
  `send_webhook` sends an `Idempotency-Key` header, and custom actions get the
  same value in `ctx.idempotencyKey`. Turning a rule off stops its retries.

- **Files belong to a customer.** With `multiTenant`, `_File` keeps the
  `tenantId` of the request that uploaded it. Deleting a customer with
  `--erase-data` deletes its files too, contents included, and `remaining`
  counts them when it does not. Files uploaded before 0.8.0 have no customer.

- **`cms`: an editing panel** (`cms: { panel: true }`, `/zen/cms/panel`). Search,
  edit in every language, upload files, publish, schedule, go back to a version.
  It signs in through `/login` (with a second factor too) and uses the same
  routes as any client. Rich text is written as Tiptap JSON; what another editor
  wrote is edited as JSON, so nothing is lost. New route `GET /zen/cms/me`.
- **`cms`: text search** (`q`) in the public list, the editors' list and
  `Zen.Cms.list`: every word, or how it begins, without accents or capitals. It
  uses an index; entries from before are prepared in the background at boot.
- **`cms`: preview links.** `POST /zen/cms/entries/:objectId/preview-link` gives a
  link that shows the draft without an account, 7 days by default and 30 at
  most; `DELETE` cancels an entry's links. `cms.previewUrl` points it at a page
  of your website.

### Changed

- **`multiTenant`:** a file uploaded for a customer is reached only by requests
  of that customer (and the master key). A request of another customer, or
  without one, gets no URL for it even if its ACL names the user. Public files
  stay public, and files without a customer work as before.
- `_File` has indexes on `name` and `tenantId`, created at boot. Reading an
  object with files scanned the whole class.

- **`metering`:** the month total a quota is checked against is read again once
  a minute, so a customer spread over several replicas no longer gets the quota
  of each one. The CSV is sent as it is read, a day at a time.
- **`calendar`:** conflicts, date ranges, slots and pages are found by the
  database instead of reading every event of the channel (615 ms to 12 ms for
  conflicts in a channel with 30,000 events). A sync looks up its events and
  attendees in groups, not one by one. `from` and `to` that are not dates answer
  400.

### Security

- **`webhooks`:** the event of each delivery was stored in the clear in
  `ZenithWebhookMessage`, sensitive fields (`fieldEncryption`) included. It is
  now encrypted with `WEBHOOK_SECRETS_KEY`; the receiver gets the same as
  before. Messages already stored stay as they are and are still delivered.
  During a rolling update, a replica that is still on 0.7 cannot read the new
  messages: update them all at once if you can.

### Fixed

- **`metering`:** usage, quotas and the CSV read at most 100,000 counters of a
  month and left out the rest, so a large month was billed short. All of them
  count now; the database adds them up. If you invoiced from a month with more
  than 100,000 lines in its CSV, ask for it again.
- **`billing`:** Stripe does not promise the order of its events. An older
  `customer.subscription.*` event that arrived late overwrote the newer state,
  so a cancelled subscription could count as active again. Older events no
  longer change the mirror, and a cancelled subscription stays cancelled.
- **Helm chart:** `zenith.appId`, `zenith.features` and the database, MQTT and
  model addresses under `zenith` went to a ConfigMap that nothing read, so
  setting them did nothing. They are gone; the image's `apps.config.ts` and its
  environment variables decide. `secret.create` made a Secret the pods did not
  read: they do now, and it holds only `secret.extraKeys`.

---

## [0.7.0] — 2026-12-24

Also `zen` 0.8.0 (new projects depend on the engine `^0.7.0`). Three pieces that
did not do what they announced leave the engine. A project that turns one on
still boots, with a warning that says what to use instead.

### Removed

- **`marketplace`** and its routes `/zen/plugins/*` (master only): it wrote down
  which plugins were "installed" and never downloaded, loaded or stopped any.
  Plugins still load at boot from `pluginsPath` or the compiled binary. The
  exports `PluginMarketplaceTrait`, `PluginManifest` and `InstalledPlugin` and
  the `pluginRegistry` capability go with it. A project that turns it on still
  boots, with a warning. The `_InstalledPlugin` collection, if there is one, is
  left as it is.
- **`edge`** (`/edge/*`, optional): it ran WebAssembly inside the server
  process, with no memory limit, and lost the modules on restart. Use cells.
- **`web3`** (`/web3/*`, optional), its `web3` configuration, the `Web3Config`
  type and the IPFS adapter, which only built gateway URLs: it checked wallet
  signatures and opened no session. To check one, call `viem` from your Cloud
  Code. Its `_Web3Nonce` collection, if there is one, is left as it is.
- The wallet examples of the boilerplate: one of them did not check the
  signature, so do not use it as a base for a login.

## [0.6.0] — 2026-12-24

Also `zen` 0.7.0 (new projects depend on the engine `^0.6.0`).

### Added

- **`workerd` cells provider** (experimental, `cells.workerd.experimental:
  true`): cells on several nodes with Cloudflare's open runtime.
  `generateWorkerdProject`, `startWorkerd`, `WorkerdCellsClient` and
  `WORKERD_VERSION`. Zenith never downloads workerd: set `WORKERD_BIN`. Cells
  in JavaScript need no esbuild. Not yet run on a real bucket or on separate
  machines.
- Indexes for what the engine's pieces ask the database: roles, memberships,
  installations, notifications, CRM, e-mail, calendar, tags, views, blog,
  forum, jobs and webhooks. They are created in the background after the boot.

### Changed

- The job and webhook queues let the database pick what is due. A turn of the
  worker with 200,000 waiting jobs takes 0.6 ms where it took 1.5 s and 900 MB.
- Lists of notifications, automations, e-mail, blog, forum, devices and
  products read their page, not everything. `/push` asks for all its channels
  in one query.
- Exporting or erasing a user's data reads only that user's rows.
- An update answers from the same database command that writes it.
- Active automation rules are read every 5 seconds at most, not on each event.
  A change made through the API applies at once on the replica that serves it.
- An unknown `cells.provider` stops the boot; it used to fall back to `local`.
  A cell that cannot be reached is a 502 `remote`.

### Fixed

- ERP: two simultaneous requests could fulfil the same order twice, or sell
  more than the stock.
- Two simultaneous `enqueue` calls with the same `idempotencyKey` made two jobs.
- Automation: `runCount` and `errorCount` lost executions that ended together.

### Removed

- **Breaking:** the `celld` cells provider, whose project was archived, with
  `generateCelldProject`, `celldWranglerConfig`, `celldDeploy`,
  `startCelldDev` and `CelldCellsClient`. `cells.provider: "celld"` stops the
  boot. The state in a celld bucket is not carried over.

## [0.5.1] — 2026-12-24

Also `zen` 0.6.1.

### Added

- `rateLimit.requestsPerMinute` and `ZENITH_RATE_LIMIT_PER_MINUTE`: the limit
  of requests from one address, 100 by default and fixed until now. Sign-in and
  sign-up keep their limit of 10.
- Deleting a customer can delete its data too: `DELETE /tenants/:id?eraseData=true`
  and `zen tenants delete --erase-data`. It covers the tenant-scoped classes and
  the customer's CMS content. Without it, the answer says what stays
  (`remaining`).
- `shutdownOnSignal`: an orderly stop for a server of your own.
- `tools/kind-test/run.sh`: the Helm chart on kind, under traffic. The CI now
  boots the image it builds (`tools/image-smoke.sh`).

### Changed

- Finding the route of a request no longer tries every route. One process
  serves about 540 requests a second where it served 310, on the same machine.

### Fixed

- The Docker image did not boot with a read-only filesystem, as the Helm chart
  runs it: the cells piece created its folder outside `/data`. Nor without a
  Stripe account: its example app turned billing on always.
  Nor on a new database: its first migration called a function that no longer
  exists, to create a sample `Post` class. That migration is gone.
- Replicas that started together on a new database: all but one crashed once
  creating the app's keys. With Vault each could end up with a different pair.
- A project compiled with `zen` ended at once on SIGTERM, cutting requests and
  jobs in progress; the engine's own server cut requests. Both now finish them
  first, for at most 10 seconds.
- The load tests called routes that did not exist; they are new.

## [0.5.0] — 2026-12-24

Also `zen` 0.6.0 (new projects depend on the engine `^0.5.0`).

### Added

- **`cms` piece** (off by default): a headless CMS. Content types with
  validated fields, slugs and singletons; drafts next to an unchanged published
  version; version history with restore; scheduled publishing and unpublishing,
  safe with several replicas; per-language values with fallback; references to
  entries and files; a public read API with filters, order and pages, also per
  customer (`/t/:tenantId/cms/content`). Permissions `cms:read`, `cms:edit`,
  `cms:publish` and `cms:types`; `cms.tenantRoles` for members of a customer.
  Events `CmsEntry.published`, `CmsEntry.unpublished` and `CmsType.updated`.
  `Zen.Cms` in Cloud Code. The base role `admin` holds `cms:*` when it is
  created; an existing `admin` role is not changed.
- **`cdn` piece** (off by default): lasting CDN URLs for public files, cache
  headers, durable purges (signed webhook, Cloudflare, Fastly, CloudFront),
  `POST /zen/cdn/purge` and `Zen.CDN`. Not yet run against the real services.
- **`classDatabases` piece** (off by default): `databases` declares extra
  MongoDB databases and the classes that live in each; server classes stay in
  `databaseURI`. Permissions, customer scope, field encryption, `include`,
  subqueries, relations and LiveQuery work across them; an aggregate that joins
  two is refused (102). `/ready` checks every database.
- **Media rooms across replicas:** with `liveQuery.fanout: "mongo"`, members
  connected to different servers meet in the same room.
- File downloads: ETag, Last-Modified, conditional requests and one byte range.
- `POST /web3/siwe/nonce`, `web3.domains` and `web3.chainIds`.

### Changed

- Responses without their own `Cache-Control` are `private, no-store`, errors
  and signed file URLs included.
- Automation refuses rules that could never run: `cron:` triggers, `wait` over
  30 s, unknown actions, operators or fields.
- A `databaseURI` that is not MongoDB stops the boot with a clear message. The
  docs offered ScyllaDB as the main database; it never worked.
- `marketplace`, `web3` and `automation` are described as what they do.

### Fixed

- ScyllaDB ignored `order` and `skip`, and returned only the first page of the
  driver (5000 rows). A query that needs to sort more than 10,000 rows is
  refused (102).
- Automation: rules that triggered themselves forever, `Deal.*` matching
  `Dealership.*`, an action without a class writing to `Contact`, failed
  webhooks logged as success, and rules running with the piece turned off.
- Marketplace: installations are read from the database, per app.
- The IPFS adapter reports that storing is not implemented; it returned an
  invented CID and lost the content.
- `zen --version` answered 0.4.25 in `zen` 0.5.0 and 0.5.1.
- Invalid JSON sent to `web3`, `automation` or `marketplace` answers 400.

### Security

- **Breaking:** Sign-In with Ethereum requires a single-use nonce from the
  server, a domain of `web3.domains`, a chain of `web3.chainIds` and valid
  dates. Without `web3.domains` it is refused.
- `verifyTypedData` covers the message, not only the domain.
- Automation actions no longer cross apps in one process.

## [0.4.1] — 2026-12-24

Also `zen` 0.5.1, whose list of optional pieces follows the catalog.

### Removed

Three pieces that did not do what they announced. A project that turns one on
still boots, with a warning.

- `federation`: it logged each change and sent nothing to any server. Its
  routes, `Zen.Federation` and `ZENITH_REGION` go with it. Use the replication
  of your database.
- `zeromq`: it needed a native library that was never shipped. `zmqPort` and
  `clusterSecret` are deprecated and have no effect.
- The HLS routes of `mediaStream` (`/streams/*`): the manifest pointed to made-up
  segments. Media rooms (`/media/:roomId`) are unchanged.

### Changed

- `edge` is described as what it is: WebAssembly modules run inside the server
  process, not on nodes near the user.

### Fixed

- **Audit trail (`compliance`):** `queryAudit` and `GET /compliance/audit` read
  the stored entries instead of the memory of one process, which was empty after
  a restart and different on each replica. They answer the newest first, with a
  `limit` of at most 1000, and a bad date answers 400.
- `recordAudit` rejects when the entry cannot be stored. It used to hide it.

## [0.4.0] — 2026-12-24

Also `zen` 0.5.0 (new projects depend on the engine `^0.4.0`) and
`@zuccadev-labs/zenith-client` 0.6.0.

### Upgrading

- The default port is 1409. Set `ZENITH_PORT=1337` to keep the old one.
- `protectedFields` in a class's CLP are now applied. A client that filters,
  sorts or selects by one gets a 119.
- Restricting a class that was still on the default CLP replaces that default:
  operations the change does not mention are no longer public.
- In production a webhook secret needs `WEBHOOK_SECRETS_KEY`,
  `ZENITH_WEBHOOKS_ALLOW_PRIVATE` is ignored (list internal receivers in
  `ZENITH_WEBHOOKS_ALLOW_HOSTS`), and the per-request log is off unless
  `ZENITH_REQUEST_LOG` turns it on.
- The `beta` channel of the apps catalogue needs the `apps.betaRole` role.
- `zen` refuses to send credentials over plain http to another host without
  `--allow-insecure-http`.
- `zenith-client` refuses a master key in a browser, `ZenithProvider` has no
  `masterKey` prop, and module clients throw a `ZenithError` where they returned
  the error body.

### Security

- Class-level permissions: a `PUT /schemas` that changes the CLP of a class
  still on the implicit default (every operation `{"*": true}`, which means
  any signed-in user) now replaces that default instead of merging into it.
  Before, restricting one operation (for example `get`) left the other write
  rules behind as explicit public grants and opened anonymous creates and new
  fields on the class. A CLP the operator set on purpose still merges.
- Roles: a `_Role` whose name has spaces (`Content Editors`, as Parse allows)
  now counts for its members. The role resolver accepted only letters,
  digits, `_` and `-`, so `role:Content Editors` entries in ACLs and CLPs
  never granted anything; it now uses the ACL guard's pattern. Roles are
  still looked up by objectId, never by name.
- SurrealDB adapter: a client's `$regex` is written as an escaped SurrealQL
  regex literal (a bare `/` is escaped; a trailing backslash or a control
  character is refused), so the pattern can no longer end the literal and add
  conditions of its own. The shipped engine uses MongoDB or ScyllaDB; this
  affects applications that compose the exported SurrealDB adapter as their
  database.
- Relations: adding `_User` objects to a Relation (`AddRelation`) no longer
  looks the ids up for a client, as in Parse. Before, a signed-in caller could
  tell from the answer whether a user id existed when its profile was
  publicly readable; now the answer is the same for any id, and listing users
  stays master. The master key still gets 101 for an id that does not exist.
- App id: only the exact `GET /openapi.json` and `GET /swagger` routes may
  omit `X-Parse-Application-Id`, and they no longer accept a wrong one. Before,
  any path ending in `/openapi.json` or `/swagger` skipped the check.
- Device authorization: unknown or expired user codes are also capped across
  all users (100 per minute; past it, every lookup answers 429 until the
  minute ends), not only per user, and `GET /device/verify` returns
  `requestedFrom`, the address that asked for the code, so the approval page
  can show it against device-code phishing.
- Workspaces: accepting an invitation through the route also needs the
  invited address to be verified (`_User.emailVerified: true`), as tenant
  invitations already did. Before, signing up with someone else's address
  was enough to match it.
- Webhooks and Cloud Code Hooks: `ZENITH_WEBHOOKS_ALLOW_PRIVATE` is ignored
  in production, with a warning, like `ZENITH_EGRESS_ALLOW_PRIVATE`. The new
  `ZENITH_WEBHOOKS_ALLOW_HOSTS` opens internal receivers one by one, in
  production too.
- Webhooks: without `WEBHOOK_SECRETS_KEY`, production refuses to create an
  endpoint or rotate its secret (error 143) instead of storing the secret in
  plaintext. Development still stores it in plaintext, with a warning.
- Logs: a webhook URL in the log loses its userinfo, query string and
  fragment. The multi-app server's per-request line follows
  `ZENITH_REQUEST_LOG` (`on`/`off`); without it, on in development and off
  in production.
- CLI: `zen` no longer sends the master key or an API key over plain
  `http://` to a host that is not loopback; `--allow-insecure-http` or
  `ZENITH_ALLOW_INSECURE_HTTP=1` in the environment (never from `.env`)
  opts in. A non-loopback `ZENITH_SERVER_URL` from the current folder's
  `.env` is refused unless the credential comes from that same `.env`, so
  a cloned repository cannot point your exported keys at its own server.
- CLI: `zen plugin keygen` creates the private key with mode 0600 (it was
  written world-readable and then chmodded, ignoring failures), never
  overwrites an existing one, and fails if the mode cannot be set.
- CLI: `--api-key -` and `zen plugin sign --key=-` read the secret from
  stdin; a value typed on the command line still works but warns that it
  is visible in the shell history and the process list.
- Session handoff: a session handed off from a cookie session (a short
  access handle bound to a browser key) was a free-standing long-lived
  session. It is now tied to the cookie session: it never expires later,
  it ends when that session ends (logout, revocation, a reused cookie,
  expiry), and the tie carries over to further handoffs. Handoffs from
  token sessions stay independent.
- LiveQuery: a session token sent together with an API key dropped the
  key's scopes, so a key without `data:subscribe` could subscribe with a
  user session. The key's scopes now still apply, as on REST; a device
  key never carries a user session, and a tenant's key does not open
  another tenant.
- CLP `protectedFields` is now applied, as in Parse Server. It was stored
  but no read used it, so fields an app migrated from Parse believed hidden
  were returned. get, find, include, LiveQuery events, GraphQL, CSV export
  and the answer to a write now leave out the fields protected from the
  caller (the intersection of every key that applies: `*`,
  `authenticated`, a user id, `role:<name>`, `tenant:<id>`, narrowed per
  object by `userField:<field>`). A query by a caller other than the master
  key may not filter, sort or `$select` by them (119), and `/schemas`
  validates the list (107). The master key and a user's own `_User` row
  are never filtered.
- LiveQuery and app-scoped sessions (ADR-022): a session limited to a
  micro-app may now subscribe, but only to the classes its app declares in
  the new `Zen.Apps.define({ classes })` (exact names, never a server class,
  one app per class); any other class answers 119. Before, LiveQuery refused
  these sessions outright (209), so a micro-app's boards fell back to
  polling. ACL, CLP and protected fields still apply to every event; media
  rooms still refuse scoped sessions.

### Fixed

- **Crash on exit:** the process could die with SIGSEGV while stopping, after native calls of field encryption or of
  the token verifier: Deno unloaded syncbin's libraries while the threads that had used them were still finishing.
  They now stay mapped until the process ends.
- **Cache client:** a command issued while the RESP client was still connecting waits for `AUTH` and `SELECT`. It
  could run before them, on database 0 instead of the configured one.
- **Types:** the settings of `SurrealStore` are exported as `SurrealStoreConfig` (they shared the name `SurrealConfig`
  with the database adapter), and `InternalTokenReplayCache` is exported as a class, so it can be created.

### Changed

- `Zen.Cloud.httpRequest` failures are `CloudHttpError`s with a stable `code`
  (`invalid_request`, `blocked`, `dns`, `timeout`, `connection_refused`, `tls`,
  `too_large`, `network`; `CLOUD_HTTP_ERROR_CODES`), so callers no longer match
  on the message. A response past `maxResponseBytes` throws `too_large` ("the
  response is larger than N bytes (maxResponseBytes)") instead of an egress
  refusal; nothing of the body is returned. Connection failures that used to
  surface as fetch's bare `TypeError` now carry their code, the host and the
  original error as `cause`, never the URL.
- The `beta` channel of the apps catalogue is served only to holders of
  `apps.betaRole` (default `beta-tester`, inherited roles included):
  `getLatestRelease` (by session or by a computer's owner) and update orders
  resolve on `stable` for anyone else. `getLatestRelease` answers the `channel`
  it served. An order for an explicit beta `releaseId` fails for a computer
  whose owner lacks the role (checked at each delivery); orders the master key
  requested get the channel or release they ask for.
- Segments: a cached evaluation answers the cached user ids (a cache hit used to
  answer `[]`), kept for the segment's `refreshInterval` and dropped on any
  `_Role` write; rules are validated when a segment is defined (142).
- Tests: end-to-end coverage for device keys and cookie sessions. Against a real
  MongoDB, the `purgeAt` TTL index, an expired device key answering
  `device_key_expired`, revocation and the tenant gate after its owner leaves;
  through a real HTTP server with engine-auth, the whole device authorization
  flow and cookie sessions with real composite proofs (refresh, rotation, a
  reused cookie revoking the session, logout). The CI's e2e job now pins
  engine-auth 0.4.0 (with its `sign` library), and the test lab copies
  `libzutool_sign.so` to engine-auth when present.

- Docs: release audit against the code. The site's home and the root READMEs
  invite readers to star the repository on GitHub; the home's stats give the
  real counts (427 documented routes, 74 features). `tools/docs-coverage.ts`
  now also checks those stats, the `master` count of `README.md` and
  `README.es.md`, and `README.es.md`'s links. The plugin-signature alert's text
  quotes the log line the loader really writes.

- SDK: every module client (notifications, favorites and tags, email,
  calendar, automations, CSV, file upload) now goes through the shared REST
  layer: a refusal throws a `ZenithError` with the server's code instead of
  returning the error body, a 209 ends the session, and a cookie session renews
  first. Ids in paths are URL-encoded. `ZenithNotifications.subscribe()` takes
  an `onError` callback.
- SDK: `ZenithAPIKey` no longer requires the master key: without one it uses the
  client's own credentials (a `keys:manage` API key via `{ apiKey }` or
  `Zenith.useDeviceKey()`); every method takes per-call request options.
- SDK: `Zenith.AI.prompt()` and `Zenith.Web3.call()` are documented as calling
  the app's own Cloud functions (`ai_prompt`, `web3_call`) and throw
  `ZenithCloudFunctionMissingError` when the app lacks them; any "Invalid
  function" 141 is that typed error (its `code` stays 141).
- SDK: a query refused for filtering, sorting or selecting a protected field
  (`This user is not allowed to query <field> on class <Class>`, 119) throws
  `ZenithProtectedFieldError` with `field` and `className`. `ZenithUser.handoff()`
  documents that a session handed off from a cookie session ends with it, and
  that an app-scoped session may use LiveQuery for its app's declared classes.

- SDK (security): `CookieStorageAdapter` is deprecated in favour of
  `persist: "cookie"`; it now writes session cookies (`Secure`,
  `SameSite=Strict`, no one-year `max-age`), drops the old year-long cookie, and
  warns once.
- SDK (security): `Zenith.initialize()` refuses a master key in a browser page
  (code 119), and `ZenithProvider` no longer takes a `masterKey` prop: it would
  ship in the bundle, and the server only accepts it from loopback. A media room
  no longer puts the session token in its WebSocket URL (it goes in the `join`
  message only), so it stays out of proxy and server logs.

- `_JobStatus` no longer grows forever: runs older than
  `ZENITH_JOB_STATUS_RETENTION_DAYS` (default 30, `0` keeps them) are deleted a
  minute after boot and then hourly, and the class gets indexes on `startedAt`
  and `{jobName, startedAt}`.

- The default port is 1409 (it was 1337, Parse Server's). `zen dev`,
  `zen init`'s `.env`, the CLI's default server URL, `zen deploy`'s Kubernetes
  manifest, the Dockerfile, the Helm chart and the docs use it. A deployment
  that sets `ZENITH_PORT` keeps its port.
- Headers: every response header Zenith adds has a `Zen-*` name. A job's answer
  carries `Zen-Job-Status-Id` as well as Parse's `X-Parse-Job-Status-Id`; the
  CSV export's limit is `Zen-Max-Records` (was `x-max-records`). CORS answers
  expose those and `Retry-After` (`Access-Control-Expose-Headers`), so a browser
  on another origin can read them, and every CORS answer uses one header list
  (the mounted-apps router had shorter copies).

### Added

- `Zen.DB.increment(className, objectId, field, amount = 1, options?)`: adds to
  a numeric field in one atomic step (MongoDB `findOneAndUpdate` with `$inc`,
  ScyllaDB a lightweight transaction) and returns the stored value. Checks the
  class, the `update` CLP and the write ACL as `updateIf` does; runs no
  triggers.
- `GET /users/me/roles` (`user`, session only): `{roles, segments}`, the
  caller's `_Role` names (inherited included) and the segments that contain it.
  `GET /users/me` adds the same fields only with `Zen-Include: roles` (added to
  the CORS allowed headers); the Parse answer is unchanged otherwise.
- Segment rules on roles (`{"field": "$role", "op": "has", "value": "<role>"}`)
  and, on the segmentation API, `isMember(segment, userId)` and
  `segmentsOf(userId)`, which read one user instead of scanning `_User`, and
  `usersInSegments(names)`.
- Audiences by role or segment: `requestAppUpdate` takes `roles` and `segments`
  (managers only) and `/push` takes `roles` and `segments`, which narrow
  `channels`/`where` to the installations of those users.

- JSR API docs: every exported symbol of `@zuccadev-labs/zenith` (`.`, `./openapi`,
  `./plugin-signing`) has a doc comment, and the types the public API references
  are exported too (`AccountApi`, `IdentitiesApi`, `SessionMinter`,
  `ZenithAuthContext`, `ZenithMigration`, `EmailAdapter`, `FileUploadConfig`,
  `TokenInfo`, `ParseConfigParams`…), so `deno doc --lint` passes on every entry
  point.
- Device keys and the device authorization flow (RFC 8628), off by default
  (`engineAuth.deviceAuthorization {verificationUri, apps?, codeTtlSeconds?,
  intervalSeconds?, keyTtlDays?, maxKeyTtlDays?}`, needs `multiTenant`). A
  device calls `POST /device/code` and polls `POST /device/token`; a member
  approves on the panel with `GET /device/verify`, `POST /device/approve`
  (recent sign-in, else 403/210 `reauth_required`) or `POST /device/deny`. The
  next poll mints a `dk_live_…` key once: owned by the approver, bound to one
  tenant and one micro-app, scopes within that app's functions, key policies
  and the licence cap applied, expiring in at most 365 days (default 90). Its
  `metadata.device` always carries `projects` and `environments` (`["*"]` when
  the approval omits one). It acts as principal `kind: "device"` (actor
  `device:<id>`, metered as a key), never as the person, and stops working when
  its owner leaves the tenant. An expired device key answers 401/212 with
  `reason: "device_key_expired"`; in MongoDB its record is kept until 30 days
  past expiry (`purgeAt`). The owner lists and revokes them with
  `GET`/`DELETE /account/device-keys`; the tenant admin sees them in
  `/t/:tenantId/keys`. Only SHA-256 hashes of the codes are stored, and
  `device_code`/`user_code` are redacted from logged params.

- `Zen.Auth.requireRecentAuth(req, seconds, { mfa })` for Cloud Code: refuses
  (code 210, `reason:
  "reauth_required"`) unless the caller is a person who
  signed in within `seconds`, with a second factor when `mfa`.
  `request.principal` (kind `user`) and `request.auth` now carry `mfa` and
  `authTime` (ms; the session's sign-in, a handoff keeps its parent's, or a
  bearer token's `auth_time`).

- Cookie sessions bound to a browser key
  (`engineAuth.cookieSessions {origins,
  accessSeconds}`). A sign-in with
  `Zen-Session-Mode: cookie` and a `sessionKey` (ML-DSA-65 + Ed25519 composite,
  RFC 10073) returns a short access handle (5 min by default) and sets an
  HttpOnly `__Host-zen-rt` cookie. `POST /session/refresh` trades the cookie
  plus a `Zen-Session-Proof` signed by that key for a new handle and a new
  cookie. Reusing an old cookie after a 10 s grace revokes the session.
  `POST /session/logout` ends it. Signatures are checked by engine-auth 0.4.0's
  `signatures` capability (syncbin `sign`). Listed origins get credentialed CORS
  (their origin, `Access-Control-Allow-Credentials`, `Vary: Origin`); every
  other origin keeps `*`.
- E2EE key directory (`/e2ee/keys`): post-quantum public keys. `X-Wing`
  (X25519 + ML-KEM-768, draft-connolly-cfrg-xwing-kem, 1216 bytes) for key
  agreement and `MLDSA65-Ed25519` (the composite signature of RFC 10073, 1984
  bytes). WebCrypto cannot import them, so they travel raw in base64url without
  padding and are checked by their exact size; the server still never receives a
  private part.
- SDK (`zenith-client`): `ZenithE2EE.publishPostQuantumKey()` and
  `getPeerPostQuantumKeys()`, for the keys syncbin's `kem` and `sign` WASM
  produce. `getPeerKeys()` keeps returning only the keys WebCrypto imports.
- SDK (`zenith-client`): the device flow. `requestDeviceCode()` and
  `pollDeviceToken()` (honours `interval`, 5 s more on `slow_down`, stops with
  `ZenithDeviceFlowError` on `access_denied`/`expired_token`, takes an
  `AbortSignal`) on the device; `verifyDeviceCode()`, `approveDevice()`,
  `denyDevice()`, `listDeviceKeys()` and `revokeDeviceKey()` on the signed-in
  side. `Zenith.useDeviceKey()` (or `initialize({ deviceKey })`) sends a device
  key as the API key instead of the session.
- SDK: typed errors `ZenithReauthRequiredError` (code 210,
  `reason: "reauth_required"`) and `ZenithDeviceKeyExpiredError` (code 212,
  `reason: "device_key_expired"`), and `ZenithUser.withRecentAuth(action,
  reauthenticate)`, which signs in again and retries once.
- SDK: cookie sessions (`persist: "cookie"`). Sign-in sends
  `Zen-Session-Mode: cookie` and the browser key; the access token stays in
  memory only and is renewed before it expires with `POST /session/refresh` and
  a `Zen-Session-Proof` (base64url, ctx `zenith-session-refresh-v1`). Tabs take
  turns with a Web Lock and share the new token on a `BroadcastChannel`; a 409
  race is retried, a 209 on a request renews once and retries.
  `ZenithUser.logOut()` uses `POST /session/logout`. The signature comes from a
  pluggable `ZenithSessionSigner` (`sessionSigner`, loadable with a dynamic
  import); a ready one for `@zuccadev-labs/syncbin-sign` will ship as
  `@zuccadev-labs/zenith-client/pq` once that package is on npm. The cookie
  code is loaded only in this mode.
- SDK: `ZenithAppConfig.get()` (`GET /config`) and `ZenithTenantInvitations`
  (`list`, `accept`, `decline` on `/zen/tenant-invitations`).
- SDK: clients for the remaining user and public routes. `ZenithBatch.run()`
  (`/batch`, up to 50 operations), `ZenithInstallation` (a stable installation
  id sent as `Zen-Installation-Id`; save, get, update), `ZenithFile.signedUrl()`
  and `ZenithFile.setACL()`, `ZenithJobs` (`run`, reading the job status id from
  the body or the header; `status` on `_JobStatus`), `ZenithSearch` (`search`,
  `suggest`), `ZenithGraphQL` (`execute`, `query`), `ZenithWorkspaces`,
  `ZenithViews` (with `timeline`), `ZenithCollaboration` (comments, notes,
  multipart attachments, tasks), `ZenithBlog`, `ZenithForum`, `ZenithAgents`,
  and `ZenithTenantAdmin` (members, invitations and keys of `/t/:tenantId` with a
  `tenant:admin` key; `licenses()`; `usage()` on `/metering/usage`).
- SDK: `RESTController.send()` (query, JSON or raw body, text or `Response`
  answers) and a per-call `apiKey` request option.

### Added in `zenith-client` 0.5.6

- SDK (`@zuccadev-labs/zenith-client` 0.5.6): the current user's cache, as in
  Parse.
  - `persist: "local" | "session" | "memory"` in `Zenith.initialize`, and
    `Zenith.setPersistence()`, which moves the session across: a "keep me signed
    in" left unticked uses `"session"`. `ZenithProvider` takes `persist`.
  - A 209 on any REST request, or on LiveQuery's `connect`, drops the stored
    token and user in every tab. A 209 for a token passed to that call, or for
    one that another sign-in already replaced, does not.
  - `ZenithUser.currentSession()` reads `GET /sessions/me`: `expiresAt` as a
    `Date`, `restricted` and `mfa`, never the token.
  - `Zenith.onSessionChange()` reports `signin`, `signout`, `invalid`, `expired`
    and `remote`. Tabs of the same app tell each other over a
    `BroadcastChannel`, or the `storage` event where there is none; the message
    carries no token.
  - React: `useZenithUser()` adds `expiresAt`. The store checks the stored user
    with `/users/me` and `/sessions/me` and signs out everywhere when it
    expires.

### Changed in `zenith-client` 0.5.6

- SDK: `ZenithUser.fetchCurrent()` returns `null` only when the server ended the
  session (209). Offline or on a 5xx it throws and keeps the session; before,
  any failure signed out. The cached user no longer stores a copy of the token:
  it lives under its own key only.

## [0.3.24] — 2026-12-16

Also `zen` 0.4.25 (new projects depend on the engine `^0.3.24`).

### Fixed

- Cloud Code's `Zen.DB.insert` keeps an `objectId` the server chose again
  (`useMasterKey`, or a job), as before 0.3.17 (Parse's `allowCustomObjectId`):
  a second insert with the same id is a 137, so it works as an idempotency key.
  Since 0.3.17 the CRUD pipeline dropped it silently and stored a generated id,
  which the 0.3.17 entry did not say (`triggers: false` did not write "exactly
  as before" for this). As a user's Cloud Code it is now refused (119) instead
  of dropped; an id that is not 1 to 64 letters, digits, `-` or `_` is a 111.

## [0.3.23] — 2026-12-16

Also `zen` 0.4.24 (new projects depend on the engine `^0.3.23`).

### Added

- `Zen.Permissions.declare([{ name, description }])` and
  `Zen.Permissions.list()`: cloud code declares the `area:action` permissions
  its own functions check, so roles can hold them (`/admin/roles` refused any
  undeclared name) and the dashboard offers them. Only concrete names; a name a
  piece declared is refused, and a refused list changes nothing.

## [0.3.22] — 2026-12-16

Also `zen` 0.4.23 (new projects depend on the engine `^0.3.22`).

### Added

- fieldEncryption checks its keyring at boot with engine-vault's `keyring.check`
  (`vault_keywrap` 0.4.0, engine-vault 0.3.2): it loads the keyring's connector
  without touching a key. A connector that is not installed (for `hashicorp`,
  `libzutool_keyring_hashicorp` and engine-vault's `features.json` next to the
  libraries) stops the boot with engine-vault's message; on success one line
  logs the provider, feature, version and path. An older `vault_keywrap` without
  `keyring.check` only logs a warning, so existing installs keep booting.
- Social sign-in takes an oauth2 provider's `access_token` (Parse's GitHub shape
  `{id, access_token}`) when engine-auth's `engine/status` says the provider
  `accepts` `"accessToken"` (engine-auth 0.3.1, an oauth2 provider with
  `tokenCheck`, which asks the provider which app the token was issued to).
  Without that, or with an engine-auth that does not report `accepts`, the token
  is still refused before engine-auth (404/101), as is an `access_token` sent
  with a `code`.

### Changed

- engine-auth's `upstream_unavailable` (the provider, or its token check, is
  down or answered 5xx) answers 502 with Parse's code 100 and a generic message,
  instead of 502 with code 1.
- CI: the `e2e (engine-auth, MongoDB)` job runs engine-auth 0.3.1 (was 0.3.0).
  The docs list engine-vault 0.3.2 (`vault_keywrap` 0.4.0, `vault` 1.3.1,
  `keyring_hashicorp` 0.1.2) as tested; the contract fieldEncryption uses is
  unchanged apart from `keyring.check`.

## [0.3.21] — 2026-12-16

Also `zen` 0.4.22 (new projects depend on the engine `^0.3.21`) and
`@zuccadev-labs/zenith-client` 0.5.5.

### Added

- Social sign-in with Parse's `authData`, through engine-auth 0.2.3's `oidc` and
  `oauth2` providers (off by default; `engineAuth.social.providers` lists the
  engine-auth provider ids accepted as `authData` keys, and needs
  `engineAuth.accountSocket`):
  - `POST /users` with `authData` (Google `{id, id_token, nonce}`, Apple
    `{id, token, nonce}`, GitHub and any oauth2
    `{id, code, redirect_uri, code_verifier}`) signs in or signs up through
    engine-auth's `/api/login/social`: 201 for a new account, 200 for an
    existing one. The `id` must match the identity engine-auth signed in. Access
    tokens are refused for every provider (404/101), and an ID token must be a
    JWT: engine-auth up to 0.3.0 does not check which app an oauth2 access token
    was issued to. A new profile's e-mail comes from engine-auth's ID token only
    after Zenith verifies its signature, issuer, audience and subject. Parse's
    codes: 252 for a provider not accepted, 101 (404) for a proof the provider
    refuses, 204 without a verified e-mail, 203 for an e-mail of another account
    (never merged), 142 for several providers or a `password` alongside. An
    account with TOTP answers the 401/210 `mfaToken` step of `/login/mfa`; the
    `engineAuth.mfa` policy holds a social session back like a password one.
  - `PUT /users/<own id>` with `authData` (Parse's `linkWith`;
    `{<provider>: null}` for `_unlinkFrom`) links or unlinks the identity in
    engine-auth. Only the owner with a Parse session, and only `authData`: 208
    for an identity of another account, 119 for the last way in. Everything is
    checked before the profile is written and the link runs after `beforeSave`
    and the write; an `id` mismatch undoes only a link this request made.
    `authData` is never stored in `_User`; master writes are unchanged.
  - `GET /account/socials` (user): the caller's linked identities, with Parse's
    `id`.
- Passkeys (WebAuthn) through engine-auth 0.2.3's `webauthn` block (off by
  default; `engineAuth.passkeys: true`, needs `engineAuth.accountSocket`):
  - user routes `POST /account/passkeys/register/options`,
    `POST /account/passkeys/register/verify`, `GET /account/passkeys`,
    `PUT /account/passkeys/:id` (rename) and `DELETE /account/passkeys/:id`;
  - public routes `POST /login/passkey/options` (discoverable: never names an
    account) and `POST /login/passkey`, which returns a Parse session counted as
    a second factor only with user verification (`amr` with `hwk` and `user`);
    every refused passkey, whatever the reason (signature, `uv_required`,
    account state), answers the same 404/101;
  - `POST /login/mfa/webauthn/options` and a `webauthn` factor in
    `POST /login/mfa`. The public routes share the 10-per-minute `auth:<ip>`
    bucket of `/login`.
- Recent sign-in for new ways in: linking a provider and registering a passkey
  need a session signed in within `engineAuth.reauthWindowSeconds` (default 600,
  60 to 86400); an older one answers 403, code 210, `reason: "reauth_required"`.
  A handed-off session counts from its parent's sign-in. With the account
  e-mails on, each new link and passkey sends a notice to the account's address.
- engine-auth capabilities: the boot report warns about a social provider
  engine-auth lacks (or that is not `oidc`/`oauth2`) and about
  `engineAuth.passkeys` without `passkeys`; the routes answer 501 (code -1) for
  them, from a 60-second cache of `engine/status` (a failed `engine/status` is
  remembered for 5 seconds).
- `zen parse import --accounts` sends each `_auth_data_<provider>.id` (never a
  token, read inside MongoDB; not `anonymous`) as `authData` to engine-auth
  0.2.3's `account/import`, counts the accounts (`authDataSent`) and shows the
  new warnings (`authdata_unknown`, `authdata_invalid`, `identity_taken`) with
  their provider.
- SDK (`@zuccadev-labs/zenith-client`): `ZenithUser.logInWith`, `linkWith`,
  `unlinkFrom`, `socials`, `passkeyLoginOptions`, `logInWithPasskey`,
  `mfaPasskeyOptions`, `passkeys`, `passkeyRegisterOptions`, `registerPasskey`,
  `renamePasskey`, `deletePasskey`, and a `{webauthn}` factor in `logInWithMfa`.
  `linkWith` no longer rejects with 108.

### Changed

- An engine-auth error code Zenith does not map answers a generic message ("The
  authentication service refused the request."), never engine-auth's
  `error_description`.
- CI: the `e2e (engine-auth, MongoDB)` job runs engine-auth 0.3.0 (was 0.2.1)
  and the new `tests/integration/engine-auth-identities.test.ts` (passkeys with
  a software authenticator, social sign-in with local OIDC and oauth2
  providers). engine-auth 0.3.0 no longer ships the `auth` facade
  (`libzutool_auth.so`): it is dropped from the pinned checksums and Zenith's
  verifier runs on `auth_core` alone (the facade fallback stays in code). The
  anonymous-account test runs on 0.1.17 to 0.2.2 only: engine-auth 0.2.3 removed
  anonymous accounts.

## [0.3.20] — 2026-12-16

Also `zen` 0.4.21 (new projects depend on the engine `^0.3.20`).

### Changed

- The engine-auth token verifier opens `auth_core` (`libzutool_auth_core`,
  engine-auth 0.2.0) first and falls back to the `auth` facade
  (`libzutool_auth`), which syncbin will retire, when `auth_core` is absent or
  does not list `auth.verify`. Both are looked up in `engineAuth.libDir`, then
  `$SYNCBIN_LIB_DIR`, then `$ZUTOOL_LIB_DIR`, with syncbin-ffi's `syncbin_*`
  then `zutool_*` symbols. One log line says which feature and version answers
  tokens (and, for the facade, why `auth_core` was not used).
- Anonymous users are refused everywhere, by design and whatever engine-auth's
  `anonymous.enabled` says (engine-auth 0.1.17+ can create anonymous accounts):
  - an engine-auth token whose `amr` contains `anon` is refused like a bad token
    (209 where a session is required), at sign-in, as a bearer and when a
    session refreshes (the session is ended), so an anonymous account never gets
    a `_User` or a `_Session`;
  - `POST /users` and `POST /login` with `authData.anonymous` (Parse's anonymous
    login and `linkWith("anonymous")`) answer 400, code 252
    (`UNSUPPORTED_SERVICE`, as Parse Server with anonymous users off), before
    engine-auth is called;
  - an engine-auth account view with `kind: "anonymous"` is refused by the
    account socket client (`anonymous_account`) and answered 209 by `/users/me`
    and the account flows; an engine-auth session with `amr` `anon` is left out
    of `GET /account/sessions`.
- `zen parse import --accounts` no longer sends Parse anonymous users
  (`_auth_data_anonymous`) without an e-mail or a password to engine-auth's
  `account/import`; the report counts them (`anonymousSkipped`). Their `_User`
  profiles are still copied.
- CI: the `e2e (engine-auth, MongoDB)` job pulls engine-auth 0.2.1 (binary and
  feature libraries) from registry.zucca.dev with oras (pinned,
  checksum-verified) and a read-only robot account, checks the manifest digest
  and every file's sha256 before running, and runs every integration file that
  starts engine-auth, so the tests gated on newer engine-auth versions run in
  CI. It no longer builds engine-auth 0.1.10 from zutool. Pull requests from
  forks and Dependabot skip it with a notice; on `main` and same-repository pull
  requests a missing registry secret fails it.

### Added

- With `engineAuth.accountSocket`, the boot reads engine-auth's `engine/status`
  once (2 s at most) and logs its `features` and `capabilities` (engine-auth
  0.2.0+). It warns when the app asks for something that engine-auth does not
  offer: `engineAuth.mfa.enabled` without `totp`, or a non-`local` `provider`
  without `ldap`. Warnings only; the boot goes on.
- Integration lab: engine-auth gets every `libzutool_auth*.so` of
  `ZUTOOL_LIB_DIR`, or of the new optional `ENGINE_AUTH_LIB_DIR`, so Zenith can
  be tested with the facade alone against engine-auth 0.2.0.

## [0.3.19] — 2026-12-16

Also `zen` 0.4.20 (new projects depend on the engine `^0.3.19`) and
`zenith-client` 0.5.4.

### Added

- The `fieldEncryption` piece (off by default): schema fields marked
  `sensitive: true` are stored encrypted at rest
  (`{"__type": "Encrypted", "v": 1, "kid", "ct"}`), bound to
  `tenant|class|objectId|field`, with per-tenant data keys wrapped by a keyring
  and kept in the hidden `_TenantKey` class. Zenith does no cryptography of its
  own: sealing, key wrapping and blind indexes are syncbin engine-vault features
  (`vault_keywrap`, `vault`) loaded over FFI; boot fails if the piece is on and
  they are missing. The database adapter is decorated, so REST, `/batch`,
  GraphQL, triggers, `Zen.DB`, LiveQuery (also between replicas) and exports
  read plaintext and the Parse wire format is unchanged.
- `searchable: true` on a sensitive field keeps a blind index (`_bi_<field>`,
  never sent to clients) for `$eq`, `$in`, `$ne` and `$nin`; other operators,
  sorting, `distinct` and aggregations on a sensitive field answer 102.
- Master-only `/field-encryption/*` routes and
  `zen fields status|encrypt|reencrypt|rotate|rewrap`: migrate a populated field
  to encryption (resumable, conditional writes, refuses to leave plaintext mixed
  in), rotate a tenant's data key and re-encrypt, rewrap data keys after a
  key-encryption key rotation.
- Crypto-shredding (GDPR art. 17): master-only
  `POST /field-encryption/keys/shred {tenantId}` and
  `zen fields shred --tenant <id> --yes` (without `--yes` it only lists what
  would be destroyed and exits non-zero). It writes a permanent tombstone
  (hidden `_TenantKeyShred`) first, deletes every `_TenantKey` generation of the
  tenant and zeroizes its cached keys; the tenant never gets a data key again
  (no `dek.new`), and its id cannot be reused by the multiTenant piece. Its
  sensitive values read as `null`, writing them answers 119, and every instance
  checks the tombstone before using a cached key (at most 5 s late). Then
  `KeyWrapProvider.destroyTenant` calls the keyring's `dek.destroy` (required at
  boot), which destroys the tenant's key-encryption key and the blind-index key
  derived from it, so backups of `_TenantKey` no longer unwrap.
  `immediate: true` means the destruction is final; a keyring that only
  schedules it answers `immediate: false`, returned as `keyringImmediate: false`
  and audited (a `pendingUntil` date may be added later, only alongside
  `immediate: false`). After it the keyring refuses that tenant for good, even
  if a database restore brings back its `_TenantKey` rows without the tombstone:
  reads are `null`, equality queries match none of its rows and writes answer
  119; Zenith never asks the keyring to recreate it (`allowRecreate`). Each
  shred writes an audit line (`zenith.field_encryption`,
  `field_encryption.shred`).
- `DELETE /tenants/:tenantId` (master) and `zen tenants delete --id <id> --yes`:
  shreds the tenant's data keys first when fieldEncryption is on (a failed shred
  deletes nothing), then revokes its API keys and removes its members,
  invitations and `_Tenant` row; audited as `tenant.delete`. Rows of
  tenant-scoped classes are kept.
- `liveQueryOnSensitive` (`equality` by default, or `any`): what a LiveQuery
  `where` may ask of a sensitive field. With `equality` it is what `/classes`
  answers (`$exists`, null, and `$eq`/`$in`/`$ne`/`$nin` on a searchable field);
  anything else answers 102 at subscribe and update time, since ranges and
  patterns let a subscriber infer values from which events arrive. Stored
  server-side (hidden `_FieldEncryptionSettings`), changed only through the
  master routes `GET`/`PUT /field-encryption/settings` or
  `zen fields config live-query`, audited;
  `fieldEncryption.liveQueryOnSensitive` in the config only applies until a
  value is stored.

- A signed-in user's engine-auth sessions (engine-auth 0.1.13+ over
  `engineAuth.accountSocket`): `GET /account/sessions` lists the account's live
  sessions of every client
  (`{results: [{sid,
  current, clientId, provider, amr, parentSid, createdAt, lastSeenAt, expiresAt, objectId?,
  installationId?, app?}]}`),
  `DELETE /account/sessions/:sid` ends one and those handed off from it,
  `POST /account/sessions/revoke-others` ends all but the caller's. `user`
  routes for a full Parse session only; the account is always the caller's, and
  a `sid` that is not one of its live sessions answers 404 (101). Zenith deletes
  the `_Session` rows of what ended, so their tokens stop at once. 30
  revocations per account per 15 min. Master-only
  `GET /account/users/:objectId/sessions`, `DELETE …/sessions/:sid` and
  `POST …/sessions/revoke`, republished by the admin piece as
  `/admin/users/:objectId/sessions…` (`users:read` to list, `users:manage` to
  end). 501 without the socket or with an older engine-auth. SDK:
  `ZenithUser.sessions()`, `revokeSession(sid)`, `revokeOtherSessions()`.
- Public `POST /account/username/check {username}` (engine-auth 0.1.14's
  `account/username-check`): `{available, username}` (the form engine-auth would
  store), 400 (142) with `reason` for an invalid name, nothing else about any
  account; 30 per minute per client IP. SDK: `validateUsername()` (RFC 8265
  PRECIS and engine-auth's rule, checked against engine-auth's shared vectors,
  vendored in `sdk/Typescript/test/data/`) and `ZenithUser.checkUsername()`.
- `POST /login`, `POST /login/mfa` and `GET /users/me` carry
  `usernameRequired: true` and `usernameSuggestion` for an account imported from
  Parse with a username engine-auth 0.1.14 does not accept, until it chooses one
  with `POST /account/username`. SDK: `user.usernameRequired`,
  `user.usernameSuggestion`.
- engine-auth 0.1.15/0.1.16 grace mode
  (`emailVerification: {mode: "grace", graceS}` in engine-auth's config,
  recommended in production with 86400): `POST /users`, `POST /login`,
  `POST /login/mfa` and `GET /users/me` carry `emailVerified` and, until it is
  confirmed, `verifyBy` (a Parse date) read from engine-auth's account view.
  SDK: `user.emailVerified`, `user.verifyBy`.
- Purge sync (`engineAuth.purgeSync`, on with `accountSocket`; `false` or
  `{intervalSeconds}`): polls engine-auth's `account/purged-since` and deletes
  Zenith's side of each account engine-auth deleted: `_User` through the CRUD as
  the server (`beforeDelete` and `afterDelete` on `_User` run, LiveQuery closes
  the user's sockets on every replica with 4001), its `_Session` rows, the
  `_Installation` rows pointing to it, and with the tenant piece its memberships
  and the pending invitations it sent. Nothing else the user owns is deleted.
  The cursor lives in the hidden class `_AuthPurgeSync` behind a lease, so it
  resumes after a restart and one instance walks the list at a time. Each
  account is audited (`zenith.account.purge`) with its id and reason only. It
  turns itself off on an engine-auth without the operation. Any `reason` in the
  list is cleaned the same way and recorded.
- `TenantTrait` `forgetUser(userId)`; LiveQuery closes a deleted `_User`'s
  sockets.
- `AccountSocketClient` gains `listSessions`, `revokeSession`,
  `revokeOtherSessions`, `accountView` and `checkUsername`; new exported types
  `SessionsApi`, `EngineSession`, `AccountLookupApi`, `AccountView`,
  `UsernameCheck`, `AccountImportWarning`, `PurgedApi`, `PurgedAccount`,
  `PurgedCursor`, `AccountHint`, and `PurgeSync` with `forgetAccount`.

### Changed

- Sign-up and sign-in data changes map engine-auth 0.1.15's refusals:
  `email_required` is 204, `username_taken` 202, `email_taken` 203, and
  `identifier_not_allowed` (`accounts.identifiers:
  ["email"]`) 142 with
  `reason`. A sign-up whose `username` equals its `email` (what many Parse apps
  send) no longer passes it to engine-auth as a user name.
- engine-auth's username refusals (0.1.14: `username_length`,
  `username_character`, `username_mixed_script`) answer 400 with code 142 and a
  `reason` field, at sign-up and in `POST /account/username`. That route no
  longer applies its own ASCII-only pattern: engine-auth decides (RFC 8265
  PRECIS, one script), and the profile keeps the form engine-auth stored.
- `zen parse import --accounts` sends each `_User`'s username and Parse Server's
  bcrypt `_hashed_password` to engine-auth's `account/import` (0.1.13+ verifies
  bcrypt and rehashes it with Argon2id at the first sign-in), so users keep
  their password. Users with a username but no e-mail now get an account too.
  The hash goes only to the socket, never to the output. The report's `accounts`
  has `withoutLogin` (no e-mail and no username) instead of `withoutEmail`,
  `bcryptImported`, conflicts with their `reason`, and engine-auth's `warnings`
  (`bad_username` with its `suggestion`, `unsupported_hash`) by id.
- The fieldEncryption `hashicorp` keyring docs and errors recommend
  `SYNCBIN_KEYRING_VAULT_ADDR`, `SYNCBIN_KEYRING_VAULT_TOKEN` and
  `SYNCBIN_KEYRING_VAULT_NAMESPACE` (keyring_hashicorp 0.1.1, engine-vault
  0.3.1), which keep the keyring apart from Zenith's Vault plugin
  (`VAULT_ADDR`); the connector falls back to `VAULT_*` and never mixes the two
  sets. The real-library test accepts either set.
- fieldEncryption follows the published engine-vault 0.3.0 contract
  (`vault_keywrap` 0.3.0, `vault` 1.3.0). `fieldEncryption.keyring`
  (`{provider, ref}`, e.g. `{provider: "local",
  ref: "<dir>"}`) is now
  required and validated, and every key operation names it; the boot fails
  without it or when `vault_keywrap` lacks `dek.destroy`. `provider` is `local`
  or `hashicorp` (`keyring_hashicorp` 0.1.0: `ref` is the Transit mount path,
  and the connector reads `VAULT_ADDR`, `VAULT_TOKEN` or `~/.vault-token`, and
  `VAULT_NAMESPACE` from the server's environment). A keyring or config carrying
  `key`/`keyPath`, or any field other than `provider` and `ref` (such as a
  token), is refused: Zenith never holds a master key or a Vault credential.
  Data keys are 64 hex, wrapped keys `zwrap:v2:…` (keys stored with 0.2.0 still
  open), and `envelope.seal/open` take UTF-8 `aad` and `plaintext`;
  `envelope.open` is always `strict` (a value that is not an envelope fails) and
  a `sealed: false` answer is still refused; a value opened with a previous key
  is resealed by the adapter with `envelope.seal`. "Tenant key destroyed" from
  `dek.new` and `blind`, as from `dek.unwrap` and `dek.rewrap`, is
  `TenantKeyDestroyedError`; a wrapped key of another tenant (`invalid` since
  0.3.0) is never taken for a destroyed one. `blind` refuses `|` in the tenant
  or field, and an `appId` with `|` is refused when the piece is on.
  `KeyWrapProvider.destroyTenant` is required; a shred answers
  `keyring:
  "destroyed"` or `"failed"` and, when the keyring only schedules
  it, `keyringImmediate: false` (audited as `zenith.keyring_immediate`) instead
  of `pendingUntil`. `GET /field-encryption/status` reports `keyring` (the
  provider) instead of `keyringDestroys`.
- `/schemas` refuses (119) turning a populated field sensitive or back, and
  deleting a populated sensitive column; `zen fields encrypt` migrates it
  instead.
- `compliance`'s `encryptPII` uses the fieldEncryption piece when it is on: PII
  fields that require encryption must be declared sensitive and are sealed by
  the adapter.
- `zen parse import` refuses a target class that has sensitive fields.

### Fixed

- Rotating an API key under a manager key reads the clock once, so the new key
  can no longer expire a few milliseconds after the manager that bounds it.

## [0.3.18] — 2026-12-15

Also `zen` 0.4.19 (new projects depend on the engine `^0.3.18`).

### Changed

- The engine loads `libzutool_auth` through `@zuccadev-labs/syncbin-ffi` ^0.3.1,
  which replaces `@zuccadev-labs/zutool-ffi` (same API; `ZutoolError` is now
  `SyncbinError`). It opens the new `syncbin_<id>_*` libraries and the current
  `zutool_<id>_*` ones, and reads `SYNCBIN_LIB_DIR`, then `ZUTOOL_LIB_DIR`.

## [0.3.17] — 2026-12-15

Also `zen` 0.4.18 (new projects depend on the engine `^0.3.17`). 0.3.16 and
`zen` 0.4.17 were never published; their changes are in this release.

### Added

- The `$select` and `$dontSelect` query operators in `/classes` queries (and
  `count`), with Parse Server semantics:
  `{field: {$select: {query: {className, where}, key}}}` keeps the objects whose
  `field` equals the `key` value (a dotted path) of some object the subquery
  matches; `$dontSelect` keeps the others. As with `$inQuery`, the CRUD runs the
  subquery as the caller, with the CLP `find` and read ACL of its class, so
  hidden objects add no value; it matches at most 1000 objects and counts
  towards the 5 subqueries per query. Other shapes are 102; a `key` that is not
  a field name, or is `ACL`, is 105.
- ScyllaDB adapter: Parse Dates, GeoPoints and Relations. Dates and
  `createdAt`/`updatedAt` go to `timestamp` columns and read back as with
  MongoDB (ISO strings for the timestamps, `Date` for the rest, which the CRUD
  answers as `{__type: "Date", iso}`); GeoPoints go to
  `frozen<tuple<double, double>>` (latitude, longitude) and read back as
  `{__type: "GeoPoint"}`. The join collection `_Join:<field>:<Class>` of a
  Relation maps to the table `_Join_<len(field)>_<field>_<Class>`, created on
  first use with indexes on `owningId` and `relatedId`, so
  `AddRelation`/`RemoveRelation` (from the CRUD or a trait's `db.update`) and
  `$relatedTo` work. `$nearSphere`, `$within` and `$geoWithin` run as a
  latitude-band prefilter in CQL plus an exact great-circle check and distance
  sort in the adapter; a geo query that would read more than 10,000 rows
  answers 102.
- `scylla://host:port/<keyspace>`: the keyspace the adapter's client connects
  to.
- `tests/integration/scylla-adapter.test.ts`, against a real ScyllaDB node
  (`ZENITH_TEST_SCYLLA`).

- `zen parse import` copies a MongoDB database written by Parse Server into the
  database of a Zenith app: every class in Parse's `_SCHEMA` (converted to how
  Zenith stores it: `_created_at`/`_updated_at` → `createdAt`/`updatedAt`,
  `_p_<field>` → Pointer, `_acl`/`_rperm`/`_wperm` → `ACL`, `[lng, lat]`
  GeoPoints → GeoJSON with a `2dsphere` index, File names →
  `{__type: "File", name}`, Polygons and Bytes to their Parse values), the class
  definitions into `_SCHEMA` (fields, CLP, indexes; the engine keeps its own for
  `_User`, `_Role`, `_Session` and `_Installation`), the `_Join:<field>:<Class>`
  relations, `_User` and `_Role`. Fields that start with `_` (password hashes,
  tokens, `authData`, lockout counters) are dropped unread; `_Session`, Parse
  Server's internal classes and, unless `--installations`, `_Installation` are
  skipped. Writes are upserts by objectId, so a re-run gives the same result; a
  target that already holds data for those classes is refused unless `--merge`.
  `--dry-run`, `--classes`, `--batch` and `--json`; URIs are printed without
  credentials or query string. With `--accounts <socket>`, each copied `_User`
  with an e-mail gets an engine-auth account with the same id through
  `account/import`, without a password (Parse's bcrypt hashes are not sent).
- The engine exports `AccountSocketClient` (engine-auth's local account API)
  with `importAccounts`, and the types `ImportedAccount` and
  `AccountImportResult`.

- `POST /batch` takes `/users/<objectId>` and `/roles[/<objectId>]` operations
  (with or without the `/parse` mount prefix), as Parse Server does. Each
  resolves to `_User` or `_Role` like the router's Parse aliases, so it runs the
  same CRUD call and checks as the standalone route: a user reads and saves only
  its own profile, roles stay master key only, an API key needs the scope of
  each operation, and `_Role` writes clear the role caches. Sign-up
  (`POST /users`) and `/users/me` are refused per operation with 119: sign-up
  goes to engine-auth under its per-address limit, which a batch would multiply
  (a difference from Parse Server).

### Changed

- ScyllaDB adapter: class and field names are quoted in CQL, so tables are
  created with quoted, case-preserving names (`"_Session"`, `"leaseUntil"`).
  Unquoted, CQL folded camelCase to lower case and rejected names starting with
  `_`, so no statement on `_Session` or `_User` could run.
- ScyllaDB adapter: `update` and `updateIf` stamp `updatedAt` and ignore a given
  `createdAt`/`updatedAt`, as the MongoDB adapter does; columns a row never set
  are left out of the object instead of read as `null`; `bigint` values read
  back as numbers.
- The database-agnostic Parse value helpers (dates, GeoPoints, geo conditions,
  Relation operations) moved from `mongo-values.ts` to `parse-values.ts`, shared
  by both adapters.

- Writes through `/classes` and `/batch` are checked against every Parse field
  type the class schema declares, as Parse Server does: String, Number, Boolean,
  Date, Object, Array, Pointer and Relation (with `targetClass`), GeoPoint,
  Polygon, File, Bytes and ACL. Field operations must fit too: `Increment` only
  on Number, `Add`/`AddUnique`/`Remove` only on Array,
  `AddRelation`/`RemoveRelation`/`Batch` only on a Relation of that class,
  `Delete` on anything. A mismatch is 400 with code 111 (`INCORRECT_TYPE`) and
  Parse's message
  (`schema mismatch for Class.field; expected Number but got
  String`); before,
  only Number and Boolean were checked, with code 142. A missing required field
  is still 142. Only the fields a write sets (or a `beforeSave` trigger changes)
  are checked, so objects already stored with a mismatched value stay readable
  and updatable. Unlike Parse, a Date field also takes an ISO 8601 string with
  time and zone (how the Zenith SDK sends a JavaScript `Date`), and
  `_Role.users`/`_Role.roles` also take arrays of Pointers, the other form
  Zenith reads role members from.
- **Behaviour change:** Cloud Code's `Zen.DB.insert`, `update` and `delete` now
  write through the app's CRUD, the same pipeline as `/classes`, instead of
  straight to the database adapter. As the request's user they check the class
  and its CLP (119), the object's write ACL (101), give a new object without an
  `ACL` its creator alone (123 without a user) and refuse classes starting with
  `_`; with `useMasterKey`, in a job or outside a request they skip CLP and ACL
  and add no default ACL. Every write normalises the ACL, applies the schema's
  defaults and required fields, runs `beforeSave`/`afterSave` or
  `beforeDelete`/`afterDelete` (with `req.user` or `req.master`), emits the
  object events and reaches LiveQuery; a duplicate on a unique index answers
  137. `updateIf` checks the class and CLP too but runs no triggers. Code that
  relied on the bypass passes `{ useMasterKey: true }`; the new
  `{ useMasterKey: true, triggers: false }` writes exactly as before (without
  the master key it is a 119). Field names must be Parse names (105).
- Object triggers no longer run again for writes they make on what they guard:
  inside a `beforeSave`/`afterSave` of a class, saving that class skips its save
  triggers; inside a `beforeDelete`/`afterDelete`, deleting the same object
  skips its delete triggers (other objects of the class still run theirs). An
  `afterSave` that saves its own object used to loop forever.

### Fixed

- API keys: a rotation grace capped by a manager's expiry could end a few
  milliseconds after it (the grace and its end came from two clock readings). It
  now ends at the cap at most.

- Tenant invitations: when two accepts of the same invitation race, the loser
  always gets 404 (already used); before, it got 409 or 404 depending on timing.
  An existing member still gets 409, and the invitation stays pending.

### Security

- A customer's identity-provider token without a `sub` claim is refused (401).
  Before, every such token became the same OAuth principal with an empty `sub`,
  so code keyed on `req.principal.sub` would mix different people's data.

## [0.3.15] — 2026-12-13

Also `zen` 0.4.16 (new projects depend on the engine `^0.3.15`) and
`@zuccadev-labs/zenith-client` 0.5.3.

### Added

- Two-factor sign-in (TOTP) on top of engine-auth 0.1.9+ (`mfa` in its config).
  `POST /login` of an account with a second factor answers 401, code 210
  (`MFA_REQUIRED`, Parse's `MFA_ERROR` slot) with
  `{mfaToken, expiresIn, methods}` and opens no session;
  `POST /login/mfa
  {mfaToken, code | recoveryCode}` finishes it and answers as
  `/login`. A wrong code is 400 (210, retry with the same token); an expired,
  spent or worn-out token is 400 (101). `/login/mfa` counts in the strict per-IP
  login limit.
- Second-factor management for the signed-in user (access `user`, full Parse
  sessions only; a session limited to a micro-app gets 403, 119):
  `GET /account/mfa`, `POST /account/mfa/totp/enroll`,
  `POST /account/mfa/totp/confirm`, `POST /account/mfa/recovery` and
  `POST /account/mfa/disable` (the last two need `code` or `recoveryCode`). They
  call engine-auth's `/api/mfa` endpoints with the session's own access token,
  now kept sealed in `_Session.access`.
- `engineAuth.mfa: {enabled, requiredRoles, requiredUsers}` (off by default): a
  listed user (`_User` objectId) or a holder of a listed `_Role` or engine-auth
  group whose session did not pass a second factor reaches only `GET /users/me`,
  `GET /sessions/me`, `POST /logout`, `GET /health`, `POST /login`,
  `POST /login/mfa` and the MFA set-up routes; anything else is 403, code 210,
  with `mfaSetupRequired: true` (gate `mfa-policy-gate`, order 6). After
  confirming, the user signs in again. Such a user cannot turn the second factor
  off (403, 119). The master key is unaffected. A bad value stops the boot.
- `_Session.mfa` records whether the sign-in passed a second factor (`amr` with
  `otp` or `mfa`); a handed-off session inherits its parent's. `ctx.auth.mfa`,
  `GET /sessions/me` (`mfa`, and `restricted` for a held-back session) and
  `mfaSetupRequired` on `/login` and `GET /users/me` expose it.
- `@zuccadev-labs/zenith-client`: `ZenithUser.logIn` throws
  `ZenithMfaRequiredError` (a `ZenithError` with code 210) carrying `mfaToken`,
  `expiresIn` and `methods`;
  `ZenithUser.logInWithMfa(mfaToken, {code} |
  {recoveryCode})`, `mfaStatus()`,
  `enrollTotp()`, `confirmTotp(code)`, `regenerateRecoveryCodes(factor)`,
  `disableMfa(factor)` and the `mfaSetupRequired` getter. `ZenithError.data`
  carries the extra fields of an error answer.

### Changed

- The engine-auth end-to-end CI job builds zutool at the engine-auth 0.1.10
  commit (it was before 0.1.9) and covers TOTP enrolment, the two-step login,
  recovery codes and the MFA policy.

### Fixed

- `@zuccadev-labs/zenith-client`: `ZenithLiveQueryClient.close()` no longer
  reconnects. Before, any close code other than 4001/4003 (a normal 1000 from
  `close()` included) scheduled a reconnect. An explicit close now sets a flag
  and cancels a pending reconnect; a server `error` with `reconnect: false`
  (209, session ended) also stops reconnecting until the next `subscribe()`.

## [0.3.14] — 2026-12-13

Also `zen` 0.4.15 (new projects depend on the engine `^0.3.14`).

### Added

- `engineAuth.scopedSessionFunctions` (default `[]`): Cloud Code functions that
  every session limited to a micro-app may call besides its app's own, such as a
  panel's read-only `org_mine`, `org_get` and `org_member_list`. They run as the
  user, so their own checks apply. Names must be exact (non-empty, no spaces, no
  `*`, at most 128 characters, at most 100 names) and not claimed by a declared
  micro-app; a bad list stops the boot. If a micro-app declared later claims a
  listed name, the app's ownership wins. Full sessions are unaffected.

## [0.3.13] — 2026-12-13

Also `zen` 0.4.14 (new projects depend on the engine `^0.3.13`) and
`@zuccadev-labs/zenith-client` 0.5.2.

### Added

- Session handoff limited to one micro-app: `POST /account/handoff` accepts
  `app` (the id of a micro-app declared with `Zen.Apps.define`; any other value
  is 400, code 142). The session redeemed from that code is stored with `app` in
  `_Session` (`restricted: true`), keeps it across refreshes, and reaches only
  that app's functions and routes plus `GET /users/me`, `GET /sessions/me`,
  `POST /logout` and `GET /health`; everything else, including other apps'
  functions, functions no app claims, `/classes`, `/account/*` and a new
  handoff, answers 403, code 119. Sockets (LiveQuery, media rooms) refuse it.
  The redeem answer and `GET /users/me` carry `sessionApp`, and the audit line
  ends with `app=<id>`.
- `engineAuth.handoffRequireApp` (default `false`): refuse a handoff code that
  names no micro-app (400, code 142).
- SDK: `ZenithUser.handoff(codeChallenge, { app })` and `user.sessionApp`.

### Security

- A handoff code redeemed by a micro-app no longer has to yield a full session:
  panels that pass `app` keep their own Cloud Code (and the account routes) out
  of the micro-app's reach. Without `app` the session is full, as before.

## [0.3.12] — 2026-12-13

Also `zen` 0.4.13 (new projects depend on the engine `^0.3.12`).

### Added

- The package exports the cap-lift rule: `grantsUnlimited`, `isCapKey`,
  `FEATURE_KEY` and `UNDECLARED_LIMIT_CEILING`, so an engine that writes
  `_License` itself applies the same rule as Zenith.

### Fixed

- A feature flag (`feature_*`) set to `null` no longer counts as lifting a cap:
  a flag is never a lift, whatever its value.
- The API key audit header said `key.verified` is sampled 1/100; it is written
  on every successful verification that passes the key's rate limit.

## [0.3.11] — 2026-12-12

Also `zen` 0.4.12 (new projects depend on the engine `^0.3.11`).

### Added

- Plan overrides: `PUT /plans/:app/:plan` (`{ limits }`, per limit a number or
  `null` for no limit; an absent limit inherits the declaration),
  `GET /plans/:app/:plan` (declared, override, effective and the number of
  customers with a license in force on it) and `DELETE /plans/:app/:plan`,
  master-only, also under `/admin/plans/…`. Stored in `_PlanOverride`; reach
  every customer of the plan within 30 s; each change is an admin audit line
  (`plans.set`/`plans.reset`) with before, after and the affected count.
- Unlimited licenses: `unlimited: true` on a `_License` reads every cap as
  `null` (Zenith's limits, the app's `limitsSchema`, `max*`/`requests*` keys and
  any key a plan gives a number); `feature_*` flags and the app's other keys
  keep their value. Usage is still recorded and the per-customer safety cap
  still applies. A license in force whose `maxKeys` is `null` lifts the
  customer's key cap; a plan that says nothing about `maxKeys` does not.
- RBAC permission `plans:manage`, held by no base role but `superadmin`: needed
  for `/admin/plans/…` and for a license body sent through `/admin/licenses`
  that lifts a cap: `unlimited: true`, a `null` limit, or a number above what
  the target plan (the body's, else the license's) gives that limit (above 1e9
  when that plan does not cap it). A number the license already had may stay
  only on the same plan; a downgrade keeping numbers above the new plan is a
  lift. Bringing back a revoked or expired license counts its lifts as new.
  `licenses:manage` keeps covering numeric changes within those bounds. A
  pattern such as `*:manage` does not grant `plans:manage`.
- `requestsPerSecond` quota in metering, enforced only when the plan or license
  sets it.
- Per-customer safety cap, `ZENITH_TENANT_SAFETY_RPS` (default 300 requests per
  second per customer and replica, counted in memory): applies whatever the
  license, unlimited ones included; not part of any plan. 429 with code 155.
- `limitsSchema` in `Zen.Apps.define` (the app's own numeric limits, with a
  label, so a panel can offer them); `GET /licenses/apps` now returns each app's
  `limitsSchema` (Zenith's own limits included), `plans` with the overrides
  applied, `declaredPlans` and `overrides`.
- `Zen.Licenses.{effective, plans, set, invalidate}`: one place that resolves a
  customer's limits. `set(tenantId, app, patch, { by, fn?, allowLift? })`
  requires who asks, audits before and after (`licenses.set`), and throws on a
  lift without `allowLift: true`. With an external cache (`REDIS_URI`), writes
  to licenses and plans bump a shared generation that every replica checks every
  2 s.

### Changed

- `GET /licenses/apps` returns `plans` with the operator's overrides applied;
  the declared ones moved to `declaredPlans`.
- A license must name one of its app's declared plans (own keys only; an app
  with no plans accepts any name): `POST /licenses`, `PUT /licenses/:id` and
  `Zen.Licenses.set` refuse others with 400/142. Limits that look like caps
  (Zenith's, the schema's, `max*`, `requests*`, or numeric in a plan) must be a
  finite number ≥ 0 or `null`; `feature_<id>` keys are always accepted as the
  app's own (a number, `true` or `false`); other keys only if the app declares
  them.
- `POST /licenses` and `PUT /licenses/:id` audit every write with the license
  before and after (plan, limits, unlimited, status, dates).

## [0.3.10] — 2026-12-12

Also `zen` 0.4.11 (new projects depend on the engine `^0.3.10`).

### Security

- Master access is audited: each network request granted master access by the
  static master key, by a `Zen-Internal-Token` or by an API key with scope `*`
  writes one ECS line with `event.dataset: "zenith.master"` (`master_key.used`;
  `internal_token.used` with the token's `iss`, `sub` and `jti`; `api_key.used`
  with the key's public id), with the method, the path without its query string,
  the client address and its source (path and address cut to 256 characters). A
  master key presented and refused (`http_off`, `not_loopback`, `proxy_headers`,
  `wrong_value`) writes `master_key.refused`, at most 10 lines a minute per
  reason and process; what the limit drops is counted in a
  `master_key.refused_suppressed` line (`zenith.suppressed` by reason) on the
  first request after the minute closes. `proxy_headers` is used only for a
  loopback or trusted-proxy connection, so a remote client cannot pick its
  reason. No credential, header or body is logged. The free-text `[SecOps]`
  refusal warnings are replaced by these lines.
- A function chain started by an API key keeps that key's scopes: when a key
  invokes a function that is not public (`POST /functions/:name` or MCP
  `tools/call`, also with a session alongside), every `Zen.Cloud.run` in that
  chain, at any depth, needs the key to cover the target
  (`functions:invoke:<name>`) unless the target is public. The key's scope is
  checked, not the target's access: a key with `functions:invoke` reaches a
  master-only helper through a chain, as internal helpers are reached. A public
  entry function starts no chain, so it serves a key as it serves an anonymous
  caller. Otherwise it throws 119 with a generic message (the function's name is
  only logged) and the target does not run. An unknown name answers the same 119
  unless the scopes cover it (then 141). Before, a key limited to
  `functions:invoke:inv_*` could reach `vault_*` through an `inv_*` function
  (confused deputy). `master: true` does not skip the check. Triggers, custom
  routes, LiveQuery, jobs and `Zen.Events` handlers start no chain, and event
  handlers never inherit the emitter's. **Breaking** for micro-apps whose
  functions, invoked by a key, call functions outside that key's scopes: add
  their own authorization check and pass `asServer: true`, or widen the key's
  scopes.
- Durable `Zen.Events` handlers of an event emitted with an API key run with the
  key's current scopes (`ApiKeyManager.currentScopes`), not the ones it had when
  the event was queued.

### Added

- `ZenCloudRunOptions.asServer`: runs a `Zen.Cloud.run` call with the server's
  authority, ignoring the scopes of the API key that started the chain, for use
  after the function's own authorization check. It covers that call only; the
  licence, the customer and metering still apply.
- `ApiKeyManager.currentScopes(id)`: the key's scopes now, or null when it no
  longer works.

### Changed

- Metering counts each `Zen.Cloud.run` call made inside a request into another
  micro-app's function as `fn:<name>` for that micro-app (ok, error, or denied
  when refused by scope, licence or quota), with the request's app, customer and
  subject, as the same call over HTTP, and checks that micro-app's quotas (over
  them, 155 and the target does not run). Helpers of the caller's own micro-app,
  functions of no micro-app, master-key requests and jobs are not counted; the
  outer HTTP or MCP call is still counted once by the gate or MCP. Metering
  failures never fail the call.

## [0.3.9] — 2026-12-11

Also `zen` 0.4.10 (new projects depend on the engine `^0.3.9`) and
`@zuccadev-labs/zenith-client` 0.5.1 (`LiveQueryClient` sends the chosen
customer and stops reconnecting after 4001/4003).

### Added

- `/t/:tenantId/members` and `/t/:tenantId/invitations` (multiTenant), for a
  customer's admin (its key with scope `tenant:admin`, or the master key). A
  customer never adds a user by itself: `POST /t/:tenantId/members` with
  `{ email, role }` creates an invitation and always answers 202 with its id,
  whether an account has that email or not and whether it is already a member.
  The user accepts or declines it with its own session through
  `/zen/tenant-invitations` (list, `/:invitationId/accept`,
  `/:invitationId/decline`), only when its email is verified and equals the
  invited one. Invitations expire after 7 days, are used once (claimed with a
  conditional write), can be revoked, stop working when the key that sent them
  is revoked or the customer is suspended, and are capped per customer (100
  pending, and 30 per hour counted in the database across replicas, refused
  requests not counted; 429/155). Emails compare as stored: trimmed, NFKC, ASCII
  letters lowercased; an address with non-ASCII characters that NFKC changes
  (the Kelvin sign, full-width letters) is refused (142), at invitation and on
  the accepting profile. The list of members shows `username` and `email` only
  of members who joined by accepting. Changing a role, removing a member and
  listing are also there; the master key may still add a user directly by
  `userId`. A micro-app's new `ownerRoles`
  (`Zen.Apps.define({ ownerRoles: ["owner"] })`) keeps the last member holding
  one of those roles: counted without a cap and checked again after the write,
  which is undone (409) when two admins demote or remove the last owners at
  once. Every read, change and refusal is audited (`tenant.member.*`,
  `tenant.invitation.*`, `event.dataset: zenith.tenant`): the role on add and
  remove, `from`/`to` on a role change, and emails only as their HMAC-SHA256
  (`zenith.email_hmac`) under a secret of its own, never derived from another
  and never logged: `ZENITH_AUDIT_HMAC_KEY` (at least 32 characters) or 32
  random bytes the first replica stores in `_AuditKey`. The hourly cap is
  checked before the write, so concurrent invitations may pass it by a few.
- ACL and CLP entries `tenant:<id>`: the members of that customer. Held by a
  user acting in that customer (`Zen-Tenant-Id`) whose `_TenantMember` row the
  tenant gate found, and by that customer's API keys; never by the anonymous, a
  key of no customer, the operator acting as one, or a member acting in another
  customer. Applied by `/classes`, `Zen.DB` and LiveQuery. Without the
  multiTenant piece nobody holds one.
- `Zen.Cloud.defineSchema(…, { tenantScoped: true })`: each object belongs to
  the customer in its `tenantId`, and the class is isolated per customer in
  `/classes` (and `/batch`), `Zen.DB` without `useMasterKey` and LiveQuery.
  Reads (find, get, count, include, subqueries) return only the request's
  customer's rows, and none to a request without a customer. Updates and deletes
  match only a row of the request's customer, in the same database operation
  where the adapter can (`updateIf`/`deleteIf` on MongoDB); another customer's
  row answers 101. Creates get the customer's id when they send none and cannot
  name, change or remove another, nor apply any operation to `tenantId`
  (relations included) (119). A request without a customer writes nothing (119).
  The ACL and CLP still apply on top, and records hung off a record (notes,
  comments, attachments, timeline, favorites, tags) follow the same rule. The
  master key, `useMasterKey` and code outside a request (jobs) read and write
  any customer. The option is set in code only (`/schemas` does not change it),
  and Cloud Code loads before the server listens.
- LiveQuery and customers: a connection belongs to its upgrade request's
  customer or to the one `connect` names (`tenantId`, checked: member, the key's
  own customer, existing and active; otherwise `error` 119/101 and close 4003).
  In a class declared `tenantScoped`, an object reaches only its customer's
  connections (a connection without a customer receives none of the class; the
  master key without a chosen customer sees all); other classes keep the ACL as
  their only filter, as before. Removing a member (`/t/:tenantId/members` or
  `/tenants/:tenantId/members`) publishes a `_TenantMember` delete through the
  fan-out, which closes the member's sockets in that customer and drops its
  subscriptions in others' connections. The session recheck also drops members
  who left and closes every socket of a customer suspended or removed since,
  key-only ones included. A `superadmin` may watch a customer it is not a member
  of when it asks (`connect` with `actAsOperator: true`, or
  `Zen-Act-As-Operator: 1` on the upgrade request): audited
  (`tenant.act_as_operator`), without the customer's `tenant:<id>` entries, and
  closed at the recheck once it is no longer `superadmin`. The audit line
  carries the client's address (`client.ip`).
- API key scope `data:subscribe`: LiveQuery subscriptions with a key in the
  upgrade request's headers and no user session (agents), together with
  `data:read` (one without the other subscribes to nothing). `data:*` and `*`
  cover both. The key sees what `/classes` shows a key; a revoked or expired key
  closes its socket at the session recheck (`ApiKeyManager.isActive`).
- `Zen.Events.emit(name, payload, { durable?, tenantId?, maxAttempts? })` and
  `Zen.Events.on(name, handler)`: events `<app>.<entity>.<action>` between
  micro-apps. Handlers run after `emit` returns, isolated (one failing is logged
  and reaches nobody), in the emitter's customer, principal and user, and as the
  micro-app whose code registered the handler. Code of a micro-app (its
  functions, jobs, routes it names with `app` or under its `routes`, and
  handlers it registered) emits only its own names (119 otherwise), and
  `event.app` records which app emitted; code of no micro-app (triggers and
  handlers registered at a module's top level included) emits only names no
  declared micro-app claims; `Zen.Events.on(name, handler, { app })` runs such a
  handler as the declared micro-app the name belongs to. `Zen.Apps.define`
  refuses two micro-apps whose `functions` or `routes` overlap, and a route
  prefix claims whole segments (`/mem` does not claim `/memory/…`). An inbound
  route's `app` must own the route's path or define the route from its own code.
  In process by default (at most once, this replica); `durable: true` stores a
  `zen.event` job in the durable queue (at least once, any replica, every
  handler runs again on a retry: dedupe by `event.id`). When a durable event
  runs, the emitter is checked again: the customer must exist and be active
  (else the job fails with that reason), roles are read from `_Role` again
  (directory groups dropped), `tenant:<id>` only for a member still, the
  operator only while `superadmin`, a key only while active, an OAuth principal
  is dropped, and a user whose `_User` profile is gone is dropped. A request
  cannot emit for another customer; nesting stops at 8; payloads are JSON up to
  64 KiB.
- `Zen.Notifications.send(userId, { title, body, link, type?, targetClassName?, targetId? }, { anyUser? })`:
  stored in `Notification` and delivered at once through the notifications piece
  (SSE stream, engine-push). In a customer's request only to its members (119),
  and the notification keeps that `tenantId`. With the multiTenant piece, code
  without a customer must pass `{ anyUser: true }` as the third argument (119
  otherwise; the draft's other keys, `anyUser` included, are dropped), and each
  such send is audited (`notifications.send_any_user`). `link` is an app path
  that stays on the app's origin, or a URL written as `http://` or `https://`;
  control characters, spaces, backslashes, `http:host` and `https:/host` are
  refused.
- Client SDK (`@zuccadev-labs/zenith-client`): `LiveQueryClient` sends the
  chosen customer (`Zenith.setTenant`, `initialize({ tenantId })`) as `tenantId`
  in `connect`, and no longer reconnects by itself after a close with code 4001
  (session ended, key revoked) or 4003 (not allowed in that customer), which
  would be refused again in a loop; the next `subscribe()` opens a new socket.
- `ctx.actor`: the caller as an audit record names it (`master`, `user:<id>`,
  `key:<public id>`, `inbound:<app>`, `oauth:<sub>`), set by the router from the
  principal (`actorOf`). Audit records read it instead of `ctx.apiKey`, so no
  log line is built from the credential object.

- `Zen.API.defineRoute` hands the handler `req.rawBody`: the request body
  exactly as received (`Uint8Array`), for signature checks; `req.json()` and
  `req.text()` still work. Routes may declare `maxBodyBytes` (a positive
  integer, at most 50 MiB).
- `Zen.Crypto.verifyHmac(alg, secret, rawBody, signatureHeader)`: HMAC (`sha1`,
  `sha256`, `sha384`, `sha512`) verification in constant time for `sha256=<hex>`
  (GitHub), plain hex (Gitea) and base64/base64url (Shopify). A prefix naming
  another algorithm, a digest of the wrong length or a missing header is
  `false`; an empty secret or an unknown algorithm throws. Also
  `Zen.Crypto.signHmac` and `Zen.Crypto.secretEquals` (GitLab's
  `X-Gitlab-Token`).
- Webhook delivery records:
  `Zen.Crypto.onceDelivery(integration, deliveryId, fn, { ttlSeconds })` runs
  `fn` once per delivery id and releases the claim when `fn` throws, so the
  sender's retry is not lost;
  `Zen.Crypto.claimDelivery(integration, deliveryId)` returns a claim with
  `release()`, or null for a repeat. Claims are scoped to the request's app,
  micro-app and customer plus the integration (one customer cannot claim
  another's ids first), live in `_InboundDelivery` with a TTL index on
  `expiresAt` (MongoDB), and an expired claim is taken over atomically.
  `Zen.Crypto.withinTolerance(timestamp, seconds)` checks a signed timestamp.
  They stop replays only when the sender signs the id or a timestamp (Standard
  Webhooks, Stripe, Slack); an unsigned id such as `X-GitHub-Delivery` only
  dedupes the sender's own retries. `createIndex` takes `expireAfterSeconds`;
  `db.deleteIf(class, id, conditions)` deletes atomically (MongoDB).
- Inbound routes of a micro-app:
  `Zen.API.defineRoute({ access: "public", app, tenantFrom, … })`. The router
  reads the body under the route's own limit, `tenantFrom(req, ctx)` verifies it
  and answers the customer (or null: 401, code 209, not metered), and the gates
  then run for that customer: a suspended customer and a missing license are
  refused (403, code 119), the license's quotas apply, and metering counts it
  under the subject `inbound:<app>`. These routes need no app header (webhook
  senders cannot send one), their body is never rewritten as a Parse JS SDK
  request, and the caller's session, API key, master key and `Zen-Tenant-Id` are
  ignored: the handler and the Cloud Code it calls run without a session.
  `tenantFrom` gets a copy of the request and runs in the app with no session.
  Without the licenses piece these routes are always refused. The handler sees
  `ctx.inbound = { app, tenantId,
  context }` and a principal of kind
  `inbound`.
- `Zen.Plugins.Vault` Transit: `context` on encrypt/decrypt (derived keys),
  `transitCreateKey` (never exportable; an existing key with other settings
  throws), `transitRotateKey`, `transitRewrap`, `transitDataKey`,
  `transitKeyInfo`, `transitDecryptBytes`, and `forTenant(keyName, tenantId?)`,
  which binds every operation to the context `tenant:<id>`: only on a derived
  key (another is refused on first use; the check is redone every minute), and
  inside a request only for the request's customer (naming another throws).
  Jobs, schedules and an inbound route's `tenantFrom` names one with the grant
  it receives (`{ grant: ctx.tenantGrant }`), which nested calls, triggers and
  timers do not inherit and which closes when `tenantFrom` returns; code outside
  any context must pass `{ system: true }`. `Zen.Cloud.run` passes only the
  known context fields to the function it calls. `VaultClient` and its Transit
  types are exported.
- `ZENITH_EGRESS_ALLOW_HOSTS`: internal destinations `Zen.Cloud.httpRequest` may
  reach, also in production. An exact origin (`http://127.0.0.1:1337`) opens
  that scheme, host and port, `http` and private addresses included; a host
  (`host:port`, `[ipv6]:port`) or a CIDR (at most /8 for IPv4, /32 for IPv6;
  wider ones are ignored with a warning) opens private addresses over `https`
  only, never link-local ones; a CIDR covers an IP literal or a name whose
  addresses all fall in it. Cloud metadata endpoints are never reachable, listed
  or not.

### Changed

- **Behaviour change.** `Zen.Cloud.httpRequest` goes through the engine's egress
  policy. Before, it was a plain `fetch` to any destination. Now: `https:` only
  and every resolved address public (no loopback, private, link-local,
  `0.0.0.0`, IPv4-in-IPv6 or cloud metadata, in any spelling); redirects only
  with `followRedirects`, as in Parse (at most 10, each hop checked again, no
  https→http, no body resent to another origin, and only `Accept`,
  `Accept-Language`, `Content-Language`, `User-Agent` and `Content-Type` sent to
  another origin); a 10 s timeout (`timeoutMs`, at most 60 s) and a 10 MiB
  response limit (`maxResponseBytes`, at most 50 MiB). The response adds
  `bytes`, `buffer`, `json()`, `url` and `redirected`; `data` is still the text
  when the body is not JSON. **If your Cloud Code calls the engine itself or
  internal services, set `ZENITH_EGRESS_ALLOW_HOSTS` before upgrading.**
  `ZENITH_EGRESS_ALLOW_HTTP=1` and `ZENITH_EGRESS_ALLOW_PRIVATE=1` relax it for
  development; the latter is ignored in production.
- The outbound policy (webhooks, hooks, automations, `httpRequest`) never
  reaches cloud metadata endpoints (`169.254.169.254`, `169.254.170.2`,
  `169.254.170.23`, `100.100.100.200`, `fd00:ec2::254`, `fd20:ce::254`), even
  with a development flag; `Zen.Cloud.httpRequest` refuses names DNS cannot
  resolve even with `ZENITH_EGRESS_ALLOW_PRIVATE` (`localhost` is loopback),
  while operator-configured targets (Prometheus, Loki, webhooks and hooks with
  `ZENITH_WEBHOOKS_ALLOW_PRIVATE`) leave such names to `fetch` (`/etc/hosts`,
  DNS outages); also refuses `::/96`, `::ffff:0:0:0/96` and `fec0::/10`; bounds
  its DNS lookups by the request's deadline; and its error messages no longer
  carry the resolved addresses (the log keeps them).

### Fixed

- **Security.** `Zen.DB.update` and `Zen.DB.updateIf` published to LiveQuery the
  adapter's partial result (the changed fields, without the ACL), which every
  subscriber of the class could read: one who could not read the object got an
  `enter` with the changed fields. They now read the row back and publish, and
  return, the whole object.
- `Zen.DB` writes an `ACL` in the Parse shape (`read`/`write`) as the CRUD
  stores it (`r`/`w`). Before, it was stored as given and then granted nothing.
  It is read as Parse Server reads one: any entry key Parse keeps (role names
  with spaces, any user id), a permission grants only with `true`,
  `{ __op: "Delete" }` removes the ACL on an update, and only what Parse refuses
  or cannot be stored is a 123 (a non-object, `*unresolved`, an empty key, one
  starting with `$` or holding a `.`).
- `/classes` accepts ACL entries for role names with spaces
  (`role:Content Editors`), as Parse does.
- `Zen.DB.insert` applies Parse operations as Parse does on create (`Increment`
  → its amount, `Add` → the array) and writes `AddRelation`/`RemoveRelation`
  once the object exists, so a `_Role` created with
  `users: { __op: "AddRelation", … }` gives the role. Before, the operations
  were stored as literal objects.
- MongoDB: a `Pointer` is stored with its keys in the SDKs' order (`__type`,
  `className`, `objectId`), and queries on a pointer (equality, `$eq`, `$ne`,
  `$in`, `$nin`, `$all`) and `Remove` match all six key orders, and `AddUnique`
  keeps one copy of a pointer stored in another order. A unique index still sees
  two orders as different values: rewrite such rows before relying on one (no
  boot migration). Before, a pointer Cloud Code wrote in another key order never
  matched a query from an SDK. Pointers stored by earlier releases need no
  migration: they keep matching.
- Vault Transit encrypt/decrypt handle UTF-8 text: `btoa` threw on characters
  outside Latin-1 and decrypt returned the bytes as Latin-1. Ciphertexts written
  before (Latin-1) still decrypt to the same text. Transit key names are checked
  (no `/` or `..`) before any request.

## [0.3.8] — 2026-12-11

Also `zen` 0.4.9 (new projects depend on the engine `^0.3.8`).

### Added

- `Zen.DB.count(className, { where }, options?)`: how many objects match that
  the caller may read, with the same query checks as `find` (a filter outside
  `where` is a 102) and the same ACL filter. The adapter counts when it can
  (MongoDB); otherwise the matches are read and counted.
- `Zen.Cloud.defineSchema(…, { indexes })` creates the declared indexes at boot,
  after Cloud Code loads: Parse's form (`{ name: { field: 1 } }`, compound in
  the given order) or `{ name: { fields, unique: true } }`. Idempotent. An index
  that cannot be created is logged; a `unique` one that cannot be created
  (duplicates, a conflicting index, a database without indexes) or a malformed
  declaration stops the boot. `/schemas` shows them in Parse's form.
- API key scope `functions:invoke:<pattern>`: one function
  (`functions:invoke:inv_list`) or a name prefix ending in `*`
  (`functions:invoke:inv_*`), on `POST /functions/:name` and MCP (`tools/list`
  shows only the covered tools). `functions:invoke` and `functions:*` still
  cover every function. `functions:invoke:*`, a `*` not at the end, two `*` and
  other characters than letters, digits, `_`, `.` and `-` are refused with 142.
  `/zen/api-keys`, `/t/:tenantId/keys` and `Zen.Keys` accept them within the
  creator's own scopes.
- `Zen.Cloud.schedule(name, { every | at | cron, job, params?, tenant? })`:
  scheduled Cloud Code jobs run by the engine, every `<n>m|h|d` (1 minute to 7
  days) or daily at `HH:MM` UTC (`cron` takes only `*/N * * * *` and
  `M H * * *`). One instance runs each tick through a lease on its
  `_JobSchedule` record (the outbox's conditional claim); each run leaves a
  `_JobStatus` with `source: "schedule"`. `tenant: "all"` runs once per active
  customer (multiTenant), `tenant: "<id>"` for one; the job gets
  `request.tenantId` and runs in the app's context.
- `Zen.Cloud.define(…, { redact: [...] })`,
  `Zen.Cloud.job(name, fn, { redact })` and a built-in list (keys containing
  password, secret, token, apiKey, authorization, cookie, privateKey, privKey,
  credential, bearer, jwt, mnemonic, connectionString, otp, mfa; keys named
  codeVerifier, pwd, pass, auth, dsn, seed, pin, cvv…; `code` only when its
  value is text): their values are replaced by `[redacted]` in `request.log`
  output and in the `params` that `_JobStatus` stores, and their text values are
  blanked out of `request.log` strings, `req.message()` and job failure
  messages. Errors keep `name`, `message` and `stack`; non-plain objects are not
  walked; cycles, repeated objects and more than 5000 nodes are cut short.
  `Zen.Cloud.redact()` gives the same copy for a function's own logs.
- `Zen.Cloud.schedule` takes `app` (the job's micro-app; by default the one its
  name's prefix belongs to): with a `tenant`, customers without a licence in
  force for it are skipped. Claims carry a `claims` token (with the turn and the
  lease in the condition), the 10-minute lease is renewed every 3 minutes while
  the job runs, the release only happens while the token still matches, and each
  schedule runs independently of the others. `_JobSchedule` is a system class.
- Code indexes take `sparse` or `partialFilterExpression` (fields to a value,
  `$exists: true`, `$eq`, `$gt`, `$gte`, `$lt`, `$lte`, `$type`). A unique index
  without `tenantId` on a class that has one logs a warning at boot.

- Integration tests against MongoDB: the LiveQuery fan-out's timed pruning under
  live replicas, the API key store's `$unset` when a revocation clears
  `rotationExpiresAt`, and the `keys:manage` cap of 100 minted keys under
  concurrent creations.

### Changed

- `Zen.Cloud.run(name, params, { tenantId? })` keeps the request's customer and
  principal (the router now puts them in the Cloud Code context, never a master
  principal), translates the principal's `tenantRole` with the target
  micro-app's `tenantRoles`, and applies the target micro-app's licence: with a
  customer, a licence in force for that app or 119 (`license required: <app>`);
  without one, only `master: true` runs a licensed app's function. Inside a
  request with a customer it cannot name another (119); inside a request without
  one, naming a customer needs `master: true` or a session user who is a member
  of it (119 otherwise); only jobs and schedules (no request) name one freely. A
  missing customer is 101 and a suspended one 119. The principal's `tenantRole`
  is always the stored role translated by the target app (or the stored role
  outside a micro-app). Calls nest at most 8 deep (141). It also finds functions
  registered on the engine (hooks), and an unknown function throws a `Zen.Error`
  141 instead of a plain `Error`.
- Jobs (`POST /jobs`, schedules) run in a job context of their own (the app and,
  for a scheduled run, the customer), not with the identity of the request that
  started them.

### Fixed

- A unique index refusal (MongoDB E11000) on `/classes` creates and updates
  answers Parse's 137 (400) without the index name or the value, instead of an
  unexpected error.

- `.githooks/pre-push`: gitleaks now scans the history from a git worktree too
  (it mounts the common git dir; before, it scanned 0 commits there and passed),
  and the hook fails when a scan reports no commits.
- API keys on MongoDB: the store no longer creates a TTL index on
  `rotationExpiresAt` and drops the one earlier versions created. It never
  matched (rotation stores the date as a string). Rotated-out key records are
  kept on purpose, since the `keys:manage` revocation cascade follows them, and
  are refused at verification after their grace. The store's docs no longer
  promise their automatic deletion.

## [0.3.7] — 2026-12-11

Also `zen` 0.4.8 (new projects depend on the engine `^0.3.7`).

### Added

- Sign-up sends the e-mail verification link when the account flows are
  configured (best effort: a mail that cannot be sent never undoes the sign-up).
  New profiles start with `emailVerified: false`.

## [0.3.6] — 2026-12-09

Also `zen` 0.4.7 (new projects depend on the engine `^0.3.6`; `--api-key`,
`ZENITH_HOSTNAME`) and `@zuccadev-labs/zenith-client` 0.5.0 (account methods and
session handoff).

### Added

### Changed

- `POST /jobs/:jobName` and `/zen/api-keys` are now `user` routes with a scope
  (`jobs:invoke:{jobName}`, `keys:manage`) so the router lets such keys through;
  their handlers still refuse user sessions (403).
- Customers' keys (`/t/:tenantId/keys`, `Zen.Keys`) also refuse `keys:*` and
  `keys:manage`.

- Per-IP limits of the account routes (`/requestPasswordReset`,
  `/verificationEmailRequest`, `/account/resetPassword`, `/account/verifyEmail`,
  `/account/email`), of the `requestPasswordReset` function and of the handoff
  redeem no longer count every client in one shared bucket when the client
  address is unknown or belongs to a proxy not in `trustedProxies`: such
  requests are refused with 503 (code 1) and a warning is logged once. Before,
  one client could use up the limit for everyone. Deployments behind a proxy
  must list it in `trustedProxies`. The request context gains `clientIpSource`
  (`socket`, `forwarded`, `relayed`, `unknown`), and Cloud Code requests
  `ipSource`.
- The `requestPasswordReset` function of the `authFunctions` piece now goes
  through the account flows, exactly as `POST /requestPasswordReset` (the
  `beforePasswordResetRequest` trigger, the same limits, `{}` whether the
  address has an account or not). Without the account flows configured it still
  answers 141 "not available".
- engine-auth's token verifier (`libzutool_auth`) is opened the first time a
  token must be verified instead of when `engineAuth` is configured, so a
  project (or a test) with `engineAuth` starts without the library (Z22). A
  bearer token that cannot be verified is still refused (503). Production opens
  it at boot, so a missing library still stops the server.

- `Zen.DB.find` and `Zen.DB.findOne` reject a query with keys that are not Parse
  query options (`where`, `order`, `limit`, `skip`, `keys`, `excludeKeys`,
  `include`, `count`, read preferences, `hint`, `explain`) with a 102 that names
  them. A bare filter such as `Zen.DB.find("_License", { tenantId, app })` used
  to be ignored and matched every row; put filters under `where`.
- `Zen.DB.insert` sets `createdAt` and `updatedAt` (ISO strings, as the
  `/classes` CRUD); a given `createdAt` is kept. `Zen.DB.update` and
  `Zen.DB.updateIf` set `updatedAt` and never write `createdAt`.
- `Zen.DB.insert`, `update` and `updateIf` drop keys whose value is `undefined`
  (top level and nested plain objects) instead of storing them as `null`; in an
  update the stored value is left alone.

### Security

- An API key revoked during its rotation grace no longer verifies: revocation is
  final and clears `rotationExpiresAt`. Before, such a key kept working until
  the grace ended, skipping its expiry and IP allowlist. The old key of a
  rotation still goes through every check during its grace. Keys minted by a
  `keys:manage` key get a rotation grace capped at the manager's expiry, and a
  revoked or expired manager manages nothing.
- Only `jobs:invoke` covers sub-levels in `hasScope`; a bare `data` never covers
  `data:delete`. New keys must use known scope names (or `jobs:invoke:<job>`),
  on `/zen/api-keys`, `/t/:tenantId/keys` and `Zen.Keys` alike; others get 400
  with code 142.
- Metadata from a `keys:manage` key goes under `metadata.minted`;
  `metadata.rotatedFrom` is never accepted from a client, and the revocation
  cascade only follows rotation links the older record confirms.
- The cap of 100 active keys per manager is re-checked after creation, so
  concurrent requests cannot exceed it.
- The operator acting in a customer is metered as `operator:<userId>`: shown in
  usage (`totals.operator`), never billed or counted against the customer's
  quota, with its own cap of 120 requests per minute. It is refused on the
  customer's own paths (`/t/:tenantId/…`).

- The `mongo` LiveQuery fan-out deletes `_LiveQueryEvent` entries older than 10
  minutes (configurable), with an index on `t`. Entries carry whole objects,
  personal data included, and used to stay until the 64 MiB capped collection
  wrapped around. MongoDB has no TTL index on a capped collection, so each
  replica prunes every minute.

### Documentation

- Users: login and sign-up need engine-auth (503 without it) and sign-up needs
  an e-mail (Z26); the per-IP sign-up limit (429, 155) and how to work with it
  in tests (Z29); users in tests without engine-auth.
- Security: CORS as it is (preflight answered with `*`, headers on every
  response) and how to restrict origins at the proxy (Z27).
- `zen` and micro-apps: Deno's warnings about root-only fields in workspace
  members, and installing a `zen` younger than 24 h (`--min-dep-age 0` or
  `minimumDependencyAge.exclude`) (Z33).

## [0.3.5] — 2026-12-09

### Changed

- `zen` 0.4.6: new projects depend on the engine `^0.3.5`.

### Added

- Account flows on engine-auth 0.1.5's local account API
  (`engineAuth.accountSocket`): `POST /requestPasswordReset` and
  `POST /account/resetPassword`, `POST /verificationEmailRequest` and
  `POST /account/verifyEmail`, and for the signed-in user
  `POST /account/password` and `POST /account/email` (both need the current
  password) and `POST /account/username`. One-time codes travel only in the
  mailed link (the app's pages, `accountLinks`); answers never reveal whether an
  address has an account; per-address and per-IP limits; a password reset ends
  every session, a password change every other one.
  `Zen.Cloud.beforePasswordResetRequest` now runs.
- Amazon SES mail adapter (`email: { adapter: "ses" }`), also behind
  `Zen.Cloud.sendEmail`.

### Fixed

- `zen deploy` hung with any option, `--help` and `--dry-run` included
  ("Top-level await promise never resolved"): it imported zen.ts, closing an
  import cycle through its top-level `await main()` (Z34). It now has `--help`,
  `--output`, `--dockerfile` and `--context`.

## zen 0.4.5 — 2026-12-09

### Fixed

- `zen compile` 0.4.5 loads `zen.config.ts` only when `cloudCodePath` may be a
  list: 0.4.3 and 0.4.4 loaded it always, and a config that needs its secrets at
  load time (production) stopped the build on a developer machine. When a list
  config cannot load, the error says to set its variables for `zen compile`.
- The micro-apps guide names a command that shows the engine copies
  (`deno info .zenith/manifest.ts`).

## [0.3.4] — 2026-12-09

### Changed

- `zen` 0.4.4: new projects depend on the engine `^0.3.4`.

### Added

- Cloud Code for customer panels: `Zen.Keys` (`create`, `list`, `revoke` a
  customer's API keys with the rules of `/t/:tenantId/keys`: no `*`, key
  policies, the licences' `maxKeys`, the last `tenant:admin` key stays),
  `Zen.Metering.usage(month, { tenantId })` (as `GET /metering/usage` with the
  master key) and `Zen.Apps.license(tenantId, app)` (the effective licence in
  force, or null). Refusals are `Zen.Error` with the routes' Parse codes.

## [0.3.3] — 2026-12-09

### Changed

- `zen` 0.4.3: new projects depend on the engine `^0.3.3`; `zen compile` links a
  `cloudCodePath` list in order.

### Added

- Several micro-apps in one Zenith (Z10): `cloudCodePath` takes a list of
  modules, loaded in that order by `zen dev` and linked in that order by
  `zen compile` (only each entry module, not its tests). The host project
  composes the micro-app repositories as a Deno workspace, so each keeps its own
  import map. Guide: micro-apps, section 8.

### Security

- Boot stops when two copies of the engine are loaded in one process (two engine
  versions or import maps): Cloud Code bound to the copy that does not serve
  requests would otherwise register nothing and fail at run time.

## [0.3.2] — 2026-12-08

### Changed

- `zen` 0.4.2: new projects depend on the engine `^0.3.2`.
  `@zuccadev-labs/zenith-client` 0.4.0.

### Added

- A signed-in user who picks a customer with `Zen-Tenant-Id` carries their role
  in it in `req.principal.tenantRole` (`_TenantMember.role`, `member` by
  default), so Cloud Code no longer reads `_TenantMember` with the master key.
  The tenant piece exposes `memberRole(tenantId, userId)`.
- `@zuccadev-labs/zenith-client`: the customer (tenant) goes as `Zen-Tenant-Id`
  on every REST request, from `initialize({ tenantId })`, `Zenith.setTenant()`
  or per call (`{ tenantId }`); `RESTController` and `RequestOptions` are
  exported for routes the SDK does not wrap.

### Security

- The development bootstrap API key (`sk_live_`, scope `*`) is only created and
  printed when stdout is a terminal. Without one (tests, CI, containers) nothing
  is created and a single line, without secrets, says how to create a key, so
  the secret no longer ends up in logs. `ZENITH_BOOTSTRAP_KEY=auto|print|off`
  overrides it.

## [0.3.1] — 2026-12-08

### Changed

- `zen` 0.4.1: new projects depend on the engine `^0.3.1`, and `zen --version`
  reports the CLI's real version (it said 0.3.0).

### Added

- Apps catalogue audit trail: every change to an app or release appends an
  `_AppEvent` (action, who, changed fields); releases record `publishedBy` and
  `yankedBy`; `listAppEvents` reads the trail (publishers only).

## [0.3.0] — 2026-12-07

### Security

- The lab's example environment (`lab-infra/.env.example`) carried the lab's
  real passwords and keys, and `lab-infra/docker/docker-compose.yml` fell back
  to written default passwords for SurrealDB, Qdrant and EMQX. The example now
  holds `CHANGE_ME`, compose requires those variables,
  `tools/check-env-examples.sh` (pre-push and CI) fails on a value in an
  example's secret, and `lab-infra/rotate-secrets.sh` rotates them on the lab
  VM.

- `/classes` writes check the CLP's `addField`: a caller that is not the master
  key can no longer store a field the class's schema does not declare when
  `addField` does not allow it (403, code 119, on create and update). Before,
  nothing checked it, so a user who could create wrote any field into the
  object. For anonymous callers `addField` is a write and needs `*` on purpose.
- HSTS is sent behind a TLS-terminating proxy: a request from an address in
  `trustedProxies` with `X-Forwarded-Proto: https` counts as HTTPS. Before, only
  the request URL counted, which is `http:` behind a proxy.

- `Zen-Tenant-Id` no longer sets the request's customer by itself: a key that
  belongs to a customer fixes it (a header naming another is 403), master access
  may name one, and with `multiTenant` a signed-in user must be a member.
- LiveQuery: a `leave` caused by an ACL change no longer carries the object
  after the write (it leaked the fields that made it private); it names the
  object only. The session recheck also refreshes the subscriber's roles.
- `/classes` reads open to anonymous callers (see Changed) only return objects
  whose ACL grants `*` read, never objects without an ACL, and anonymous writes
  need a CLP that grants `*` on purpose: the default CLP of `POST /schemas` does
  not.
- Master key: a request from a loopback socket that carries `X-Forwarded-For`,
  `Forwarded`, `X-Real-IP`, `CF-Connecting-IP` or `True-Client-IP` is never
  local (a reverse proxy on the same host made every client local when
  `trustedProxies` was empty). The static master key over HTTP is off by default
  in production mode and on in development; `masterKeyOverHttp` /
  `ZENITH_MASTER_KEY_HTTP=on|off` changes it (turn it on briefly to create the
  first API key). Production warns at boot while it is on and when
  `trustedProxies` is empty.
- API keys are stored as SHA-256 of the secret bound to the key id, compared in
  constant time; Argon2id hashes of existing keys still verify (at most two at a
  time) and are rewritten on their first good use. Failed key attempts count per
  address (`keyfail:<ip>`); past 20 a minute, requests with a key get 429 before
  any verification.
- Every request body is read up to a limit before the route runs: `maxBodyBytes`
  / `ZENITH_MAX_BODY_BYTES`, default 1 MiB, 413 with code 116. CSV import allows
  10 MiB; file uploads keep `files.maxBytes`.
- LiveQuery `$regex` accepts only literal text, optionally anchored with `^`/`$`
  (what `startsWith`, `endsWith` and `contains` send), with `$options: "i"`, and
  matches it without a regex engine; fields over 1000 characters never match.
  Other patterns are refused at subscribe time (102).
- GraphQL counts root fields, depth and selected fields with fragments expanded
  (`... on Query { … }` ran any number of CRUD calls), measuring each fragment
  once; at most 2000 fields per request (`MAX_FIELDS`).
- Email: changing a channel's ACL or workspace now applies to all its threads
  and messages, a reused thread takes the channel's current access, and a
  thread's messages are filtered by their own ACL. IMAP/SMTP hosts a user wrote
  are resolved and checked again before each connection; adapters get the
  checked addresses in `channel.resolvedHosts`. A failed fetch leaves the
  channel in `error`.
- Calendar iCalendar feeds escape every value per RFC 5545 and fold lines; event
  writes refuse CR/LF in single-line fields, an invalid `recurrence` (RRULE), a
  non-http(s) `meetingUrl` and attendees without a valid email.
- A workspace invitation is accepted through the route only by the user whose
  `_User` email is the invited one.
- `Zen-Internal-Token` requires `aud` (the Application ID) and `iss`
  (`zenith-internal`); `signInternalToken` requires `appId` and adds `iss`,
  `jti` and `kid`. The server accepts the current key and, while rotating,
  `previousPublicKey`, chosen by `kid`. `ZENITH_INTERNAL_TOKEN_ONE_TIME=on`
  makes each token single-use per process.
- Unexpected errors no longer reach the client: `POST /functions/:name` answers
  141 `Cloud function failed.` for an error without a Parse code (a plain
  `Error` included), and the trait routes answer 500 code 1; the detail is
  logged.
- Every API response carries `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`,
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox`
  and, over HTTPS, HSTS (`hsts: false` / `ZENITH_HSTS=off`).
  `GET /files/:filename` serves anything but common images as an attachment.
- `/zen/notifications/stream` allows 5 streams per user and 10 000 per process
  (429 past them).
- Helm chart: `networkPolicy.enabled` defaults to `true`; HTTP from the ingress
  controller and the namespace (`allowSameNamespace`), gRPC only between Zenith
  pods, `extraIngress`, MongoDB by label as the default egress, and the internet
  egress excludes `169.254.0.0/16`, `127.0.0.0/8` and `100.64.0.0/10`.

- `ws` 8.23.1 (GHSA-37g9-w4hg-h9qr) in the engine and CLI lockfiles and in the
  vite-react example; the example also updates `terser` and drops the vulnerable
  `stream-json`.

### Added

- Admin piece: `/admin/apps` (list with releases, create, update),
  `/admin/apps/releases[/:releaseId]` (create, publish or change, yank) and
  `/admin/devices` (every user's computers, filtered by tenant, user or app,
  paged), `/admin/devices/:deviceObjectId/update` (remote update order), each
  behind its RBAC permission (`apps:read`, `apps:publish`, `devices:read`,
  `devices:manage`). They run the apps and devices pieces' own Cloud Code
  functions with the caller as the user, and answer 404 when the piece is off.
  The devices piece gains `devices.list()`.

- Release workflow: "Run workflow" publishes every package whose version is not
  in its registry yet (or one), with a dry run by default; a package tag still
  publishes that package. Before publishing it checks that the commit is on main
  with the whole CI green, that the tag matches the manifest and that the
  engine's four versions agree; a published version is skipped (safe to re-run);
  publishing jobs run in the `release` environment (approval); each published
  package gets its tag and a GitHub Release with its CHANGELOG section.
  `tools/bump-version.ts` sets a package's version everywhere it is written.

- Roles with permissions (RBAC, `rbac` piece, on by default): each `_Role`
  carries `permissions` (`apps:publish`, `tenants:manage`, patterns `apps:*`,
  `*:read`, `*`), pieces check permissions instead of role names, and six base
  roles are created when missing (`superadmin`, `admin`, `developer`, `support`,
  `billing`, `viewer`). `/admin/roles` lists, creates, edits and deletes roles
  (base roles cannot be deleted) and grants them to users, only with permissions
  the caller holds; `superadmin` is never managed from the network.
  `GET /admin/me` tells any signed-in user their own roles and effective
  permissions, so a dashboard shows only what they may do. The admin, apps and
  devices pieces check permissions (`admin.role`, `apps.publishers` and
  `devices.managers` now only add roles with full access).
- `apps` piece (off by default): the catalogue of apps and releases per platform
  and channel as Cloud Code functions (`listApps`, `getApp`, `listAppReleases`,
  `createApp`, `updateApp`, `createAppRelease`, `publishAppRelease`,
  `yankAppRelease`, `getLatestRelease`), with gradual rollout by a stable
  per-computer bucket, a minimum version and yanking. Reading needs a session;
  publishing needs `apps.publishers` (`superadmin`, `developer`). It is
  syncbin's market index.
- `devices` piece (off by default, requires `apps`): each user's computers with
  their own `dvt_` token (only its sha256 is stored) and remote update orders
  (`registerDevice`, `revokeDevice`, `listMyDevices`, `deviceHeartbeat`,
  `pullUpdateCommands`, `reportUpdateCommand`, `listUpdateCommands`,
  `requestAppUpdate`, `cancelUpdateCommand`): pending → delivered (with the
  release resolved from the catalogue) → running → succeeded, failed or rolled
  back.
- `getCurrentUser` (authFunctions) also returns the user's fields at the root of
  `result`, next to `user`.

- `authFunctions` piece (off by default): `loginUser`, `getCurrentUser`,
  `logoutUser` and `requestPasswordReset` as Cloud Code functions over Zenith's
  own users and sessions, for clients that only call `/functions` (engine-auth's
  `parse` provider). `user` comes as
  `{objectId, username, email, fullName, active, roles}`; Parse codes are kept
  (101, 209), and the reset answers 141 until engine-auth offers one.

- `GET /tenants/:tenantId/members` (master) and
  `GET /admin/tenants/:tenantId/members`: a customer's members with their role
  and, while the `_User` exists, username and email (`missing: true` otherwise).
  Before, members could be added and removed but not listed.

- `admin` piece (off by default, ADR-023): `/admin/…` republishes a fixed list
  of master-only routes (customers and members, licenses and the micro-app
  catalogue, usage, reading users without credentials) for user sessions whose
  roles include `admin.role` (`superadmin` by default), optionally limited by
  `admin.allowedIps`. Each call runs the original route's handler with master
  rights and leaves an audit line (`event.dataset: zenith.admin`). API keys are
  refused, even with scope `*`. It lets a web dashboard manage customers and
  licenses without the master key crossing the network.

- Parse Config and server info as the `parseConfig` piece (core group, on by
  default): `GET /config` (public; master-only parameters only with the master
  key, which also gets `masterKeyOnly`), `PUT /config` (master;
  `{params, masterKeyOnly?}`, `{"__op": "Delete"}` removes a parameter, 128 KiB
  at most) and `GET /serverInfo` (master; version and the features of the pieces
  that are on, in Parse's shape).
- `DELETE /purge/:className` (master): deletes every object of a class and keeps
  the class, its schema and its indexes; no triggers run. Server classes
  (`_User`, `_Role`…) are refused with 119.
- Micro-apps on one shared Zenith (ADR-022), every part an optional piece, off
  by default:
  - request gates: a piece publishes a `*-gate` capability and the router runs
    its `before`/`after` around every route, after the route's own access check
    (they can refuse or annotate, never open);
  - `multiTenant` rewritten: customers in `_Tenant` with members, suspension and
    per-customer OAuth (OIDC access tokens verified against the provider's JWKS)
    on `/t/:tenantId/…`; customers' own keys at `/t/:tenantId/keys` (scope
    `tenant:admin`, never wider than the creator, capped by the licenses'
    `maxKeys`, last admin kept);
  - `licenses`: `Zen.Apps.define` declares a micro-app (functions, route
    prefixes, plans, `keyPolicy`); `_License` per customer with plan, limits,
    status and validity; functions and routes of an unlicensed app answer 403
    `license required: <app>`; Cloud Code receives `request.license`;
  - `metering`: every request of a user, API key or OAuth token counted per
    customer, micro-app, subject, operation and day as ok/error/denied
    (`_UsageDay`), monthly and per-minute quotas (429, code 155),
    `GET
    /metering/usage` and `/metering/usage.csv`;
  - `mcp`: stateless Streamable HTTP MCP server at `/mcp` and
    `/t/:tenantId/mcp`; Cloud Code functions that declare `mcp` are tools, with
    the same access, licenses and metering as `/functions`; RFC 9728 metadata
    per customer; Origin allow-list;
  - `externalStores`: `Zen.Stores.get(name)` gives micro-apps an authenticated
    SurrealDB client (namespace user from `ZENITH_STORE_<NAME>_USER`/`_PASS`,
    database per call, never root);
  - `vectordb`: `createOpenAICompatibleEmbedProvider` (TEI, vLLM, OpenAI) and
    `ZENITH_EMBEDDINGS_*`, installed at boot.
- API keys can belong to a customer (`tenantId`,
  `zen api-keys create --tenant`); `ctx.principal` and `request.principal`
  describe the caller (user, API key with its metadata, or OAuth).
  `Zen.Error(code, message)`.
- `zen tenants` and `zen licenses` (including `usage --csv`).
- A request authenticated by an API key needs no app header (the key names its
  app). Routes may declare `appIdOptional` for clients that cannot send it: the
  MCP routes and their RFC 9728 document do. `Zen.Stores.get` works at Cloud
  Code import time (the engine reference is set before Cloud Code loads).
- Parse data parity (MongoDB): `{__type: "Date"}` values are stored as BSON
  dates and work in query constraints; `createdAt`/`updatedAt` are stored as
  dates and answered as ISO strings. GeoPoints are stored as GeoJSON with a
  `2dsphere` index (created when a GeoPoint field is declared, or by the first
  `$nearSphere`), so `$nearSphere` (with `$maxDistance*`), `$within.$box` and
  `$geoWithin` (`$polygon`, `$centerSphere`) return the right objects. Migration
  `002_parse_values_as_bson` converts data written before; reads accept both
  forms.
- Relations: `AddRelation`, `RemoveRelation` (and their `Batch`) in `/classes`,
  stored as Parse Server does in `_Join:<field>:<Class>`; `$relatedTo` in
  `where`. Only objects the caller may read can be added (101 otherwise), and
  `$relatedTo` needs read access to the owner.
- `include` with dotted paths (`post.author`) and arrays of pointers, each
  included object behind its CLP and ACL, up to 20 paths and 2000 objects per
  answer.
- `GET /aggregate/:className` (master key): `pipeline` (Parse stage names,
  `$match` with a Parse where, `$out` and `$merge` refused) and `distinct`.
- `/schemas` accepts and answers `classLevelPermissions` (`clp` still works),
  creates the declared `indexes`, and `PUT` removes fields with
  `{"__op": "Delete"}`.
- Every MongoDB read has a server-side time limit (`ZENITH_MONGO_MAX_TIME_MS`,
  default 15 s); past it, 504 with code 124.
- `_Role` membership counts for ACL `role:<name>` entries, CLP rules and the
  `requireAnyUserRoles` / `requireAllUserRoles` validators, as in Parse: direct
  members (`users`) and inherited roles (`roles`), up to 8 levels and 500 roles,
  cached 5 s per user and cleared by any `_Role` write. A failure to read them
  answers 503.
- `GET` and `PUT /users/:id` for the signed-in user's own profile. `password`,
  `username` and `email` answer 501 (they live in engine-auth); `emailVerified`,
  `authData`, `ACL`, `roles` and session fields answer 403.
- `publicServerURL` in the app configuration (Parse's name): file URLs start
  with it.
- `files.publicRead`: new uploads readable by anyone, as files are in Parse.
- Reads through `/classes`, `/batch` and `include` give every
  `{"__type": "File"}` value a fresh signed URL when the caller may read the
  file, and drop the stored `url` otherwise.
- Server image (`zenith-backend/apps.config.ts`): engine-auth from the
  environment (`ENGINE_AUTH_ISSUER`, `ENGINE_AUTH_URL`, `ENGINE_AUTH_CLIENT_ID`,
  `ENGINE_AUTH_AUDIENCE`, `ENGINE_AUTH_SESSION_KEY`, `ENGINE_AUTH_PROVIDER`,
  optionally per app with the `APP1_`/`APP2_` prefix). Without
  `ENGINE_AUTH_ISSUER` it stays off (user routes answer 503); with it, a missing
  client id, audience or session key stops the boot. `ZENITH_TRUSTED_PROXIES`
  takes the trusted proxies as comma-separated IPs.
- Helm chart: `preStopSleepSeconds` (default 10); `values.yaml` documents the
  engine-auth variables and the `ENGINE_AUTH_SESSION_KEY`, `RUSTFS_ACCESS_KEY`
  and `RUSTFS_SECRET_KEY` secrets.
- LiveQuery over WebSocket: `GET /livequery` (`realtime` piece) speaks the Parse
  LiveQuery protocol through the app's own handler, so it works in `zen dev`, a
  compiled app and the image. A session (or the master key from localhost) is
  required; every event is checked against the subscriber's CLP and the object's
  ACL; `/classes` and `/batch` writes publish to it; `beforeConnect`,
  `beforeSubscribe` and `afterLiveQueryEvent` run.
- Media room signalling for the client SDK: `GET /media/:roomId` (`mediaStream`
  piece). The participant is the signed-in user's objectId, offers, answers and
  ICE candidates reach only their target, at most 16 per room, and `beforeWatch`
  decides who joins.
- Files: signed-in users upload to `POST /files/:filename` from the SDK, with
  size, type and content limits in `files` (`maxBytes`, default 10 MiB counted
  while the body streams; `allowedTypes`; `allowAnonymous`). The answer is
  `{ name, url }` with a one-hour signed URL, and `GET /zen/files/:filename/url`
  renews it for the owner.
- `GET /zen/logs` and `GET /zen/logs/stream` (SSE) over an in-memory buffer of
  the engine's structured log; `zen logs` works against them.
- `GET /zen/migrations/status`, `POST /zen/migrations/run` and
  `POST /zen/migrations/rollback`; `zen dev` and `zen compile` register
  `migrations/*.ts`, and `zen migrate rollback --steps N`.
- `engine.mintInternalToken()` and `signInternalToken()` to sign a
  `Zen-Internal-Token`.
- LiveQuery across replicas: `liveQuery.fanout` (`local` | `mongo`, or
  `ZENITH_LIVEQUERY_FANOUT`) carries each write to the other replicas through
  `_LiveQueryEvent`, a capped collection of the app's database tailed by every
  replica. `mongo` is the default in production mode. Each replica filters
  remote events by its subscribers' CLP and ACL.
- `Zen.DB` writes from Cloud Code publish LiveQuery events, with the object
  before the write for updates.
- `PUT /zen/files/:filename/acl`: whoever the file's ACL lets write (the
  uploader) shares it; the users it lets read renew their own signed URL with
  `GET /zen/files/:filename/url`.
- User access, piece by piece, with ownership checks, field allowlists (142 for
  anything else) and 404 for others' data: notifications, favorites, tags
  (personal and workspace scopes), workspace, agent sessions (agents with
  `userAccess`), `_Installation` from the device, views, notes, tasks, comments
  and attachments, the timeline, blog and forum, E2EE public keys, CRM, ERP
  orders and invoices (read), calendar and email sync, search, CSV export and
  GraphQL (through the CRUD's CLP and ACL). 262 routes by default: 114 master,
  120 user, 28 public.
- CRM, ERP, calendar and email records carry a server-written ACL (owner,
  explicit users/roles, workspace sharing); migrations `crm_001_owner_acl`,
  `erp_002_customer_acl`, `calendar_001_owner_acl` and `email_001_owner_acl`
  give old records their owner.
- Real Stripe client over `fetch` (idempotency keys, retries, pinned API
  version), `Stripe-Signature` verification on a public `POST /billing/webhook`,
  a subscription mirror (`_BillingSubscription`), usage metering in hourly
  windows sent to Stripe meter events (`STRIPE_METER_EVENTS`) and a quota hook
  (`setQuotaPolicy`).
- Blog premium access (active subscription or an operator grant,
  `/zen/blog/premium/grants`), premium forum threads, private forum categories
  with members or a workspace, `PUT /zen/forum/categories/:objectId`.
- E-commerce: `ownerId` migration, operator exchange rates
  (`store_setExchangeRate`), validators on every `store_*` function,
  `store_getCart`.
- Rate limits counted in MongoDB and shared by every replica (`rateLimit.store`,
  `ZENITH_RATE_LIMIT_STORE`; `mongo` by default in production).
- Cloud Code: `onLiveQueryEvent`, `beforePublish`, `onStreamEvent`; Parse's
  `response` object in functions; `Zen.API.defineRoute` and `express.*` served
  by the router; `Zen.Cells.consume`; classes from `defineSchema` and from the
  pieces (`defineTraitSchema`) in `/schemas`.
- IoT: device tokens and EMQX 5 HTTP authentication and topic ACL
  (`/iot/mqtt/auth`, `/iot/mqtt/acl`).
- ScyllaDB `updateIf` (lightweight transactions): engine-auth sessions and the
  store checkout work on Scylla.
- `/ready` checks the database and the cache; `zen deploy` probes `/healthz` and
  `/readyz`.
- SDK: `ZenithE2EE` (key pairs with non-extractable private keys, upload,
  rotation, shared keys), CRM input types.
- CI: CodeQL, image digests checked by `tools/supply-chain/image-pins.sh`,
  Terraform fmt/validate; the release pushes the engine image to GHCR, signed,
  on `zenith-v*` tags.
- `ZenithMTls` provides the gRPC piece's `mtls` (client certificates, SPKI pins
  on both sides); gRPC starts in production with it and refuses a broken
  configuration.
- The cache uses Redis or LuxDB at `REDIS_URI` (`cacheURI`), with its own RESP
  client (`rediss://`, AUTH, SELECT).
- Prometheus remote_write (protobuf + snappy) and Loki shipping, from
  `PROMETHEUS_REMOTE_WRITE_URL` and `LOKI_URL`; the multi-app server stops its
  background work and flushes on `SIGTERM`/`SIGINT`.
- Terraform module for DigitalOcean (`infra/terraform/modules/zenith-do`): DOKS,
  managed MongoDB and Valkey on a private VPC behind database firewalls;
  `envs/do-test` applies it at the smallest sizes with local state. CI validates
  it next to the AWS one.

### Changed

- `Zen.Config.get()` / `save()` read and write through the `parseConfig` piece,
  so Cloud Code and `/config` share one store and one 5 s cache per replica.
  They no longer use Deno KV or `Zen.Plugins.CacheAdapter` (the KV copy was
  never refreshed after a change made on another replica). `save()` takes
  `{masterKeyOnly}`.
- Site landing in the style of parseplatform.org on zudocs' configurable home
  (zuix PR #24): subtitle, actions, install command, stats, features, a
  get-started section with code, package links and footer columns.
- `POST /jobs/:jobName` answers 200 `{jobStatusId}` (was 202 `{jobId, status}`);
  `DELETE /schemas/:className` answers 200 `{}` (was 204);
  `GET /schemas/:className` for an unknown class answers code 103.
- `/classes/:className` (list, get, create, update, delete, `Increment`) and
  `/batch` are `public` routes, as in Parse: a request with only the app id
  reaches the CRUD as an anonymous caller and the CLP and ACL decide. A session
  token that does not verify answers 401 with code 209 instead of being treated
  as anonymous.
- File URLs (`POST /files/:filename`, `GET /zen/files/:filename/url`) are
  absolute: `publicServerURL`, or the request's origin and mount prefix. Their
  expiry is rounded up to the next quarter hour so images cache.
- The `_User` system schema no longer requires `username` and `password`: the
  profile holds no password.
- `zen generate docs` writes the API reference as a zudocs area (`--md-out`,
  default `./docs/referencia`): a README and one page per tag with front matter,
  each operation with its access, parameters and body fields as tables,
  responses, a curl example and a localhost note on master routes; stable
  anchors from method and path. With `--all-features` every optional piece is
  documented and its routes carry `x-zenith-feature`. `--assets-url` and
  `--errors-url` set the links to the downloads and the error codes. The site
  publishes it as "Referencia de la API" (308 routes, including `/push`,
  `/e2ee/keys` and the other optional pieces) instead of the Redoc portal.
- The generated spec is titled "Zenith API" (it said "Zenith Universal Business
  API"), its contact URL is `https://github.com/zuccadev-labs/Zenith`, and tags
  carry Spanish descriptions of what they really serve.
- `tools/docs-coverage.ts` rebuilds the reference with the CLI's own code and
  fails when `docs/referencia/`, `openapi.json` or `zenith.postman.json` differ
  byte for byte from what is committed.
- Terraform (`infra/terraform`): AWS provider 6.74, modules `eks` 21, `vpc` 6,
  `alb` 10, `s3-bucket` 5, `acm` 6 and `iam` 6, Kubernetes 1.37. With `eks` 21
  the nodes allow one IMDS hop, so the AWS Load Balancer Controller needs
  `vpcId` and `region`. The VPC CNI IRSA role now trusts `kube-system:aws-node`.
- Engine dependencies: `@anthropic-ai/sdk` 1.16, `openai` 7.68,
  `@aws-sdk/s3-request-presigner` 3.1183.
- Documentation moved from MkDocs to zudocs, in areas (`docs/users`,
  `development`, `investigations`, `agents`, `package`), and rewritten against
  the code. Documents that described a hosted service that does not exist are in
  each area's `archivo/`. Published at https://zuccadev-labs.github.io/Zenith/
  by `.github/workflows/pages.yml`.
- API reference regenerated: 262 routes with the default pieces, 309 with every
  piece (it listed 234 and missed `/sessions/me`, `/zen/cells` and the agent
  session messages).
- `tools/docs-coverage.ts`, in CI: fails when the API reference is stale or a
  route count, `zen` command, catalog piece, error code, package version or link
  outside `docs/` does not match the code.
- Push: `send` takes its targets from `_Installation` (the rows Parse SDKs
  write), by `channels` and/or `where`; the push type comes from `pushType` or
  from `deviceType` (`ios` → APNs, `android` → FCM). 16 deliveries at a time.
- `GET /version` answers
  `{"name":"zenith-backend","version":"<engine version>"}`, without the Deno
  version.
- `GET /zen/files/:filename/url` returns a URL that carries `appId`, so it opens
  without headers.
- RustFS: in production, without `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY` the S3
  client gets no fixed credentials; development falls back to `admin`/`admin`
  with a warning.
- Helm chart: `preStop` sleeps `preStopSleepSeconds` instead of the whole
  termination grace period.
- The ERP's orders live in `ErpOrder` (migration `erp_001_order_class`), no
  longer in the store's `Order`.
- The database is the one named in `databaseURI`'s path, falling back to the
  appId; `APPn_MONGO_URI` per app.
- A plugin that fails its checks stops the boot in development too
  (`ZENITH_ALLOW_UNVERIFIED_PLUGINS=true` skips it); `zen compile` checks
  plugins and the binary loads its linked plugins once. `zen plugin sign`
  derives the public key.
- `onLiveQueryEvent` observes the LiveQuery server as in Parse; it is no longer
  an alias of `afterLiveQueryEvent`.
- `apps.config.ts` has no lab addresses: production takes every service URI from
  the environment.
- The celld client: configurable timeout, `https` only (except loopback),
  502/504 for network failures.
- Images pinned by digest; the chart defaults to the GHCR image; the Terraform
  module is applicable.

### Removed

- The LuxDB cache adapter (`LUX_DB_URL`): its only user was `Zen.Config`, which
  now reads through the `parseConfig` piece.
- `zen generate docs` no longer writes the Redoc portal (`index.html`, loaded
  from a CDN) or the raw `api/*.md` pages, and the invented tag descriptions
  (Web3, gRPC, ZeroMQ, Edge, Federation, Event Streaming…) are gone.
- `zenith-cli/ai_harness.ts`: nothing used it and its tools were simulated
  (`process_payment` answered without charging).
- The push trait's own `POST /installations` route. It was unreachable:
  `/installations` is an alias of `/classes/_Installation`.
- `features.graph` and the mocked Neo4j adapter (it connected with a default
  password); the unused `lux.adapter.ts`; OpenAPI entries for `/media/*` routes
  that never existed.
- The `/roles` routes of the acl trait (unreachable behind the Parse alias),
  `zenith-backend/scripts/zen.ts`, `swagger.json` and its script, the legacy
  `src/modules/{crm,erp}` and the unused AI sandbox worker.

### Fixed

- `zen init` from a checkout writes the engine (and the engine's own `./`
  imports) as paths relative to the project. With the absolute `file://` URL it
  wrote before, a `zen compile` binary looked for the engine on disk and only
  ran on the machine that built it.
- `Parse.File` from the Parse JS SDK: a file it sends as base64 in the JSON body
  (from a browser `File`, a `{base64}` source, a byte array or a Buffer with
  metadata) is decoded into the binary upload `POST /files/:name` expects, with
  `_ContentType` as its type, so the route's size, type and content checks
  apply; such a body may be as large as the base64 of `files.maxBytes`. Before,
  the JSON itself would have been stored as the file. Checked with `parse`
  8.7.0, as is LiveQuery with `liveQueryServerURL` set to `/livequery?appId=…`.
- The Parse JavaScript SDK works: it sends every request as a `text/plain`
  `POST` with the credentials and the real method in the body (`_ApplicationId`,
  `_SessionToken`, `_MasterKey`, `_InstallationId`, `_method`…), and Zenith
  answered "Invalid Application ID" to all of them. `core/parse-js-body.ts`
  turns such a request into the header-based one before the pipeline reads it
  (same master-key rules; a `GET`'s fields become its query). Checked with
  `parse` 8.7.0.
- Responses write ACLs as Parse does,
  `{"<who>": {"read": true, "write": true}}`, instead of the stored short keys
  (`r`/`w`), which Parse SDKs reject when they build a `Parse.ACL`. Every REST,
  GraphQL, Cloud Code, file and LiveQuery answer goes through the same
  serializer (`wireJson`); storage and query filters keep `r`/`w`.
- `POST /jobs/:jobName` runs the job defined with `Zen.Cloud.job` (before, a
  cloud function of that name), records a `_JobStatus` (`running`,
  `succeeded`/`failed`, `message`) and answers 200 with `X-Parse-Job-Status-Id`;
  an unknown job answers 400 with code 141.
- `DELETE /schemas/:className` refuses a class with objects (255, as Parse) and
  removes the class from `_SCHEMA` and drops its collection; before, it only
  left the instance's in-memory map, and the next read loaded it back.
- `count=1` is counted by MongoDB (`countDocuments`) instead of reading every
  matching object.
- A `where` on `objectId` with an operator (`$in`, `$ne`…) or inside
  `$or`/`$and` now matches in MongoDB.
- An `AddRelation` that a trait sends through `db` (the CRM's `Deal.contacts`)
  was stored as the operation itself; it now goes to the join collection, and
  migration 002 moves the ones already stored.
- `zen generate --help` listed `openapi | docs | postman`; the subcommands are
  `docs | openapi | schema | sdk`.
- `zen generate --help` gave `localhost:3000` as the default URL; it is
  `localhost:1337`.
- `zen deploy --target k8s`: the manifest used port 3000 and a `/healthz` probe
  that does not exist and passed no `ZENITH_APP_ID`; it now uses 1337, probes
  `/healthz` and `/readyz` (served by the project's `.zenith/entry.ts` without
  the Application-Id) and reads `ZENITH_APP_ID` from the secret. With
  `--target docker --push`, a failed push no longer reports success.
- Production mode is the same everywhere in the engine: `--mode=production` or
  `ZENITH_MODE=production` (the plugin loader and Cloud Code looked only at the
  flag).
- With a signed-in user, the client SDK's API key is checked again: a `Bearer`
  counts as an API key only when it starts with `sk_`, `pk_` or `rk_` (the SDK
  sends the session as `Bearer` too).
- Helm chart: the README and `values.yaml` asked for `MASTER_KEY` and
  `JWT_SECRET`; the image reads `APP1_MASTER_KEY` and `APP2_MASTER_KEY`.
- Production mode requires `plugins.lock.json` only when the plugins folder has
  `.ts`/`.js` files: the binary of a fresh `zen init` project no longer aborts
  at boot. The errors name `zen plugins-lock` and `zen plugin sign`.
- engine-auth: a failed session refresh deletes the Parse session only when
  engine-auth answers `invalid_grant` (other errors leave it and the request
  goes on anonymous); without a JWKS yet, a failed fetch is retried after 30 s,
  not on every request.
- A failed migration no longer counts as applied, and the monorepo boot runs the
  initial schema migration (it called a `runPendingMigrations` that no trait
  provides).
- The client SDK no longer sends twice a LiveQuery subscription made while
  connecting.
- `Zen.DB` threw "not initialized" on every call: nothing filled
  `ZenAppRegistry`. `createZenithApp` now registers each app's adapter and
  LiveQuery server.
- The realtime trait's channel subscriptions removed nothing from the event bus:
  each one left a listener behind after its socket closed. They are released on
  `unsubscribe` and on close, and empty channels are dropped.
- Compiled binaries (`*.exe`, `zenith-backend/bin/`) and the cells provider's
  local state (`.zenith/cells/`) are ignored by git; integration tests keep
  cells in a temporary directory.
- `Zen.DB` inside Cloud Code sees the request's app and user: the router opens
  `zenithContext` for every request (never with the master key).
- Notes, comments, tags and the timeline on CRM, ERP, calendar and email records
  follow those records' ACL.
- An API key's own limit applies instead of the per-IP one; EMQX with the shared
  secret is not held to it.
- `pushType: "gcm"` (Parse's Android SDK) is FCM; one `_Installation` per device
  id (unique index).
- A throwing engine-auth verifier is a 503, not a 500.
- `ZenithUser.linkWith` and `verifyEmail` reject at once (108) instead of
  calling routes the server does not have.

### Security

- `Zen-Internal-Token` is accepted, and only when sound: RS256 only (`none` and
  `HS256` are refused), `sub`, `iat` and `exp` required, a 5-minute maximum
  lifetime, `aud` equal to the appId when present. An invalid one is 401,
  audited and counted in `zenith_internal_token_total`. In production without
  Vault it is off unless `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo`. Before, the
  options form of `extractContext` dropped the public key and no token was ever
  accepted.
- `$inQuery`/`$notInQuery` run as the caller, with the CLP and read ACL of their
  class (now allowed for users in `/classes`); the Mongo adapter no longer runs
  unchecked subqueries.
- Accepting a workspace invitation joins the session's user; only the master key
  may name another member.
- Example app: `jayson` 5 through `overrides`, which drops `stream-json` 1.9.1
  (three Dependabot alerts).
- Example app: `cross-spawn` 7.1.2 (GHSA-ghv9-86vm-4v8m, critical, through
  eslint and react-native's dev tools); its `osv-scanner.toml` is gone, since
  the three `stream-json` exceptions it held no longer apply.
- `Zen.DB` checks the object ACL as `/classes` does (`ACL` with the user's roles
  and groups). It read `_rperm` and `_wperm`, which Zenith never stores, and a
  query without `where` skipped the read filter.

- A valid API key over its per-minute quota gets 429 (code 155); before, the
  request went on as anonymous.
- Client IP behind trusted proxies: `X-Forwarded-For` is read from the right,
  skipping `trustedProxies`, and a forwarded address never counts as localhost,
  so a header cannot open the master key.
- `@zuccadev-labs/zenith-client`: `ZenithUser.signUp()` no longer keeps the
  password in the object nor writes it to storage with the current user.
- engine-auth sign-up refuses field names that start with `_` or contain `$` or
  `.` (400, code 105) before creating the account.
- `/swagger` loads `swagger-ui-dist` 5.36.0 with SRI hashes and does not persist
  authorization.
- Workflow `http` actions only reach public `https` destinations: no private or
  metadata addresses, no redirects, with a timeout.
- A rejected API key next to a valid session is a 401 and is audited.
- E2EE: the server no longer generates key pairs (it discarded the private key);
  clients upload public keys.
- Votes only reach readable posts, threads and replies (before, any class,
  `_User` included); favorites reorder only the caller's; the notifications
  stream takes `?userId=` from the master key only.
- CodeQL findings fixed: escaped strings in generated code, encoded media room
  URL, one-line LiveQuery logs, HTML escaped in the example trigger, CSPRNG for
  load-test credentials.

## Packages — 2026-11-19

`@zuccadev-labs/zenith` 0.2.0 and `@zuccadev-labs/zenith-cli` 0.3.0 (JSR);
`@zuccadev-labs/zenith-client` 0.2.0 and `@zuccadev-labs/create-zenith` 0.1.0
(npm). Earlier the same day `@zuccadev-labs/zenith` 0.1.0 and
`@zuccadev-labs/zenith-cli` 0.2.0 went to JSR, and a `0.0.0-stage` of
`zenith-client` and `create-zenith` to npm; the versions above supersede them.

### Added

- **Cells** (ADR-019, `docs/users/07-celdas.md`): the cell, a single-writer
  actor with its own SQLite storage and the Durable Objects API that celld and
  Cloudflare implement, is the standard unit of stateful work.
  - `local` provider: input gate, `blockConcurrencyWhile`, KV and `sql.exec`
    storage, transactions, alarms that survive restarts, hibernation, residency
    and storage limits.
  - `KVNamespace` and `Queue` bindings, `Zen.Cells` in Cloud Code, admin routes
    under `/zen/cells` (master key).
  - `celld` provider (experimental, `cells.celld.experimental: true`): generated
    `wrangler.json` and entry, HTTP client with a bearer token; tested end to
    end against celld 0.6.3 (`celld dev`).
  - ADK agent sessions run as cells: history reaches the model, one turn at a
    time per session.
- Every exported symbol of both JSR packages is documented; types referenced by
  the public API (`ZenithConfig`, `EngineAPI`, adapters, vector DB types,
  `EmbedFn`…) are exported.
- Supply chain: keyless Sigstore signature of the server image (public Rekor
  log) and GitHub attestations for its build provenance and SBOM, besides the
  own-key cosign signature; packages released from CI through OIDC with
  provenance (`release.yml`, one tag per package).

### Changed

- Dependencies, CI tools and lab images at their latest stable versions (24 h
  minimum age); Node 26 LTS in CI.
- `create-zenith`: the `bin` path npm 12 rejected on publish.

### Security

- `sql.exec` in a cell cannot leave the cell's database (`ATTACH`,
  `VACUUM INTO`, writable PRAGMAs and internal tables are rejected).

> The entries below are from an earlier stage of the project. Version 1.0.0 was
> never published (the first release is 2026-11-19, above), and the documents
> they cite were moved: the hosted-service ones are archived in
> `docs/*/archivo/`.

## [1.0.0] — 2026-06-06

### Added — Phase 3 (B–F): production readiness

- **3.B** — Test coverage audit (H-8). 158 new tests; 356 total passing.
  - `tests/unit/api-keys-{audit,scopes}.test.ts`
  - `tests/unit/plugin-signing-{canonical,keys,trust-store,verifier}.test.ts`
  - `tests/unit/core-{errors,router}.test.ts`
- **3.C** — Parse-Server REST API parity audit. **90 % parity**.
  - 27 of 30 Parse routes implemented.
  - 1 partial route (`/functions` discovery).
  - 2 missing routes (`/batch`, `/jobs` — scheduled for Phase 4.0, see ADR-009).
  - Audit: `docs/development/03_api_parity_audit.md`.
- **3.D** — Performance benchmarks. k6 scenarios for auth, CRUD, push, mixed.
  - Audit: `docs/development/04_performance_benchmarks.md`.
  - SLOs: p95 < 400 ms API, 99.95 % availability, 5 000 RPS / node.
- **3.E** — Operational runbooks. 8 runbooks + SRE cheat sheet.
- **3.F** — Security audit. Threat model, pen-test scope, NIST 800-53 / ISO
  27001 / SOC 2 controls checklist, public vulnerability disclosure policy.

### Added — Phase 4.0: production deployment

- **Helm chart** (`k8s/helm/zenith/`): 12 templates, production-grade defaults.
  - `templates/_helpers.tpl`
  - `templates/configmap.yaml`
  - `templates/deployment.yaml`
  - `templates/hpa.yaml`
  - `templates/ingress.yaml`
  - `templates/networkpolicy.yaml`
  - `templates/pdb.yaml`
  - `templates/prometheusrule.yaml`
  - `templates/secret.yaml`
  - `templates/service.yaml`
  - `templates/serviceaccount.yaml`
  - `templates/servicemonitor.yaml`
  - `templates/tests/test-connection.yaml`
  - `values-prod.yaml` for Fortune 500 deployment.
- **Terraform AWS module** (`infra/terraform/modules/zenith-aws/`):
  - VPC with public + private subnets, NAT, flow logs.
  - EKS cluster (1.29) with managed node groups.
  - DocumentDB (MongoDB-compatible) with KMS encryption.
  - ElastiCache Redis (TLS + auth).
  - S3 buckets (uploads + logs) with CRR, lifecycle, KMS.
  - ALB + ACM + Route53 with TLS 1.3.
  - IAM roles (IRSA) for least privilege.
- **Observability** (`observability/`):
  - Grafana dashboard JSON (`zenith-sre-overview.json`).
  - Prometheus alert rules (`zenith-alerts.yaml`): 5 groups, 25+ alerts.
- **C4 architecture diagrams** (`docs/architecture/01_c4_model.md`):
  - System context, container, component, code-level.
  - Sequence diagrams: CRUD, file upload, cloud function.
- **Customer onboarding** (`docs/customer/01_onboarding.md`).
- **TCO calculator** (`docs/customer/02_tco.md`).
- **Tutorials** (`docs/tutorials/`): quickstart, user auth, file upload.
- **DR drill script** (`tools/dr-drill/run-dr-drill.sh`).
- **MkDocs site config** (`site/mkdocs.yml`).

### Added — Phase 0–2 (recap)

- 11 architecture decisions (ADR-001 to ADR-011).
- 40 trait files (one per domain capability).
- Plugin signing (Ed25519 + JCS canonical JSON, ADR-004).
- API keys (Stripe-style, Argon2id-hashed, ADR-003).
- OpenAPI 3.1 generation from AST (ADR-005).
- Prometheus remote_write + Loki shipper (ADR-006).
- HashiCorp Vault integration (ADR-008).
- mTLS with SPKI pinning (ADR-002).
- gRPC federation (zero-config cluster mode).
- MQTT IoT bridge, vector DB, time-series, workflow, agents, AI, billing.

### Security

- 8 of 10 original findings (H-1 to H-10) closed.
- H-8 (test coverage) closed in Phase 3.B.
- H-9 (cardinality safety) closed in Phase 1.G.
- H-10 (fail-closed config) closed in Phase 0.B.
- External pen test scheduled Q3 2026.
- SOC 2 Type I in progress; Type II target 2027-Q2.
- ISO 27001 Stage 1 target 2026-Q4.

### Migration

- `docs/migration/01_from_parse_server.md` — 2-4 week migration guide.
- Bcrypt → Argon2id password rehash (planned Phase 4.0 CLI tool).

---

## [0.9.0] — 2026-05-15 (pre-release, internal)

Initial feature-complete preview. Not for production use.
