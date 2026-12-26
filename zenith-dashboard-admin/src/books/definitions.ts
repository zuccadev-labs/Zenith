/**
 * Every list of the business: what each record has, how it is shown and what may be written. The screens are drawn
 * from here; Zenith checks each write again.
 */
import type { IconName } from "@zuccadev-labs/zuix/zicon/core";

export type BookId =
  | "deals"
  | "contacts"
  | "accounts"
  | "leads"
  | "activities"
  | "products"
  | "warehouses"
  | "suppliers"
  | "orders"
  | "invoices"
  | "employees";

export type Kind =
  | "text"
  | "email"
  | "tel"
  | "url"
  | "long"
  | "money"
  | "number"
  | "day"
  | "moment"
  | "choice"
  | "tags"
  | "currency"
  | "link"
  | "owner"
  /** What an order carries, and what an invoice charges. */
  | "items"
  | "lines";

export interface Field {
  name: string;
  kind: Kind;
  required?: boolean;
  /** The values of a `choice`. */
  choices?: readonly string[];
  /** The list a `link` points at. */
  to?: BookId;
  /** Zenith writes it: it is shown and never asked for. */
  fixed?: boolean;
  /** Only asked for when it is created. */
  once?: boolean;
  /** Zenith takes an empty text for it, not nothing. */
  neverNull?: boolean;
  max?: number;
  /** Only with this value of another field. */
  when?: readonly [field: string, value: string];
  /** What a new record starts with. */
  start?: string | number;
}

export interface Book {
  id: BookId;
  icon: IconName;
  area: "crm" | "erp" | "employees";
  /** The piece of Zenith it needs. */
  piece: "crm" | "erp";
  /** Its class in Zenith, that names it in the answers. */
  className: string;
  /** What names a record. */
  title: string;
  fields: readonly Field[];
  /** The columns of the list after the title. */
  columns: readonly string[];
  search: readonly string[];
  /** Links whose names are searched too. */
  searchLinks?: readonly string[];
  /** Choices offered as filters. */
  filters: readonly string[];
  order: string;
  canDelete: boolean;
  /** Whether records come in from a CSV file. */
  imports: boolean;
}

const LEAD_STAGES = ["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost"];
export const DEAL_STAGES = ["qualified", "proposal", "negotiation", "won", "lost"];
const owner: Field = { name: "owner", kind: "owner" };
const notes: Field = { name: "notes", kind: "long", max: 10_000 };
const currency: Field = { name: "currency", kind: "currency", neverNull: true };
const totals: Field[] = ["subtotal", "tax", "total"].map((name) => ({ name, kind: "money", fixed: true }));
const created: Field = { name: "createdAt", kind: "day", fixed: true };

const LIST: readonly Book[] = [
  {
    id: "deals",
    icon: "trophy",
    area: "crm",
    piece: "crm",
    className: "Deal",
    title: "title",
    fields: [
      { name: "title", kind: "text", required: true, max: 200 },
      { name: "stage", kind: "choice", required: true, choices: DEAL_STAGES, start: "proposal" },
      { name: "amount", kind: "money" },
      currency,
      { name: "account", kind: "link", to: "accounts" },
      { name: "contact", kind: "link", to: "contacts" },
      { name: "closeDate", kind: "day" },
      owner,
      created,
    ],
    columns: ["stage", "amount", "account", "closeDate", "owner"],
    search: ["title"],
    searchLinks: ["account", "contact"],
    filters: ["stage"],
    order: "-createdAt",
    canDelete: true,
    imports: true,
  },
  {
    id: "contacts",
    icon: "identification",
    area: "crm",
    piece: "crm",
    className: "Contact",
    title: "name",
    fields: [
      { name: "name", kind: "text", required: true, max: 200 },
      { name: "email", kind: "email", required: true, max: 320 },
      { name: "phone", kind: "tel", max: 64 },
      { name: "account", kind: "link", to: "accounts" },
      { name: "title", kind: "text", max: 200 },
      { name: "source", kind: "choice", choices: ["manual", "web", "import", "referral", "campaign"] },
      { name: "tags", kind: "tags" },
      notes,
      owner,
      { name: "score", kind: "number", fixed: true },
      created,
    ],
    columns: ["account", "title", "email", "phone", "owner"],
    search: ["name", "email", "phone", "tags"],
    searchLinks: ["account"],
    filters: ["source"],
    order: "name",
    canDelete: true,
    imports: true,
  },
  {
    id: "accounts",
    icon: "building-office",
    area: "crm",
    piece: "crm",
    className: "Account",
    title: "name",
    fields: [
      { name: "name", kind: "text", required: true, max: 200 },
      { name: "industry", kind: "text", max: 200 },
      { name: "taxId", kind: "text", max: 64 },
      { name: "email", kind: "email", max: 320 },
      { name: "phone", kind: "tel", max: 64 },
      { name: "website", kind: "url", max: 500 },
      { name: "address", kind: "text", max: 500 },
      { name: "size", kind: "number" },
      notes,
      owner,
      created,
    ],
    columns: ["industry", "email", "phone", "owner"],
    search: ["name", "industry", "taxId", "email"],
    filters: [],
    order: "name",
    canDelete: true,
    imports: true,
  },
  {
    id: "leads",
    icon: "user-plus",
    area: "crm",
    piece: "crm",
    className: "Lead",
    title: "contact",
    fields: [
      { name: "contact", kind: "link", to: "contacts", required: true },
      { name: "stage", kind: "choice", choices: LEAD_STAGES, start: "new" },
      { name: "value", kind: "money" },
      currency,
      { name: "closeDate", kind: "day" },
      { name: "lostReason", kind: "text", max: 1000, when: ["stage", "lost"] },
      owner,
      { name: "score", kind: "number", fixed: true },
      created,
    ],
    columns: ["stage", "value", "score", "closeDate", "owner"],
    search: [],
    searchLinks: ["contact"],
    filters: ["stage"],
    order: "-createdAt",
    canDelete: true,
    imports: false,
  },
  {
    id: "activities",
    icon: "calendar-days",
    area: "crm",
    piece: "crm",
    className: "Activity",
    title: "subject",
    fields: [
      { name: "type", kind: "choice", required: true, choices: ["call", "email", "meeting", "task", "note"], start: "call" },
      { name: "subject", kind: "text", required: true, max: 200 },
      { name: "notes", kind: "long", max: 10_000, neverNull: true },
      { name: "date", kind: "moment" },
      { name: "dueAt", kind: "moment" },
      { name: "completedAt", kind: "moment" },
      { name: "outcome", kind: "text", max: 200 },
      { name: "account", kind: "link", to: "accounts", once: true },
      { name: "contact", kind: "link", to: "contacts", once: true },
      { name: "deal", kind: "link", to: "deals", once: true },
      owner,
    ],
    columns: ["type", "date", "dueAt", "account", "contact", "owner"],
    search: ["subject", "notes"],
    searchLinks: ["account", "contact", "deal"],
    filters: ["type"],
    order: "-date",
    canDelete: true,
    imports: false,
  },
  {
    id: "products",
    icon: "cube",
    area: "erp",
    piece: "erp",
    className: "Product",
    title: "name",
    fields: [
      { name: "name", kind: "text", required: true, max: 200 },
      { name: "sku", kind: "text", required: true, max: 100 },
      { name: "salePrice", kind: "money", required: true },
      { name: "costPrice", kind: "money" },
      { name: "stockQty", kind: "number", once: true },
      { name: "minStockQty", kind: "number" },
      { name: "unit", kind: "text", max: 40, neverNull: true },
      { name: "category", kind: "text", max: 100, neverNull: true },
      { name: "barcode", kind: "text", max: 100 },
      { name: "description", kind: "long", max: 5000 },
      created,
    ],
    columns: ["sku", "category", "salePrice", "stockQty"],
    search: ["name", "sku", "category", "barcode"],
    filters: [],
    order: "name",
    canDelete: true,
    imports: true,
  },
  {
    id: "warehouses",
    icon: "inbox-stack",
    area: "erp",
    piece: "erp",
    className: "Warehouse",
    title: "name",
    fields: [
      { name: "name", kind: "text", required: true, max: 200 },
      { name: "code", kind: "text", max: 40 },
      { name: "address", kind: "text", max: 500 },
      // It changes with a step of its own, that says what it does.
      { name: "status", kind: "choice", choices: ["active", "inactive"], fixed: true },
      created,
    ],
    columns: ["code", "address", "status"],
    search: ["name", "code", "address"],
    filters: ["status"],
    order: "createdAt",
    canDelete: false,
    imports: false,
  },
  {
    id: "orders",
    icon: "shopping-cart",
    area: "erp",
    piece: "erp",
    className: "ErpOrder",
    title: "number",
    fields: [
      { name: "number", kind: "text", fixed: true },
      { name: "type", kind: "choice", required: true, choices: ["sale", "purchase"], once: true, start: "sale" },
      { name: "status", kind: "choice", choices: ["draft", "approved", "fulfilling", "fulfilled", "cancelled"], fixed: true },
      { name: "account", kind: "link", to: "accounts", when: ["type", "sale"] },
      { name: "vendor", kind: "link", to: "suppliers", when: ["type", "purchase"] },
      { name: "warehouse", kind: "link", to: "warehouses" },
      { name: "items", kind: "items", required: true },
      currency,
      { name: "expectedAt", kind: "day" },
      notes,
      ...totals,
      created,
    ],
    columns: ["type", "status", "account", "vendor", "total", "createdAt"],
    search: ["number", "notes"],
    searchLinks: ["account", "vendor"],
    filters: ["type", "status"],
    order: "-createdAt",
    canDelete: false,
    imports: false,
  },
  {
    id: "invoices",
    icon: "document-text",
    area: "erp",
    piece: "erp",
    className: "Invoice",
    title: "number",
    fields: [
      { name: "number", kind: "text", fixed: true },
      { name: "status", kind: "choice", choices: ["draft", "sent", "overdue", "paid", "cancelled"], fixed: true },
      { name: "account", kind: "link", to: "accounts", required: true },
      { name: "order", kind: "link", to: "orders" },
      { name: "lines", kind: "lines", required: true },
      currency,
      { name: "dueDate", kind: "day" },
      notes,
      ...totals,
      ...["paidAmount", "refundedAmount", "pendingAmount"].map((name): Field => ({ name, kind: "money", fixed: true })),
      { name: "paidAt", kind: "day", fixed: true },
      created,
    ],
    columns: ["status", "account", "total", "pendingAmount", "dueDate", "createdAt"],
    search: ["number", "notes"],
    searchLinks: ["account"],
    filters: ["status"],
    order: "-createdAt",
    canDelete: false,
    imports: false,
  },
  {
    id: "suppliers",
    icon: "truck",
    area: "erp",
    piece: "erp",
    className: "Supplier",
    title: "name",
    fields: [
      { name: "name", kind: "text", required: true, max: 200 },
      { name: "contactName", kind: "text", max: 200 },
      { name: "email", kind: "email", max: 320 },
      { name: "phone", kind: "tel", max: 64 },
      { name: "address", kind: "text", max: 500 },
      { name: "taxId", kind: "text", max: 64 },
      { name: "status", kind: "choice", choices: ["active", "inactive"], start: "active" },
      notes,
      created,
    ],
    columns: ["contactName", "email", "phone", "status"],
    search: ["name", "contactName", "email", "taxId"],
    filters: ["status"],
    order: "name",
    canDelete: true,
    imports: true,
  },
  {
    id: "employees",
    icon: "briefcase",
    area: "employees",
    piece: "erp",
    className: "Employee",
    title: "name",
    fields: [
      { name: "name", kind: "text", required: true, max: 200 },
      { name: "email", kind: "email", required: true, max: 320 },
      { name: "role", kind: "text", required: true, max: 200 },
      { name: "department", kind: "text", required: true, max: 200 },
      { name: "salary", kind: "money", required: true },
      currency,
      { name: "startDate", kind: "day", required: true },
      { name: "status", kind: "choice", choices: ["active", "inactive", "terminated"], start: "active" },
    ],
    columns: ["role", "department", "salary", "startDate", "status"],
    search: ["name", "email", "role", "department"],
    filters: ["status"],
    order: "name",
    canDelete: false,
    imports: true,
  },
];

export const BOOKS = Object.fromEntries(LIST.map((b) => [b.id, b])) as unknown as Record<BookId, Book>;
export const isBook = (id: string): id is BookId => Object.hasOwn(BOOKS, id);
export const fieldOf = (book: Book, name: string): Field => book.fields.find((f) => f.name === name)!;
/** Where its records are in Zenith. */
export const routeOf = (book: Book, id?: string): string =>
  `/admin/${book.piece}/${book.id}${id === undefined ? "" : `/${encodeURIComponent(id)}`}`;
/** An employee's status is Zenith's own when they are hired. */
export const asksFor = (book: Book, f: Field, creating: boolean): boolean =>
  !f.fixed && !(f.once && !creating) && !(creating && book.id === "employees" && f.name === "status");
