/**
 * Enterprise CRM Trait — CRUD completo para los módulos de negocio CRM.
 *
 * Patrón: idéntico a RestCrudTrait. Define una `traitApi` interna que encapsula
 * toda la lógica de negocio (Smart DB Routing, Pointers, ACL, Cloud hooks),
 * y luego las rutas HTTP consumen esa API sin duplicar lógica.
 *
 * Smart DB Routing:
 *   - Contact, Lead, Deal, Account, Pipeline, Campaign → MongoDB (documentos)
 *   - Activity                                         → ScyllaDB (stream de eventos)
 *   - CRM_Insight                                      → VectorDB (embeddings IA / RAG)
 */
import { closedAt } from "./deal-closing.ts";
import {
  describeAnswers,
  describeBodies,
  listOf,
  object,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { randomHex } from "../../core/crypto.ts";
import { applyFields } from "../../core/cloud-schema.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import {
  defineTraitClasses,
  errRes,
  isDuplicate,
  jsonRes,
  pathParams,
  queryParams,
} from "../../core/trait-utils.ts";
import {
  type Access,
  accessOf,
  canWrite,
  checkWorkspace,
  isOwner,
  isTeam,
  listQuery,
  readOnlyRules,
  readQuery,
  recordAcl,
  recordFor,
  shownTo,
} from "../rest/owned-records.ts";
import { checkReadOnlyFields } from "../../security/read-only.ts";
import { aclBackfillMigration, aclFor, userIdOf } from "../rest/owned-records-migration.ts";

// ─── Schemas CRM (fuente de verdad única, registrados al crear el Trait) ───────

/** Definición completa de schemas CRM con Smart DB Routing hints */
export const CRM_SCHEMAS = {
  Contact: {
    fields: {
      name: { type: "String", required: true },
      email: { type: "String", required: true },
      phone: { type: "String" },
      company: { type: "String" },
      account: { type: "Pointer", targetClass: "Account" },
      title: { type: "String" },
      tags: { type: "Array", defaultValue: [] },
      source: { type: "String", defaultValue: "manual" }, // manual|web|import|referral|campaign
      score: { type: "Number", defaultValue: 0 },
      notes: { type: "String" },
      owner: { type: "Pointer", targetClass: "_User" },
    },
    options: {}, // MongoDB (default)
  },
  Lead: {
    fields: {
      contact: { type: "Pointer", targetClass: "Contact", required: true },
      owner: { type: "Pointer", targetClass: "_User", required: true },
      stage: { type: "String", defaultValue: "new" }, // new|contacted|qualified|proposal|negotiation|won|lost
      value: { type: "Number", defaultValue: 0 },
      currency: { type: "String", defaultValue: "USD" },
      probability: { type: "Number", defaultValue: 10 }, // 0-100
      closeDate: { type: "Date" },
      lostReason: { type: "String" },
      score: { type: "Number", defaultValue: 0 },
    },
    options: {},
  },
  Deal: {
    fields: {
      title: { type: "String", required: true },
      contacts: { type: "Relation", targetClass: "Contact" },
      contact: { type: "Pointer", targetClass: "Contact" }, // the one to talk to
      account: { type: "Pointer", targetClass: "Account" },
      owner: { type: "Pointer", targetClass: "_User", required: true },
      pipeline: { type: "String", defaultValue: "default" },
      stage: { type: "String", required: true },
      amount: { type: "Number", defaultValue: 0 },
      currency: { type: "String", defaultValue: "USD" },
      closeDate: { type: "Date" },
      wonAt: { type: "Date" },
      lostAt: { type: "Date" },
    },
    options: {},
  },
  Account: {
    fields: {
      name: { type: "String", required: true },
      industry: { type: "String" },
      size: { type: "Number" },
      revenue: { type: "Number" },
      website: { type: "String" },
      email: { type: "String" },
      phone: { type: "String" },
      address: { type: "String" },
      taxId: { type: "String" },
      notes: { type: "String" },
      contacts: { type: "Relation", targetClass: "Contact" },
      owner: { type: "Pointer", targetClass: "_User" },
    },
    options: {},
  },
  Pipeline: {
    fields: {
      name: { type: "String", required: true },
      stages: { type: "Array" }, // [{name, probability, order}]
      isDefault: { type: "Boolean", defaultValue: false },
      owner: { type: "Pointer", targetClass: "_User" },
    },
    options: {},
  },
  Campaign: {
    fields: {
      name: { type: "String", required: true },
      type: { type: "String", defaultValue: "email" }, // email|sms|push|social
      status: { type: "String", defaultValue: "draft" }, // draft|active|paused|completed
      audience: { type: "Array", defaultValue: [] },
      startDate: { type: "Date" },
      endDate: { type: "Date" },
      metrics: { type: "Object", defaultValue: { sent: 0, opened: 0, clicked: 0, converted: 0 } },
    },
    options: {},
  },
  // ── Stream de Eventos → ScyllaDB (Time-Series) ──────────────────────────────
  Activity: {
    fields: {
      type: { type: "String", required: true }, // call|email|meeting|task|note|system
      subject: { type: "String", required: true },
      contact: { type: "Pointer", targetClass: "Contact" },
      lead: { type: "Pointer", targetClass: "Lead" },
      deal: { type: "Pointer", targetClass: "Deal" },
      account: { type: "Pointer", targetClass: "Account" },
      owner: { type: "Pointer", targetClass: "_User" },
      date: { type: "Date" }, // when it happened (the system activities set it)
      dueAt: { type: "Date" },
      completedAt: { type: "Date" },
      notes: { type: "String", defaultValue: "" },
      outcome: { type: "String" }, // completed|no_answer|deal_won|deal_lost
    },
    options: { "x-database": "scylla" }, // Smart Routing → ScyllaDB
  },
  // ── Embeddings IA → VectorDB (Qdrant/Milvus) ────────────────────────────────
  CRM_Insight: {
    fields: {
      entityId: { type: "String", required: true },
      entityType: { type: "String", required: true }, // Contact|Lead|Deal
      vector_data: { type: "Array", required: true },
      sentiment: { type: "String" },
      summary: { type: "String" },
    },
    options: { "x-database": "vector" }, // Smart Routing → VectorDB
  },
} as const;

// ─── Who may write what ───────────────────────────────────────────────────────

const ACL_FIELD = { type: "json", maxBytes: 16 * 1024 } as const;
const WORKSPACE_FIELD = { type: "string", max: 64, nullable: true } as const;
const ID_FIELD = { type: "string", max: 64, nullable: true } as const;
const MONEY = { type: "number", min: 0, nullable: true } as const;
const CURRENCY = { type: "string", max: 8 } as const;

/**
 * The fields a user may write on each CRM class. The server sets `owner` (the session user), the `ACL` the owner
 * always keeps, `score` (lead scoring), `wonAt`/`lostAt` and the timestamps.
 */
export const CRM_RULES: Record<CrmClass, FieldRules> = {
  Contact: {
    name: { type: "string", max: 200 },
    email: { type: "string", max: 320 },
    phone: { type: "string", max: 64, nullable: true },
    company: { type: "string", max: 200, nullable: true },
    accountId: ID_FIELD,
    title: { type: "string", max: 200, nullable: true },
    tags: { type: "strings", max: 50, maxLength: 100 },
    source: { type: "enum", values: ["manual", "web", "import", "referral", "campaign"] },
    notes: { type: "string", max: 10_000, nullable: true },
    workspaceId: WORKSPACE_FIELD,
    ACL: ACL_FIELD,
  },
  Lead: {
    contactId: { type: "string", max: 64 },
    stage: {
      type: "enum",
      values: ["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost"],
    },
    value: MONEY,
    currency: CURRENCY,
    probability: { type: "number", min: 0, max: 100 },
    closeDate: { type: "date", nullable: true },
    lostReason: { type: "string", max: 1000, nullable: true },
    workspaceId: WORKSPACE_FIELD,
    ACL: ACL_FIELD,
  },
  Deal: {
    title: { type: "string", max: 200 },
    stage: { type: "string", max: 64 },
    pipeline: { type: "string", max: 64 },
    amount: MONEY,
    currency: CURRENCY,
    closeDate: { type: "date", nullable: true },
    contactId: ID_FIELD,
    accountId: ID_FIELD,
    workspaceId: WORKSPACE_FIELD,
    ACL: ACL_FIELD,
  },
  Account: {
    name: { type: "string", max: 200 },
    industry: { type: "string", max: 200, nullable: true },
    size: { type: "number", min: 0, integer: true, nullable: true },
    revenue: MONEY,
    website: { type: "string", max: 500, nullable: true },
    email: { type: "string", max: 320, nullable: true },
    phone: { type: "string", max: 64, nullable: true },
    address: { type: "string", max: 500, nullable: true },
    taxId: { type: "string", max: 64, nullable: true },
    notes: { type: "string", max: 10_000, nullable: true },
    workspaceId: WORKSPACE_FIELD,
    ACL: ACL_FIELD,
  },
  Activity: {
    type: { type: "enum", values: ["call", "email", "meeting", "task", "note"] },
    subject: { type: "string", max: 200 },
    notes: { type: "string", max: 10_000 },
    date: { type: "date", nullable: true },
    dueAt: { type: "date", nullable: true },
    completedAt: { type: "date", nullable: true },
    outcome: { type: "string", max: 200, nullable: true },
    contactId: ID_FIELD,
    leadId: ID_FIELD,
    dealId: ID_FIELD,
    accountId: ID_FIELD,
  },
};

/** The body fields that name another record: what class it is, and the pointer the record keeps. */
const LINKS: Record<string, { field: string; className: CrmClass }> = {
  contactId: { field: "contact", className: "Contact" },
  accountId: { field: "account", className: "Account" },
  leadId: { field: "lead", className: "Lead" },
  dealId: { field: "deal", className: "Deal" },
};

/** The master key may also name the owner and write the derived fields. */
const CRM_MASTER_RULES: Record<CrmClass, FieldRules> = {
  Contact: { ...CRM_RULES.Contact, ownerId: ID_FIELD, score: { type: "number" } },
  Lead: { ...CRM_RULES.Lead, ownerId: ID_FIELD, score: { type: "number" } },
  Deal: {
    ...CRM_RULES.Deal,
    ownerId: ID_FIELD,
    wonAt: { type: "date", nullable: true },
    lostAt: { type: "date", nullable: true },
  },
  Account: { ...CRM_RULES.Account, ownerId: ID_FIELD },
  Activity: { ...CRM_RULES.Activity, ownerId: ID_FIELD, ACL: ACL_FIELD },
};

/**
 * The operator's team, through `/admin/crm` (the admin piece checked the permission): a user's fields, and who owns
 * the record. Who sees it besides the team (`ACL`, `workspaceId`) stays its owner's to say.
 */
export const CRM_TEAM_RULES = Object.fromEntries(
  Object.entries(CRM_RULES).map(([cls, { ACL: _a, workspaceId: _w, ...rules }]) => [
    cls,
    { ...rules, ownerId: { type: "string", max: 64 } },
  ]),
) as unknown as Record<CrmClass, FieldRules>;

export const CRM_REQUIRED: Record<CrmClass, string[]> = {
  Contact: ["name", "email"],
  Lead: ["contactId"],
  Deal: ["title", "stage"],
  Account: ["name"],
  Activity: ["type", "subject"],
};

/** What a user may send to convert a lead. */
const CONVERT_RULES: FieldRules = {
  dealTitle: { type: "string", max: 200 },
  amount: MONEY,
  pipeline: { type: "string", max: 64 },
  stage: { type: "string", max: 64 },
  closeDate: { type: "date", nullable: true },
};

type CrmClass = "Contact" | "Lead" | "Deal" | "Account" | "Activity";

/**
 * Old CRM records get an ACL from their `owner` (read and write); a record without an owner stays the master
 * key's. Registered when the migration trait is composed.
 */
export const crmOwnerAclMigration = aclBackfillMigration(
  "crm_001_owner_acl",
  "CRM",
  () =>
    ["Contact", "Lead", "Deal", "Account", "Activity"].map((className) => ({
      className,
      aclOf: (doc: Record<string, any>) => aclFor([userIdOf(doc, "owner")]),
    })),
);

const LEAD_STAGE_SCORE: Record<string, number> = {
  new: 10,
  contacted: 25,
  qualified: 50,
  proposal: 70,
  negotiation: 85,
  won: 100,
  lost: 0,
};

// ─── Trait Principal ──────────────────────────────────────────────────────────

/** The order of the stages in the pipeline summary; one a project made up comes after. */
const DEAL_STAGES = ["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost"];
/** Most deals of each stage that the pipeline summary brings. */
const DEALS_PER_STAGE = 100;
type Totals = Map<string, number>;
interface DealSum {
  stage: string;
  currency?: string | null;
  count: number;
  amount: number;
}

/**
 * CRM trait: contacts, leads, deals, accounts, pipelines and campaigns, with lead qualification
 * and conversion, under `/zen/crm/*`. Documents go to the main database and activities to the
 * event store.
 *
 * @barrits-trait ZenithCRMTrait
 * @barrits-summary ZenithCRMTrait
 * @barrits-provides crm_routes, crm
 * @barrits-consumes acl, cloud, db, telemetry
 * @barrits-tags uses:events, uses:schema, uses:migrations, uses:vectordb
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const CRMTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCRMTrait",
  provides: ["crm_routes", "crm"],
  consumes: ["acl", "cloud", "db", "telemetry"],
  tags: ["uses:events", "uses:schema", "uses:migrations", "uses:vectordb"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Enterprise CRM: CRUD completo (Contact, Lead, Deal, Account, Pipeline, Campaign), Smart DB Routing (Mongo/Scylla/VectorDB), AI Insights, y Cloud Code hooks.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    /** Creates with the class definition of CRM_SCHEMAS: its defaults, and its required fields (142). */
    const createDoc = (className: keyof typeof CRM_SCHEMAS, doc: Record<string, any>) =>
      Promise.resolve().then(() =>
        db.create(className, applyFields(className, CRM_SCHEMAS[className].fields as any, doc))
      );
    const cloud = deps.traits["cloud"];
    const rulesFor = (cls: string, ctx: any) => readOnlyRules(deps.traits["schema"], cls, ctx);
    const events = deps.traits["events"];
    const obs = deps.traits["telemetry"];

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithCRMTrait", CRM_SCHEMAS, {
      Contact: ["email", "workspaceId"],
      Lead: ["email", "contact.email", "workspaceId"],
      Account: ["email", "workspaceId"],
      Deal: ["stage", "workspaceId"],
      Activity: [
        "lead.objectId",
        "contact.objectId",
        "deal.objectId",
        "account.objectId",
        "workspaceId",
      ],
    });
    // Records written before the routes were open to users get an ACL from their owner.
    deps.traits["migrations"]?.register?.(crmOwnerAclMigration);

    // ── Who may do what ───────────────────────────────────────────────────────
    // Routes are open to signed-in users (access user, no scope: an API key is a service, not an owner). Each
    // Contact, Lead, Deal, Account and Activity carries an ACL the server writes: its owner (the session user) reads and writes it,
    // and the owner may add users and roles, or share it to a workspace where it is an active member that can
    // write (admin or member). Members of that workspace read it; admins and members change it. Only the owner
    // (or the master key) changes the ACL, the workspace or the owner. A record without an ACL is the master
    // key's. A record the caller may not read is a 404.

    const ownerPtr = (id: string) => ({ __type: "Pointer", className: "_User", objectId: id });
    const ownerIdOf = (doc: any): string | null => userIdOf(doc ?? {}, "owner") ?? null;

    /** The client fields of a write to `cls`, checked against its allowlist. */
    const fieldsOf = (cls: CrmClass, body: unknown, a: Access, ctx: any, creating: boolean) =>
      pickFields(
        body,
        isTeam(ctx)
          ? CRM_TEAM_RULES[cls]
          : a.caller.master
          ? CRM_MASTER_RULES[cls]
          : CRM_RULES[cls],
        creating ? CRM_REQUIRED[cls] : [],
      );

    /**
     * The `…Id` fields of a write as the pointers the record keeps, each to a record the caller may read (the master
     * key: any id). Returns the records they name.
     */
    const link = async (data: Record<string, any>, a: Access, ctx: any) => {
      const named: Record<string, any>[] = [];
      for (const [name, { field, className }] of Object.entries(LINKS)) {
        const id = data[name];
        if (id === undefined) continue;
        delete data[name];
        if (!id) {
          data[field] = null;
          continue;
        }
        if (!a.caller.master || isTeam(ctx)) named.push(await recordFor(db, className, id, a, "r"));
        data[field] = { __type: "Pointer", className, objectId: id };
      }
      return named;
    };

    /** The team gives a record to somebody who has an account. */
    const checkOwner = async (ownerId: unknown, ctx: any) => {
      if (typeof ownerId !== "string" || !isTeam(ctx)) return;
      if (!(await db.read("_User", ownerId))) throw ZenithErrors.notFound("_User", ownerId);
    };

    /** `owner`, `ACL` and `workspaceId` of a new record. */
    const ownership = (cls: CrmClass, data: Record<string, any>, a: Access, ctx: any) => {
      const { ACL: requested, workspaceId, ownerId, ...rest } = data;
      const owner = a.caller.master
        ? (ownerId ?? (ctx?.user?.objectId ? String(ctx.user.objectId) : null))
        : a.caller.user!.objectId;
      if (!owner && !["Contact", "Account", "Activity"].includes(cls)) {
        throw ZenithErrors.validationFailed(`owner is required in a ${cls}.`);
      }
      checkWorkspace(a, workspaceId);
      return {
        rest,
        set: {
          ...(owner ? { owner: ownerPtr(owner) } : {}),
          ACL: recordAcl(a, owner, requested),
          ...(workspaceId ? { workspaceId } : {}),
        },
      };
    };

    /**
     * When a deal was won or lost, from the stage it enters: the moment for `won` or `lost`, nothing for the other
     * and for any stage it goes back to. A save that does not change the stage leaves them; the master key may write
     * its own.
     */
    const closing = (data: Record<string, any>, before?: string): Record<string, any> => {
      if (data.stage === undefined || data.stage === before) return {};
      return closedAt(data, new Date().toISOString());
    };

    /** The changes of an update to `existing`; sharing fields only from its owner. */
    const changes = (data: Record<string, any>, existing: any, a: Access) => {
      const { ACL: requested, workspaceId, ownerId, ...rest } = data;
      const sharing = requested !== undefined || workspaceId !== undefined ||
        ownerId !== undefined;
      if (sharing && !isOwner(existing, a)) {
        throw ZenithErrors.forbidden("Only the owner may change who sees this record.");
      }
      const patch: Record<string, any> = { ...rest };
      const owner = ownerId !== undefined ? ownerId : ownerIdOf(existing);
      if (ownerId !== undefined) patch.owner = ownerId ? ownerPtr(ownerId) : null;
      if (requested !== undefined) {
        patch.ACL = recordAcl(a, owner, requested);
      } else if (ownerId) {
        patch.ACL = { ...(existing.ACL ?? {}), [ownerId]: { r: true, w: true } };
      }
      if (workspaceId !== undefined) {
        checkWorkspace(a, workspaceId);
        patch.workspaceId = workspaceId;
      }
      return patch;
    };

    const hookCtx = (ctx: any) => ({
      user: ctx?.user,
      master: !!ctx?.master,
      ip: ctx?.clientIp,
      ...(ctx?.readOnly ? { readOnly: true } : {}),
    });

    /** A list of `cls` the caller may read, filtered and paged in the query. */
    const list = async (cls: CrmClass, query: Record<string, any>, ctx: any) => {
      const a = await accessOf(db, ctx);
      await cloud?.runBeforeFind?.(cls, { query, ...hookCtx(ctx) });
      const rules = await rulesFor(cls, ctx);
      const { where, order, limit, skip } = listQuery(query, rules);
      const filtered = readQuery(where, a);
      const results = limit > 0 ? await db.find(cls, filtered, { limit, skip, order }) : [];
      await cloud?.runAfterFind?.(cls, { results, ...hookCtx(ctx) });
      const resp: Record<string, any> = { results: shownTo(rules, results) };
      if (query.count === "1" || query.count === 1) {
        resp.count = await db.count(cls, filtered);
      }
      return resp;
    };

    const getOne = async (cls: CrmClass, objectId: string, ctx: any) => {
      const a = await accessOf(db, ctx);
      await cloud?.runBeforeFind?.(cls, { objectId, ...hookCtx(ctx) });
      const obj = await recordFor(db, cls, objectId, a);
      await cloud?.runAfterFind?.(cls, { object: obj, ...hookCtx(ctx) });
      return shownTo(await rulesFor(cls, ctx), obj);
    };

    const createOne = async (cls: CrmClass, body: unknown, ctx: any) => {
      const a = await accessOf(db, ctx);
      const data = fieldsOf(cls, body, a, ctx, true);
      await checkOwner(data.ownerId, ctx);
      const { rest, set } = ownership(cls, data, a, ctx);
      const object: Record<string, any> = { ...rest, ...set };
      const named = await link(object, a, ctx);
      if (cls === "Lead") object.stage ??= "new";
      if (cls === "Deal") Object.assign(object, closing(object));
      if (cls === "Activity") {
        object.date ??= new Date().toISOString();
        // Whoever sees what it is about reads it too.
        for (const about of named) {
          for (const [who, grant] of Object.entries(about.ACL ?? {})) {
            if (who !== "*" && (grant as any)?.r) object.ACL[who] ??= { r: true };
          }
          if (about.workspaceId) object.workspaceId ??= about.workspaceId;
        }
      }
      await cloud?.runBeforeSave?.(cls, { object, ...hookCtx(ctx) });
      const created = await createDoc(cls, {
        ...object,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await cloud?.runAfterSave?.(cls, { object: created, ...hookCtx(ctx) });
      if (events) events.emit(`CRM.${cls.toLowerCase()}Created`, created);
      return created;
    };

    const updateOne = async (cls: CrmClass, objectId: string, body: unknown, ctx: any) => {
      const a = await accessOf(db, ctx);
      const existing = await recordFor(db, cls, objectId, a, "w");
      const data = fieldsOf(cls, body, a, ctx, false);
      await checkOwner(data.ownerId, ctx);
      if (cls === "Activity" && Object.keys(LINKS).some((k) => data[k] !== undefined)) {
        throw ZenithErrors.validationFailed(
          "An activity stays with the records it was written for.",
        );
      }
      if (cls === "Lead" && data.contactId === null) {
        throw ZenithErrors.validationFailed("contactId is required.");
      }
      const patch = changes(data, existing, a);
      if (cls === "Deal") Object.assign(patch, closing(patch, existing.stage));
      await link(patch, a, ctx);
      await cloud?.runBeforeSave?.(cls, {
        object: { ...existing, ...patch },
        original: existing,
        ...hookCtx(ctx),
      });
      const updated = await db.update(cls, { objectId }, {
        ...patch,
        updatedAt: new Date().toISOString(),
      });
      await cloud?.runAfterSave?.(cls, { object: updated, original: existing, ...hookCtx(ctx) });
      if (events) {
        events.emit(
          `CRM.${cls.toLowerCase()}Updated`,
          cls === "Deal" ? { objectId, changes: patch } : updated,
        );
      }
      return updated;
    };

    const deleteOne = async (cls: CrmClass, objectId: string, ctx: any) => {
      const a = await accessOf(db, ctx);
      const existing = await recordFor(db, cls, objectId, a, "w");
      await cloud?.runBeforeDelete?.(cls, { object: existing, ...hookCtx(ctx) });
      await db.delete(cls, { objectId });
      await cloud?.runAfterDelete?.(cls, { object: existing, ...hookCtx(ctx) });
      if (events) events.emit(`CRM.${cls.toLowerCase()}Deleted`, { objectId });
      return { success: true };
    };

    /**
     * Lead scoring: (activityScore * 0.4) + (valueScore * 0.4) + (stageScore * 0.2). The score is derived, so a
     * user who may change the lead may recompute it; the contact gets it only if that user may change the contact.
     */
    const qualifyLead = async (leadId: string, ctx: any) => {
      const a = await accessOf(db, ctx);
      const lead = await recordFor(db, "Lead", leadId, a, "w");
      const activities = await db.find("Activity", { "lead.objectId": leadId });
      const activityScore = Math.min(activities.length * 10, 100);
      const valueScore = Math.min(((lead.value ?? 0) / 100_000) * 100, 100);
      const stageScore = LEAD_STAGE_SCORE[lead.stage] ?? 0;
      const finalScore = Math.round(activityScore * 0.4 + valueScore * 0.4 + stageScore * 0.2);
      await db.update("Lead", { objectId: leadId }, {
        score: finalScore,
        updatedAt: new Date().toISOString(),
      });
      const contactId = lead.contact?.objectId;
      if (contactId && canWrite(await db.read("Contact", contactId), a)) {
        await db.update("Contact", { objectId: contactId }, { score: finalScore });
      }
      return { leadId, score: finalScore, breakdown: { activityScore, valueScore, stageScore } };
    };

    /**
     * Converts a lead into a deal: the deal gets the lead's owner, ACL and workspace, and the lead moves to `won`
     * only once the deal exists. The lead names its deal before there is one (`dealRun`), so two conversions at once,
     * or one after another that was cut, make the same deal.
     */
    const convertLead = async (leadId: string, body: unknown, ctx: any) => {
      const a = await accessOf(db, ctx);
      const p = pickFields(body ?? {}, CONVERT_RULES);
      let lead = await recordFor(db, "Lead", leadId, a, "w");
      const open = () => {
        if (lead.stage === "won" || lead.stage === "lost") {
          throw ZenithErrors.invalidRequest(`Lead ${leadId} is already '${lead.stage}'.`);
        }
      };
      open();
      if (!lead.dealRun) {
        await db.updateIf("Lead", leadId, { dealRun: null, stage: lead.stage ?? null }, {
          dealRun: randomHex(12),
        });
        lead = await recordFor(db, "Lead", leadId, a, "w");
        open();
      }
      const dealId = lead.dealRun;
      if (!dealId) {
        throw ZenithErrors.invalidRequest(`Lead ${leadId} changed meanwhile: try again.`);
      }
      const stage = p.stage ?? "proposal";
      const deal = await createDoc("Deal", {
        objectId: dealId,
        title: p.dealTitle ?? `Deal de Lead ${leadId}`,
        owner: lead.owner,
        pipeline: p.pipeline ?? "default",
        stage,
        ...closing({ stage }),
        amount: p.amount ?? lead.value,
        currency: lead.currency ?? "USD",
        closeDate: p.closeDate ?? lead.closeDate,
        ...(lead.contact ? { contact: lead.contact } : {}),
        ...(lead.ACL ? { ACL: lead.ACL } : {}),
        ...(lead.workspaceId ? { workspaceId: lead.workspaceId } : {}),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }).catch(async (e) => {
        const made = isDuplicate(e) && await db.read("Deal", dealId);
        if (!made) throw e;
        return made;
      });
      if (lead.contact?.objectId) {
        await db.update("Deal", { objectId: deal.objectId }, {
          contacts: { __op: "AddRelation", objects: [lead.contact] },
        });
      }
      const won = await db.updateIf("Lead", leadId, { dealRun: dealId }, {
        stage: "won",
        dealRun: { __op: "Delete" },
        updatedAt: new Date().toISOString(),
      });
      if (won && events) events.emit("CRM.leadConverted", { leadId, dealId: deal.objectId });
      return { deal, leadId, converted: true };
    };

    /** How many deals there are and what they add up to, by stage and currency: the database adds them up. */
    const dealSums = async (where: Record<string, any>): Promise<DealSum[]> => {
      if (db.supports?.("aggregate")) {
        const rows = await db.aggregate("Deal", [
          { $match: where },
          {
            $group: {
              objectId: { stage: "$stage", currency: "$currency" },
              count: { $sum: 1 },
              amount: { $sum: "$amount" },
            },
          },
        ]);
        return rows.map(({ objectId, count, amount }: any) => ({ ...objectId, count, amount }));
      }
      return (await db.find("Deal", where)).map((d: any) => ({
        stage: d.stage,
        currency: d.currency,
        count: 1,
        amount: d.amount ?? 0,
      }));
    };

    /**
     * Deals the caller may read, grouped by stage with their totals. `totals` keeps each currency apart;
     * `totalAmount` and `grandTotal` add the amounts as they come, whatever their currency. Each stage brings its
     * newest DEALS_PER_STAGE deals; `count` says how many there are.
     */
    const pipelineSummary = async (pipelineId: unknown, ctx: any, withDeals = true) => {
      const a = await accessOf(db, ctx);
      const rules = await rulesFor("Deal", ctx);
      if (rules) {
        checkReadOnlyFields(
          "Deal",
          ["title", "stage", "amount", "currency", "pipeline"],
          rules.fields,
        );
      }
      const where: Record<string, any> = {};
      if (typeof pipelineId === "string" && pipelineId) where.pipeline = pipelineId;
      const seen = readQuery(where, a);
      const stages = new Map<string, { count: number; totalAmount: number; totals: Totals }>();
      const all: Totals = new Map();
      let totalDeals = 0;
      for (const { stage, currency: code, count, amount } of await dealSums(seen)) {
        const currency = String(code ?? "USD");
        const of = stages.get(stage) ?? { count: 0, totalAmount: 0, totals: new Map() };
        stages.set(stage, of);
        of.count += count;
        of.totalAmount += amount;
        totalDeals += count;
        for (const m of [of.totals, all]) m.set(currency, (m.get(currency) ?? 0) + amount);
      }
      const cents = (n: number) => parseFloat(n.toFixed(2));
      const totalsOf = (m: Totals) =>
        [...m].map(([currency, amount]) => ({ currency, amount: cents(amount) }))
          .sort((x, y) => x.currency.localeCompare(y.currency));
      const place = (stage: string) => (DEAL_STAGES.indexOf(stage) + 1) || DEAL_STAGES.length + 1;
      const shown = await Promise.all(
        [...stages].sort(([x], [y]) => place(x) - place(y) || String(x).localeCompare(String(y)))
          .map(async ([stage, of]) => ({
            stage,
            count: of.count,
            totalAmount: cents(of.totalAmount),
            totals: totalsOf(of.totals),
            ...(withDeals
              ? {
                deals: (await db.find("Deal", { $and: [seen, { stage: stage ?? null }] }, {
                  order: "-createdAt",
                  limit: DEALS_PER_STAGE,
                })).map((deal: any) => ({
                  objectId: deal.objectId,
                  title: deal.title,
                  amount: deal.amount,
                  currency: deal.currency ?? "USD",
                })),
              }
              : {}),
          })),
      );
      return {
        stages: shown,
        totalDeals,
        grandTotal: cents([...stages.values()].reduce((n, of) => n + of.totalAmount, 0)),
        totals: totalsOf(all),
      };
    };

    // Cloud functions: master only through /functions (no validator), as before.
    if (cloud?.define) {
      cloud.define(
        "crm_qualifyLead",
        (request: any) => qualifyLead(request.params?.leadId, { master: true }),
      );
      cloud.define(
        "crm_convertLeadToDeal",
        (request: any) => {
          const { leadId, ...rest } = request.params ?? {};
          return convertLead(leadId, rest, { master: true });
        },
      );
      cloud.define(
        "crm_pipelineSummary",
        (request: any) => pipelineSummary(request.params?.pipelineId, { master: true }),
      );
    }

    // Cloud triggers
    if (cloud?.beforeSave) {
      // The lead's embedding, one per lead, when the vectordb piece has an embedder; without one, nothing is stored.
      cloud.afterSave("Lead", (request: any) => {
        const vectordb = deps.traits["vectordb"];
        if (!vectordb?.hasEmbedder?.()) return;
        const lead = request.object;
        // Not awaited: the client does not wait for the embeddings server.
        void (async () => {
          const summary = [
            `Stage: ${lead.stage}`,
            `Value: ${lead.value}`,
            `Source: ${lead.source ?? "unknown"}`,
          ].join("\n");
          const vector_data = await vectordb.embed(summary);
          const key = { entityId: lead.objectId, entityType: "Lead" };
          const saved = await db.findOne("CRM_Insight", key);
          if (saved) await db.update("CRM_Insight", saved.objectId, { vector_data, summary });
          else await createDoc("CRM_Insight", { ...key, vector_data, summary });
        })().catch((e: Error) =>
          obs?.warn?.(`[CRMTrait] AI insight failed for Lead ${lead.objectId}: ${e.message}`)
        );
      });
    }

    const traitApi: Record<string, any> = {
      listContacts: (query: Record<string, any>, ctx: any) => list("Contact", query, ctx),
      getContact: (objectId: string, ctx: any) => getOne("Contact", objectId, ctx),
      createContact: async (data: Record<string, any>, ctx: any) => {
        const created = await createOne("Contact", data, ctx);
        // The activity stream entry is seen like the contact (fire-and-forget).
        createDoc("Activity", {
          type: "system",
          subject: `Contacto creado: ${created.name}`,
          contact: { __type: "Pointer", className: "Contact", objectId: created.objectId },
          date: new Date().toISOString(),
          ...(created.owner ? { owner: created.owner } : {}),
          ...(created.ACL ? { ACL: created.ACL } : {}),
          ...(created.workspaceId ? { workspaceId: created.workspaceId } : {}),
        }).catch((e: Error) => obs?.warn?.(`[CRMTrait] Activity stream failed: ${e.message}`));
        return created;
      },
      updateContact: (objectId: string, data: Record<string, any>, ctx: any) =>
        updateOne("Contact", objectId, data, ctx),
      deleteContact: (objectId: string, ctx: any) => deleteOne("Contact", objectId, ctx),

      listLeads: (query: Record<string, any>, ctx: any) => list("Lead", query, ctx),
      getLead: (objectId: string, ctx: any) => getOne("Lead", objectId, ctx),
      createLead: (data: Record<string, any>, ctx: any) => createOne("Lead", data, ctx),
      updateLead: (objectId: string, data: Record<string, any>, ctx: any) =>
        updateOne("Lead", objectId, data, ctx),
      deleteLead: (objectId: string, ctx: any) => deleteOne("Lead", objectId, ctx),
      qualifyLead,
      convertLead,

      listDeals: (query: Record<string, any>, ctx: any) => list("Deal", query, ctx),
      getDeal: (objectId: string, ctx: any) => getOne("Deal", objectId, ctx),
      createDeal: (data: Record<string, any>, ctx: any) => createOne("Deal", data, ctx),
      updateDeal: (objectId: string, data: Record<string, any>, ctx: any) =>
        updateOne("Deal", objectId, data, ctx),
      deleteDeal: (objectId: string, ctx: any) => deleteOne("Deal", objectId, ctx),
      pipelineSummary,

      listAccounts: (query: Record<string, any>, ctx: any) => list("Account", query, ctx),
      listActivities: (query: Record<string, any>, ctx: any) => list("Activity", query, ctx),
      /** The same five steps for any class, for the operator's team (`/admin/crm`, the admin piece). */
      list,
      get: getOne,
      create: (cls: CrmClass, data: Record<string, any>, ctx: any) =>
        cls === "Contact" ? traitApi.createContact(data, ctx) : createOne(cls, data, ctx),
      update: updateOne,
      delete: deleteOne,
    };

    // ─── HTTP routes (thin wrappers over traitApi) ─────────────────────────────

    const idParam = (name: string) => [{
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    }];
    const LIST_PARAMS = [
      { name: "limit", in: "query", schema: { type: "integer", default: 100 } },
      { name: "skip", in: "query", schema: { type: "integer", default: 0 } },
      { name: "order", in: "query", schema: { type: "string" } },
      { name: "where", in: "query", schema: { type: "string", description: "JSON de filtros" } },
      { name: "count", in: "query", schema: { type: "string", enum: ["1"] } },
    ];

    /** The five CRUD routes of one class under `/zen/crm/<plural>`. */
    const crud = (
      cls: CrmClass,
      plural: string,
      label: { one: string; all: string },
      requestSchema: any,
    ) => {
      const base = `/zen/crm/${plural}`;
      const one = `${base}/:objectId`;
      const id = (req: Request) => pathParams(one, req.url)!.objectId;
      return [
        {
          access: "user" as const,
          method: "GET" as const,
          path: base,
          readOnly: true,
          _openapi: {
            summary: `Lista ${label.all}`,
            description:
              "Los que el usuario puede leer. Soporta: limit, skip, order, where (JSON), count=1.",
            tags: ["CRM"],
            parameters: LIST_PARAMS,
          },
          handler: async (req: Request, ctx: any) => {
            try {
              return jsonRes(await list(cls, queryParams(new URL(req.url)), ctx));
            } catch (e) {
              return errRes(e);
            }
          },
        },
        {
          access: "user" as const,
          method: "GET" as const,
          path: one,
          readOnly: true,
          _openapi: {
            summary: `Lee ${label.one}`,
            tags: ["CRM"],
            parameters: idParam("objectId"),
          },
          handler: async (req: Request, ctx: any) => {
            try {
              return jsonRes(await getOne(cls, id(req), ctx));
            } catch (e) {
              return errRes(e);
            }
          },
        },
        {
          access: "user" as const,
          method: "POST" as const,
          path: base,
          _openapi: {
            summary: `Crea ${label.one}`,
            tags: ["CRM"],
            requestBody: {
              required: true,
              content: { "application/json": { schema: requestSchema } },
            },
          },
          handler: async (req: Request, ctx: any) => {
            try {
              const body = await req.json();
              const created = cls === "Contact"
                ? await traitApi.createContact(body, ctx)
                : await createOne(cls, body, ctx);
              return jsonRes(created, 201);
            } catch (e) {
              return errRes(e);
            }
          },
        },
        {
          access: "user" as const,
          method: "PUT" as const,
          path: one,
          _openapi: {
            summary: `Actualiza ${label.one}`,
            tags: ["CRM"],
            parameters: idParam("objectId"),
            requestBody: { content: { "application/json": { schema: requestSchema } } },
          },
          handler: async (req: Request, ctx: any) => {
            try {
              return jsonRes(await updateOne(cls, id(req), await req.json(), ctx));
            } catch (e) {
              return errRes(e);
            }
          },
        },
        {
          access: "user" as const,
          method: "DELETE" as const,
          path: one,
          _openapi: {
            summary: `Borra ${label.one}`,
            tags: ["CRM"],
            parameters: idParam("objectId"),
          },
          handler: async (req: Request, ctx: any) => {
            try {
              await deleteOne(cls, id(req), ctx);
              return new Response(null, { status: 204 });
            } catch (e) {
              return errRes(e);
            }
          },
        },
      ];
    };

    const sharing = {
      workspaceId: { type: "string", nullable: true },
      ACL: { type: "object", additionalProperties: true },
    };

    const crm_routes = [
      ...crud("Contact", "contacts", { one: "un contacto", all: "los contactos" }, {
        type: "object",
        required: ["name", "email"],
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          email: { type: "string" },
          phone: { type: "string" },
          company: { type: "string" },
          accountId: { type: "string", nullable: true },
          title: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          source: { type: "string" },
          notes: { type: "string" },
          ...sharing,
        },
      }),
      ...crud("Lead", "leads", { one: "un lead", all: "los leads" }, {
        type: "object",
        required: ["contactId"],
        additionalProperties: false,
        properties: {
          contactId: { type: "string" },
          stage: { type: "string" },
          value: { type: "number" },
          currency: { type: "string" },
          probability: { type: "number" },
          closeDate: { type: "string", format: "date-time" },
          lostReason: { type: "string" },
          ...sharing,
        },
      }),
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/crm/leads/:leadId/qualify",
        _openapi: {
          summary: "Califica un lead",
          description: "Recalcula la puntuación; pide poder cambiar el lead.",
          tags: ["CRM"],
          parameters: idParam("leadId"),
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/crm/leads/:leadId/qualify", req.url)!;
            return jsonRes(await qualifyLead(p.leadId, ctx));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/crm/leads/:leadId/convert",
        _openapi: {
          summary: "Convierte un lead en un deal",
          description:
            "Convierte un Lead en un Deal con el mismo dueño, ACL y workspace. El Lead pasa a stage 'won'.",
          tags: ["CRM"],
          parameters: idParam("leadId"),
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    dealTitle: { type: "string" },
                    amount: { type: "number" },
                    pipeline: { type: "string" },
                    stage: { type: "string" },
                    closeDate: { type: "string", format: "date-time" },
                  },
                },
              },
            },
          },
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/crm/leads/:leadId/convert", req.url)!;
            const text = await req.text();
            return jsonRes(await convertLead(p.leadId, text ? JSON.parse(text) : {}, ctx));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      ...crud("Deal", "deals", { one: "un deal", all: "los deals" }, {
        type: "object",
        required: ["title", "stage"],
        additionalProperties: false,
        properties: {
          title: { type: "string" },
          stage: { type: "string" },
          pipeline: { type: "string" },
          amount: { type: "number" },
          currency: { type: "string" },
          closeDate: { type: "string", format: "date-time" },
          contactId: { type: "string", nullable: true },
          accountId: { type: "string", nullable: true },
          ...sharing,
        },
      }),
      ...crud(
        "Account",
        "accounts",
        { one: "una empresa", all: "las empresas" },
        ruled(CRM_RULES.Account, CRM_REQUIRED.Account),
      ),
      ...crud(
        "Activity",
        "activities",
        { one: "una actividad", all: "las actividades" },
        ruled(CRM_RULES.Activity, CRM_REQUIRED.Activity),
      ),
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/crm/pipeline/summary",
        readOnly: true,
        _openapi: {
          summary: "Resumen del pipeline (Kanban)",
          description:
            "Deals que el usuario puede leer, agrupados por stage. totals separa cada moneda; totalAmount y grandTotal suman los importes tal cual. Cada stage trae sus 100 deals más nuevos, y en count cuántos hay. Con deals=0, sin la lista de deals.",
          tags: ["CRM"],
          parameters: [
            { name: "pipelineId", in: "query", schema: { type: "string" } },
            { name: "deals", in: "query", schema: { type: "string", enum: ["0", "1"] } },
          ],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const q = new URL(req.url).searchParams;
            return jsonRes(await pipelineSummary(q.get("pipelineId"), ctx, q.get("deals") !== "0"));
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeBodies(crm_routes, {
      "POST /zen/crm/leads/:leadId/qualify": null,
    });

    const contact = stored(CRM_SCHEMAS.Contact.fields);
    const lead = stored(CRM_SCHEMAS.Lead.fields);
    const deal = stored(CRM_SCHEMAS.Deal.fields);
    const account = stored(CRM_SCHEMAS.Account.fields);
    const activity = stored(CRM_SCHEMAS.Activity.fields);
    const totals = listOf(
      object({ currency: "string!", amount: "number!" }),
      "Un total por moneda",
    );
    describeAnswers(crm_routes, {
      "GET /zen/crm/contacts": results(contact, { count: "integer Con count=1" }),
      "GET /zen/crm/contacts/:objectId": contact,
      "POST /zen/crm/contacts": { 201: contact },
      "PUT /zen/crm/contacts/:objectId": contact,
      "DELETE /zen/crm/contacts/:objectId": null,
      "GET /zen/crm/leads": results(lead, { count: "integer Con count=1" }),
      "GET /zen/crm/leads/:objectId": lead,
      "POST /zen/crm/leads": { 201: lead },
      "PUT /zen/crm/leads/:objectId": lead,
      "DELETE /zen/crm/leads/:objectId": null,
      "GET /zen/crm/deals": results(deal, { count: "integer Con count=1" }),
      "GET /zen/crm/deals/:objectId": deal,
      "POST /zen/crm/deals": { 201: deal },
      "PUT /zen/crm/deals/:objectId": deal,
      "DELETE /zen/crm/deals/:objectId": null,
      "GET /zen/crm/accounts": results(account, { count: "integer Con count=1" }),
      "GET /zen/crm/accounts/:objectId": account,
      "POST /zen/crm/accounts": { 201: account },
      "PUT /zen/crm/accounts/:objectId": account,
      "DELETE /zen/crm/accounts/:objectId": null,
      "GET /zen/crm/activities": results(activity, { count: "integer Con count=1" }),
      "GET /zen/crm/activities/:objectId": activity,
      "POST /zen/crm/activities": { 201: activity },
      "PUT /zen/crm/activities/:objectId": activity,
      "DELETE /zen/crm/activities/:objectId": null,
      "POST /zen/crm/leads/:leadId/qualify": object({
        leadId: "string!",
        score: "number!",
        breakdown: object({
          activityScore: "number!",
          valueScore: "number!",
          stageScore: "number!",
        }),
      }),
      "POST /zen/crm/leads/:leadId/convert": object({
        deal,
        leadId: "string!",
        converted: "boolean!",
      }),
      "GET /zen/crm/pipeline/summary": object({
        stages: listOf(object({
          stage: "string!",
          count: "integer!",
          totalAmount: "number!",
          totals,
          deals: listOf(
            object({
              objectId: "string!",
              title: "string?",
              amount: "number",
              currency: "string!",
            }),
          ),
        }, { required: ["totals"] })),
        totalDeals: "integer!",
        grandTotal: "number!",
        totals,
      }, { required: ["totals"] }),
    });

    return {
      "crm_routes": crm_routes,
      "crm": traitApi,
    };
  },
});
