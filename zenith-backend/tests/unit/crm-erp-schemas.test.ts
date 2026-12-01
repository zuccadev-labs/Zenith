/**
 * The CRM and ERP traits create their objects with their own class definitions (CRM_SCHEMAS, ERP_SCHEMAS): the
 * defaults are applied and a missing required field is a 142. Before, the definitions were registered nowhere and
 * the objects went out without their defaults.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { fakeDb } from "./_fake_db.ts";
import { CRMTrait } from "../../src/traits/crm/crm.trait.ts";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";

const MASTER = { master: true, user: { objectId: "boss" } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function bootCrm() {
  const db = fakeDb();
  const { crm } = (CRMTrait as any).create({ traits: { db } });
  return { db, crm };
}

function bootErp() {
  const db = fakeDb();
  const { erp } = (ERPTrait as any).create({ traits: { db } });
  return { db, erp };
}

Deno.test("CRM: contacts, leads and deals get their defaults; the activity stream too", async () => {
  const { db, crm } = bootCrm();
  const contact = await crm.createContact({ name: "Ana", email: "ana@example.com" }, MASTER);
  assertEquals([contact.tags, contact.source, contact.score], [[], "manual", 0]);
  await sleep(10);
  const activity = db.rows.Activity?.[0];
  assertEquals([activity?.type, activity?.notes], ["system", ""]);

  const lead = await crm.createLead({ contactId: contact.objectId }, MASTER);
  assertEquals([lead.stage, lead.value, lead.currency, lead.probability, lead.score], [
    "new",
    0,
    "USD",
    10,
    0,
  ]);
  const deal = await crm.createDeal({ title: "Big", stage: "proposal" }, MASTER);
  assertEquals([deal.pipeline, deal.amount, deal.currency], ["default", 0, "USD"]);
});

Deno.test("ERP: products and employees get their defaults; a missing required field is a 142", async () => {
  const { erp } = bootErp();
  const product = await erp.createProduct({ sku: "A1", name: "Pen", salePrice: 2 }, MASTER);
  assertEquals(
    [product.costPrice, product.stockQty, product.minStockQty, product.category, product.unit],
    [0, 0, 0, "general", "unit"],
  );
  const employee = await erp.createEmployee({
    name: "Bob",
    email: "bob@example.com",
    role: "dev",
    department: "it",
    salary: 1,
    startDate: "2026-01-01",
  }, MASTER);
  assertEquals([employee.currency, employee.status], ["USD", "active"]);
  const invoice = await erp.createInvoice({
    customer: { __type: "Pointer", className: "_User", objectId: "c1" },
    lines: [{ description: "x", qty: 1, price: 1 }],
  }, MASTER);
  assertEquals([invoice.subtotal, invoice.tax, invoice.total, invoice.status], [0, 0, 0, "draft"]);
  const err = await assertRejects(
    () => erp.createProduct({ sku: "A2", name: "Pen", salePrice: null }, MASTER),
    ZenithError,
  );
  assertEquals(err.code, 142);
});
