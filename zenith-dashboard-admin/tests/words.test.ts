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

it("the refusals of the ERP are told in the person's language, with what there is", () => {
  const short = new ApiError("Not enough stock", 400, 102, "not_enough_stock", {
    products: [
      { productId: "p1", name: "Oak chair", there: 2.5, asked: 1000 },
      { productId: "p2", name: null, there: null, asked: 1 },
    ],
  });
  expect(tell(short, "en")).toBe(
    "There is not enough stock. Oak chair: there are 2.5 and 1,000 are needed. One of the products no longer exists.",
  );
  expect(tell(short, "es")).toBe(
    "No hay existencias suficientes. Oak chair: hay 2,5 y hacen falta 1000. Uno de los productos ya no existe.",
  );
  expect(tell(new ApiError("Only 7 is pending.", 409, 119, "over_pending", { pending: 7 }), "es")).toBe("Solo quedan 7 por pagar.");
  expect(tell(new ApiError("It is sent: …", 409, 119, "wrong_state", { status: "sent" }), "es")).toContain("ya no se puede hacer");
});

it("known names are translated and the business's own stay as they are", () => {
  const t = texts.translate("es");
  expect(known(t, "role", "billing")).toBe("Facturación");
  expect(known(t, "role", "warehouse")).toBe("warehouse");
  expect(known(t, "stage", "won")).toBe("Ganada");
});
