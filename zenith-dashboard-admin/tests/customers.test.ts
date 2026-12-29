import { expect, it } from "vitest";
import { ApiError } from "@core/api/client";
import { addressOf, daysOf, goodAddress, goodUrl, minorMoney, needsKey, standing, tidyUrl } from "../src/customers/data";
import { caps, limitName, saying } from "../src/customers/show";
import { customerTexts, wordOf } from "../src/customers/texts";

const en = customerTexts.translate("en"), es = customerTexts.translate("es");

it("the identifier of a customer comes from its name", () => {
  expect(addressOf("Aceros Peñón, S.L.")).toBe("aceros-penon-s-l");
  expect(addressOf(`${"a".repeat(63)} b`)).toBe("a".repeat(63));
  expect(addressOf("東京")).toBe("");
  expect([goodAddress("a_B-1"), goodAddress("-a"), goodAddress("a b"), goodAddress("")]).toEqual([true, false, false, false]);
});

it("a licence stands by its dates as much as by what somebody set", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  const licence = { objectId: "l", tenantId: "t", app: "a", plan: "p", status: "active" as const };
  expect(standing(licence, now)).toBe("active");
  expect(standing({ ...licence, expiresAt: "2026-12-24T00:00:00Z" }, now)).toBe("expired");
  expect(standing({ ...licence, startsAt: { iso: "2027-01-01T00:00:00Z" } }, now)).toBe("waiting");
  expect(standing({ ...licence, status: "revoked", expiresAt: "2026-01-01T00:00:00Z" }, now)).toBe("revoked");
});

it("sums come in the smallest unit of their currency", () => {
  expect(minorMoney(2900, "EUR", "en")).toBe("€29.00");
  expect(minorMoney(2900, "JPY", "en")).toBe("¥2,900");
  expect(minorMoney(2900, "KWD", "en")).toMatch(/2\.900/);
});

it("a month shows all its days", () => {
  const days = daysOf({ month: "2028-02", totals: { ok: 0, error: 0, denied: 0, billable: 0 }, byDay: { "2028-02-29": { ok: 2, error: 1, denied: 9 } } });
  expect(days).toHaveLength(29);
  expect(days.at(-1)).toEqual({ day: "2028-02-29", requests: 3 });
});

it("limits and roles are told in words, and what the app made up as it is", () => {
  expect(limitName(es, "requestsPerMonth", { label: "x" })).toBe("Peticiones al mes");
  expect(limitName(en, "maxRecords", { label: "Records" })).toBe("Records");
  expect(limitName(en, "requestsPerDay")).toBe("Requests per day");
  expect(caps({ a: 1, b: null, c: "x", d: true, feature_x: 1 })).toEqual([["a", 1], ["b", null]]);
  expect([wordOf(es, "role", "owner"), wordOf(es, "role", "constructor")]).toEqual(["Propietario", "constructor"]);
});

it("a refusal is said in the words of the screen, and any other as it came", async () => {
  const fail = (status: number, code?: number) => Promise.reject(new ApiError("raw", status, code));
  await expect(saying(fail(400, 137), { 137: "taken" })).rejects.toThrow("taken");
  await expect(saying(fail(409), { 409: "last" })).rejects.toThrow("last");
  await expect(saying(fail(403, 119), { 409: "last" })).rejects.toBeInstanceOf(ApiError);
});

it("the key of an AI service is asked for again when it would go somewhere else", () => {
  const before = { service: "custom", model: "m", baseURL: "https://ai.example.com/v1" };
  expect(needsKey(null, "openai", "")).toBe(true);
  expect(needsKey(before, "custom", tidyUrl(" https://ai.example.com/v1/ "))).toBe(false);
  expect(needsKey(before, "custom", "https://other.example.com/v1")).toBe(true);
  expect(needsKey({ service: "openai", model: "m" }, "anthropic", "")).toBe(true);
  expect(["https://a.b/v1", "http://a.b", "https://u:p@a.b", "https://a.b/?k=1", "a.b"].map(goodUrl)).toEqual([true, false, false, false, false]);
});
