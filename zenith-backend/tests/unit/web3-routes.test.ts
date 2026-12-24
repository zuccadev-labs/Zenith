/**
 * /web3/*: who may call them, and Sign-In with Ethereum with real signatures (viem): a message is good once, for the
 * configured domains and chains, while it lasts. The balance goes to a real local JSON-RPC server.
 */
import { assertEquals, assertMatch, assertRejects, assertThrows } from "@std/assert";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { Web3Trait } from "../../src/traits/web3/web3.trait.ts";
import { createIPFSAdapter } from "../../src/adapters/storage/ipfs.adapter.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

const wallet = privateKeyToAccount(generatePrivateKey());
const CONFIG = { domains: ["app.example.com"], chainIds: [1, 137] };

function rig(config: any = CONFIG) {
  const db = memDb();
  const caps = (Web3Trait as any).create({ traits: { db } });
  if (config) caps.web3.configure(config);
  const call = routerFor(caps["web3-routes"]);
  const nonce = async () => (await call(master, "POST", "/web3/siwe/nonce")).body.nonce as string;
  const message = (n: string, over: Record<string, unknown> = {}) =>
    createSiweMessage({
      address: wallet.address,
      chainId: 1,
      domain: "app.example.com",
      nonce: n,
      uri: "https://app.example.com/login",
      version: "1",
      ...over,
    } as any);
  const signIn = async (m: string, by = wallet, extra = {}) =>
    await call(master, "POST", "/web3/siwe", {
      message: m,
      signature: await by.signMessage({ message: m }),
      ...extra,
    });
  return { db, web3: caps.web3, call, nonce, message, signIn };
}

Deno.test("web3: every route is master-only", async () => {
  const { call, db } = rig();
  const routes = [
    ["POST", "/web3/siwe/nonce"],
    ["POST", "/web3/siwe"],
    ["POST", "/web3/verify"],
    ["GET", `/web3/balance/${wallet.address}`],
  ];
  for (const [m, p] of routes) {
    for (const [ctx, status] of [[anon, 401], [user("u1"), 403], [keyOnly, 403]] as const) {
      const r = await call(ctx, m, p, m === "POST" ? {} : undefined);
      assertEquals(r.status, status, `${m} ${p} ${JSON.stringify(ctx)}`);
    }
  }
  assertEquals(db.rows._Web3Nonce, undefined);
});

Deno.test("web3 siwe: a signed message signs in once; the same wallet is the same user", async () => {
  const { call, db, nonce, message, signIn } = rig();
  const issued = await call(master, "POST", "/web3/siwe/nonce");
  assertMatch(issued.body.nonce, /^[a-zA-Z0-9]{8,}$/);
  assertEquals([issued.body.domains, issued.body.chainIds], [CONFIG.domains, CONFIG.chainIds]);
  const m = message(issued.body.nonce);
  const first = await signIn(m);
  assertEquals([first.status, first.body.authenticated], [200, true]);
  assertEquals(first.body.address, wallet.address);
  assertEquals(db.rows._User[0].username, `eth_${wallet.address.toLowerCase()}`);

  const replay = await signIn(m);
  assertEquals([replay.status, replay.body.userId], [401, undefined], "a replay is refused");

  const again = await signIn(message(await nonce(), { chainId: 137 }), wallet, {
    address: wallet.address.toLowerCase(),
  });
  assertEquals([again.status, again.body.userId], [200, first.body.userId]);
  assertEquals(db.rows._User.length, 1);
});

Deno.test("web3 siwe: of two simultaneous uses of a nonce, one gets through", async () => {
  const { nonce, message, signIn } = rig();
  const m = message(await nonce());
  const r = await Promise.all([signIn(m), signIn(m), signIn(m)]);
  assertEquals(r.map((x) => x.status).sort(), [200, 401, 401]);
});

Deno.test("web3 siwe: a user stored by an earlier version, in lowercase, is found", async () => {
  const { db, nonce, message, signIn } = rig();
  const old = await db.create("_User", {
    authData: { ethereum: { id: wallet.address.toLowerCase() } },
  });
  assertEquals((await signIn(message(await nonce()))).body.userId, old.objectId);
});

Deno.test("web3 siwe: nonce, domain, chain, dates, address and signature are checked", async () => {
  const { call, db, nonce, message, signIn } = rig();
  const past = new Date(Date.now() - 60_000), future = new Date(Date.now() + 60_000);
  const other = privateKeyToAccount(generatePrivateKey());
  const cases: [string, () => Promise<{ status: number }>][] = [
    ["a nonce of its own", () => signIn(message("abcdefgh12345678"))],
    ["another domain", async () => signIn(message(await nonce(), { domain: "evil.example" }))],
    [
      "a longer domain",
      async () => signIn(message(await nonce(), { domain: "app.example.com.evil.example" })),
    ],
    ["another chain", async () => signIn(message(await nonce(), { chainId: 5 }))],
    ["expired", async () => signIn(message(await nonce(), { expirationTime: past }))],
    ["not yet valid", async () => signIn(message(await nonce(), { notBefore: future }))],
    ["signed by another wallet", async () => signIn(message(await nonce()), other)],
    [
      "another address expected",
      async () => signIn(message(await nonce()), wallet, { address: other.address }),
    ],
    ["not a sign-in message", async () => signIn(`Hello ${await nonce()}`)],
    ["a changed message", async () => {
      const m = message(await nonce());
      const signature = await wallet.signMessage({ message: m });
      const changed = m.replace("/login", "/admin");
      return call(master, "POST", "/web3/siwe", { message: changed, signature });
    }],
    ["an expired nonce", async () => {
      const n = await nonce();
      db.rows._Web3Nonce.find((r) => r.nonce === n)!.expiresAt = past.toISOString();
      return signIn(message(n));
    }],
  ];
  for (const [what, run] of cases) assertEquals((await run()).status, 401, what);
  assertEquals(db.rows._User, undefined, "nobody was created");

  // A refused message does not spend the nonce of whoever asked for it.
  const n = await nonce();
  await signIn(message(n), other);
  assertEquals((await signIn(message(n))).status, 200);
  assertEquals(db.rows._Web3Nonce.some((r) => r.expiresAt < new Date().toISOString()), false);
});

Deno.test("web3 siwe: without domains nobody signs in; bad input is a 400", async () => {
  const closed = rig(null);
  assertEquals((await closed.call(master, "POST", "/web3/siwe/nonce")).status, 400);
  assertEquals((await closed.signIn(closed.message("abcdefgh12345678"))).status, 400);
  const { call, web3 } = rig();
  for (const b of [undefined, [], {}, { message: 1, signature: "0x" }, { message: "a" }]) {
    assertEquals((await call(master, "POST", "/web3/siwe", b)).status, 400, JSON.stringify(b));
    assertEquals((await call(master, "POST", "/web3/verify", b)).status, 400, JSON.stringify(b));
  }
  assertThrows(() => web3.configure({ domains: ["https://app.example.com"] }), Error, "domains");
  assertThrows(() => web3.configure({ domains: ["a.com"], chainIds: [0] }), Error, "chainIds");
});

Deno.test("web3 verify: whose signature it is", async () => {
  const { call } = rig();
  const signature = await wallet.signMessage({ message: "hi" });
  const verify = async (body: unknown) => (await call(master, "POST", "/web3/verify", body)).body;
  assertEquals(await verify({ message: "hi", signature, address: wallet.address }), {
    valid: true,
  });
  assertEquals(await verify({ message: "ho", signature, address: wallet.address }), {
    valid: false,
  });
  assertEquals(await verify({ message: "hi", signature: "0x00", address: wallet.address }), {
    valid: false,
  });
});

Deno.test("web3 verifyTypedData: the signature covers the message, not only the domain", async () => {
  const { web3 } = rig();
  const domain = { name: "Shop", version: "1", chainId: 1 };
  const types = {
    Order: [{ name: "to", type: "Party" }, { name: "amount", type: "uint256" }],
    Party: [{ name: "wallet", type: "address" }],
  };
  const message = { to: { wallet: wallet.address }, amount: 5n };
  const signature = await wallet.signTypedData({ domain, types, primaryType: "Order", message });
  const check = (m: unknown, sig = signature, primary?: string) =>
    web3.verifyTypedData(domain, types, m, sig, wallet.address, primary);
  assertEquals(await check(message), true);
  assertEquals(await check(message, signature, "Order"), true);
  assertEquals(await check({ ...message, amount: 500n }), false, "another amount");

  const domainOnly = await wallet.signTypedData({
    domain,
    types: { EIP712Domain: [{ name: "name", type: "string" }] },
    primaryType: "EIP712Domain",
  } as any);
  assertEquals(await check(message, domainOnly), false, "a signature of the domain alone");
  assertEquals(await check(message, domainOnly, "EIP712Domain"), false);
});

Deno.test("web3 balance: from the configured chain; otherwise a 400", async () => {
  const { call, web3 } = rig();
  const path = `/web3/balance/${wallet.address}`;
  assertEquals((await call(master, "GET", path)).status, 400, "no provider");
  assertEquals((await call(master, "GET", "/web3/balance/nope")).status, 400);
  const rpc = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: () => {} },
    async (req) => {
      const { id, method } = await req.json();
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: method === "eth_getBalance" ? "0x2a" : null,
      });
    },
  );
  try {
    web3.addProvider("ethereum", `http://127.0.0.1:${rpc.addr.port}`, 1);
    assertEquals((await call(master, "GET", path)).body, {
      address: wallet.address,
      balance: "42",
    });
  } finally {
    await rpc.shutdown();
  }
});

Deno.test("ipfs adapter: it says it does not store, instead of inventing a CID", async () => {
  const ipfs = createIPFSAdapter("https://ipfs.io");
  await assertRejects(() => ipfs.upload("a", new Uint8Array([1]), ""), Error, "not implemented");
  await assertRejects(() => ipfs.download("ipfs://x"), Error, "not implemented");
  await assertRejects(() => ipfs.delete("ipfs://x"), Error, "not implemented");
});
