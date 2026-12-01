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

async function releaseStock(Zen: any, items: any[]): Promise<void> {
  for (const item of items) {
    await Zen.DB.update("Product", item.productId, {
      stockQty: { __op: "Increment", amount: item.qty },
    });
  }
}

/**
 * Reserva stock con una actualización condicional: se resta solo si alcanza. No hay sobreventa,
 * y un checkout no se rechaza por otro que al final falló.
 */
async function reserveStock(Zen: any, items: any[]): Promise<void> {
  const reserved: any[] = [];
  try {
    for (const item of items) {
      const updated = await Zen.DB.updateIf(
        "Product",
        item.productId,
        { stockQty: { $gte: item.qty } },
        { stockQty: { __op: "Increment", amount: -item.qty } },
      );
      if (!updated) {
        throw ZenithErrors.invalidRequest(
          `Insufficient stock for '${item.productName ?? item.productId}'.`,
        );
      }
      reserved.push(item);
    }
  } catch (err) {
    await releaseStock(Zen, reserved);
    throw err;
  }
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

    const total = parseFloat(items.reduce((s: number, i: any) => s + i.subtotal, 0).toFixed(2));
    const finalTotal = parseFloat(Math.max(0, total - (cart.discount ?? 0)).toFixed(2));

    await db.update("Cart", cart.objectId, {
      items,
      total: finalTotal,
      updatedAt: new Date().toISOString(),
    });
    return { cartId: cart.objectId, items, total: finalTotal };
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
    const total = parseFloat(items.reduce((s: number, i: any) => s + i.subtotal, 0).toFixed(2));
    const finalTotal = parseFloat(Math.max(0, total - (cart.discount ?? 0)).toFixed(2));

    await db.update("Cart", cartId, {
      items,
      total: finalTotal,
      updatedAt: new Date().toISOString(),
    });
    return { cartId, items, total: finalTotal };
  }, SHOPPER);

  /**
   * Procesa el checkout: valida dueño, reserva stock, crea Order y actualiza Cart a completed.
   * Si algo falla, devuelve el stock y deja el carrito activo.
   */
  Zen.Cloud.define("store_checkout", async (request: any) => {
    const { cartId, shippingAddress, paymentMethod, paymentRef } = request.params;
    if (!cartId || !shippingAddress || !paymentMethod) {
      throw ZenithErrors.invalidRequest("cartId, shippingAddress, and paymentMethod are required.");
    }

    const cart = await db.findOne("Cart", { where: { objectId: cartId } });
    if (!cart) throw ZenithErrors.notFound(`Cart ${cartId} not found.`);
    assertCartAccess(cart, resolveActor(request));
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

    const rule = await findCountryRule(store, shippingAddress);
    const priced = await priceForDestination(store, cart, rule);
    const { subtotal, tax, shipping, discount, total } = computeTotals({
      subtotal: priced.subtotal,
      discount: priced.discount,
      freeShipping: !!cart.freeShipping,
      rule,
    });

    // Solo una llamada gana el carrito, aunque lleguen dos a la vez
    const claimed = await db.updateIf("Cart", cartId, { status: "active" }, {
      status: "checkout",
    });
    if (!claimed) throw ZenithErrors.invalidRequest("Cart is already being checked out.");

    let stockReserved = false;
    try {
      await reserveStock(store, cart.items);
      stockReserved = true;

      const order = await db.insert("Order", {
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

      await db.update("Cart", cartId, {
        status: "completed",
        updatedAt: new Date().toISOString(),
      });

      return { order, total };
    } catch (err) {
      if (stockReserved) await releaseStock(store, cart.items);
      await db.update("Cart", cartId, {
        status: "active",
        updatedAt: new Date().toISOString(),
      });
      throw err;
    }
  }, SHOPPER);

  /**
   * Aplica un código de descuento al carrito.
   */
  Zen.Cloud.define("store_applyDiscount", async (request: any) => {
    const { cartId, code } = request.params;
    if (!cartId || !code) throw ZenithErrors.invalidRequest("cartId and code are required.");

    const cart = await db.findOne("Cart", { where: { objectId: cartId } });
    if (!cart) throw ZenithErrors.notFound(`Cart ${cartId} not found.`);
    assertCartAccess(cart, resolveActor(request));
    if (cart.status !== "active") {
      throw ZenithErrors.invalidRequest(`Cart status is '${cart.status}'. Cannot modify.`);
    }

    const discount = await db.findOne("Discount", {
      where: { code: code.toUpperCase(), isActive: true },
    });
    if (!discount) throw ZenithErrors.notFound(`Discount code '${code}' not found or inactive.`);

    const now = new Date();
    if (discount.validUntil && new Date(discount.validUntil) < now) {
      throw ZenithErrors.invalidRequest(`Discount code '${code}' has expired.`);
    }
    if (discount.maxUses && discount.usedCount >= discount.maxUses) {
      throw ZenithErrors.invalidRequest(`Discount code '${code}' has reached its usage limit.`);
    }

    const subtotal = cart.items?.reduce((s: number, i: any) => s + i.subtotal, 0) ?? 0;

    if (discount.minOrderAmount && subtotal < discount.minOrderAmount) {
      throw ZenithErrors.invalidRequest(`Minimum order amount is $${discount.minOrderAmount}.`);
    }

    let discountAmount = 0;
    if (discount.type === "percentage") {
      discountAmount = parseFloat((subtotal * (discount.value / 100)).toFixed(2));
    } else if (discount.type === "fixed") {
      discountAmount = Math.min(discount.value, subtotal);
    }

    const newTotal = parseFloat(Math.max(0, subtotal - discountAmount).toFixed(2));
    await db.update("Cart", cartId, {
      discount: discountAmount,
      freeShipping: discount.type === "free_shipping",
      discountCode: code,
      total: newTotal,
      updatedAt: new Date().toISOString(),
    });

    // Reaplicar el mismo código en el mismo carrito no consume otro uso
    if (cart.discountCode !== code) {
      await db.update("Discount", discount.objectId, {
        usedCount: { __op: "Increment", amount: 1 },
      });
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

    const rule = await findCountryRule(store, shippingAddress);
    const priced = await priceForDestination(store, cart, rule);
    return {
      ...computeTotals({
        subtotal: priced.subtotal,
        discount: priced.discount,
        freeShipping: !!cart.freeShipping,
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
    if (obj.status === "cancelled" && original && cancellable) {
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
    "[Ecommerce Plugin] ✅ E-Commerce Core installed: 8 schemas, 11 functions, 2 triggers.",
  );
}
