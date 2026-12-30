/** What a file carries of its uploader's (`Zen-File-Data`): taken when plain, refused otherwise. */
import { assertEquals } from "@std/assert";
import { fileDataOf } from "../../src/traits/storage/upload-policy.ts";

Deno.test("file data: metadata and tags, and nothing that is not plain or too much", () => {
  assertEquals(fileDataOf(null), {});
  assertEquals(
    fileDataOf('{"metadata":{"owner":"me","n":1},"tags":{"a":true},"other":1}'),
    { custom: { owner: "me", n: 1 }, tags: { a: true } },
  );
  assertEquals(fileDataOf('{"metadata":{},"tags":null}'), {});
  const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, i]));
  for (
    const bad of [
      "not json",
      "[]",
      '{"tags":[]}',
      '{"metadata":{"a":{"b":1}}}',
      '{"metadata":{"a.b":1}}',
      '{"metadata":{"__proto__":"x"}}',
      JSON.stringify({ tags: many }),
      JSON.stringify({ tags: { a: "x".repeat(8192) } }),
    ]
  ) assertEquals(fileDataOf(bad), null, bad.slice(0, 40));
});
