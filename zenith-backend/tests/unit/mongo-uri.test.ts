import { assertEquals, assertThrows } from "@std/assert";
import { assertMongoUri, mongoDatabaseName } from "../../src/core/mongo-uri.ts";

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
