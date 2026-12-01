/**
 * Tests para plugins/ecommerce.plugin.ts — stock, autenticación y dueño del carrito.
 *
 * Cubre:
 *   - Identidad: el userId sale de la sesión, no de los params
 *   - Dueño: usuarios e invitados solo acceden a su carrito
 *   - Stock: reserva en checkout, reversión ante fallos, sin sobreventa
 *   - Cancelación: devuelve el stock una sola vez
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import { ZenithError } from "../../src/core/errors.ts";
import { computeTotals, convertCart, roundHalfUp } from "../../src/plugins/ecommerce-country.ts";
import { installEcommercePlugin } from "../../src/plugins/ecommerce.plugin.ts";
import { checkValidator, functionAccess } from "../../src/traits/cloud/validator.ts";
import { denied } from "../../src/core/router.ts";

const GUEST = "guest-session-0123456789";
const OTHER_GUEST = "guest-session-9876543210";
const CHECKOUT = { shippingAddress: { city: "Prueba", country: "XX" }, paymentMethod: "card" };
const RULE = {
  objectId: "r1",
  code: "XX",
  currency: "USD",
  decimals: 2,
  taxRate: 10,
  shippingFlat: 5,
  freeShippingFrom: 100,
  isActive: true,
};

function matches(doc: any, where: any = {}): boolean {
  return Object.entries<any>(where).every(([key, value]) =>
    value && typeof value === "object" && "$gte" in value
      ? doc[key] >= value.$gte
      : doc[key] === value
  );
}

function setup(stock = 5) {
  const tables: Record<string, any[]> = {};
  const functions = new Map<string, (request: any) => Promise<any>>();
  const validators = new Map<string, any>();
  // The options of every data call the plugin makes (it must use the master key: it checks access itself).
  const dbOptions: any[] = [];
  const triggers = new Map<string, (request: any) => Promise<any>>();
  let nextId = 1;
  let failInsertOn: string | undefined;

  const table = (name: string) => (tables[name] ??= []);
  const apply = (doc: any, patch: any) => {
    for (const [key, value] of Object.entries<any>(patch)) {
      doc[key] = value?.__op === "Increment"
        ? (doc[key] ?? 0) + value.amount
        : structuredClone(value);
    }
    return structuredClone(doc);
  };
  const DB = {
    // Cede el turno como un adapter real, para que los checkouts concurrentes se intercalen
    findOne: async (name: string, query: any) => {
      await Promise.resolve();
      const doc = table(name).find((d) => matches(d, query.where));
      return doc ? structuredClone(doc) : null;
    },
    find: async (name: string, query: any) => {
      await Promise.resolve();
      return table(name).filter((d) => matches(d, query.where)).map((d) => structuredClone(d));
    },
    insert: async (name: string, doc: any) => {
      await Promise.resolve();
      if (failInsertOn === name) throw new Error("insert failed");
      const created = { ...structuredClone(doc), objectId: `${name}-${nextId++}` };
      table(name).push(created);
      return structuredClone(created);
    },
    update: async (name: string, id: string, patch: any) => {
      await Promise.resolve();
      const doc = table(name).find((d) => d.objectId === id);
      if (!doc) throw new Error(`${name} ${id} not found`);
      return apply(doc, patch);
    },
    // Sin await entre comprobar y escribir: atómico, como en el motor real
    updateIf: async (name: string, id: string, conditions: any, patch: any) => {
      await Promise.resolve();
      const doc = table(name).find((d) => d.objectId === id);
      return doc && matches(doc, conditions) ? apply(doc, patch) : null;
    },
  };

  const recorded = Object.fromEntries(
    Object.entries(DB).map(([k, fn]) => [k, (...args: any[]) => {
      dbOptions.push({ op: k, options: args[k === "updateIf" ? 4 : k === "update" ? 3 : 2] });
      return (fn as any)(...args);
    }]),
  );
  const Zen = {
    DB: recorded,
    Cloud: {
      define: (name: string, handler: any, validator?: any) => {
        functions.set(name, handler);
        validators.set(name, validator);
      },
      afterSave: (name: string, handler: any) => triggers.set(`afterSave:${name}`, handler),
      beforeSave: (name: string, handler: any) => triggers.set(`beforeSave:${name}`, handler),
    },
  };

  const log = console.log;
  console.log = () => {};
  installEcommercePlugin(Zen);
  console.log = log;

  table("Product").push({
    objectId: "p1",
    name: "Teclado",
    sku: "T1",
    salePrice: 10,
    stockQty: stock,
  });
  table("StoreCountryRule").push({ ...RULE });

  const call = (name: string, params: any, auth: { user?: string; master?: boolean } = {}) =>
    functions.get(name)!({
      params,
      user: auth.user ? { objectId: auth.user } : undefined,
      master: !!auth.master,
    });

  /**
   * As `POST /functions/:name` does (traits/cloud/cloudcode.trait.ts): the access the validator grants, then the
   * validator, then the function. `auth.apiKey`: an API key without a user.
   */
  const http = async (
    name: string,
    params: any,
    auth: { user?: string; master?: boolean; apiKey?: boolean } = {},
  ) => {
    const ctx: any = {
      masterKey: !!auth.master,
      ...(auth.user ? { auth: { userId: auth.user }, user: { objectId: auth.user } } : {}),
      ...(auth.apiKey ? { apiKey: { scopes: ["functions:invoke"] } } : {}),
    };
    const refusal = denied(functionAccess(validators.get(name)), ctx, "functions:invoke");
    if (refusal) return { status: refusal.status, body: await refusal.json() };
    const p = { ...params };
    try {
      await checkValidator(validators.get(name), {
        master: !!auth.master,
        user: auth.user ? { objectId: auth.user } : undefined,
        apiKey: !!auth.apiKey,
      }, p);
      return { status: 200, body: { result: await call(name, p, auth) } };
    } catch (e) {
      return { status: (e as ZenithError).httpStatus ?? 400, body: { code: (e as any).code } };
    }
  };

  return {
    call,
    http,
    validators,
    dbOptions,
    tables,
    triggers,
    stock: () => table("Product")[0].stockQty,
    cart: (id: string) => table("Cart").find((c) => c.objectId === id),
    failInsert: (name?: string) => {
      failInsertOn = name;
    },
  };
}

async function assertStatus(promise: Promise<unknown>, status: number) {
  const err = await assertRejects(() => promise, ZenithError);
  assertEquals((err as ZenithError).httpStatus, status);
}

// ─── Identidad ───────────────────────────────────

Deno.test("addToCart - sin sesión ni sessionId se rechaza", async () => {
  const t = setup();
  await assertStatus(t.call("store_addToCart", { productId: "p1" }), 401);
});

Deno.test("addToCart - un userId en params no suplanta a otro usuario", async () => {
  const t = setup();
  await assertStatus(t.call("store_addToCart", { productId: "p1", userId: "victima" }), 401);
  const { cartId } = await t.call("store_addToCart", { productId: "p1", userId: "victima" }, {
    user: "atacante",
  });
  assertEquals(t.cart(cartId).ownerId, "atacante");
});

Deno.test("addToCart - master puede actuar en nombre de un usuario", async () => {
  const t = setup();
  const { cartId } = await t.call("store_addToCart", { productId: "p1", userId: "u1" }, {
    master: true,
  });
  assertEquals(t.cart(cartId).ownerId, "u1");
});

Deno.test("addToCart - rechaza un sessionId corto de invitado", async () => {
  const t = setup();
  await assertStatus(t.call("store_addToCart", { productId: "p1", sessionId: "abc" }), 401);
});

Deno.test("addToCart - rechaza cantidades no enteras o negativas", async () => {
  const t = setup();
  for (const qty of [0, -1, 1.5, "2"]) {
    await assertRejects(
      () => t.call("store_addToCart", { productId: "p1", qty }, { user: "u1" }),
      ZenithError,
    );
  }
});

// ─── Dueño del carrito ───────────────────────────

Deno.test("carrito de usuario - otro usuario no puede modificarlo ni pagarlo", async () => {
  const t = setup();
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "dueno" });
  const otro = { user: "otro" };
  await assertStatus(t.call("store_removeFromCart", { cartId, productId: "p1" }, otro), 403);
  await assertStatus(t.call("store_checkout", { cartId, ...CHECKOUT }, otro), 403);
  await assertStatus(t.call("store_applyDiscount", { cartId, code: "X" }, otro), 403);
  await assertStatus(t.call("store_checkout", { cartId, ...CHECKOUT }), 403);
  assertEquals(t.cart(cartId).status, "active");
  assertEquals(t.stock(), 5);
});

// ─── Access through /functions/:name ─────────────

Deno.test("access - each store_* function says who may call it through /functions", () => {
  const t = setup();
  const access = Object.fromEntries(
    [...t.validators].map(([name, v]) => [name, functionAccess(v)]),
  );
  assertEquals(access, {
    store_addToCart: "public",
    store_getCart: "public",
    store_removeFromCart: "public",
    store_checkout: "public",
    store_applyDiscount: "public",
    store_quote: "public",
    store_setCountryRule: "master",
    store_setExchangeRate: "master",
    store_searchProducts: "public",
    store_getOrdersByUser: "user",
    store_productRating: "public",
  });
});

Deno.test("access - a shopper reaches its cart over HTTP; the operator functions stay master-only", async () => {
  const t = setup();
  // A user and a guest buy without any wrapper function of the project.
  const mine = await t.http("store_addToCart", { productId: "p1" }, { user: "u1" });
  assertEquals(mine.status, 200);
  const guest = await t.http("store_addToCart", { productId: "p1", sessionId: GUEST });
  assertEquals(guest.status, 200);
  assertEquals(
    (await t.http("store_quote", {
      cartId: guest.body.result.cartId,
      sessionId: GUEST,
      shippingAddress: CHECKOUT.shippingAddress,
    })).status,
    200,
  );
  // Without a session or a guest secret the function refuses inside.
  assertEquals((await t.http("store_addToCart", { productId: "p1" })).status, 401);

  // Operator functions: anonymous 401, a user 403, the master key passes.
  const rule = { ...RULE, code: "YY" };
  assertEquals((await t.http("store_setCountryRule", rule)).status, 401);
  assertEquals((await t.http("store_setCountryRule", rule, { user: "u1" })).status, 403);
  assertEquals((await t.http("store_setCountryRule", rule, { apiKey: true })).status, 403);
  assertEquals(
    (await t.http("store_setExchangeRate", { from: "USD", to: "EUR", rate: 0.9 }, {
      user: "u1",
    })).status,
    403,
  );
  const asMaster = await t.http("store_setCountryRule", rule, { master: true });
  assertEquals(asMaster.status, 200, JSON.stringify(asMaster.body));

  // Own orders need a session; an API key without a user gets no one's orders.
  assertEquals((await t.http("store_getOrdersByUser", {})).status, 401);
  assertEquals((await t.http("store_getOrdersByUser", {}, { apiKey: true })).status, 401);
  assertEquals((await t.http("store_getOrdersByUser", {}, { user: "u1" })).status, 200);
});

Deno.test("getCart - the caller's own cart only, by id or the active one", async () => {
  const t = setup();
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "u1" });
  assertEquals((await t.call("store_getCart", {}, { user: "u1" })).cart.objectId, cartId);
  assertEquals((await t.call("store_getCart", { cartId }, { user: "u1" })).cart.objectId, cartId);
  assertEquals((await t.call("store_getCart", {}, { user: "u2" })).cart, null);
  await assertStatus(t.call("store_getCart", { cartId }, { user: "u2" }), 403);
  await assertStatus(t.call("store_getCart", { cartId, sessionId: GUEST }), 403);

  const guest = await t.call("store_addToCart", { productId: "p1", sessionId: GUEST });
  assertEquals((await t.call("store_getCart", { sessionId: GUEST })).cart.objectId, guest.cartId);
  assertEquals((await t.call("store_getCart", { sessionId: OTHER_GUEST })).cart, null);
  await assertStatus(t.call("store_getCart", { sessionId: "short" }), 401);
  await assertStatus(t.call("store_getCart", {}), 401);
});

Deno.test("guest cart - a stored sessionId shorter than the minimum is not a secret", async () => {
  const t = setup();
  t.tables.Cart = [{ objectId: "c7", status: "active", items: [], sessionId: "abc" }];
  await assertStatus(t.call("store_getCart", { cartId: "c7", sessionId: "abc" }), 403);
});

Deno.test("searchProducts - a shopper sees the public fields only, and the limit is bounded", async () => {
  const t = setup();
  t.tables.Product[0].costPrice = 4;
  t.tables.Product[0].minStockQty = 2;
  const { products } = await t.call("store_searchProducts", { query: "tecla" });
  assertEquals(products[0].name, "Teclado");
  assertEquals("costPrice" in products[0], false);
  assertEquals("minStockQty" in products[0], false);
  const all = await t.call("store_searchProducts", {}, { master: true });
  assertEquals(all.products[0].costPrice, 4);
  for (let i = 0; i < 150; i++) {
    t.tables.Product.push({ objectId: `x${i}`, name: "x", salePrice: 1, stockQty: 1 });
  }
  assertEquals((await t.call("store_searchProducts", { limit: 1000 })).products.length, 100);
});

Deno.test("the plugin reads and writes with the master key: it checks who called itself", async () => {
  const t = setup();
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "u1" });
  await t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" });
  assert(t.dbOptions.length > 5);
  assertEquals(t.dbOptions.filter((c) => c.options?.useMasterKey !== true), []);
});

Deno.test("carrito de invitado - exige el mismo sessionId", async () => {
  const t = setup();
  const { cartId } = await t.call("store_addToCart", { productId: "p1", sessionId: GUEST });
  await assertStatus(
    t.call("store_checkout", { cartId, sessionId: OTHER_GUEST, ...CHECKOUT }),
    403,
  );
  await assertStatus(t.call("store_checkout", { cartId, ...CHECKOUT }), 403);
  await assertStatus(t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "alguien" }), 403);
  const { order } = await t.call("store_checkout", { cartId, sessionId: GUEST, ...CHECKOUT });
  assertEquals(order.status, "pending");
});

Deno.test("carrito sin dueño identificable - solo master accede", async () => {
  const t = setup();
  t.tables.Cart = [{ objectId: "c9", status: "active", items: [], user: { _id: "u1" } }];
  await assertStatus(
    t.call("store_removeFromCart", { cartId: "c9", productId: "p1" }, { user: "u1" }),
    403,
  );
  await assertStatus(
    t.call("store_removeFromCart", { cartId: "c9", productId: "p1", sessionId: GUEST }),
    403,
  );
  const result = await t.call("store_removeFromCart", { cartId: "c9", productId: "p1" }, {
    master: true,
  });
  assertEquals(result.cartId, "c9");
});

Deno.test("getOrdersByUser - solo devuelve las órdenes propias", async () => {
  const t = setup();
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "u1" });
  await t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" });
  await assertStatus(t.call("store_getOrdersByUser", {}), 401);
  await assertStatus(t.call("store_getOrdersByUser", { userId: "u1" }, { user: "u2" }), 403);
  assertEquals((await t.call("store_getOrdersByUser", {}, { user: "u1" })).count, 1);
  assertEquals((await t.call("store_getOrdersByUser", {}, { user: "u2" })).count, 0);
  assertEquals(
    (await t.call("store_getOrdersByUser", { userId: "u1" }, { master: true })).count,
    1,
  );
});

// ─── Stock ───────────────────────────────────────

Deno.test("addToCart - cuenta lo que ya está en el carrito", async () => {
  const t = setup(3);
  await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  await assertRejects(
    () => t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" }),
    ZenithError,
  );
  const { items } = await t.call("store_addToCart", { productId: "p1", qty: 1 }, { user: "u1" });
  assertEquals(items[0].qty, 3);
});

Deno.test("checkout - descuenta stock y completa el carrito", async () => {
  const t = setup(5);
  const { cartId } = await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  const { order } = await t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" });
  assertEquals(t.stock(), 3);
  assertEquals(t.cart(cartId).status, "completed");
  assertEquals(order.ownerId, "u1");
});

Deno.test("checkout - no se puede pagar dos veces el mismo carrito", async () => {
  const t = setup(5);
  const { cartId } = await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  await t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" });
  await assertStatus(t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" }), 400);
  assertEquals(t.stock(), 3);
});

Deno.test("checkout - si el stock se agotó, no crea orden y deja el carrito activo", async () => {
  const t = setup(2);
  const { cartId } = await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  t.tables.Product[0].stockQty = 1;
  await assertRejects(
    () => t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" }),
    ZenithError,
  );
  assertEquals(t.stock(), 1);
  assertEquals(t.cart(cartId).status, "active");
  assertEquals(t.tables.Order ?? [], []);
});

Deno.test("checkout - si falla crear la orden, devuelve el stock", async () => {
  const t = setup(5);
  const { cartId } = await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  t.failInsert("Order");
  await assertRejects(
    () => t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" }),
    Error,
    "insert failed",
  );
  assertEquals(t.stock(), 5);
  assertEquals(t.cart(cartId).status, "active");
});

Deno.test("checkout - revierte los items ya reservados si otro no alcanza", async () => {
  const t = setup(5);
  t.tables.Product.push({ objectId: "p2", name: "Mouse", salePrice: 5, stockQty: 1 });
  await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  const { cartId } = await t.call("store_addToCart", { productId: "p2", qty: 1 }, { user: "u1" });
  t.tables.Product[1].stockQty = 0;
  await assertRejects(
    () => t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" }),
    ZenithError,
  );
  assertEquals(t.tables.Product[0].stockQty, 5);
  assertEquals(t.tables.Product[1].stockQty, 0);
});

Deno.test("checkout concurrente - la última unidad se vende exactamente una vez", async () => {
  const t = setup(1);
  const users = ["u1", "u2", "u3", "u4"];
  const carts: string[] = [];
  for (const user of users) {
    carts.push((await t.call("store_addToCart", { productId: "p1" }, { user })).cartId);
  }
  const results = await Promise.allSettled(
    users.map((user, i) => t.call("store_checkout", { cartId: carts[i], ...CHECKOUT }, { user })),
  );
  assertEquals(results.filter((r) => r.status === "fulfilled").length, 1);
  assertEquals(t.stock(), 0);
  assertEquals(t.tables.Order.length, 1);
});

Deno.test("checkout concurrente - el mismo carrito crea una sola orden", async () => {
  const t = setup(10);
  const { cartId } = await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  const results = await Promise.allSettled(
    Array.from(
      { length: 5 },
      () => t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" }),
    ),
  );
  assertEquals(results.filter((r) => r.status === "fulfilled").length, 1);
  assertEquals(t.tables.Order.length, 1);
  assertEquals(t.stock(), 8);
  assertEquals(t.cart(cartId).status, "completed");
});

// ─── Descuentos ──────────────────────────────────

Deno.test("applyDiscount - reaplicar el código no consume otro uso", async () => {
  const t = setup();
  t.tables.Discount = [{
    objectId: "d1",
    code: "PROMO",
    type: "fixed",
    value: 1,
    isActive: true,
    usedCount: 0,
  }];
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "u1" });
  await t.call("store_applyDiscount", { cartId, code: "PROMO" }, { user: "u1" });
  await t.call("store_applyDiscount", { cartId, code: "PROMO" }, { user: "u1" });
  assertEquals(t.tables.Discount[0].usedCount, 1);
});

// ─── Motor por país ──────────────────────────────

Deno.test("checkout - calcula impuesto y envío con la regla del país", async () => {
  const t = setup();
  const { cartId } = await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  const { order } = await t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" });
  assertEquals([order.subtotal, order.tax, order.shipping, order.total], [20, 2, 5, 27]);
  assertEquals(order.countryCode, "XX");
});

Deno.test("checkout - sin regla para el destino no vende ni toca el stock", async () => {
  const t = setup();
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "u1" });
  const params = { cartId, ...CHECKOUT, shippingAddress: { country: "ZZ" } };
  const err = await assertRejects(
    () => t.call("store_checkout", params, { user: "u1" }),
    ZenithError,
  );
  assertEquals(err.httpStatus, 400);
  assertEquals(
    err.message,
    "Store does not sell to 'ZZ': no active country rule (the operator loads one with store_setCountryRule).",
  );
  assertEquals(t.stock(), 5);
  assertEquals(t.cart(cartId).status, "active");
});

Deno.test("checkout - otra moneda sin tipo de cambio se rechaza y lo dice", async () => {
  const t = setup();
  t.tables.StoreCountryRule[0].currency = "EUR";
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "u1" });
  const err = await assertRejects(
    () => t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" }),
    ZenithError,
  );
  assertEquals(err.httpStatus, 400);
  assertEquals(err.message.includes("no active USD→EUR exchange rate"), true);
  assertEquals(t.stock(), 5);
});

Deno.test("checkout - convierte con el tipo de cambio del operador", async () => {
  const t = setup();
  Object.assign(t.tables.StoreCountryRule[0], { currency: "EUR", freeShippingFrom: undefined });
  await t.call("store_setExchangeRate", { from: "usd", to: "eur", rate: 0.9235 }, {
    master: true,
  });
  const { cartId } = await t.call("store_addToCart", { productId: "p1", qty: 3 }, { user: "u1" });
  const quote = await t.call("store_quote", { cartId, shippingAddress: CHECKOUT.shippingAddress }, {
    user: "u1",
  });
  // 10 USD × 0.9235 = 9.235 → 9.24 EUR por unidad (mitad hacia arriba); 3 × 9.24 = 27.72
  assertEquals([quote.currency, quote.subtotal, quote.tax, quote.total], [
    "EUR",
    27.72,
    2.77,
    35.49,
  ]);
  assertEquals(quote.exchange.rate, 0.9235);

  const { order } = await t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" });
  assertEquals([order.currency, order.subtotal, order.total], ["EUR", 27.72, 35.49]);
  assertEquals([order.items[0].unitPrice, order.items[0].subtotal], [9.24, 27.72]);
  assertEquals([order.exchange.from, order.exchange.to], ["USD", "EUR"]);
  // El carrito no se toca: sigue en su moneda
  assertEquals(t.cart(cartId).items[0].unitPrice, 10);
});

Deno.test("store_setExchangeRate - solo master, datos válidos, actualiza el par", async () => {
  const t = setup();
  const rate = { from: "USD", to: "EUR", rate: 0.9 };
  await assertStatus(t.call("store_setExchangeRate", rate, { user: "u1" }), 403);
  for (
    const bad of [{ ...rate, rate: 0 }, { ...rate, rate: -1 }, { ...rate, to: "USD" }, {
      ...rate,
      from: "dollar",
    }]
  ) {
    await assertStatus(t.call("store_setExchangeRate", bad, { master: true }), 400);
  }
  await t.call("store_setExchangeRate", rate, { master: true });
  await t.call("store_setExchangeRate", { ...rate, rate: 0.95 }, { master: true });
  assertEquals(t.tables.StoreExchangeRate.length, 1);
  assertEquals(t.tables.StoreExchangeRate[0].rate, 0.95);
});

Deno.test("store_quote - la subdivisión tiene prioridad y exige ser dueño", async () => {
  const t = setup();
  t.tables.StoreCountryRule.push({ ...RULE, objectId: "r2", code: "XX-A", taxRate: 20 });
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "u1" });
  const address = { country: "XX", region: "XX-A" };
  const quote = await t.call("store_quote", { cartId, shippingAddress: address }, { user: "u1" });
  assertEquals([quote.tax, quote.countryCode], [2, "XX-A"]);
  await assertStatus(
    t.call("store_quote", { cartId, shippingAddress: address }, { user: "u2" }),
    403,
  );
});

Deno.test("cupón de envío gratis - anula el envío de la regla", async () => {
  const t = setup();
  t.tables.Discount = [{
    objectId: "d1",
    code: "ENVIO",
    type: "free_shipping",
    value: 0,
    isActive: true,
    usedCount: 0,
  }];
  const { cartId } = await t.call("store_addToCart", { productId: "p1" }, { user: "u1" });
  await t.call("store_applyDiscount", { cartId, code: "ENVIO" }, { user: "u1" });
  const { order } = await t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" });
  assertEquals([order.shipping, order.total], [0, 11]);
});

Deno.test("store_setCountryRule - solo con Master Key y con datos válidos", async () => {
  const t = setup();
  const rule = { code: "yy", currency: "usd", taxRate: 5, shippingFlat: 1 };
  await assertStatus(t.call("store_setCountryRule", rule, { user: "u1" }), 403);
  await assertRejects(
    () => t.call("store_setCountryRule", { ...rule, taxRate: 150 }, { master: true }),
    ZenithError,
  );
  const created = await t.call("store_setCountryRule", rule, { master: true });
  assertEquals([created.code, created.currency], ["YY", "USD"]);
});

// ─── Cancelación ─────────────────────────────────

async function paidOrder(t: ReturnType<typeof setup>) {
  const { cartId } = await t.call("store_addToCart", { productId: "p1", qty: 2 }, { user: "u1" });
  return (await t.call("store_checkout", { cartId, ...CHECKOUT }, { user: "u1" })).order;
}

Deno.test("cancelar orden - devuelve el stock una sola vez", async () => {
  const t = setup(5);
  const order = await paidOrder(t);
  const trigger = t.triggers.get("afterSave:Order")!;
  const cancelled = { ...order, status: "cancelled" };
  await trigger({ object: cancelled, original: order });
  assertEquals(t.stock(), 5);
  await trigger({ object: cancelled, original: cancelled });
  assertEquals(t.stock(), 5);
});

Deno.test("cancelar orden - no devuelve stock si ya se envió", async () => {
  const t = setup(5);
  const order = await paidOrder(t);
  const shipped = { ...order, status: "shipped" };
  await t.triggers.get("afterSave:Order")!({
    object: { ...order, status: "cancelled" },
    original: shipped,
  });
  assertEquals(t.stock(), 3);
});

// ─── Cálculo ─────────────────────────────────────

Deno.test("computeTotals - precio con impuesto incluido lo desglosa sin sumarlo", () => {
  const totals = computeTotals({
    subtotal: 110,
    discount: 0,
    freeShipping: false,
    rule: { code: "XX", currency: "USD", taxRate: 10, taxIncluded: true, shippingFlat: 0 },
  });
  assertEquals([totals.tax, totals.total], [10, 110]);
});

Deno.test("roundHalfUp y convertCart - la regla de redondeo es explícita", () => {
  // 1.005 es 1.00499999… en coma flotante; toFixed(2) daría 1.00
  assertEquals(roundHalfUp(1.005, 2), 1.01);
  assertEquals(roundHalfUp(2.5, 0), 3);
  assertEquals(roundHalfUp(9.2349, 2), 9.23);
  const cart = convertCart(
    [{ productId: "a", qty: 3, unitPrice: 1.335, subtotal: 4.01 }],
    1,
    1,
    2,
  );
  // Por línea: precio unitario convertido y redondeado, después × cantidad
  assertEquals([cart.items[0].unitPrice, cart.subtotal, cart.discount], [1.34, 4.02, 1]);
  const clp = convertCart([{ qty: 1, unitPrice: 19.99, subtotal: 19.99 }], 0, 950.5, 0);
  assertEquals(clp.subtotal, 19000);
});

Deno.test("computeTotals - respeta envío gravado, envío gratis y decimales", () => {
  const rule = {
    code: "XX",
    currency: "CLP",
    decimals: 0,
    taxRate: 19,
    taxableShipping: true,
    shippingFlat: 1000,
    freeShippingFrom: 50000,
  };
  const low = computeTotals({ subtotal: 10000, discount: 0, freeShipping: false, rule });
  assertEquals([low.shipping, low.tax, low.total], [1000, 2090, 13090]);
  const high = computeTotals({ subtotal: 50000, discount: 0, freeShipping: false, rule });
  assertEquals([high.shipping, high.tax], [0, 9500]);
});
