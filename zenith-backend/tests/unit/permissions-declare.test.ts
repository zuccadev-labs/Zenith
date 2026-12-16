import { assert, assertEquals, assertThrows } from "@std/assert";
import { Zen } from "../../src/core/cloud.ts";
import { permissionCatalogue, validPermissions } from "../../src/security/permissions.ts";

Deno.test("Zen.Permissions.declare: a role can hold what cloud code declared", () => {
  assertThrows(() => validPermissions(["orders:refund"]), Error, "not a declared permission");
  Zen.Permissions.declare([{ name: "orders:refund", description: "Refund an order" }]);
  assertEquals(validPermissions(["orders:refund"]), ["orders:refund"]);
  assert(
    Zen.Permissions.list().some((p) =>
      p.name === "orders:refund" && p.description === "Refund an order"
    ),
  );
  // Declared again (a reload): the description is replaced, not duplicated.
  Zen.Permissions.declare([{ name: "orders:refund", description: "  Refund an order in full  " }]);
  assertEquals(permissionCatalogue().filter((p) => p.name === "orders:refund"), [
    { name: "orders:refund", description: "Refund an order in full" },
  ]);
});

Deno.test("Zen.Permissions.declare: refuses patterns, bad names, empty descriptions and pieces' names", () => {
  const bad: unknown[] = [
    { name: "orders:*", description: "x" },
    { name: "*:refund", description: "x" },
    { name: "*", description: "x" },
    { name: "Orders:refund", description: "x" },
    { name: "orders", description: "x" },
    { name: "orders:refund", description: "  " },
    { name: "orders:refund", description: "x".repeat(201) },
    { name: "licenses:manage", description: "hijack" },
    { name: "plans:manage", description: "hijack" },
  ];
  for (const p of bad) {
    assertThrows(
      () => Zen.Permissions.declare([p as { name: string; description: string }]),
      Error,
    );
  }
  // Nothing of a refused list is declared, even the valid entries before the bad one.
  assertThrows(() =>
    Zen.Permissions.declare([
      { name: "orders:cancel", description: "Cancel an order" },
      { name: "tenants:read", description: "hijack" },
    ])
  );
  assert(!permissionCatalogue().some((p) => p.name === "orders:cancel"));
  assert(permissionCatalogue().find((p) => p.name === "licenses:manage")?.description !== "hijack");
});
