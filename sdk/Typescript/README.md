# @zuccadev-labs/zenith-client

**English** | [Español](https://github.com/zuccadev-labs/Zenith/blob/main/sdk/Typescript/README.es.md)

Zenith's **client SDK** for JavaScript and TypeScript (browser, Node, Deno, React). It talks to a
running Zenith server; it does not create or run one. For the server side (the engine and the `zen`
CLI) see [`@zuccadev-labs/zenith`](https://jsr.io/@zuccadev-labs/zenith).

```bash
npm install @zuccadev-labs/zenith-client
```

Published on npm as `@zuccadev-labs/zenith-client` (its version is in
[Publicación](https://zuccadev-labs.github.io/Zenith/docs/package)). From a clone of the monorepo, `npm run build` here
and `npm install <path>/sdk/Typescript` installs the local build instead.

## Use

```ts
import { Zenith, ZenithObject, ZenithQuery, ZenithUser } from "@zuccadev-labs/zenith-client";

Zenith.initialize({ appId: "myapp", serverURL: "http://localhost:1409" });

await ZenithUser.logIn("alice", "s3cret"); // POST /login; the session is kept

const todo = new ZenithObject("Todo");
todo.set({ title: "Buy milk", done: false });
await todo.save(); // POST /classes/Todo

const open = await new ZenithQuery("Todo").equalTo("done", false).limit(10).find();
```

React: `import { ZenithProvider, useZenithUser, useZenithQuery } from "@zuccadev-labs/zenith-client/react";`

### Offline

`@zuccadev-labs/zenith-client/offline` keeps objects on the device and puts writes in a queue that survives a reload and
goes out in order, once, when the connection is back. It is apart from the main package: only who imports it loads it.

```ts
import { ZenithOffline } from "@zuccadev-labs/zenith-client/offline";

const offline = new ZenithOffline(); // after Zenith.initialize(); IndexedDB in a browser
await offline.saveEventually(new ZenithObject("Todo").set({ title: "Buy milk" }));
await offline.pin(todos, "home");
await offline.query(new ZenithQuery("Todo").equalTo("done", false)); // no network
await offline.find(query, { onStored: render }); // what is stored first, then the server
```

Conflicts, several tabs and users: [the guide](https://zuccadev-labs.github.io/Zenith/docs/users/sin-conexion) (in
Spanish).

### React Native and Expo

Tell the SDK where to keep the session, before `initialize`:

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";

ZenithStorage.setController(AsyncStorage);
Zenith.initialize({ appId: "myapp", serverURL: "https://api.example.com" });
```

Offline, push and coming back to the app with a link: [the guide](https://zuccadev-labs.github.io/Zenith/docs/users/react-native)
(in Spanish).

### Current user and session

The session (token and current user) is kept in `localStorage` by default, like Parse. `persist: "session"` keeps it in
this tab only; `Zenith.setPersistence()` moves it, for a "keep me signed in" checkbox. A 209 on any request drops it in
every tab, tabs tell each other over a `BroadcastChannel`, and `ZenithUser.currentSession()` gives its `expiresAt`:

```ts
await Zenith.setPersistence(keepSignedIn ? "local" : "session");
await ZenithUser.logIn("alice", "s3cret");
const { expiresAt } = (await ZenithUser.currentSession()) ?? {};
Zenith.onSessionChange((reason) => {/* signin | signout | invalid | expired | remote | refresh */});
```

In React, `useZenithUser()` returns `{ user, loading, expiresAt, logOut, setUser }` and signs out when it expires.

### Cookie session (`persist: "cookie"`)

With a server that has `engineAuth.cookieSessions`, the long-lived session lives in an `HttpOnly` cookie no script can
read, and the page keeps only a short access token in memory (5 minutes by default). The SDK asks for it at sign-in with
`Zen-Session-Mode: cookie` and renews it before it expires (`POST /session/refresh`), each renewal carrying a proof
signed by a browser key in `Zen-Session-Proof`. Tabs take turns with a Web Lock and share the new token on a
`BroadcastChannel`, so one renewal serves them all.

```ts
Zenith.initialize({
  appId: "myapp",
  serverURL: "https://api.example.com",
  persist: "cookie",
  sessionSigner: () => import("@zuccadev-labs/zenith-client/pq").then((m) => m.sessionSigner()), // loaded on first use
});
await ZenithUser.logIn("ana", "s3cret"); // short token in memory, cookie in the browser
await Zenith.refreshSession(); // renew now (the SDK also does it on its own)
await ZenithUser.logOut(); // POST /session/logout: ends the session and removes the cookie
```

The signature is the composite ML-DSA-65 + Ed25519 (`mldsa65-ed25519`, context `zenith-session-refresh-v1`, base64url
without padding), made by syncbin's `syncbin-sign`, an optional peer dependency on JSR. With
`@jsr:registry=https://npm.jsr.io` in `.npmrc`, `npm install @jsr/zuccadev-labs__syncbin-sign` (by that name, not the
alias `npx jsr add` makes). It has had no external audit, and only Chrome is tested. A page with a CSP needs
`'wasm-unsafe-eval'` in `script-src`. A signer of your own is a `ZenithSessionSigner` (`alg`, `publicKey()` returning
`{pub, kid}`, `sign(message, ctx)`, optionally `rotate()` and `commit(kid)`). Browser pages only, from an origin listed in `engineAuth.cookieSessions.origins`. After a reload the first request renews the
token from the cookie. `Zenith.setPersistence()` does not apply in this mode.

### Recent sign-in

Some steps need a recent sign-in (adding a passkey or a provider, approving a device, a Cloud Code function that calls
`Zen.Auth.requireRecentAuth`): the server answers code 210 with `reason: "reauth_required"`, thrown as
`ZenithReauthRequiredError`. `withRecentAuth` signs in again and retries once:

```ts
await ZenithUser.withRecentAuth(
  () => ZenithCloud.run("approveProdRun", { runId }),
  () => askPasswordAndLogIn(), // sign in again (password, passkey or second factor)
);
```

### Device keys (RFC 8628)

A CLI, a laptop or a phone gets a key of its own (`dk_live_…`) that a person approves in a signed-in page; the device
never sees their password or session:

```ts
// On the device
const code = await requestDeviceCode({ app: "memory", name: "Ana's laptop", platform: "linux" });
console.log(`Open ${code.verification_uri} and enter ${code.user_code}`);
const { apiKey } = await pollDeviceToken(code); // honours interval, +5 s on slow_down; returned once
Zenith.useDeviceKey(apiKey); // sent as the API key instead of the session

// On the approval page, with the person's session
await verifyDeviceCode(userCode); // {app, name, platform, createdAt, expiresAt}
await ZenithUser.withRecentAuth(() => approveDevice({ userCode, tenantId: "acme" }), signInAgain);
await denyDevice(userCode);
await listDeviceKeys(); // GET /account/device-keys
await revokeDeviceKey(keyId);
```

`pollDeviceToken` stops with `ZenithDeviceFlowError` when the person denies it (`access_denied`) or the code expires
(`expired_token`), and takes an `AbortSignal`. An expired key makes any request throw `ZenithDeviceKeyExpiredError`
(401, code 212, `reason: "device_key_expired"`): run the flow again. Keep the key in the device's secret store, never in
a web page.

### App parameters and customer invitations

```ts
await ZenithAppConfig.get(); // GET /config: the app's parameters (Parse Config)
await ZenithFlags.isEnabled("new-checkout"); // GET /flags: a feature flag, for this user
await ZenithFlags.all(); // {"new-checkout": true, …}
await ZenithTenantInvitations.list(); // invitations to your verified e-mail
await ZenithTenantInvitations.accept(invitationId);
await ZenithTenantInvitations.decline(invitationId);
```

### Customers (tenants)

With the `multiTenant` piece, a user picks a customer with `Zen-Tenant-Id` and the server checks membership. The SDK
sends it on every REST request (`/functions`, `/classes`…):

```ts
Zenith.initialize({ appId: "myapp", serverURL: "https://api.example.com", tenantId: "acme" });
Zenith.setTenant("globex"); // switch customer; null sends none
await ZenithCloud.run("inv_list", {}, { tenantId: "acme" }); // or for one call only
```

`RESTController.request(method, path, data, { tenantId })` covers routes the SDK does not wrap. LiveQuery sends the
customer in `connect` when its socket opens: the server checks the membership and sends only that customer's objects
(reopen the socket after `setTenant` to switch). After a close with code 4001 (session ended) or 4003 (not allowed
in that customer) it does not reconnect by itself; the next `subscribe()` opens a new socket.

### Account and session handoff

```ts
await ZenithUser.requestPasswordReset("ana@example.com"); // POST /requestPasswordReset (mails a link)
await ZenithUser.resetPassword(email, token, "new passphrase"); // the page of the link: POST /account/resetPassword
await ZenithUser.requestEmailVerification("ana@example.com"); // POST /verificationEmailRequest
await ZenithUser.verifyEmail(email, token); // POST /account/verifyEmail
await ZenithUser.changePassword("current", "new passphrase"); // signed in; the other sessions end
await ZenithUser.changeEmail("new@example.com", "current password"); // the new address starts unverified
await ZenithUser.changeUsername("ana2");
validateUsername("Pérez"); // {ok: true, display, key}, offline; the server checks again
await ZenithUser.checkUsername("Pérez"); // POST /account/username/check: {available, username}
if (user.usernameRequired) { /* after zen parse import: offer user.usernameSuggestion, then changeUsername */ }
if (user.verifyBy) { /* grace mode: confirm the e-mail before user.verifyBy (a Date) or the account is deleted */ }
await ZenithUser.sessions(); // GET /account/sessions: every live session of the account
await ZenithUser.revokeSession(sid); // DELETE /account/sessions/:sid (and those handed off from it)
await ZenithUser.revokeOtherSessions(); // POST /account/sessions/revoke-others

// Pass the session to another web of yours on another origin, without a token in a URL (PKCE):
// 1. the receiving web keeps a verifier and sends its challenge (and a state) to the signed-in web
const { codeVerifier, codeChallenge } = await ZenithUser.createHandoffVerifier();
// 2. the signed-in web, after checking event.origin, asks for a code and posts it back to that origin only
const { code } = await ZenithUser.handoff(codeChallenge); // 60 s, single use
// 3. the receiving web checks the message origin and its state, then redeems with its verifier
await ZenithUser.redeemHandoff(code, codeVerifier); // a new session of its own
```

The receiving web must only redeem codes it asked for: without the verifier a code is refused, so nobody can sign
your web into their own account (login CSRF).

### More server routes

Every module goes through the same REST layer (`RESTController.send`): a server refusal is a `ZenithError` with its
code, a 209 ends the session and a cookie session renews first. All are named exports, so a bundler drops the ones you
do not use.

```ts
await ZenithBatch.run([{ method: "POST", path: "/classes/Todo", body: { title: "x" } }]); // up to 50; not a transaction
await ZenithInstallation.save({ deviceType: "web", channels: ["news"] }); // stable id in Zen-Installation-Id
await ZenithFile.signedUrl("report.pdf", 600); // signed URL; setACL(name, acl) to share
await new ZenithUpload("video.mp4", blob, { onProgress }).start(); // a large file that survives cuts: pause(), resume(), cancel()
await ZenithFile.list({ limit: 50 }); // what the caller uploaded; ZenithFile.delete(name)
ZenithFile.imageUrl(url, { width: 256, format: "webp" }); // an image at another size (`images` piece)
await ZenithSearch.search("ana", { types: ["Contact"], limit: 10 });
await ZenithGraphQL.query("{ objects { edges { node { objectId } } } }");
await ZenithWorkspaces.members(workspaceId); // invite, accept, updateMember, removeMember
await ZenithViews.list("Deal"); // get, create, update, delete, timeline(class, id)
await ZenithCollaboration.addComment("Deal", id, "Done"); // notes, attachments (multipart) and tasks
await ZenithBlog.posts({ tag: "news" }); // and ZenithForum: threads, replies, accept
await ZenithAgents.send(agentId, sessionId, "Hi"); // ADK agents with userAccess
await ZenithTenantAdmin.licenses("acme"); // with a member's session
```

Some routes do not take a user session, and the SDK does not hide it: customer administration (`/t/:tenantId/*`)
needs a key of that customer with `tenant:admin` (`new ZenithTenantAdmin("acme", key)`, for a server or a CLI); usage
(`ZenithTenantAdmin.usage`) a customer key with `analytics:read`; jobs (`ZenithJobs.run`) the master key or a key with
`jobs:invoke`, and reading `_JobStatus` the master key. `ZenithAPIKey` uses the master key when `initialize` has one,
otherwise the client's own credentials (`{ apiKey }` or `Zenith.useDeviceKey()` with a `keys:manage` key); a plain
session gets 119.

`Zenith.AI.prompt` and `Zenith.Web3.call` call Cloud Code functions of your app (`ai_prompt`, `web3_call`); Zenith has
none built in (its `ai` piece is master-only). Without them they throw `ZenithCloudFunctionMissingError`.

A query that filters, sorts or `select`s a field the CLP (`protectedFields`) hides from you throws
`ZenithProtectedFieldError` (code 119, with `field` and `className`).

`CookieStorageAdapter` is deprecated: a cookie a script can read is no safer than localStorage. It now writes session
cookies (`Secure`, `SameSite=Strict`, no year-long expiry) and warns on the console; use `persist: "cookie"`.

## What the server must allow first

- **Classes:** `/classes/Todo` only accepts classes defined beforehand with `POST /schemas/Todo`
  and the master key, unless the app sets `allowClientClassCreation` (ADR-014).
- **CAPTCHA:** where the server asks for one (code 450), pass the widget's answer: `ZenithUser.logIn(name, password, {
  captchaToken })`. Also on `signUp`, `logInWith`, `requestPasswordReset`, `requestEmailVerification` and
  `ZenithCloud.run`. Each answer works once.
- **Users:** login and sign-up need engine-auth configured on the server (`engineAuth`); without it
  they answer 503, and sign-up needs an e-mail. Password reset, e-mail verification and the account
  changes answer 501 until the server configures its account e-mails (`engineAuth.accountSocket`,
  `email`, `accountLinks`); the session handoff, until it sets `engineAuth.handoff`.
  The one-argument `ZenithUser.verifyEmail(token)` is deprecated: it rejects at once with `ZenithError`
  code `COMMAND_UNAVAILABLE` (108) and sends nothing; call `verifyEmail(email, token)`.
  `ZenithUser.linkWith(provider, authData)` links a provider (`PUT /users/<id>` with `authData`) and needs a
  recent sign-in: an older session gets code 210 with `reason: "reauth_required"`.
- **Master key:** never in a browser. `Zenith.initialize()` refuses it in a page (code 119) and `ZenithProvider` does
  not take it. The server accepts it only from localhost.
- **Cloud functions** (`ZenithCloud.run`): a function is master-only unless its validator opens it
  (ADR-013). `{ requireUser: true }` opens it to signed-in users and to API keys with
  `functions:invoke`; a role requirement (`requireAnyUserRoles`, `requireAllUserRoles`) opens it to
  users with those roles, never to an API key alone; `{ public: true }` opens it to anyone.
- **Files:** a signed-in user uploads with `ZenithFile.save()`, within the app's size and type limits;
  the answer carries a signed URL that opens with no headers for an hour. The uploader renews it
  (`GET /zen/files/:filename/url`) and shares the file by changing its ACL
  (`PUT /zen/files/:filename/acl`); the users it lets read renew their own URL.
- **Calls of more than 16 people:** when the server has the `mediaSfu` piece, `npm i livekit-client` and
  `import "@zuccadev-labs/zenith-client/livekit"` once. `ZenithMediaRoom` works the same; `setRemoteQuality()` picks how
  good each video is, and who moderates has `removeParticipant()`, `muteParticipant()` and `closeRoom()`. The library
  loads only when such a room is joined. `e2ee: { key, worker }` encrypts the call end to end with a key of yours,
  which is not sent anywhere. In a server that records, who moderates has `startRecording()` and `stopRecording()`, and
  everybody knows with `onRecording` and `isRecording`
- **LiveQuery, channels and the media room:** open to signed-in users. `LiveQueryClient.subscribe()` gets the
  events of a query filtered by the class CLP and each object's ACL; `LiveQueryClient.channel("room:1")` sends
  messages to the other clients in a channel and lists who is there (`ZenithChannel`), if the server's rule for that
  channel lets the user in; `ZenithMediaRoom` needs a session
  to join a room.
- **Business modules:** open to signed-in users where the server can tell whose data it is: CRM
  (`ZenithCRM`: contacts, leads and deals you own or that are shared with your workspace), ERP for
  reading your own orders and invoices, notifications, favorites, tags, workspace, views, notes and
  comments, the blog and forum, calendar and email sync, search, CSV export and GraphQL (through the
  same ACL and CLP as `/classes`). The rest (ERP writes, automation, infrastructure) stays master-only,
  so from a browser it fails. The server's table, piece by piece, is in the access docs
  (`docs/users/05-seguridad.md`).
- **API keys** (`restApiKey`): an `sk_` key belongs in trusted backends, never in a browser. A key
  only does what its scopes allow. Created without `--scopes`, it gets its type's defaults: a `pk_`
  key then reads and its writes answer 403; with explicit scopes it does what they say.
- **How the SDK sends `restApiKey`:** as `X-Parse-REST-API-Key` and `Zen-Api-Key`, only when
  neither `javascriptKey` nor `clientKey` is set (and not on master-key calls). With a session it
  also sends `Authorization: Bearer <sessionToken>`; the server takes a Bearer as an API key only
  when it starts with `sk_`, `pk_` or `rk_`, so it still checks the key in the other header, and the
  key's scopes limit what the signed-in user can do on routes open to users.

## End-to-end encryption keys

`ZenithE2EE` works with the server's public key directory (`/e2ee/keys`, the `e2eeMedia` piece). Each device
generates its key pair with WebCrypto; the private key is non-extractable and never leaves the device, only the
public key (SPKI) is uploaded. In a browser the private `CryptoKey` is kept in IndexedDB; elsewhere it stays in
memory, or pass `store: null` and keep the returned key yourself (or your own `E2EEKeyStore`).

```ts
import { ZenithE2EE } from "@zuccadev-labs/zenith-client";

const e2ee = new ZenithE2EE();
const mine = await e2ee.ensureDeviceKey({ deviceId: "laptop" }); // ECDH-P256 by default; POST /e2ee/keys
const [peer] = await e2ee.getPeerKeys(bobId); // GET /e2ee/keys/:userId, imported
const shared = await ZenithE2EE.deriveSharedKey(mine.privateKey, peer.key, mine.algorithm, { info: roomId });
// shared: AES-GCM 256 (ECDH/X25519 + HKDF-SHA-256); both sides derive the same key.

await e2ee.rotateDeviceKey({ deviceId: "laptop" }); // a new key retires the device's old one
await e2ee.revokeKey(lostKeyId); // DELETE /e2ee/keys/:keyId
```

Algorithms: `ECDH-P256`, `ECDH-P384`, `X25519` (key agreement) and `ECDSA-P256`, `ECDSA-P384`, `Ed25519`
(signatures). `ZenithMediaRoom` does not use these keys by itself. To encrypt a call with a media server, make a random room
key, send it to each device encrypted with its shared key, and give it to the room in `e2ee`. A room without a media server
does not encrypt frames beyond WebRTC itself.

### Post-quantum messages

`ZenithPostQuantumE2EE` encrypts messages with X-Wing (X25519 + ML-KEM-768), HKDF-SHA-256 and AES-256-GCM. It needs
syncbin's `syncbin-kem`: with `@jsr:registry=https://npm.jsr.io` in `.npmrc`,
`npm install @jsr/zuccadev-labs__syncbin-kem`.

```ts
import { ZenithPostQuantumE2EE } from "@zuccadev-labs/zenith-client/pq/e2ee";

const e2ee = new ZenithPostQuantumE2EE();
await e2ee.ensureDeviceKey(); // made and published the first time
const [peer] = await e2ee.getPeerKeys(bobId); // one per device: encrypt once for each
const sealed = await e2ee.encrypt(peer, "hello"); // JSON, to keep or send
// On that device of Bob's:
new TextDecoder().decode(await e2ee.decrypt(sealed));
```

The private key stays in IndexedDB, encrypted with a non-extractable key; clearing the browser's data loses it. It does
not prove who sent a message, and the directory is the server's: compare a key's `kid` with the person by another way.
`syncbin-kem` implements a draft and has had no external audit; only Chrome is tested.

## License

MIT
