// Cloud Code as written for Parse Server: only the global `Parse`. Loaded by parse-cloud-code.test.ts.
/* global Parse */
Parse.Cloud.define("hello", () => "hi");
Parse.Cloud.define("closed", () => "only master", { requireMaster: true });
Parse.Cloud.define("whoami", (request) => ({
  id: request.user.id,
  name: request.user.get("username"),
  isUser: request.user instanceof Parse.User,
  master: request.master,
}), { requireUser: true });
Parse.Cloud.define("params", ({ params }) => [
  params.when instanceof Date,
  params.item instanceof Parse.Object && params.item.id,
  params.deep.list[0] instanceof Date,
]);
Parse.Cloud.define("fails", () => {
  throw new Parse.Error(1234, "my own code");
});
Parse.Cloud.define("legacy", (_request, response) => response.success(new Date(0)));
Parse.Cloud.define("average", async (request) => {
  const query = new Parse.Query("Review");
  query.equalTo("movie", request.params.movie);
  const results = await query.find({ useMasterKey: true });
  return results.reduce((n, r) => n + r.get("stars"), 0) / results.length;
});
Parse.Cloud.define("mine", async (request) => {
  const query = new Parse.Query("Review");
  const count = async (options) => (await query.find(options)).length;
  return {
    nobody: await count(),
    me: await count({ sessionToken: request.user.getSessionToken() }),
    server: await count({ useMasterKey: true }),
    token: request.user.getSessionToken(),
  };
}, { requireUser: true });
Parse.Cloud.define("forward", (request) => Parse.Cloud.run("closed", request.params));
Parse.Cloud.define("loop", () => Parse.Cloud.run("loop"));
Parse.Cloud.define("full", async () => {
  const movie = await new Parse.Query("Movie").first({ useMasterKey: true });
  return { movie, list: [movie] };
});
Parse.Cloud.define("file", async () => {
  const file = new Parse.File("hola.txt", { base64: "aG9sYQ==" }, "text/plain");
  await file.save({ useMasterKey: true });
  return file.name();
});

Parse.Cloud.beforeSave("Review", (request) => {
  const review = request.object;
  if (review.isNew()) review.set("isNew", true);
  if (review.get("stars") > 5) throw new Parse.Error(777, "at most 5 stars");
  if (review.get("comment")?.length > 10) {
    review.set("comment", review.get("comment").substring(0, 7) + "...");
  }
  review.set(
    "dirty",
    review.dirtyKeys().filter((k) => !["isNew", "dirty", "author"].includes(k)).sort(),
  );
  review.set("before", request.original ? request.original.get("stars") : null);
  if (request.user) review.set("author", request.user);
  review.unset("remove");
  if (review.get("stars") === 5) {
    const acl = new Parse.ACL(request.user);
    acl.setPublicReadAccess(true);
    review.setACL(acl);
  }
});
Parse.Cloud.afterSave("Review", async (request) => {
  if (request.original) return;
  const movie = await new Parse.Query("Movie").equalTo("name", request.object.get("movie"))
    .first({ useMasterKey: true });
  movie.increment("reviews");
  await movie.save(null, { useMasterKey: true });
});
Parse.Cloud.beforeDelete("Movie", async (request) => {
  const n = await new Parse.Query("Review").equalTo("movie", request.object.get("name"))
    .count({ useMasterKey: true });
  if (n > 0) throw `it still has ${n} reviews`;
});
Parse.Cloud.beforeFind("Movie", (request) => {
  if (!request.master) request.query.notEqualTo("hidden", true);
});
Parse.Cloud.afterFind("Movie", (request) =>
  request.objects.map((m) => {
    m.set("shown", m.get("name").toUpperCase());
    return m;
  }));
Parse.Cloud.beforeSave(Parse.Config, (request) => {
  const { object, original } = request;
  if (!(object instanceof Parse.Config)) throw "not a Parse.Config";
  if (object.get("limit") < (original?.get("limit") ?? 0)) {
    throw new Parse.Error(777, `from ${original.get("limit")} to ${object.get("limit")}`);
  }
});
Parse.Cloud.afterSave(Parse.Config, async (request) => {
  const name = `limit ${request.object.get("limit")}`;
  await new Parse.Object("Movie").save({ name, hidden: true }, { useMasterKey: true });
});
Parse.Cloud.define("setLimit", async ({ params, functionName }) => {
  await Parse.Config.save({ limit: params.limit });
  return [functionName, (await Parse.Config.get()).get("limit")];
});
Parse.Cloud.define("twice", () => "ok", {
  rateLimit: {
    requestCount: 2,
    requestTimeWindow: 60_000,
    zone: Parse.Server.RateLimitZone.global,
  },
});
Parse.Cloud.job("recount", async (request) => {
  request.message("counting");
  const n = await new Parse.Query("Review").count({ useMasterKey: true });
  await new Parse.Object("Movie").save({ name: `total ${n}` }, { useMasterKey: true });
});
Parse.Cloud.beforeLogin((request) => {
  if (request.object.get("username") === "bob") throw new Error("bob is not welcome");
});
Parse.Cloud.afterLogout(async (request) => {
  const name = `bye ${request.object.get("user").id}`;
  await new Parse.Object("Movie").save({ name, hidden: true }, { useMasterKey: true });
});
Parse.Cloud.define("login", async ({ params }) => {
  const user = await Parse.User.logIn(params.username, params.password);
  return user.id;
});
