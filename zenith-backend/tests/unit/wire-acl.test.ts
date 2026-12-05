import { assertEquals } from "@std/assert";
import { wireAcl, wireJson } from "../../src/core/trait-utils.ts";

Deno.test("wire: a stored ACL goes out in the Parse shape, at any depth", () => {
  const body = {
    results: [{
      objectId: "a",
      ACL: { "*": { r: true }, u1: { r: true, w: true }, "role:staff": { w: true } },
      author: {
        __type: "Object",
        className: "_User",
        objectId: "u1",
        ACL: { u1: { r: true, w: true } },
      },
    }],
  };
  assertEquals(JSON.parse(wireJson(body)), {
    results: [{
      objectId: "a",
      ACL: { "*": { read: true }, u1: { read: true, write: true }, "role:staff": { write: true } },
      author: {
        __type: "Object",
        className: "_User",
        objectId: "u1",
        ACL: { u1: { read: true, write: true } },
      },
    }],
  });
});

Deno.test("wire: an ACL already in the Parse shape is kept; anything else named ACL is untouched", () => {
  assertEquals(wireAcl({ u1: { read: true, write: false } }), { u1: { read: true } });
  assertEquals(wireAcl("public"), "public");
  assertEquals(wireAcl({ u1: { r: "yes" } }), { u1: { r: "yes" } });
  assertEquals(wireAcl({ u1: { admin: true } }), { u1: { admin: true } });
  assertEquals(wireAcl([{ r: true }]), [{ r: true }]);
  assertEquals(JSON.parse(wireJson({ data: { ACL: { mode: "custom" } } })), {
    data: { ACL: { mode: "custom" } },
  });
});
