import { expect, it } from "vitest";
import { ApiError } from "@core/api/client";
import { describe as tell, known, texts } from "../src/i18n";
import { can } from "../src/permissions";

it("permissions follow Zenith's patterns", () => {
  expect(can(["*"], "users:read")).toBe(true);
  expect(can(["*:read"], "users:read")).toBe(true);
  expect(can(["licenses:*"], "licenses:read")).toBe(true);
  expect(can(["users:read"], "users:manage")).toBe(false);
  expect(can(["licenses:*"], "tenants:read")).toBe(false);
  expect(can([], "tenants:read")).toBe(false);
});

it("errors are told in plain words, in both languages", () => {
  expect(tell(new ApiError("Permission denied", 403, 119), "en")).toBe("Your role does not allow this.");
  expect(tell(new ApiError("x", 502, undefined, "unreachable"), "es")).toBe(
    "El servidor de la app no responde. Prueba otra vez en un momento.",
  );
  expect(tell(new ApiError("x", 429, undefined, "rate_limited", { retryAfter: 9 }), "en")).toContain("9 seconds");
});

it("known names are translated and the business's own stay as they are", () => {
  const t = texts.translate("es");
  expect(known(t, "role", "billing")).toBe("Facturación");
  expect(known(t, "role", "warehouse")).toBe("warehouse");
  expect(known(t, "stage", "won")).toBe("Ganada");
});
