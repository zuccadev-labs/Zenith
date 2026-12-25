import { atom, createStore } from "jotai";
import { describe, expect, it, vi } from "vitest";
import { ApiError, request, whenSignedOut } from "../../src/api/client";
import { Zenith } from "../../src/api/zenith";
import { coreTexts, describeError } from "../../src/i18n/core";
import { resourceAtom } from "../../src/state/resource";
import { readPreference, writePreference } from "../../src/state/storage";

const tick = () => new Promise((done) => setTimeout(done));
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("resourceAtom", () => {
  it("keeps the last answer while it reloads and when it fails, but not that of another key", async () => {
    const store = createStore();
    const name = atom("a");
    const results: (() => Promise<string>)[] = [
      () => Promise.resolve("one"),
      () => Promise.reject(new Error("down")),
      () => Promise.resolve("two"),
    ];
    const resource = resourceAtom((get) => (get(name), results.shift()!()), (get) => get(name));
    store.sub(resource, () => {});
    expect(store.get(resource)).toMatchObject({ status: "loading", data: undefined });
    await tick();
    expect(store.get(resource)).toMatchObject({ status: "ready", data: "one" });
    store.set(resource);
    expect(store.get(resource)).toMatchObject({ status: "loading", data: "one" });
    await tick();
    expect(store.get(resource)).toMatchObject({ status: "error", data: "one" });
    store.set(name, "b");
    expect(store.get(resource)).toMatchObject({ status: "loading", data: undefined });
    await tick();
    expect(store.get(resource)).toMatchObject({ status: "ready", data: "two" });
  });
  it("aborts the request it no longer needs", async () => {
    const store = createStore();
    const signals: AbortSignal[] = [];
    const resource = resourceAtom((_get, signal) => {
      signals.push(signal);
      return new Promise<string>(() => {});
    });
    store.sub(resource, () => {});
    store.set(resource);
    await tick();
    expect(signals.map((s) => s.aborted)).toEqual([true, false]);
  });
});

describe("client", () => {
  it("tells our errors, Parse's and a server that is not there", async () => {
    const signedOut = vi.fn();
    whenSignedOut(signedOut);
    const replies = [answer({ code: 119, error: "no" }, 403), answer({ error: "x", reason: "signed_out" }, 401)];
    vi.stubGlobal("fetch", () => replies.length ? Promise.resolve(replies.shift()) : Promise.reject(new TypeError()));
    await expect(request("/a")).rejects.toMatchObject({ status: 403, code: 119, message: "no" });
    expect(signedOut).not.toHaveBeenCalled();
    await expect(request("/a")).rejects.toMatchObject({ reason: "signed_out" });
    expect(signedOut).toHaveBeenCalledOnce();
    await expect(request("/a")).rejects.toMatchObject({ reason: "offline" });
    vi.unstubAllGlobals();
  });
  it("splits a batch, and says which operations failed", async () => {
    const sizes: number[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const { requests } = JSON.parse(init.body as string) as { requests: unknown[] };
      sizes.push(requests.length);
      return Promise.resolve(answer(requests.map((_, i) =>
        sizes.length === 2 && i === 1 ? { error: { code: 111, error: "mismatch" } } : { success: {} }
      )));
    });
    const operations = Array.from({ length: 70 }, (_, i) => ({ method: "DELETE" as const, path: `/classes/A/${i}` }));
    expect(await new Zenith("app").batch(operations)).toEqual({ done: 69, failed: [{ index: 51, error: "mismatch" }] });
    expect(sizes).toEqual([50, 20]);
    vi.unstubAllGlobals();
  });
  it("sends no more after the group with a failure, when asked to stop", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push(url);
      const lines = (await (init.body as Blob).text()).split("\n");
      return answer({ results: lines.map((_, i) => (asked.length === 2 && i === 0 ? { error: { code: 137, error: "there" } } : { success: {} })) });
    });
    const rows = Array.from({ length: 170 }, () => ({ data: { a: 1 } }));
    expect(await new Zenith("app").import("A", rows, { insert: true, stop: true })).toEqual({ done: 99, failed: [{ index: 50, error: "there" }] });
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain("mode=insert");
    vi.unstubAllGlobals();
  });
  it("takes an answer without a body, as a deletion's", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: 204 })));
    expect(await new Zenith("app").call("/zen/webhooks/1", { method: "DELETE" })).toBeUndefined();
    vi.unstubAllGlobals();
  });
  it("browses as a user only for the user's data", async () => {
    const asked: [string, string | null][] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      asked.push([url.replace(/.*\/z/, ""), new Headers(init.headers).get("x-dashboard-as-user")]);
      return Promise.resolve(answer({ results: [] }));
    });
    const zenith = new Zenith("app", true);
    await zenith.find("A", {});
    await zenith.schemas();
    expect(asked[0]).toEqual(["/classes/A", "1"]);
    expect(asked[1]).toEqual(["/schemas", null]);
    vi.unstubAllGlobals();
  });
  it("lists the app's classes and Parse's, and none where the engine keeps its state", async () => {
    const names = ["Todo", "_User", "_PushStatus", "_SCHEMA", "_TenantKey", "_Migration", "_NewInTheEngine", "api_keys"];
    vi.stubGlobal("fetch", (url: string) =>
      Promise.resolve(answer({ results: url.endsWith("/schemas") ? names.map((className) => ({ className, fields: {} })) : [] })));
    const { schemas } = await new Zenith("app").schemas();
    expect(schemas.map((s) => s.className).toSorted()).toEqual(
      ["Todo", "_Installation", "_PushStatus", "_Role", "_Session", "_User"],
    );
    vi.unstubAllGlobals();
  });
});

it("tells people about an error in their language, and passes Zenith's words on", () => {
  const t = coreTexts.translate("es");
  const limited = new ApiError("x", 429, undefined, "rate_limited", { retryAfter: 1 });
  expect(describeError(limited, t)).toBe("Demasiados intentos. Prueba otra vez en 1 segundo.");
  expect(describeError(new ApiError("schema mismatch", 400, 111, "zenith"), t)).toBe("schema mismatch");
});

it("ignores a preference it does not understand", () => {
  const text = (v: unknown): v is string => typeof v === "string";
  writePreference("x", "ok");
  expect(readPreference("x", text)).toBe("ok");
  writePreference("x", 3);
  expect(readPreference("x", text)).toBeUndefined();
  localStorage.setItem("zenith-dashboard:v1:x", "{");
  expect(readPreference("x", text)).toBeUndefined();
});
