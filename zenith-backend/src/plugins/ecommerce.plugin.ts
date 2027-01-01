/**
 * @plugin @zenith/ecommerce-core (Open Source)
 *
 * E-Commerce Core Plugin para Zenith Universal Business Backend.
 * Instala: Catalog, Cart, Orders, Discounts, Reviews.
 * Compatible con Headless Commerce (API-first).
 *
 * Uso:
 *   import { installEcommercePlugin } from "./plugins/ecommerce.plugin.ts";
 *   installEcommercePlugin(Zen);
 */
import { ZenithErrors } from "../core/errors.ts";
import {
  computeTotals,
  convertCart,
  COUNTRY_RULE_SCHEMA,
  type CountryRule,
  EXCHANGE_RATE_SCHEMA,
  findCountryRule,
  findExchangeRate,
  validateCountryRule,
  validateExchangeRate,
} from "./ecommerce-country.ts";

/** Largo mínimo del sessionId de invitado: funciona como secreto del carrito. */
const MIN_GUEST_SESSION_LENGTH = 16;

/**
 * Who may call each `store_*` function through `/functions/:name` (traits/cloud/validator.ts, functionAccess).
 *
 * - `SHOPPER`: open (`public: true`) because a guest has no session; the function itself identifies the caller
 *   (the session user, or a guest `sessionId` of at least MIN_GUEST_SESSION_LENGTH characters) and only lets it
 *   touch its own cart (assertCartAccess).
 * - `SIGNED_IN`: a session (`requireUser`); the function reads the user from it, never from the params.
 * - `CATALOG`: public reads of the catalog, with the public fields only.
 * - `OPERATOR`: the master key only (`requireMaster`), also when the function is run from Cloud Code.
 */
const SHOPPER = { public: true } as const;
const SIGNED_IN = { requireUser: true } as const;
const CATALOG = { public: true } as const;
const OPERATOR = { requireMaster: true } as const;

/** The product fields a shopper sees: never the cost price or the reorder threshold. */
const PUBLIC_PRODUCT_FIELDS = [
  "objectId",
  "name",
  "sku",
  "description",
  "salePrice",
  "currency",
  "category",
  "unit",
  "stockQty",
] as const;
const MAX_SEARCH_LIMIT = 100;

/**
 * The plugin's own reads and writes. The functions check who called before touching anything (resolveActor,
 * assertCartAccess, the validators above), so the data layer runs with the master key: a shopper's request runs in
 * its own Cloud Code context, and an ACL or a closed class must not make a stock reservation half fail.
 */
function trustedDb(Zen: any) {
  const M = { useMasterKey: true };
  return {
    find: (cls: string, query: any) => Zen.DB.find(cls, query, M),
    findOne: (cls: string, query: any) => Zen.DB.findOne(cls, query, M),
    insert: (cls: string, doc: any) => Zen.DB.insert(cls, doc, M),
    update: (cls: string, id: string, doc: any) => Zen.DB.update(cls, id, doc, M),
    updateIf: (cls: string, id: string, cond: any, doc: any) =>
      Zen.DB.updateIf(cls, id, cond, doc, M),
  };
}

/** Identidad de quien llama. Sin master, el userId sale de la sesión y nunca de los params. */
function resolveActor(request: any): { userId?: string; sessionId?: string; master: boolean } {
  const master = !!request.master;
  const sessionId = typeof request.params.sessionId === "string"
    ? request.params.sessionId
    : undefined;
  return {
    userId: (master ? request.params.userId : undefined) ?? request.user?.objectId,
    sessionId,
    master,
  };
}

/** Rechaza por defecto: si el carrito no tiene un dueño identificable, solo pasa master. */
function assertCartAccess(
  cart: any,
  actor: { userId?: string; sessionId?: string; master: boolean },
): void {
  if (actor.master) return;
  if (cart.ownerId) {
    if (cart.ownerId === actor.userId) return;
  } else if (
    !cart.user && typeof cart.sessionId === "string" &&
    cart.sessionId.length >= MIN_GUEST_SESSION_LENGTH && cart.sessionId === actor.sessionId
  ) {
    return;
  }
  throw ZenithErrors.forbidden("You do not have access to this cart.");
}

function cartSubtotal(items: any[]): number {
  return parseFloat(items.reduce((s: number, i: any) => s + i.subtotal, 0).toFixed(2));
}

/**
 * The cart's lines, subtotal and discount in the destination's currency. Same currency: as they
 * are. Otherwise converted with the operator's exchange rate (`convertCart` has the rounding rule);
 * without an active rate the sale is refused.
 */
async function priceForDestination(Zen: any, cart: any, rule: CountryRule) {
  const currency = cart.currency ?? "USD";
  const items: any[] = cart.items ?? [];
  const rate = await findExchangeRate(Zen, currency, rule.currency, rule.code);
  if (!rate) {
    return {
      items,
      subtotal: cartSubtotal(items),
      discount: cart.discount ?? 0,
      exchange: undefined,
    };
  }
  const converted = convertCart(items, cart.discount ?? 0, rate.rate, rule.decimals ?? 2);
  return {
    ...converted,
    exchange: {
      from: currency,
      to: rule.currency,
      rate: rate.rate,
      ...(rate.updatedAt ? { rateUpdatedAt: rate.updatedAt } : {}),
    },
  };
}

/** A stored date (a `Date`, an ISO string or a Parse Date) in milliseconds; NaN when there is none. */
const timeOf = (value: any): number => value ? new Date(value.iso ?? value).getTime() : NaN;

/** What `discount` takes off `subtotal` right now. Throws why it cannot be used. */
function discountOn(discount: any, subtotal: number): { discount: number; freeShipping: boolean } {
  const { code, type, value, minOrderAmount } = discount;
  if (discount.isActive === false) {
    throw ZenithErrors.notFound(`Discount code '${code}' not found or inactive.`);
  }
  if (timeOf(discount.validFrom) > Date.now()) {
    throw ZenithErrors.invalidRequest(`Discount code '${code}' is not valid yet.`);
  }
  if (timeOf(discount.validUntil) < Date.now()) {
    throw ZenithErrors.invalidRequest(`Discount code '${code}' has expired.`);
  }
  if (minOrderAmount && subtotal < minOrderAmount) {
    throw ZenithErrors.invalidRequest(`Minimum order amount is $${minOrderAmount}.`);
  }
  const off = type === "percentage" ? subtotal * (value / 100) : type === "fixed" ? value : 0;
  return {
    discount: parseFloat(Math.min(off, subtotal).toFixed(2)),
    freeShipping: type === "free_shipping",
  };
}

/** The discount stored under `code`, however its letters were written when it was created. */
function findDiscount(db: any, code: string): Promise<any> {
  return db.findOne("Discount", {
    where: { code: { $in: [...new Set([code, code.toUpperCase(), code.toLowerCase()])] } },
  });
}

/**
 * The cart's discount for what it holds now: the conditions of its code are checked every time, and while they are
 * not met it takes nothing off. Without a code, what the operator wrote in the cart, never more than the subtotal.
 */
async function currentDiscount(db: any, cart: any, subtotal: number) {
  if (!cart.discountCode) {
    return {
      discount: Math.min(cart.discount ?? 0, subtotal),
      freeShipping: !!cart.freeShipping,
    };
  }
  const stored = await findDiscount(db, cart.discountCode);
  try {
    if (stored) return discountOn(stored, subtotal);
  } catch { /* not usable now */ }
  return { discount: 0, freeShipping: false };
}

/** Writes the lines of an active cart, with the discount and the total that go with them. */
async function saveCart(db: any, cart: any, items: any[]) {
  const subtotal = cartSubtotal(items);
  const { discount, freeShipping } = await currentDiscount(db, cart, subtotal);
  const total = parseFloat((subtotal - discount).toFixed(2));
  const saved = await db.updateIf("Cart", cart.objectId, { status: "active" }, {
    items,
    discount,
    freeShipping,
    total,
    updatedAt: new Date().toISOString(),
  });
  if (!saved) throw ZenithErrors.invalidRequest("Cart is no longer active. Cannot modify.");
  return { cartId: cart.objectId, items, discount, total };
}

/** Takes one use of a discount, in one step: of two carts at once, only one gets the last use. */
async function takeUse(db: any, discount: any): Promise<void> {
  const one = { usedCount: { __op: "Increment", amount: 1 } };
  if (!discount.maxUses) {
    await db.update("Discount", discount.objectId, one);
    return;
  }
  for (let now = discount; now; now = await findDiscount(db, discount.code)) {
    if ((now.usedCount ?? 0) >= discount.maxUses) {
      throw ZenithErrors.invalidRequest(
        `Discount code '${discount.code}' has reached its usage limit.`,
      );
    }
    // It fails only when another cart took a use meanwhile.
    const mine = { usedCount: now.usedCount ?? null };
    if (await db.updateIf("Discount", discount.objectId, mine, one)) return;
  }
  throw ZenithErrors.notFound(`Discount code '${discount.code}' not found or inactive.`);
}

async function releaseStock(Zen: any, items: any[]): Promise<void> {
  for (const item of items) {
    await Zen.DB.update("Product", item.productId, {
      stockQty: { __op: "Increment", amount: item.qty },
    });
  }
}

/** How long a checkout is let alone before somebody else ends it. */
const CHECKOUT_LEASE_MS = 300_000;

/** The field of a product that says how many units a checkout took from it, until that checkout ends. */
const holdOf = (run: string) => `storeHold_${run}`;

/** The units of each product: two lines of one product are one reservation. */
function unitsOf(items: any[]): Map<string, { qty: number; name: string }> {
  const units = new Map<string, { qty: number; name: string }>();
  for (const { productId, productName, qty } of items) {
    units.set(productId, {
      qty: (units.get(productId)?.qty ?? 0) + qty,
      name: productName ?? productId,
    });
  }
  return units;
}

/**
 * Reserva stock con una actualización condicional: se resta solo si alcanza. No hay sobreventa,
 * y un checkout no se rechaza por otro que al final falló. The same write leaves the units in the product under the
 * checkout's name, so whoever ends the checkout knows what it took (`settleCheckout`).
 */
async function reserveStock(Zen: any, items: any[], run: string): Promise<void> {
  for (const [productId, { qty, name }] of unitsOf(items)) {
    const updated = await Zen.DB.updateIf(
      "Product",
      productId,
      { stockQty: { $gte: qty } },
      { stockQty: { __op: "Increment", amount: -qty }, [holdOf(run)]: qty },
    );
    if (!updated) throw ZenithErrors.invalidRequest(`Insufficient stock for '${name}'.`);
  }
}

/**
 * Ends a checkout, and may be repeated by anybody: with its order written, the units are sold and the cart is
 * completed; without it, what it took goes back and the cart is active again. Returns the order, if there is one.
 */
async function settleCheckout(db: any, cart: any, written?: any): Promise<any> {
  const run = cart.checkoutRun;
  const order = written ?? await db.findOne("Order", { where: { checkoutRun: run } });
  for (const productId of unitsOf(cart.items ?? []).keys()) {
    const product = await db.findOne("Product", { where: { objectId: productId } });
    const held = product?.[holdOf(run)];
    if (!held) continue;
    await db.updateIf("Product", productId, { [holdOf(run)]: held }, {
      [holdOf(run)]: { __op: "Delete" },
      ...(order ? {} : { stockQty: { __op: "Increment", amount: held } }),
    });
  }
  await db.updateIf("Cart", cart.objectId, { status: "checkout", checkoutRun: run }, {
    status: order ? "completed" : "active",
    updatedAt: new Date().toISOString(),
  });
  return order;
}

/** Ends a checkout whose process died; false while it may still be running, or when somebody else took it. */
async function resumeCheckout(db: any, cart: any): Promise<boolean> {
  const { checkoutRun, checkoutAt } = cart;
  if (!checkoutRun || checkoutAt > Date.now() - CHECKOUT_LEASE_MS) return false;
  const mine = await db.updateIf("Cart", cart.objectId, {
    status: "checkout",
    checkoutRun,
    checkoutAt,
  }, { checkoutAt: Date.now() });
  if (!mine) return false;
  await settleCheckout(db, cart);
  return true;
}

/**
 * Installs the e-commerce plugin on `Zen`: the Catalog, ProductListing, Cart, Order, Discount,
 * Review, StoreCountryRule and StoreExchangeRate schemas, their triggers, and the `store_*` cloud
 * functions (cart, discounts, quote, checkout, orders, search, ratings, country rules, exchange rates).
 *
 * @param Zen The `Zen` namespace of the running engine.
 */
export function installEcommercePlugin(Zen: any) {
  console.log("[Ecommerce Plugin] 🛍️ Installing E-Commerce Core plugin...");
  const db = trustedDb(Zen);
  // The country and exchange-rate lookups (ecommerce-country.ts) take a `Zen`; they get the trusted layer too.
  const store = { DB: db };

  // ─── 1. Schemas ────────────────────────────────────────────────────────

  Zen.Cloud.defineSchema?.("Catalog", {
    name: { type: "String", required: true },
    slug: { type: "String", required: true },
    description: { type: "String" },
    isActive: { type: "Boolean", defaultValue: true },
    parentCatalog: { type: "Pointer", targetClass: "Catalog" },
  });

  Zen.Cloud.defineSchema?.("ProductListing", {
    product: { type: "Pointer", targetClass: "Product", required: true },
    catalog: { type: "Pointer", targetClass: "Catalog", required: true },
    isActive: { type: "Boolean", defaultValue: true },
    position: { type: "Number", defaultValue: 0 },
    featuredImage: { type: "String" },
    images: { type: "Array", defaultValue: [] },
    tags: { type: "Array", defaultValue: [] },
  });

  Zen.Cloud.defineSchema?.("Cart", {
    user: { type: "Pointer", targetClass: "_User" },
    ownerId: { type: "String" }, // objectId del dueño, comparable en cualquier adapter
    sessionId: { type: "String" }, // Para guests sin cuenta
    items: { type: "Array", defaultValue: [] }, // [{product, qty, unitPrice, subtotal}]
    total: { type: "Number", defaultValue: 0 },
    discount: { type: "Number", defaultValue: 0 },
    currency: { type: "String", defaultValue: "USD" },
    status: { type: "String", defaultValue: "active" }, // active|checkout|abandoned|completed
    discountCode: { type: "String" },
    freeShipping: { type: "Boolean" },
    checkoutRun: { type: "String" }, // The checkout that has it, and since when (ms)
    checkoutAt: { type: "Number" },
  });

  Zen.Cloud.defineSchema?.("Order", {
    cart: { type: "Pointer", targetClass: "Cart" },
    user: { type: "Pointer", targetClass: "_User" },
    ownerId: { type: "String" },
    status: { type: "String", defaultValue: "pending" }, // pending|paid|processing|shipped|delivered|refunded|cancelled
    paymentMethod: { type: "String", required: true },
    paymentRef: { type: "String" },
    shippingAddress: { type: "Object", required: true },
    billingAddress: { type: "Object" },
    subtotal: { type: "Number", defaultValue: 0 },
    shipping: { type: "Number", defaultValue: 0 },
    tax: { type: "Number", defaultValue: 0 },
    discount: { type: "Number", defaultValue: 0 },
    total: { type: "Number", defaultValue: 0 },
    currency: { type: "String", defaultValue: "USD" },
    paidAt: { type: "Date" },
    shippedAt: { type: "Date" },
    deliveredAt: { type: "Date" },
    trackingNumber: { type: "String" },
    checkoutRun: { type: "String" }, // The checkout that wrote it
    stockReturned: { type: "Boolean" }, // Cancelled, and its units are back
    items: { type: "Array", defaultValue: [] }, // Snapshot de los items al momento del pago
  });

  Zen.Cloud.defineSchema?.("Discount", {
    code: { type: "String", required: true },
    type: { type: "String", required: true }, // percentage|fixed|free_shipping
    value: { type: "Number", required: true },
    minOrderAmount: { type: "Number", defaultValue: 0 },
    maxUses: { type: "Number" }, // undefined = unlimited
    usedCount: { type: "Number", defaultValue: 0 },
    validFrom: { type: "Date", required: true },
    validUntil: { type: "Date" },
    isActive: { type: "Boolean", defaultValue: true },
  });

  Zen.Cloud.defineSchema?.("Review", {
    product: { type: "Pointer", targetClass: "Product", required: true },
    user: { type: "Pointer", targetClass: "_User", required: true },
    rating: { type: "Number", required: true }, // 1-5
    title: { type: "String" },
    body: { type: "String" },
    isVerified: { type: "Boolean", defaultValue: false },
    isApproved: { type: "Boolean", defaultValue: false },
  });

  Zen.Cloud.defineSchema?.("StoreCountryRule", COUNTRY_RULE_SCHEMA);
  Zen.Cloud.defineSchema?.("StoreExchangeRate", EXCHANGE_RATE_SCHEMA);

  // ─── 2. Cloud Functions ────────────────────────────────────────────────

  /**
   * Agrega un producto al carrito. Crea el carrito si no existe.
   */
  Zen.Cloud.define("store_addToCart", async (request: any) => {
    const { productId, qty = 1 } = request.params;
    const { userId, sessionId } = resolveActor(request);

    if (!productId) throw ZenithErrors.invalidRequest("productId is required.");
    if (!Number.isInteger(qty) || qty <= 0) {
      throw ZenithErrors.invalidRequest("qty must be a positive integer.");
    }

    const product = await db.findOne("Product", { where: { objectId: productId } });
    if (!product) throw ZenithErrors.notFound(`Product ${productId} not found.`);

    // Buscar carrito activo
    const cartWhere: any = { status: "active" };
    if (userId) cartWhere.ownerId = userId;
    else if (sessionId && sessionId.length >= MIN_GUEST_SESSION_LENGTH) {
      cartWhere.sessionId = sessionId;
    } else {throw ZenithErrors.unauthorized(
        `A session or a sessionId of at least ${MIN_GUEST_SESSION_LENGTH} characters is required.`,
      );}

    let cart = await db.findOne("Cart", { where: cartWhere });

    if (!cart) {
      cart = await db.insert("Cart", {
        user: userId ? { __type: "Pointer", className: "_User", objectId: userId } : undefined,
        ownerId: userId,
        sessionId: !userId ? sessionId : undefined,
        items: [],
        total: 0,
        discount: 0,
        currency: product.currency ?? "USD",
        status: "active",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }

    if ((product.currency ?? "USD") !== (cart.currency ?? "USD")) {
      throw ZenithErrors.invalidRequest(
        `Product currency does not match cart currency '${cart.currency}'.`,
      );
    }

    // Verificar si el item ya está en el carrito
    const items: any[] = cart.items ?? [];
    const existingIndex = items.findIndex((i: any) => i.productId === productId);

    const requested = qty + (existingIndex >= 0 ? items[existingIndex].qty : 0);
    if (product.stockQty < requested) {
      throw ZenithErrors.invalidRequest(`Insufficient stock. Available: ${product.stockQty}`);
    }

    if (existingIndex >= 0) {
      items[existingIndex].qty += qty;
      items[existingIndex].subtotal = parseFloat(
        (items[existingIndex].qty * items[existingIndex].unitPrice).toFixed(2),
      );
    } else {
      items.push({
        productId,
        productName: product.name,
        sku: product.sku,
        qty,
        unitPrice: product.salePrice,
        subtotal: parseFloat((qty * product.salePrice).toFixed(2)),
      });
    }

    return await saveCart(db, cart, items);
  }, SHOPPER);

  /**
   * The caller's cart: by `cartId`, or else the active one of the session user (or of the guest `sessionId`).
   * `{ cart: null }` when there is none.
   */
  Zen.Cloud.define("store_getCart", async (request: any) => {
    const { cartId } = request.params;
    const actor = resolveActor(request);
    let cart;
    if (cartId) {
      cart = await db.findOne("Cart", { where: { objectId: cartId } });
      if (!cart) throw ZenithErrors.notFound(`Cart ${cartId} not found.`);
    } else if (actor.userId) {
      cart = await db.findOne("Cart", { where: { ownerId: actor.userId, status: "active" } });
    } else if (actor.sessionId && actor.sessionId.length >= MIN_GUEST_SESSION_LENGTH) {
      cart = await db.findOne("Cart", { where: { sessionId: actor.sessionId, status: "active" } });
    } else {
      throw ZenithErrors.unauthorized(
        `A session or a sessionId of at least ${MIN_GUEST_SESSION_LENGTH} characters is required.`,
      );
    }
    if (!cart) return { cart: null };
    assertCartAccess(cart, actor);
    return { cart };
  }, SHOPPER);

  /**
   * Elimina un producto del carrito.
   */
  Zen.Cloud.define("store_removeFromCart", async (request: any) => {
    const { cartId, productId } = request.params;
    if (!cartId || !productId) {
      throw ZenithErrors.invalidRequest("cartId and productId are required.");
    }

    const cart = await db.findOne("Cart", { where: { objectId: cartId } });
    if (!cart) throw ZenithErrors.notFound(`Cart ${cartId} not found.`);
    assertCartAccess(cart, resolveActor(request));
    if (cart.status !== "active") {
      throw ZenithErrors.invalidRequest(`Cart status is '${cart.status}'. Cannot modify.`);
    }

    const items = (cart.items ?? []).filter((i: any) => i.productId !== productId);
    return await saveCart(db, cart, items);
  }, SHOPPER);

  /**
   * Procesa el checkout: valida dueño, reserva stock, crea Order y actualiza Cart a completed.
   * Si algo falla, devuelve el stock y deja el carrito activo. One cut half way is ended by `store_resumeCheckouts`,
   * or by the next checkout of its cart.
   */
  Zen.Cloud.define("store_checkout", async (request: any) => {
    const { cartId, shippingAddress, paymentMethod, paymentRef } = request.params;
    if (!cartId || !shippingAddress || !paymentMethod) {
      throw ZenithErrors.invalidRequest("cartId, shippingAddress, and paymentMethod are required.");
    }

    let cart = await db.findOne("Cart", { where: { objectId: cartId } });
    if (!cart) throw ZenithErrors.notFound(`Cart ${cartId} not found.`);
    assertCartAccess(cart, resolveActor(request));
    if (cart.status === "checkout" && await resumeCheckout(db, cart)) {
      cart = await db.findOne("Cart", { where: { objectId: cartId } });
    }
    if (cart.status !== "active") {
      throw ZenithErrors.invalidRequest(`Cart status is '${cart.status}'. Cannot checkout.`);
    }
    if (!cart.items?.length) throw ZenithErrors.invalidRequest("Cart is empty.");

    // Validar stock de todos los items
    for (const item of cart.items) {
      const product = await db.findOne("Product", { where: { objectId: item.productId } });
      if (!product) throw ZenithErrors.notFound(`Product ${item.productId} not found.`);
      if (product.stockQty < item.qty) {
        throw ZenithErrors.invalidRequest(
          `Insufficient stock for '${product.name}'. Available: ${product.stockQty}, Requested: ${item.qty}`,
        );
      }
    }

    // Nobody pays a total other than the one the cart showed: if its discount changed, it is saved and said.
    const offer = await currentDiscount(db, cart, cartSubtotal(cart.items));
    if (
      offer.discount !== (cart.discount ?? 0) || offer.freeShipping !== !!cart.freeShipping
    ) {
      const { total } = await saveCart(db, cart, cart.items);
      throw ZenithErrors.invalidRequest(
        `The discount of this cart has changed: its total is now ${total}. Review it and check out again.`,
      );
    }

    const rule = await findCountryRule(store, shippingAddress);
    const priced = await priceForDestination(store, cart, rule);
    const { subtotal, tax, shipping, discount, total } = computeTotals({
      subtotal: priced.subtotal,
      discount: priced.discount,
      freeShipping: !!cart.freeShipping,
      rule,
    });

    // Solo una llamada gana el carrito, aunque lleguen dos a la vez
    const checkoutRun = crypto.randomUUID().replaceAll("-", "");
    const claimed = await db.updateIf("Cart", cartId, { status: "active" }, {
      status: "checkout",
      checkoutRun,
      checkoutAt: Date.now(),
    });
    if (!claimed) throw ZenithErrors.invalidRequest("Cart is already being checked out.");

    const run = { ...cart, checkoutRun };
    let order;
    try {
      const taken = await db.findOne("Cart", { where: { objectId: cartId } });
      const sold = (c: any) => JSON.stringify([c.items, c.discount, c.freeShipping]);
      if (sold(taken) !== sold(cart)) {
        throw ZenithErrors.invalidRequest("Cart changed meanwhile. Check out again.");
      }
      await reserveStock(store, cart.items, checkoutRun);
      // shortcut: an insert that takes longer than the lease could still write an order whose units went back; a
      // unique key shared by the order and the release would close it.
      const mine = { status: "checkout", checkoutRun };
      if (!await db.updateIf("Cart", cartId, mine, { checkoutAt: Date.now() })) {
        throw ZenithErrors.invalidRequest("The checkout took too long. Check out again.");
      }

      order = await db.insert("Order", {
        checkoutRun,
        cart: { __type: "Pointer", className: "Cart", objectId: cartId },
        user: cart.user,
        ownerId: cart.ownerId,
        status: "pending",
        paymentMethod,
        paymentRef,
        shippingAddress,
        billingAddress: shippingAddress,
        subtotal,
        tax,
        shipping,
        discount,
        total,
        countryCode: rule.code,
        taxName: rule.taxName,
        taxRate: rule.taxRate,
        taxIncluded: !!rule.taxIncluded,
        currency: rule.currency,
        // With a conversion: the rate used, and the lines already in the order's currency
        ...(priced.exchange ? { exchange: priced.exchange } : {}),
        items: priced.items, // Snapshot
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      // The insert may have failed with the order written: then the sale stands. If this cannot end, the job does.
      order = await settleCheckout(db, run).catch(() => undefined);
      if (!order) throw err;
      return { order, total };
    }
    await settleCheckout(db, run, order).catch((e: Error) =>
      console.warn(`[Ecommerce Plugin] Checkout of cart ${cartId} left to resume: ${e.message}`)
    );
    return { order, total };
  }, SHOPPER);

  /** Ends the checkouts whose process died: the units go back or, if the order was written, the cart is completed. */
  Zen.Cloud.job?.("store_resumeCheckouts", async () => {
    const cut = await db.find("Cart", {
      where: { status: "checkout", checkoutAt: { $lte: Date.now() - CHECKOUT_LEASE_MS } },
      order: "checkoutAt",
      limit: 100,
    });
    for (const cart of cut) {
      await resumeCheckout(db, cart).catch((e: Error) =>
        console.warn(`[Ecommerce Plugin] Checkout of cart ${cart.objectId}: ${e.message}`)
      );
    }
  });
  Zen.Cloud.schedule?.("store_resumeCheckouts", { every: "5m", job: "store_resumeCheckouts" });

  /**
   * Aplica un código de descuento al carrito.
   */
  Zen.Cloud.define("store_applyDiscount", async (request: any) => {
    const { cartId, code } = request.params;
    if (!cartId || !code || typeof code !== "string") {
      throw ZenithErrors.invalidRequest("cartId and code are required.");
    }

    const cart = await db.findOne("Cart", { where: { objectId: cartId } });
    if (!cart) throw ZenithErrors.notFound(`Cart ${cartId} not found.`);
    assertCartAccess(cart, resolveActor(request));
    if (cart.status !== "active") {
      throw ZenithErrors.invalidRequest(`Cart status is '${cart.status}'. Cannot modify.`);
    }

    const discount = await findDiscount(db, code);
    if (!discount) throw ZenithErrors.notFound(`Discount code '${code}' not found or inactive.`);
    const subtotal = cartSubtotal(cart.items ?? []);
    const { discount: discountAmount, freeShipping } = discountOn(discount, subtotal);

    // Reaplicar el mismo código en el mismo carrito no consume otro uso
    const again = cart.discountCode?.toUpperCase() === discount.code.toUpperCase();
    if (!again) await takeUse(db, discount);

    const newTotal = parseFloat((subtotal - discountAmount).toFixed(2));
    const saved = await db.updateIf("Cart", cartId, { status: "active" }, {
      discount: discountAmount,
      freeShipping,
      discountCode: discount.code,
      total: newTotal,
      updatedAt: new Date().toISOString(),
    });
    if (!saved) {
      if (!again) {
        await db.update("Discount", discount.objectId, {
          usedCount: { __op: "Increment", amount: -1 },
        });
      }
      throw ZenithErrors.invalidRequest("Cart is no longer active. Cannot modify.");
    }

    return { applied: true, discountAmount, newTotal };
  }, SHOPPER);

  /**
   * Crea o actualiza la regla de impuestos y envío de un país. Solo con Master Key.
   */
  Zen.Cloud.define("store_setCountryRule", async (request: any) => {
    if (!request.master) throw ZenithErrors.forbidden("Master key is required.");
    const rule = validateCountryRule(request.params);

    const existing = await db.findOne("StoreCountryRule", { where: { code: rule.code } });
    if (existing) return await db.update("StoreCountryRule", existing.objectId, rule);
    return await db.insert("StoreCountryRule", rule);
  }, OPERATOR);

  /**
   * Crea o actualiza un tipo de cambio (1 `from` = `rate` `to`). Solo con Master Key. Lo usan el
   * checkout y la cotización cuando la moneda del carrito no es la del destino.
   */
  Zen.Cloud.define("store_setExchangeRate", async (request: any) => {
    if (!request.master) throw ZenithErrors.forbidden("Master key is required.");
    const rate = { ...validateExchangeRate(request.params), updatedAt: new Date().toISOString() };

    const existing = await db.findOne("StoreExchangeRate", {
      where: { from: rate.from, to: rate.to },
    });
    if (existing) return await db.update("StoreExchangeRate", existing.objectId, rate);
    return await db.insert("StoreExchangeRate", rate);
  }, OPERATOR);

  /**
   * Calcula impuestos, envío y total de un carrito para un destino, sin crear la orden.
   */
  Zen.Cloud.define("store_quote", async (request: any) => {
    const { cartId, shippingAddress } = request.params;
    if (!cartId || !shippingAddress) {
      throw ZenithErrors.invalidRequest("cartId and shippingAddress are required.");
    }

    const cart = await db.findOne("Cart", { where: { objectId: cartId } });
    if (!cart) throw ZenithErrors.notFound(`Cart ${cartId} not found.`);
    assertCartAccess(cart, resolveActor(request));

    const offer = await currentDiscount(db, cart, cartSubtotal(cart.items ?? []));
    const rule = await findCountryRule(store, shippingAddress);
    const priced = await priceForDestination(store, { ...cart, ...offer }, rule);
    return {
      ...computeTotals({
        subtotal: priced.subtotal,
        discount: priced.discount,
        freeShipping: offer.freeShipping,
        rule,
      }),
      currency: rule.currency,
      countryCode: rule.code,
      taxName: rule.taxName,
      ...(priced.exchange ? { exchange: priced.exchange } : {}),
    };
  }, SHOPPER);

  /**
   * Búsqueda de productos en catálogo con filtros.
   */
  Zen.Cloud.define("store_searchProducts", async (request: any) => {
    const { query, category, minPrice, maxPrice, inStock, _catalogSlug } = request.params;
    const limit = Math.min(
      Math.max(1, Number.parseInt(request.params.limit ?? 20, 10) || 20),
      MAX_SEARCH_LIMIT,
    );
    const skip = Math.max(0, Number.parseInt(request.params.skip ?? 0, 10) || 0);

    const where: any = {};
    if (category) where.category = category;
    if (minPrice !== undefined) where.salePrice = { ...(where.salePrice ?? {}), $gte: minPrice };
    if (maxPrice !== undefined) where.salePrice = { ...(where.salePrice ?? {}), $lte: maxPrice };
    if (inStock === true) where.stockQty = { $gt: 0 };

    let products = await db.find("Product", { where, limit: limit * 2, skip }); // Fetch extra for text filter

    // Filtro de texto simple (case-insensitive)
    if (typeof query === "string" && query) {
      const q = query.toLowerCase();
      products = products.filter((p: any) =>
        p.name?.toLowerCase().includes(q) ||
        p.sku?.toLowerCase().includes(q) ||
        p.description?.toLowerCase().includes(q)
      );
    }

    // A shopper sees the public fields only; the master key sees the whole product.
    const visible = products.slice(0, limit).map((p: any) =>
      request.master
        ? p
        : Object.fromEntries(PUBLIC_PRODUCT_FIELDS.filter((k) => k in p).map((k) => [k, p[k]]))
    );
    return { products: visible, count: products.length };
  }, CATALOG);

  /**
   * Historial de órdenes de un usuario.
   */
  Zen.Cloud.define("store_getOrdersByUser", async (request: any) => {
    const { userId: requestedUserId } = request.params;
    const limit = Math.min(
      Math.max(1, Number.parseInt(request.params.limit ?? 10, 10) || 10),
      MAX_SEARCH_LIMIT,
    );
    const skip = Math.max(0, Number.parseInt(request.params.skip ?? 0, 10) || 0);
    const { userId, master } = resolveActor(request);
    if (!userId) throw ZenithErrors.unauthorized("A session is required.");
    if (!master && requestedUserId && requestedUserId !== userId) {
      throw ZenithErrors.forbidden("You can only read your own orders.");
    }

    const orders = await db.find("Order", {
      where: { ownerId: userId },
      order: "-createdAt",
      limit,
      skip,
    });

    return { orders, count: orders.length };
  }, SIGNED_IN);

  /**
   * Promedio de ratings de un producto.
   */
  Zen.Cloud.define("store_productRating", async (request: any) => {
    const { productId } = request.params;
    if (!productId) throw ZenithErrors.invalidRequest("productId is required.");

    const reviews = await db.find("Review", {
      where: { "product.objectId": productId, isApproved: true },
    });

    if (reviews.length === 0) return { average: 0, count: 0, distribution: {} };

    const sum = reviews.reduce((s: number, r: any) => s + (r.rating ?? 0), 0);
    const average = parseFloat((sum / reviews.length).toFixed(1));

    const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of reviews) {
      const rating = Math.round(r.rating);
      if (distribution[rating] !== undefined) distribution[rating]++;
    }

    return { average, count: reviews.length, distribution };
  }, CATALOG);

  // ─── 3. Triggers ──────────────────────────────────────────────────────

  /** Al pagar una Order, crear StockMovements para cada item */
  Zen.Cloud.afterSave("Order", async (request: any) => {
    const obj = request.object;
    const original = request.original;

    if (obj.status === "paid" && original?.status !== "paid") {
      await db.update("Order", obj.objectId, { paidAt: new Date().toISOString() });

      for (const item of (obj.items ?? [])) {
        const product = await db.findOne("Product", { where: { objectId: item.productId } });
        if (!product) continue;

        await db.insert("StockMovement", {
          product: { __type: "Pointer", className: "Product", objectId: item.productId },
          quantity: item.qty,
          reason: "sale",
          reference: obj.objectId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
    }

    // Cancelar antes del envío libera lo reservado en el checkout
    const cancellable = !["cancelled", "shipped", "delivered"].includes(original?.status);
    // Several requests may cancel it at once, each with the same original: one of them returns the units.
    if (
      obj.status === "cancelled" && original && cancellable &&
      await db.updateIf("Order", obj.objectId, { stockReturned: { $ne: true } }, {
        stockReturned: true,
      })
    ) {
      await releaseStock(store, obj.items ?? []);
      for (const item of (obj.items ?? [])) {
        await db.insert("StockMovement", {
          product: { __type: "Pointer", className: "Product", objectId: item.productId },
          quantity: item.qty,
          reason: "order_cancelled",
          reference: obj.objectId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
    }

    if (obj.status === "shipped" && original?.status !== "shipped") {
      await db.update("Order", obj.objectId, { shippedAt: new Date().toISOString() });
    }
    if (obj.status === "delivered" && original?.status !== "delivered") {
      await db.update("Order", obj.objectId, { deliveredAt: new Date().toISOString() });
    }
  });

  /** Validar rating entre 1 y 5 antes de guardar */
  Zen.Cloud.beforeSave("Review", async (request: any) => {
    const obj = request.object;
    if (obj.rating < 1 || obj.rating > 5) {
      throw ZenithErrors.invalidRequest("Rating must be between 1 and 5.");
    }
    // Verificar que el usuario realmente compró el producto
    if (obj.user?.objectId && obj.product?.objectId) {
      const orders = await db.find("Order", {
        where: {
          "user.objectId": obj.user.objectId,
          status: "delivered",
        },
        limit: 50,
      });
      const purchased = orders.some((o: any) =>
        (o.items ?? []).some((i: any) => i.productId === obj.product.objectId)
      );
      if (purchased) obj.isVerified = true;
    }
  });

  console.log(
    "[Ecommerce Plugin] ✅ E-Commerce Core installed: 8 schemas, 11 functions, 2 triggers, 1 job.",
  );
}
