import { describe, expect, it } from "vitest";
import { covers } from "../src/permissions";
import { dayEnd, dayStart, goodRoleName } from "../src/team/data";
import { areasOf, toggled } from "../src/team/Permissions";

describe("the permissions of a role", () => {
  it("one gives only what one has, patterns included", () => {
    const admin = ["tenants:*", "roles:manage", "users:read"];
    for (const p of ["tenants:read", "tenants:*", "users:read"]) expect([p, covers(admin, p)]).toEqual([p, true]);
    for (const p of ["*", "*:read", "users:*", "plans:manage", "audit:read"]) expect([p, covers(admin, p)]).toEqual([p, false]);
    expect(covers(["*:read"], "audit:read")).toBe(false);
    expect(covers(["*"], "*:read")).toBe(true);
  });

  it("ticking a whole area takes the place of its parts, and unticking it leaves none of them hidden", () => {
    expect(toggled(["crm:read", "erp:read"], "crm:*", true)).toEqual(["erp:read", "crm:*"]);
    expect(toggled(["erp:read", "crm:*"], "crm:*", false)).toEqual(["erp:read"]);
    // What "see everything" does not give stays ticked on its own.
    expect(toggled(["crm:read", "audit:read"], "*:read", true)).toEqual(["audit:read", "*:read"]);
  });

  it("the areas go in the order of the menu, and the ones of the app's own code last", () => {
    const names = ["orders:refund", "crm:read", "tenants:read", "crm:manage"].map((name) => ({ name, description: name }));
    expect(areasOf(names).map(([area, all]) => [area, all.length])).toEqual([["tenants", 1], ["crm", 2], ["orders", 1]]);
  });

  it("the name of a role is one Zenith takes", () => {
    for (const name of ["support-n2", "ab"]) expect(goodRoleName(name)).toBe(true);
    for (const name of ["", "a", "Soporte", "2nd", "ventas ñ"]) expect(goodRoleName(name)).toBe(false);
  });
});

it("a day of the activity log is whole", () => {
  expect(Date.parse(dayEnd("2026-12-25")) - Date.parse(dayStart("2026-12-25"))).toBe(24 * 3600 * 1000 - 1);
});
