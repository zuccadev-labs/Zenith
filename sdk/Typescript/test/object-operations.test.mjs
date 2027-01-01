// What an object still has to save: operations on the same field merge as in the Parse JS SDK, and what the server says
// is never sent back. Conditions on the same field add up, and each() goes by objectId.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithObject, ZenithQuery, ZenithUser } from "../dist/index.js";

Zenith.initialize({ appId: "ops-app", serverURL: "http://zenith.invalid" });

function serve(answer = () => ({})) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const call = { url: new URL(String(url)), method: init.method, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    return new Response(JSON.stringify(answer(call)), { headers: { "content-type": "application/json" } });
  };
  return calls;
}
const stored = (fields = {}) => new ZenithObject("Game", { objectId: "g1", ...fields });
const op = (__op, rest) => ({ __op, ...rest });

test("several operations on a field are saved as one", async () => {
  const calls = serve();
  const saved = async (change, fields) => {
    const game = stored(fields);
    change(game);
    await game.save();
    return [calls.at(-1).body, game];
  };
  const tags = { tags: ["a", "b"] };

  let [body, game] = await saved((g) => g.addUnique("tags", ["c"]).addUnique("tags", ["c", "d"]), tags);
  assert.deepEqual(body, { tags: op("AddUnique", { objects: ["c", "d"] }) });
  assert.deepEqual(game.get("tags"), ["a", "b", "c", "d"]);
  [body, game] = await saved((g) => g.remove("tags", ["a"]).remove("tags", ["b"]), tags);
  assert.deepEqual(body, { tags: op("Remove", { objects: ["a", "b"] }) });
  assert.deepEqual(game.get("tags"), []);
  [body] = await saved((g) => g.increment("score").increment("score", 4), { score: 1 });
  assert.deepEqual(body, { score: op("Increment", { amount: 5 }) });

  // Over a value still to save, another value.
  [body] = await saved((g) => g.set("score", 10).increment("score", 5));
  assert.deepEqual(body, { score: 15 });
  [body] = await saved((g) => g.set("tags", ["x"]).addUnique("tags", ["x", "y"]).remove("tags", ["x"]));
  assert.deepEqual(body, { tags: ["y"] });
  [body] = await saved((g) => g.unset("score").increment("score", 2), { score: 9 });
  assert.deepEqual(body, { score: 2 });
  [body] = await saved((g) => g.unset("tags").remove("tags", ["a"]), tags);
  assert.deepEqual(body, { tags: op("Delete") });

  // And a value replaces any operation.
  [body, game] = await saved((g) => g.unset("score").set("score", 7), { score: 1 });
  assert.deepEqual(body, { score: 7 });
  assert.equal(game.get("score"), 7);
  [body] = await saved((g) => g.increment("score").set({ score: 3 }));
  assert.deepEqual(body, { score: 3 });
});

test("the fields of a new object count as values, and two different operations are refused", async () => {
  const calls = serve(() => ({ objectId: "g2" }));
  await new ZenithObject("Game", { score: 5 }).increment("score").save();
  assert.deepEqual(calls[0].body, { score: 6 });

  const game = stored({ tags: ["a"], name: "x" }).remove("tags", ["a"]);
  assert.throws(() => game.addUnique("tags", ["b"]), /pending Remove/);
  assert.throws(() => game.increment("name"), /not a number/);
  await game.save();
  assert.deepEqual(calls[1].body, { tags: op("Remove", { objects: ["a"] }) });
});

test("after an operation the object has the server's value, and nothing more to save", async () => {
  const calls = serve(() => ({ objectId: "g1", score: 41, other: "theirs", updatedAt: "2027-01-01T00:00:00.000Z" }));
  const game = stored({ score: 1 }).increment("score");
  assert.equal(game.get("score"), 2);
  await game.save();
  assert.equal(game.get("score"), 41);
  await game.save();
  assert.deepEqual(calls[1].body, {});
});

test("the profile of who signed up, became or came back saves only what the app changed", async () => {
  const calls = serve(({ method }) => method === "PUT" ? {} : { objectId: "u1", username: "ana", sessionToken: "r:1" });
  const saves = async (user) => {
    await user.set("bio", "hi").save();
    assert.deepEqual(calls.at(-1).body, { bio: "hi" });
    assert.equal(user.sessionToken, "r:1");
  };
  const user = new ZenithUser();
  user.set({ username: "ana", password: "secret", email: "ana@example.test" });
  await saves(await user.signUp());
  await saves(await ZenithUser.become("r:1"));
  await saves(await ZenithUser.fetchCurrent());
  const { ZenithStorage } = await import("../dist/index.js");
  const kept = await ZenithStorage.getItem(Zenith.userKey());
  await Zenith.endSession("signout");
  await ZenithStorage.setItem(Zenith.userKey(), kept);
  await ZenithStorage.setItem(Zenith.tokenKey(), "r:1");
  await saves(await ZenithUser.currentAsync());
  await ZenithUser.changeUsername("eva");
  await saves(ZenithUser.current());
});

test("conditions on a field add up; equalTo replaces them", () => {
  const q = new ZenithQuery("Game").greaterThan("score", 1).notEqualTo("score", 5).exists("score").containedIn("score", [2, 3]).notContainedIn("score", [3]);
  assert.deepEqual(q._whereClause, { score: { $gt: 1, $ne: 5, $exists: true, $in: [2, 3], $nin: [3] } });
  assert.deepEqual(q.equalTo("score", 4)._whereClause, { score: 4 });
  assert.deepEqual(new ZenithQuery("Game").equalTo("name", "abc").exists("name")._whereClause, { name: { $exists: true } });
});

test("each reaches every object although the callback deletes them, and leaves the query as it was", async () => {
  let rows = Array.from({ length: 250 }, (_, i) => ({ objectId: String(i).padStart(3, "0"), score: 1 }));
  const calls = serve(({ url, method }) => {
    if (method === "DELETE") {
      rows = rows.filter((r) => !url.pathname.endsWith(r.objectId));
      return {};
    }
    const p = url.searchParams;
    const after = JSON.parse(p.get("where")).objectId?.$gt ?? "";
    assert.equal(p.get("order"), "objectId");
    return { results: rows.filter((r) => r.objectId > after).slice(Number(p.get("skip") ?? 0)).slice(0, Number(p.get("limit"))) };
  });
  const q = new ZenithQuery("Game").equalTo("score", 1);
  let seen = 0;
  await q.each(async (obj) => {
    seen++;
    await obj.destroy();
  });
  assert.equal(seen, 250);
  assert.equal(rows.length, 0);
  assert.deepEqual(q._whereClause, { score: 1 });
  const before = calls.length;
  for (const refused of [q.ascending("score"), new ZenithQuery("Game").skip(1), new ZenithQuery("Game").limit(5)]) {
    await assert.rejects(() => refused.each(() => {}), /order, a skip or a limit/);
  }
  assert.equal(calls.length, before);
});

test("first does not leave its limit in the query", async () => {
  const calls = serve(() => ({ results: [] }));
  const q = new ZenithQuery("Game");
  await q.first();
  await q.find();
  assert.deepEqual(calls.map((c) => c.url.searchParams.get("limit")), ["1", null]);
});
