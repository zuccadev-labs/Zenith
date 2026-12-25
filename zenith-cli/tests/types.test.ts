/**
 * `zen types`: the file for a set of classes (which sdk/Typescript/test/types.test.mjs compiles against the SDK), its
 * order, and `--check`.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { type ClassSchema, run, typesOf } from "../commands/types.ts";

const GOLDEN = new URL("../../sdk/Typescript/test/types/zenith.types.ts", import.meta.url);

const SCHEMAS: ClassSchema[] = [
  {
    className: "Post",
    fields: {
      objectId: { type: "String" },
      createdAt: { type: "Date" },
      updatedAt: { type: "Date" },
      ACL: { type: "ACL" },
      title: { type: "String", required: true },
      views: { type: "Number" },
      draft: { type: "Boolean" },
      publishedAt: { type: "Date" },
      author: { type: "Pointer", targetClass: "Author" },
      series: { type: "Pointer", targetClass: "NotHere" },
      any: { type: "Pointer" },
      readers: { type: "Relation", targetClass: "_User" },
      cover: { type: "File" },
      place: { type: "GeoPoint" },
      area: { type: "Polygon" },
      raw: { type: "Bytes" },
      tags: { type: "Array" },
      meta: { type: "Object" },
      odd: { type: "Vector" },
      'a "quoted" name': { type: "String" },
    },
  },
  { className: "Author", fields: { name: { type: "String", required: true } } },
  // A name that is also a global, and one that no type can have.
  { className: "Date", fields: { day: { type: "Number" } } },
  { className: "string", fields: {} },
];
const USER: ClassSchema = {
  className: "_User",
  fields: { username: { type: "String" }, password: { type: "String" } },
};
const ROLE: ClassSchema = {
  className: "_Role",
  fields: { name: { type: "String", required: true } },
};

Deno.test("zen types: the file of a set of classes, in any order", async () => {
  const text = typesOf([...SCHEMAS, USER, ROLE]);
  if (Deno.env.get("UPDATE_GOLDEN")) await Deno.writeTextFile(GOLDEN, text);
  assertEquals(text, await Deno.readTextFile(GOLDEN));
  const turned = [ROLE, USER, ...SCHEMAS].reverse().map((s) => ({
    ...s,
    fields: Object.fromEntries(Object.entries(s.fields).reverse()),
  }));
  assertEquals(typesOf(turned), text);
  assert(!text.includes("password"));
});

Deno.test("zen types --check: fails when the classes changed, and writes nothing", async () => {
  let schemas = SCHEMAS;
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, (req) => {
    const path = new URL(req.url).pathname;
    if (req.headers.get("x-parse-master-key") !== "m") return new Response("{}", { status: 403 });
    if (path === "/schemas") return Response.json({ results: schemas });
    return Response.json(path === "/schemas/_User" ? USER : ROLE);
  });
  const env = {
    ZENITH_SERVER_URL: `http://127.0.0.1:${server.addr.port}`,
    ZENITH_MASTER_KEY: "m",
  };
  const before = Object.keys(env).map((k) => [k, Deno.env.get(k)] as const);
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  const dir = await Deno.makeTempDir();
  const out = `${dir}/src/zenith.types.ts`;
  try {
    await assertRejects(() => run(["--out", out, "--check"]), Error, "no existe");
    await run(["--out", out]);
    assertEquals(await Deno.readTextFile(out), await Deno.readTextFile(GOLDEN));
    await run(["--out", out, "--check"]);

    schemas = SCHEMAS.map((s) =>
      s.className === "Author" ? { ...s, fields: { ...s.fields, born: { type: "Date" } } } : s
    );
    await assertRejects(() => run(["--out", out, "--check"]), Error, "ejecuta zen types");
    assertEquals(await Deno.readTextFile(out), await Deno.readTextFile(GOLDEN));
    await run(["--out", out]);
    assertStringIncludes(await Deno.readTextFile(out), "born?: $.ZenithDate;");
    await run(["--out", out, "--check"]);

    await run(["--out", out, "--classes", "Author"]);
    assert(!(await Deno.readTextFile(out)).includes("Post"));
    await assertRejects(() => run(["--classes", "Nope"]), Error, "Nope");
    await assertRejects(() => run(["--chek"]), Error, "Opción desconocida");
  } finally {
    for (const [k, v] of before) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    await server.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
});
