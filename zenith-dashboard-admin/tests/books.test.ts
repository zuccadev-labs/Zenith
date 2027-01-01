import { expect, it } from "vitest";
import { planImport } from "../src/books/csv";
import { BOOKS } from "../src/books/definitions";
import { LINKED, whereOf } from "../src/books/state";
import { MOVEMENTS, type Place, transferProblems } from "../src/books/warehouses";
import { bookTexts, fieldLabel } from "../src/books/texts";
import { bodyOf, emptyLine, formOf, problemsOf, sumOf } from "../src/books/values";
import { can } from "../src/permissions";

const en = bookTexts.translate("en"), es = bookTexts.translate("es");

it("every field of every list has its words", () => {
  for (const book of Object.values(BOOKS)) {
    for (const f of book.fields) expect(fieldLabel(es, book.id, f.name), `${book.id}.${f.name}`).toBeTruthy();
    for (const name of [...book.columns, ...book.filters, ...(book.searchLinks ?? [])]) {
      expect(book.fields.some((f) => f.name === name), `${book.id}.${name}`).toBe(true);
    }
  }
});

it("an edit sends only what changed, and empties what was emptied", () => {
  const book = BOOKS.contacts;
  const before = formOf(book, {
    objectId: "c1",
    name: "Eva",
    email: "eva@x.test",
    phone: "1",
    tags: ["a"],
    account: { className: "Account", objectId: "a1" },
  });
  expect(bodyOf(book, { ...before }, before)).toEqual({});
  expect(bodyOf(book, { ...before, phone: " ", title: "Buyer", account: null, tags: "a, b, b" }, before)).toEqual({
    phone: null,
    title: "Buyer",
    accountId: null,
    tags: ["a", "b"],
  });
});

it("a new order asks for whole lines and sends no field Zenith keeps", () => {
  const book = BOOKS.orders;
  const form = { ...formOf(book), type: "purchase", vendor: "s1", account: "left from before", currency: "EUR" };
  expect(problemsOf(book, form, true, en)).toHaveProperty("items");
  const ready = { ...form, items: [{ ...emptyLine(), productId: "p1", qty: 2, price: 3 }] };
  expect(problemsOf(book, ready, true, en)).toEqual({});
  expect(bodyOf(book, ready)).toEqual({
    type: "purchase",
    vendorId: "s1",
    currency: "EUR",
    items: [{ productId: "p1", qty: 2, price: 3, tax: 0 }],
  });
  expect(sumOf([{ ...emptyLine(), qty: 2, price: 50, tax: 21 }])).toEqual({ subtotal: 100, tax: 21, total: 121 });
});

it("units go to another warehouse only if they are there, and with a reason", () => {
  const place = (objectId: string, quantity: number): Place => ({
    warehouse: { className: "Warehouse", objectId },
    warehouseName: objectId,
    status: "active",
    isDefault: objectId === "main",
    quantity,
  });
  const places = [place("main", 5), place("shop", 0)];
  const good = { from: "main", to: "shop", units: 5, reason: "Restock" };
  expect(transferProblems(good, places)).toEqual({});
  expect(transferProblems({ ...good, units: 5.5 }, places)).toEqual({ units: "tooManyThere" });
  expect(transferProblems({ ...good, to: "main" }, places)).toEqual({ to: "sameWarehouse" });
  expect(transferProblems({ from: "", to: "", units: null, reason: " " }, places)).toEqual({
    from: "requiredField",
    to: "requiredField",
    units: "requiredField",
    reason: "requiredField",
  });
  for (const m of MOVEMENTS) for (const t of [en, es]) expect(t(`mv_${m}`)).toBeTruthy();
});

it("the warehouses in use include the main one, that has no state written", async () => {
  const ask = { zenith: null as never, permissions: ["erp:read"], me: "u" };
  expect(await whereOf(BOOKS.warehouses, { q: "", filters: { status: "active" } }, ask)).toEqual({ status: { $ne: "inactive" } });
  expect(await whereOf(BOOKS.warehouses, { q: "", filters: { status: "inactive" } }, ask)).toEqual({ status: "inactive" });
});

it("a day stays the day that was written", () => {
  const body = bodyOf(BOOKS.deals, { ...formOf(BOOKS.deals), title: "x", closeDate: "2026-12-31" });
  expect(body.closeDate).toBe("2026-12-31T12:00:00.000Z");
  expect(formOf(BOOKS.deals, { objectId: "d", closeDate: body.closeDate }).closeDate).toBe("2026-12-31");
});

it("a file is read in either language, and each bad row is told apart", () => {
  const plan = planImport(
    BOOKS.products,
    "Nombre;Referencia;Precio de venta;Existencias;Color\nTornillo;T-1;2,50;10;gris\nTuerca;;x;1;\n'=1+1;T-3;1;;\n",
    es,
  );
  expect(plan.rows).toEqual([
    { row: 2, body: { name: "Tornillo", sku: "T-1", salePrice: 2.5, stockQty: 10 } },
    { row: 4, body: { name: "=1+1", sku: "T-3", salePrice: 1 } },
  ]);
  expect(plan.ignored).toEqual(["Color"]);
  expect(plan.problems.map((p) => [p.row, p.column])).toEqual([[3, "Referencia"], [3, "Precio de venta"]]);
  expect(planImport(BOOKS.products, "Name\nx", en).missing).toBe("Reference");
});

it("a search finds what was typed as it is, also by the name of what is linked", async () => {
  const asked: unknown[] = [];
  const zenith = {
    call: (route: string, o: { query: { where: string } }) => {
      asked.push([route, JSON.parse(o.query.where)]);
      return Promise.resolve({ results: [{ objectId: "c1" }] });
    },
  };
  const where = await whereOf(BOOKS.leads, { q: "a.b(", filters: { stage: "new", owner: "me" } }, {
    zenith: zenith as never,
    permissions: ["crm:read"],
    me: "u1",
  });
  expect(asked).toEqual([["/admin/crm/contacts", {
    $or: ["name", "email", "phone", "tags"].map((f) => ({ [f]: { $regex: "a\\.b\\(", $options: "i" } })),
  }]]);
  expect(where).toEqual({
    $and: [{ stage: "new" }, { "owner.objectId": "u1" }, { $or: [{ "contact.objectId": { $in: ["c1"] } }] }],
  });
});

it("a search by the name of what is linked tells when it does not follow them all", async () => {
  let cuts = 0;
  const search = (n: number) =>
    whereOf(BOOKS.leads, { q: "eva", filters: {} }, {
      zenith: { call: () => Promise.resolve({ results: Array.from({ length: n }, (_, i) => ({ objectId: `c${i}` })) }) } as never,
      permissions: ["crm:read"],
      me: "u1",
      onCut: () => cuts++,
    });
  await search(LINKED);
  expect(cuts).toBe(0);
  const where = await search(LINKED + 1) as { $or: [{ "contact.objectId": { $in: string[] } }] };
  expect(cuts).toBe(1);
  expect(where.$or[0]["contact.objectId"].$in).toHaveLength(LINKED);
});

it("a pattern does not open the employees", () => {
  expect(can(["*:read"], "employees:read")).toBe(false);
  expect(can(["employees:*"], "employees:read")).toBe(true);
  expect(can(["*"], "employees:manage")).toBe(true);
});
