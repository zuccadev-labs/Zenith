import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { MongoClient } from "mongodb";
import { rethrow } from "../../src/adapters/database/mongo-support.ts";
import { MongoDBStore } from "../../src/security/api-keys/store.ts";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { assertMongoUri, mongoClientOptions, mongoDatabaseName } from "../../src/core/mongo-uri.ts";

Deno.test("mongoDatabaseName: the database in the URI path wins over the appId", () => {
  assertEquals(mongoDatabaseName("mongodb://db:27017/shop", "my-app"), "shop");
  assertEquals(
    mongoDatabaseName("mongodb://db:27017/shop?directConnection=true", "my-app"),
    "shop",
  );
  assertEquals(
    mongoDatabaseName("mongodb+srv://u:p%2Fw@cluster.example.net/prod?retryWrites=true", "x"),
    "prod",
  );
  assertEquals(mongoDatabaseName("mongodb://a:1,b:2,c:3/replica?replicaSet=rs0", "x"), "replica");
  assertEquals(mongoDatabaseName("mongodb://db/my%2Dapp", "x"), "my-app");
});

Deno.test("mongoDatabaseName: without a database in the path, the appId names it", () => {
  assertEquals(mongoDatabaseName(undefined, "my-app"), "my-app");
  assertEquals(mongoDatabaseName("mongodb://localhost:27614", "my-app"), "my-app");
  assertEquals(mongoDatabaseName("mongodb://localhost:27614/", "my-app"), "my-app");
  assertEquals(mongoDatabaseName("mongodb://localhost/?replicaSet=rs0", "my-app"), "my-app");
  assertEquals(mongoDatabaseName("mongodb://user:pw@localhost", "my-app"), "my-app");
  assertEquals(mongoDatabaseName("scylla://127.0.0.1:9042", "my-app"), "my-app");
});

Deno.test("mongoDatabaseName: a name MongoDB would reject fails at boot", () => {
  assertThrows(() => mongoDatabaseName("mongodb://db/a.b", "x"), Error, "invalid database");
  assertThrows(() => mongoDatabaseName("mongodb://db/a%2Fb", "x"), Error, "invalid database");
  assertThrows(() => mongoDatabaseName("mongodb://db/%E0%A4%A", "x"), Error, "invalid database");
});

Deno.test("assertMongoUri: only MongoDB is a main database, and the message never quotes the credentials", () => {
  assertMongoUri("mongodb://db:27017/shop");
  assertMongoUri("mongodb+srv://u:p@cluster.example/shop");
  for (const uri of ["scylla://root:s3cret@db:9042/ks", "surreal://root:s3cret@db", "s3cret"]) {
    const e = assertThrows(() => assertMongoUri(uri), Error, "must be a MongoDB connection string");
    assertEquals(e.message.includes("s3cret"), false);
  }
});

Deno.test("mongoClientOptions: MongoDB is given up in seconds, unless the connection string says otherwise", async () => {
  const of = async (uri: string) => {
    const client = new MongoClient(uri, mongoClientOptions(uri));
    await client.close();
    const { serverSelectionTimeoutMS, connectTimeoutMS, socketTimeoutMS } = client.options;
    return [serverSelectionTimeoutMS, connectTimeoutMS, socketTimeoutMS];
  };
  assertEquals(await of("mongodb://127.0.0.1:1/x"), [5_000, 5_000, 0], "no limit to an operation");
  assertEquals(
    await of("mongodb://127.0.0.1:1/x?serverselectiontimeoutMS=900&socketTimeoutMS=70000"),
    [900, 5_000, 70_000],
  );
});

Deno.test({
  name: "a database that does not answer is a 503, and any other error stays as it is",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const error = console.error;
    console.error = () => {};
    const uri = "mongodb://127.0.0.1:1/x?serverSelectionTimeoutMS=100";
    const client = new MongoClient(uri, mongoClientOptions(uri));
    try {
      const adapter = createMongoAdapter(client.db());
      for (
        const call of [
          () => adapter.find("T", {}),
          () => adapter.insert("T", { a: 1 } as never),
          () => new MongoDBStore({ uri }).init(),
        ]
      ) {
        // deno-lint-ignore no-explicit-any
        const e: any = await assertRejects(call);
        assertEquals([e.httpStatus, e.code], [503, 100]);
        assertEquals(/127\.0\.0\.1/.test(e.message), false, "the answer does not say where it is");
      }
      const other = Object.assign(new Error("E11000"), { name: "MongoServerError", code: 11000 });
      assertEquals(assertThrows(() => rethrow(other)), other);
    } finally {
      console.error = error;
      await client.close();
    }
  },
});
