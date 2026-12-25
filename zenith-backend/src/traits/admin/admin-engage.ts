/**
 * @module @zenith/traits/admin/admin-engage
 *
 * What the operator's team does towards its people, by permission and without the master key:
 *
 * - **Automations and workflows** (`/admin/automations`, `/admin/workflows`; `automation:read`, `automation:manage`). A
 *   rule acts with the authority of the server: it may write any class, call a URL or run an agent. So from here only
 *   the ones made of {@link SIMPLE_ACTIONS} about the CRM are written, by who may read the CRM; any other one, and every
 *   workflow, is only turned on and off, and what its steps hold (URLs, credentials) is not told.
 * - **Push campaigns** (`/admin/push`; `push:read`, `push:send`): a text for everybody with the app or for a saved
 *   audience, now or later. No query comes from the request.
 * - **The community** (`/admin/community`; `community:read`, `community:manage`): the blog and the forum of everybody,
 *   the private categories and the drafts too.
 * - **Workspaces** (`/admin/workspaces`; `workspaces:read`, `workspaces:manage`): their members and invitations.
 */
import {
  describeAnswers,
  describeBodies,
  listOf,
  mapOf,
  object,
  oneOf,
  results,
  ruled,
} from "../../core/openapi-body.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { bodyObject, type FieldRules, pickFields } from "../../core/fields.ts";
import { findPage } from "../../core/trait-utils.ts";
import { can, registerPermissions } from "../../security/permissions.ts";
import { claimDelivery } from "../../security/inbound-replay.ts";
import { redactSecrets } from "../../security/read-only.ts";
import { redactLogText } from "../observability/log-redaction.ts";
import { textSearch } from "../rest/crud.guard.ts";
import { CRM_SCHEMAS } from "../crm/crm.trait.ts";
import { AUDIENCE_CLASS } from "../push/push-audiences.ts";
import { type BusinessDeps, namesOf, teamOf } from "./admin-business.ts";

registerPermissions([
  {
    name: "automation:read",
    description: "Ver las automatizaciones, los procesos y su historial",
  },
  {
    name: "automation:manage",
    description:
      "Encender y apagar automatizaciones y procesos, lanzarlos, y crear automatizaciones del CRM",
  },
  { name: "push:read", description: "Ver los avisos enviados a los móviles y sus resultados" },
  {
    name: "push:send",
    description: "Enviar y programar avisos a los móviles de todos. Un patrón no lo da.",
  },
  {
    name: "community:read",
    description: "Ver el blog y el foro enteros: borradores y categorías privadas incluidos",
  },
  {
    name: "community:manage",
    description: "Moderar el blog y el foro, sus categorías y el acceso de pago",
  },
  { name: "workspaces:read", description: "Ver los espacios de trabajo y sus miembros" },
  {
    name: "workspaces:manage",
    description: "Añadir y quitar miembros de los espacios de trabajo, y cambiar su papel",
  },
]);

type Doc = Record<string, any>;
type Deps = Pick<BusinessDeps, "traits" | "piece" | "membersOf" | "guarded">;

const invalid = (msg: string) => ZenithErrors.validationFailed(msg);
const conflict = (msg: string) => new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, msg, 409);

/** An error of something that ran, without the credentials it may repeat. */
const reason = (e: unknown): string | null =>
  e ? String(redactSecrets(redactLogText(String(e)), { maskUrls: true })).slice(0, 500) : null;

/** The text of a rich-text document, when it was saved without its plain copy. */
function textOf(doc: Doc): string {
  if (typeof doc.bodyText === "string" && doc.bodyText) return doc.bodyText;
  const out: string[] = [];
  const walk = (n: any): void => {
    if (typeof n === "string") out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if (n && typeof n === "object") {
      if (typeof n.text === "string") out.push(n.text);
      walk(n.content ?? n.children ?? n.blocks ?? []);
      if (n.type === "paragraph") out.push("\n");
    }
  };
  walk(doc.body);
  return out.join("").trim();
}

// ── Simple rules ─────────────────────────────────────────────────────────────

/** What a simple rule is about, and its class. */
const ABOUT = { contact: "Contact", lead: "Lead", deal: "Deal", account: "Account" } as const;
type About = keyof typeof ABOUT;
const WHEN = ["created", "updated"] as const;
const OPS = ["eq", "neq", "gt", "lt", "contains"] as const;
const MAX_CONDITIONS = 5;
const MAX_ACTIONS = 5;

const RULE: FieldRules = {
  name: { type: "string", max: 200 },
  description: { type: "string", max: 2000 },
  isActive: { type: "boolean" },
  about: { type: "enum", values: Object.keys(ABOUT) },
  when: { type: "enum", values: [...WHEN] },
  conditions: { type: "json" },
  actions: { type: "json" },
};
const CONDITION: FieldRules = {
  field: { type: "string", max: 64 },
  op: { type: "enum", values: [...OPS] },
  value: { type: "json" },
};
/** The actions the team may write, and what each takes: they only leave something for a person of the team. */
export const SIMPLE_ACTIONS: Record<string, { rules: FieldRules; required: string[] }> = {
  create_task: {
    rules: {
      title: { type: "string", max: 300 },
      assignTo: { type: "string", max: 64 },
      priority: { type: "enum", values: ["low", "medium", "high", "urgent"] },
      dueInDays: { type: "number", integer: true, min: 1, max: 365 },
    },
    required: ["title", "assignTo"],
  },
  send_notification: {
    rules: {
      userId: { type: "string", max: 64 },
      title: { type: "string", max: 300 },
      body: { type: "string", max: 2000 },
    },
    required: ["userId", "title", "body"],
  },
};

/** The fields of a class a condition may look at, with their type. */
const comparable = (about: About): Record<string, string> =>
  Object.fromEntries(
    Object.entries(CRM_SCHEMAS[ABOUT[about]].fields as Record<string, { type: string }>)
      .filter(([, f]) => f.type === "String" || f.type === "Number")
      .map(([name, f]) => [name, f.type]),
  );
/** Where the event has the field: the one of a changed deal only carries what changed. */
const pathOf = (event: string, field: string) =>
  event === "CRM.dealUpdated" ? `changes.${field}` : field;

/** What the team wrote, as the rule the piece stores. */
function toRule(body: unknown, required: string[]): Doc {
  const b = pickFields(body, RULE, required);
  const out: Doc = {};
  for (const k of ["name", "description", "isActive"]) if (b[k] !== undefined) out[k] = b[k];
  const parts = [b.about, b.when, b.conditions].filter((v) => v !== undefined).length;
  if (parts && (!b.about || !b.when)) throw invalid("about and when go together.");
  if (b.about) {
    const about = b.about as About;
    const event = `CRM.${about}${b.when === "created" ? "Created" : "Updated"}`;
    const fields = comparable(about);
    const list = b.conditions ?? [];
    if (!Array.isArray(list) || list.length > MAX_CONDITIONS) {
      throw invalid(`conditions: a list of up to ${MAX_CONDITIONS}.`);
    }
    const and = list.map((raw) => {
      const c = pickFields(raw, CONDITION, ["field", "op", "value"]);
      const type = Object.hasOwn(fields, c.field) ? fields[c.field] : null;
      if (!type) {
        throw invalid(`conditions: ${JSON.stringify(c.field)} is not a field of ${about}.`);
      }
      if (
        type === "Number"
          ? !Number.isFinite(c.value) || c.op === "contains"
          : typeof c.value !== "string" || c.value.length > 300 || c.op === "gt" || c.op === "lt"
      ) throw invalid(`conditions: that comparison does not go with ${c.field}.`);
      if (event === "CRM.dealUpdated" && c.op === "neq") {
        // It would be met by every change of something else.
        throw invalid(
          "conditions: a changed deal only tells what changed: neq does not go with it.",
        );
      }
      return { field: pathOf(event, c.field), op: c.op, value: c.value };
    });
    out.trigger = { event, ...(and.length ? { conditions: { and } } : {}) };
  }
  if (b.actions !== undefined) {
    if (!Array.isArray(b.actions) || !b.actions.length || b.actions.length > MAX_ACTIONS) {
      throw invalid(`actions: 1 to ${MAX_ACTIONS}.`);
    }
    out.actions = b.actions.map((raw) => {
      const { type, ...rest } = bodyObject(raw);
      const kind = Object.hasOwn(SIMPLE_ACTIONS, String(type))
        ? SIMPLE_ACTIONS[String(type)]
        : null;
      if (!kind) throw invalid(`actions: one of ${Object.keys(SIMPLE_ACTIONS).join(", ")}.`);
      return { type, params: pickFields(rest, kind.rules, kind.required) };
    });
  }
  return out;
}

/** A stored rule as the team wrote it, or null when it does something the team does not write. */
export function simpleRule(rule: Doc): Doc | null {
  const m = /^CRM\.(contact|lead|deal|account)(Created|Updated)$/.exec(rule.trigger?.event ?? "");
  if (!m || rule.trigger.className) return null;
  const group = rule.trigger.conditions;
  const strip = (f: string) => m[0] === "CRM.dealUpdated" ? f.replace(/^changes\./, "") : f;
  const read = {
    name: rule.name,
    about: m[1],
    when: m[2].toLowerCase(),
    conditions: ((group?.and ?? []) as Doc[]).map((c) => ({ ...c, field: strip(c.field ?? "") })),
    actions: ((rule.actions ?? []) as Doc[]).map((a) => ({ ...a.params, type: a.type })),
  };
  if (group?.or) return null;
  try {
    toRule(read, ["name", "actions"]);
    return read;
  } catch {
    return null;
  }
}

export function engageRoutes({ traits, piece, membersOf, guarded }: Deps) {
  const db = () => traits()["db"];
  const bodyOf = async (req: Request): Promise<Doc> =>
    bodyObject(await req.json().catch(() => null));
  const queryOf = (req: Request): Doc => Object.fromEntries(new URL(req.url).searchParams);
  const int = (v: unknown, dflt: number, max: number) => {
    const n = Number.parseInt(String(v ?? ""), 10);
    return Number.isNaN(n) ? dflt : Math.min(Math.max(n, 0), max);
  };
  /** A page of a class as every list of `/admin` answers it; `count` always, since it costs one read. */
  const page = async (
    cls: string,
    where: Doc,
    order: string,
    q: Doc,
    view: (d: Doc) => Doc,
  ) => {
    const { results, total } = await findPage(db(), cls, where, order, {
      limit: int(q.limit, 25, 100),
      skip: int(q.skip, 0, 1_000_000),
    });
    return { results: results.map(view), count: total, names: await namesOf(db(), results) };
  };
  const one = async (doc: Doc, view: (d: Doc) => Doc) => ({
    ...view(doc),
    names: await namesOf(db(), [doc]),
  });
  /** The value of `q[name]` when it is one of `values`; nothing when it is not asked for. */
  const choice = (q: Doc, name: string, values: readonly string[]): string | undefined => {
    if (q[name] === undefined || q[name] === "") return undefined;
    if (!values.includes(q[name])) throw invalid(`${name}: one of ${values.join(", ")}.`);
    return q[name];
  };
  const master = (ctx: any) => ({
    master: true,
    user: { objectId: ctx.auth.userId },
  });
  const read = async (cls: string, id: string): Promise<Doc> => {
    const doc = await db().read(cls, id);
    if (!doc) throw ZenithErrors.notFound(cls, id);
    return doc;
  };

  // ── Automations ────────────────────────────────────────────────────────────

  const automation = () => {
    piece("automation_routes", "automation");
    return traits()["automation"];
  };
  const ruleView = (r: Doc) => {
    const simple = simpleRule(r);
    return {
      objectId: r.objectId,
      name: r.name,
      description: r.description ?? "",
      isActive: r.isActive === true,
      editable: simple !== null,
      ...(simple
        ? {
          about: simple.about,
          when: simple.when,
          conditions: simple.conditions,
          actions: simple.actions,
        }
        : { event: String(r.trigger?.event ?? "") }),
      steps: ((r.actions ?? []) as Doc[]).map((a) => String(a.type)),
      runCount: r.runCount ?? 0,
      errorCount: r.errorCount ?? 0,
      lastRunAt: r.lastRunAt ?? null,
      lastError: reason(r.lastError),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  };
  const logView = (l: Doc) => ({
    objectId: l.objectId,
    status: l.status,
    actionsRun: l.actionsRun,
    durationMs: l.durationMs,
    error: reason(l.error),
    attempts: l.attempts ?? 1,
    nextAttemptAt: l.nextAttemptAt ?? null,
    createdAt: l.createdAt,
  });
  /** A rule tells of the CRM whoever it names: who writes it sees the CRM, and only the team is named. */
  const writable = async (ctx: any, held: string[], rule: Doc) => {
    if (!can(held, "crm:read")) {
      throw ZenithErrors.forbidden("The permission crm:read is required to write an automation.");
    }
    piece("crm", "crm");
    const named = ((rule.actions ?? []) as Doc[])
      .flatMap((a) => [a.params.userId, a.params.assignTo]).filter(Boolean);
    if (!named.length) return;
    const team = new Set((await teamOf(db(), membersOf, ctx, "crm:read")).map((p) => p.objectId));
    if (named.some((id) => !team.has(id))) {
      throw invalid("actions: only somebody of the team with crm:read can be named.");
    }
  };
  const ruleDetail =
    "Solo se escriben desde aquí las que miran el CRM y crean una tarea o un aviso para alguien del equipo (editable). De las demás no se dice qué llevan sus pasos.";

  // ── Workflows ──────────────────────────────────────────────────────────────

  const workflows = () => {
    piece("workflow-routes", "workflow");
    return traits()["workflow"];
  };
  /** One with an input of its own (an event, a call) is not run by hand: it would run with nothing. */
  const byHand = (w: Doc) => ["manual", "schedule"].includes(w.trigger.type);
  const workflowView = (w: Doc) => ({
    name: w.name,
    description: w.description,
    enabled: w.enabled,
    trigger: {
      type: w.trigger.type,
      ...(w.trigger.eventName ? { eventName: w.trigger.eventName } : {}),
      ...(w.trigger.schedule
        ? { schedule: w.trigger.schedule, timezone: w.trigger.timezone ?? "UTC" }
        : {}),
    },
    steps: w.actions.map((a: Doc) => a.type),
    runnable: w.enabled && byHand(w),
    nextRunAt: w.nextRunAt ?? null,
    updatedAt: w.updatedAt,
  });
  /** The workflow writes where it stopped before its reason: `step 0 (http): …`. */
  const STOPPED = /^step (\d+) \(([\w-]+)\): /;
  const stoppedAt = (error: unknown) => {
    const m = STOPPED.exec(String(error ?? ""));
    return m ? { step: Number(m[1]) + 1, action: m[2] } : null;
  };
  const runView = (r: Doc) => ({
    objectId: r.objectId,
    trigger: { type: r.trigger.type },
    status: r.status,
    steps: r.results.map((s: Doc) => ({
      action: s.action,
      ...(s.skipped ? { skipped: true } : {}),
      error: reason(s.error),
    })),
    attempts: r.attempts,
    stoppedAt: stoppedAt(r.error),
    error: reason(r.error && String(r.error).replace(STOPPED, "")),
    nextAttemptAt: r.nextAttemptAt,
    completedAt: r.completedAt,
    createdAt: r.createdAt,
  });

  // ── Push ───────────────────────────────────────────────────────────────────

  const push = () => {
    piece("push-routes", "push");
    return traits()["push"];
  };
  const PUSH_STATES = ["scheduled", "pending", "running", "succeeded", "failed"];
  const pushViews = async (list: Doc[]) => {
    const ids = [...new Set(list.map((p) => p.audienceId).filter(Boolean))];
    const found: Doc[] = ids.length
      ? await db().find(AUDIENCE_CLASS, { objectId: { $in: ids } }, { limit: ids.length })
      : [];
    const name = new Map(found.map((a) => [a.objectId, a.name]));
    return list.map((p) => {
      const data = JSON.parse(p.payload);
      const alert = typeof data.alert === "object" ? data.alert?.body : data.alert;
      return {
        objectId: p.objectId,
        title: String(p.title ?? (typeof data.alert === "object" ? data.alert?.title : "") ?? ""),
        message: String(alert ?? ""),
        status: p.status,
        // `other`: it was sent by code, to a query the team does not see.
        to: p.audienceId
          ? "audience"
          : p.query === "{}" && p.roles === undefined && p.segments === undefined
          ? "everyone"
          : "other",
        audience: name.get(p.audienceId) ?? null,
        pushTime: p.pushTime,
        count: p.count,
        numSent: p.numSent,
        numFailed: p.numFailed,
        errors: p.errors.map((e: Doc) => ({ error: reason(e.error), count: e.count })),
        errorMessage: reason(p.errorMessage),
        createdAt: p.createdAt,
      };
    });
  };
  const PUSH: FieldRules = {
    title: { type: "string", max: 200 },
    message: { type: "string", max: 1000 },
    audienceId: { type: "string", max: 64 },
    everyone: { type: "boolean" },
    sendAt: { type: "date" },
    requestId: { type: "string", max: 64 },
  };
  /** Who it is for, said by the request: never by default everybody. */
  const targetOf = (b: Doc) => {
    if ((b.everyone === true) === (typeof b.audienceId === "string" && !!b.audienceId)) {
      throw invalid("everyone: true, or an audienceId.");
    }
    return b.everyone ? { where: {} } : { audience_id: b.audienceId };
  };

  // ── Community ──────────────────────────────────────────────────────────────

  const community = () => {
    piece("blogforum_routes", "blogForum");
    return { blog: traits()["blog"], forum: traits()["forum"] };
  };
  const postView = (p: Doc) => ({
    objectId: p.objectId,
    title: p.title,
    slug: p.slug,
    status: p.status,
    isPremium: p.isPremium === true,
    author: p.author ?? null,
    excerpt: p.excerpt ?? "",
    viewCount: p.viewCount ?? 0,
    voteCount: p.voteCount ?? 0,
    publishedAt: p.publishedAt ?? null,
    createdAt: p.createdAt,
  });
  const threadView = (t: Doc) => ({
    objectId: t.objectId,
    title: t.title,
    closed: t.status === "closed",
    solved: !!t.solvedReply,
    isPinned: t.isPinned === true || t.status === "pinned",
    isPremium: t.isPremium === true,
    author: t.author ?? null,
    category: t.category ?? null,
    replyCount: t.replyCount ?? 0,
    viewCount: t.viewCount ?? 0,
    lastReplyAt: t.lastReplyAt ?? null,
    createdAt: t.createdAt,
  });
  const replyView = (r: Doc) => ({
    objectId: r.objectId,
    text: textOf(r),
    author: r.author ?? null,
    isAccepted: r.isAccepted === true,
    voteCount: r.voteCount ?? 0,
    createdAt: r.createdAt,
  });
  const categoryView = (c: Doc) => ({
    objectId: c.objectId,
    name: c.name,
    description: c.description ?? "",
    position: c.position ?? 0,
    isPrivate: c.isPrivate === true,
    postCount: c.postCount ?? 0,
  });
  const grantView = (g: Doc) => ({
    userId: g.user?.objectId,
    user: g.user ?? null,
    note: g.note ?? "",
    expiresAt: g.expiresAt ?? null,
    createdAt: g.createdAt,
  });
  const CATEGORY: FieldRules = {
    name: { type: "string", max: 200 },
    description: { type: "string", max: 2000 },
    position: { type: "number" },
    isPrivate: { type: "boolean" },
  };
  const POST: FieldRules = {
    status: { type: "enum", values: ["draft", "published", "archived"] },
    isPremium: { type: "boolean" },
  };
  const THREAD: FieldRules = {
    closed: { type: "boolean" },
    isPinned: { type: "boolean" },
    isPremium: { type: "boolean" },
  };
  const GRANT: FieldRules = {
    expiresAt: { type: "date", nullable: true },
    note: { type: "string", max: 500 },
  };
  const someone = async (userId: unknown): Promise<string> => {
    if (typeof userId !== "string" || !userId) throw invalid("userId is required.");
    await read("_User", userId);
    return userId;
  };
  /** The first people a text finds, for a form that names one. */
  const people = async (req: Request) => {
    const found: Doc[] = await db().find(
      "_User",
      textSearch(queryOf(req).q, ["username", "email"]),
      { limit: 20, order: "username" },
    );
    return {
      results: found.map((u) => ({
        objectId: u.objectId,
        username: u.username ?? null,
        email: u.email ?? null,
      })),
    };
  };
  const peopleDetail = "Los 20 primeros: solo su identificador, su nombre y su email.";

  // ── Workspaces ─────────────────────────────────────────────────────────────

  const workspace = () => {
    piece("workspace_routes", "workspace");
    return traits()["workspace"].team;
  };
  const ROLES = ["admin", "member", "guest"];
  const STATES = ["active", "inactive", "suspended"];
  const MEMBER: FieldRules = {
    role: { type: "enum", values: ROLES },
    status: { type: "enum", values: STATES },
  };
  const memberView = (m: Doc) => ({
    objectId: m.objectId,
    user: m.user ?? null,
    role: m.role,
    status: m.status,
    joinedAt: m.joinedAt ?? m.createdAt ?? null,
  });

  const id = (ctx: any, name = "objectId") => String(ctx.params[name]);

  const routes = [
    guarded(
      "GET",
      "/admin/automations",
      "Lista las automatizaciones",
      "automation:read",
      (req) => {
        automation();
        const q = queryOf(req);
        const active = choice(q, "active", ["1", "0"]);
        return page(
          "AutomationRule",
          { ...textSearch(q.q, ["name"]), ...(active ? { isActive: active === "1" } : {}) },
          "-createdAt",
          q,
          ruleView,
        );
      },
      200,
      `q, active (1 o 0), limit (100 como mucho) y skip. ${ruleDetail}`,
    ),
    guarded(
      "GET",
      "/admin/automations/people",
      "A quién puede nombrar una automatización: las personas del equipo que ven el CRM",
      "automation:manage",
      async (_req, ctx) => ({ results: await teamOf(db(), membersOf, ctx, "crm:read") }),
      200,
      "Solo su identificador y su nombre.",
    ),
    guarded(
      "GET",
      "/admin/automations/:objectId",
      "Lee una automatización",
      "automation:read",
      async (_req, ctx) => ruleView(await automation().get(id(ctx))),
      200,
      ruleDetail,
    ),
    guarded(
      "GET",
      "/admin/automations/:objectId/runs",
      "Historial de una automatización",
      "automation:read",
      (req, ctx) => {
        automation();
        return page("AutomationLog", { ruleId: id(ctx) }, "-createdAt", queryOf(req), logView);
      },
      200,
      "De la más nueva a la más antigua. Los errores salen sin credenciales.",
    ),
    guarded(
      "POST",
      "/admin/automations",
      "Crea una automatización del CRM",
      "automation:manage",
      async (req, ctx, held) => {
        const api = automation();
        const rule = toRule(await bodyOf(req), ["name", "about", "when", "actions"]);
        await writable(ctx, held, rule);
        return ruleView(await api.create(rule, master(ctx)));
      },
      201,
      `Pide también crm:read. ${ruleDetail}`,
    ),
    guarded(
      "PUT",
      "/admin/automations/:objectId",
      "Cambia una automatización, o la enciende y la apaga",
      "automation:manage",
      async (req, ctx, held) => {
        const api = automation();
        const rule = toRule(await bodyOf(req), []);
        if (Object.keys(rule).some((k) => k !== "isActive")) {
          if (!simpleRule(await api.get(id(ctx)))) {
            throw ZenithErrors.forbidden(
              "This automation was made with the master key: from here it is only turned on and off.",
            );
          }
          await writable(ctx, held, rule);
        }
        return ruleView(await api.update(id(ctx), rule));
      },
      200,
      `De una que no es editable, solo isActive. ${ruleDetail}`,
    ),
    guarded(
      "DELETE",
      "/admin/automations/:objectId",
      "Borra una automatización editable",
      "automation:manage",
      async (_req, ctx) => {
        const api = automation();
        if (!simpleRule(await api.get(id(ctx)))) {
          throw ZenithErrors.forbidden(
            "This automation was made with the master key: turn it off instead.",
          );
        }
        await api.delete(id(ctx));
        return { ok: true };
      },
      200,
      "Su historial se queda.",
    ),

    guarded(
      "GET",
      "/admin/workflows",
      "Lista los procesos (workflows)",
      "automation:read",
      async () => ({ results: (await workflows().list()).map(workflowView) }),
      200,
      "Por nombre, 1000 como mucho. No dice las URL ni los datos de sus pasos.",
    ),
    guarded(
      "GET",
      "/admin/workflows/:name",
      "Lee un proceso",
      "automation:read",
      async (_req, ctx) => workflowView(await workflows().get(id(ctx, "name"))),
      200,
      "No dice las URL ni los datos de sus pasos.",
    ),
    guarded(
      "PUT",
      "/admin/workflows/:name",
      "Enciende o apaga un proceso",
      "automation:manage",
      async (req, ctx) => {
        const { enabled } = pickFields(await bodyOf(req), { enabled: { type: "boolean" } }, [
          "enabled",
        ]);
        return workflowView(await workflows().update(id(ctx, "name"), { enabled }));
      },
      200,
      "Los pasos se cambian con la master key.",
    ),
    guarded(
      "POST",
      "/admin/workflows/:name/run",
      "Lanza un proceso a mano",
      "automation:manage",
      async (_req, ctx) => {
        const api = workflows();
        const w = await api.get(id(ctx, "name"));
        if (!byHand(w)) {
          throw conflict("This workflow starts with something that happens: it needs its data.");
        }
        return runView(await api.executeWorkflow(w.name, {}));
      },
      200,
      "Solo los de disparo manual o con horario. Responde la ejecución tras su primer intento.",
    ),
    guarded(
      "GET",
      "/admin/workflows/:name/runs",
      "Historial de un proceso",
      "automation:read",
      async (req, ctx) => {
        const q = queryOf(req);
        const status = choice(q, "status", ["pending", "succeeded", "failed"]);
        const found = await workflows().executions(id(ctx, "name"), {
          limit: int(q.limit, 25, 100),
          skip: int(q.skip, 0, 1_000_000),
          ...(status ? { status } : {}),
        });
        return { results: found.results.map(runView), count: found.count };
      },
      200,
      "status, limit y skip. Sin los datos de entrada ni lo que devolvió cada paso.",
    ),
    guarded(
      "POST",
      "/admin/workflows/:name/runs/:runId/retry",
      "Reintenta una ejecución fallida",
      "automation:manage",
      async (_req, ctx) => runView(await workflows().retry(id(ctx, "name"), id(ctx, "runId"))),
      200,
      "Desde el paso que falló.",
    ),

    guarded(
      "GET",
      "/admin/push",
      "Lista los avisos enviados a los móviles",
      "push:read",
      async (req) => {
        const q = queryOf(req);
        const status = choice(q, "status", PUSH_STATES);
        const found = await push().statuses({
          limit: int(q.limit, 25, 100),
          skip: int(q.skip, 0, 1_000_000),
          ...(status ? { status } : {}),
        });
        return {
          results: await pushViews(found.results),
          count: found.count,
          available: await push().available(),
        };
      },
      200,
      "available: si hay ahora con qué entregarlos (engine-push).",
    ),
    guarded(
      "GET",
      "/admin/push/audiences",
      "Lista las audiencias guardadas",
      "push:read",
      async () => {
        push();
        const found: Doc[] = await db().find(AUDIENCE_CLASS, {}, { order: "name", limit: 1000 });
        return { results: found.map((a) => ({ objectId: a.objectId, name: a.name })) };
      },
      200,
      "Su nombre. La consulta de cada una se cambia con la master key.",
    ),
    guarded(
      "GET",
      "/admin/push/reach",
      "A cuántos móviles llegaría un aviso",
      "push:send",
      async (req) => {
        const q = queryOf(req);
        return {
          devices: await push().reach(
            targetOf({ audienceId: q.audienceId, everyone: q.everyone === "1" }),
          ),
        };
      },
      200,
      "everyone=1 o audienceId.",
    ),
    guarded(
      "POST",
      "/admin/push",
      "Envía o programa un aviso a los móviles",
      "push:send",
      async (req) => {
        const api = push();
        const b = pickFields(await bodyOf(req), PUSH, ["message", "requestId"]);
        const to = targetOf(b);
        // The same form sent twice, by a double press or a lost answer, is one campaign.
        const once = await claimDelivery(db(), "admin.push", b.requestId);
        if (!once) throw conflict("This campaign was already sent.");
        try {
          const sent = await api.send({
            ...to,
            data: { alert: b.message, ...(b.title ? { title: b.title } : {}) },
            ...(b.sendAt ? { push_time: b.sendAt } : {}),
          }, { source: "admin" });
          return { objectId: sent.pushStatusId, status: sent.status };
        } catch (e) {
          await once.release().catch(() => {});
          throw e;
        }
      },
      201,
      "A todos (everyone: true) o a una audiencia guardada (audienceId). requestId: el mismo dos veces es un 409, para que un doble envío no lo repita.",
    ),
    guarded(
      "DELETE",
      "/admin/push/:objectId",
      "Cancela un aviso programado que no ha salido",
      "push:send",
      async (_req, ctx) => {
        await push().cancel(id(ctx));
        return { ok: true };
      },
    ),

    guarded(
      "GET",
      "/admin/community/posts",
      "Lista los artículos del blog, de cualquier autor",
      "community:read",
      (req) => {
        community();
        const q = queryOf(req);
        const status = choice(q, "status", ["draft", "published", "archived"]);
        return page(
          "BlogPost",
          { ...textSearch(q.q, ["title"]), ...(status ? { status } : {}) },
          "-createdAt",
          q,
          postView,
        );
      },
      200,
      "q, status, limit y skip. También los borradores.",
    ),
    guarded(
      "GET",
      "/admin/community/posts/:objectId",
      "Lee un artículo del blog, con su texto",
      "community:read",
      async (_req, ctx) => {
        community();
        return await one(
          await read("BlogPost", id(ctx)),
          (p) => ({ ...postView(p), text: textOf(p) }),
        );
      },
    ),
    guarded(
      "PUT",
      "/admin/community/posts/:objectId",
      "Publica, retira o hace de pago un artículo",
      "community:manage",
      async (req, ctx) => {
        const { blog } = community();
        const patch = pickFields(await bodyOf(req), POST);
        return postView(await blog.update(id(ctx), patch, master(ctx)));
      },
      200,
      "status e isPremium: el texto es de su autor.",
    ),
    guarded(
      "DELETE",
      "/admin/community/posts/:objectId",
      "Borra un artículo del blog",
      "community:manage",
      async (_req, ctx) => {
        await community().blog.delete(id(ctx), master(ctx));
        return { ok: true };
      },
    ),
    guarded(
      "GET",
      "/admin/community/threads",
      "Lista los hilos del foro, los de categorías privadas también",
      "community:read",
      (req) => {
        community();
        const q = queryOf(req);
        const state = choice(q, "state", ["open", "closed", "solved", "pinned"]);
        return page(
          "ForumThread",
          {
            ...textSearch(q.q, ["title"]),
            ...(q.category ? { "category.objectId": String(q.category) } : {}),
            ...(state === "pinned" ? { isPinned: true } : state ? { status: state } : {}),
          },
          "-lastReplyAt",
          q,
          threadView,
        );
      },
      200,
      "q, category, state (open, closed, solved o pinned), limit y skip.",
    ),
    guarded(
      "GET",
      "/admin/community/threads/:objectId",
      "Lee un hilo, sin sus respuestas",
      "community:read",
      async (_req, ctx) => {
        community();
        return await one(
          await read("ForumThread", id(ctx)),
          (t) => ({ ...threadView(t), text: textOf(t) }),
        );
      },
    ),
    guarded(
      "GET",
      "/admin/community/threads/:objectId/replies",
      "Las respuestas de un hilo, por páginas",
      "community:read",
      (req, ctx) => {
        community();
        const where = { "thread.objectId": id(ctx) };
        return page("ForumReply", where, "createdAt", queryOf(req), replyView);
      },
      200,
      "De la más antigua a la más nueva.",
    ),
    guarded(
      "PUT",
      "/admin/community/threads/:objectId",
      "Cierra, abre, fija o hace de pago un hilo",
      "community:manage",
      async (req, ctx) => {
        const { forum } = community();
        const { closed, ...patch } = pickFields(await bodyOf(req), THREAD);
        const t = await read("ForumThread", id(ctx));
        // `status` says one thing at a time: opened again, it goes back to what it was.
        const open = t.solvedReply ? "solved" : "open";
        const status = closed === undefined
          // A thread pinned by its status would stay pinned.
          ? patch.isPinned === false && t.status === "pinned" ? open : undefined
          : closed
          ? "closed"
          : open;
        const after = await forum.updateThread(
          t.objectId,
          { ...patch, ...(status ? { status } : {}) },
          master(ctx),
        );
        return threadView(after);
      },
    ),
    guarded(
      "DELETE",
      "/admin/community/threads/:objectId",
      "Borra un hilo con sus respuestas",
      "community:manage",
      async (_req, ctx) => {
        await community().forum.deleteThread(id(ctx), master(ctx));
        return { ok: true };
      },
    ),
    guarded(
      "DELETE",
      "/admin/community/replies/:objectId",
      "Borra una respuesta",
      "community:manage",
      async (_req, ctx) => {
        await community().forum.deleteReply(id(ctx), master(ctx));
        return { ok: true };
      },
    ),
    guarded(
      "GET",
      "/admin/community/categories",
      "Lista las categorías del foro",
      "community:read",
      async () => ({
        results: (await community().forum.listCategories({ master: true })).results
          .map(categoryView),
      }),
    ),
    guarded(
      "POST",
      "/admin/community/categories",
      "Crea una categoría del foro",
      "community:manage",
      async (req) => {
        const { forum } = community();
        return categoryView(
          await forum.createCategory(pickFields(await bodyOf(req), CATEGORY, ["name"])),
        );
      },
      201,
    ),
    guarded(
      "PUT",
      "/admin/community/categories/:objectId",
      "Cambia una categoría del foro",
      "community:manage",
      async (req, ctx) =>
        categoryView(
          await community().forum.updateCategory(
            id(ctx),
            pickFields(await bodyOf(req), CATEGORY),
          ),
        ),
      200,
      "Hacerla privada la esconde a quien no es miembro.",
    ),
    guarded(
      "GET",
      "/admin/community/premium",
      "A quién se ha dado acceso al contenido de pago",
      "community:read",
      (req) => {
        community();
        return page("PremiumGrant", {}, "-createdAt", queryOf(req), grantView);
      },
      200,
      "Quien paga una suscripción no sale: tiene acceso por ella.",
    ),
    guarded(
      "GET",
      "/admin/community/people",
      "Busca a quién dar acceso, por su nombre o su email",
      "community:manage",
      (req) => {
        community();
        return people(req);
      },
      200,
      peopleDetail,
    ),
    guarded(
      "PUT",
      "/admin/community/premium/:userId",
      "Da a una persona acceso al contenido de pago",
      "community:manage",
      async (req, ctx) => {
        const { blog } = community();
        const userId = await someone(id(ctx, "userId"));
        const fields = pickFields(await bodyOf(req), GRANT);
        return grantView(await blog.grantPremium(userId, fields, master(ctx)));
      },
      200,
      "expiresAt, si acaba algún día. Una por persona: la nueva sustituye a la anterior.",
    ),
    guarded(
      "DELETE",
      "/admin/community/premium/:userId",
      "Quita a una persona el acceso que se le dio",
      "community:manage",
      async (_req, ctx) => {
        await community().blog.revokePremium(id(ctx, "userId"));
        return { ok: true };
      },
      200,
      "Una suscripción en vigor le sigue dando acceso.",
    ),

    guarded(
      "GET",
      "/admin/workspaces",
      "Lista los espacios de trabajo",
      "workspaces:read",
      (req) => {
        const q = queryOf(req);
        return workspace().list(textSearch(q.q, ["workspaceId"]), {
          limit: int(q.limit, 25, 100),
          skip: int(q.skip, 0, 1_000_000),
        });
      },
      200,
      "Los que tienen algún miembro, por su nombre. Necesita una base de datos con agregación (MongoDB).",
    ),
    guarded(
      "GET",
      "/admin/workspaces/people",
      "Busca a quién añadir, por su nombre o su email",
      "workspaces:manage",
      (req) => {
        workspace();
        return people(req);
      },
      200,
      peopleDetail,
    ),
    guarded(
      "GET",
      "/admin/workspaces/:workspaceId/members",
      "Lista los miembros de un espacio de trabajo",
      "workspaces:read",
      (req, ctx) => {
        workspace();
        const where = { workspaceId: id(ctx, "workspaceId") };
        return page("WorkspaceMember", where, "createdAt", queryOf(req), memberView);
      },
    ),
    guarded(
      "POST",
      "/admin/workspaces/:workspaceId/members",
      "Añade a una persona a un espacio de trabajo",
      "workspaces:manage",
      async (req, ctx) => {
        const api = workspace();
        const b = pickFields(await bodyOf(req), {
          userId: { type: "string", max: 64 },
          role: MEMBER.role,
        }, ["userId", "role"]);
        const userId = await someone(b.userId);
        return memberView(await api.add(id(ctx, "workspaceId"), userId, b.role, ctx.auth.userId));
      },
      201,
      "Sin invitación: entra ya. 409 si ya es miembro.",
    ),
    guarded(
      "PUT",
      "/admin/workspaces/members/:memberId",
      "Cambia el papel o el estado de un miembro",
      "workspaces:manage",
      async (req, ctx) =>
        memberView(
          await workspace().change(id(ctx, "memberId"), pickFields(await bodyOf(req), MEMBER)),
        ),
      200,
      "409 si dejaría el espacio sin ningún administrador activo.",
    ),
    guarded(
      "DELETE",
      "/admin/workspaces/members/:memberId",
      "Quita a un miembro de su espacio de trabajo",
      "workspaces:manage",
      async (_req, ctx) => {
        await workspace().remove(id(ctx, "memberId"));
        return { ok: true };
      },
      200,
      "409 si es el último administrador activo.",
    ),
    guarded(
      "GET",
      "/admin/workspaces/:workspaceId/invitations",
      "Las invitaciones pendientes de un espacio de trabajo",
      "workspaces:read",
      (req, ctx) => {
        workspace();
        const where = { workspaceId: id(ctx, "workspaceId"), status: "pending" };
        return page("WorkspaceInvitation", where, "-createdAt", queryOf(req), (i) => ({
          objectId: i.objectId,
          email: i.email,
          role: i.role,
          expiresAt: i.expiresAt,
          invitedBy: i.invitedBy ?? null,
          createdAt: i.createdAt,
        }));
      },
    ),
    guarded(
      "DELETE",
      "/admin/workspaces/invitations/:invitationId",
      "Anula una invitación pendiente",
      "workspaces:manage",
      async (_req, ctx) => {
        await workspace().revokeInvitation(id(ctx, "invitationId"));
        return { ok: true };
      },
    ),
  ];

  describeBodies(routes, {
    "POST /admin/automations": ruled(RULE, ["name", "about", "when", "actions"], ruleParts()),
    "PUT /admin/automations/:objectId": ruled(RULE, [], ruleParts()),
    "PUT /admin/workflows/:name": object({ enabled: "boolean!" }),
    "POST /admin/workflows/:name/run": null,
    "POST /admin/workflows/:name/runs/:runId/retry": null,
    "POST /admin/push": ruled(PUSH, ["message", "requestId"]),
    "PUT /admin/community/posts/:objectId": ruled(POST),
    "PUT /admin/community/threads/:objectId": ruled(THREAD),
    "POST /admin/community/categories": ruled(CATEGORY, ["name"]),
    "PUT /admin/community/categories/:objectId": ruled(CATEGORY),
    "PUT /admin/community/premium/:userId": ruled(GRANT),
    "POST /admin/workspaces/:workspaceId/members": object({
      userId: "string!",
      role: oneOf(ROLES),
    }, { required: ["role"] }),
    "PUT /admin/workspaces/members/:memberId": ruled(MEMBER),
  });

  const names = mapOf(
    mapOf({ type: "string" }, "Por identificador"),
    "El nombre de lo que se nombra, por clase",
  );
  const paged = (item: ReturnType<typeof object>) => results(item, { count: "integer!", names });
  const pointer = "object? Un puntero";
  const ok = object({ ok: "boolean!" });
  const rule = object({
    objectId: "string!",
    name: "string!",
    description: "string!",
    isActive: "boolean!",
    editable: "boolean! Si se cambia y se borra desde aquí",
    ...ruleParts(),
    about: "string",
    when: "string",
    event: "string El que la dispara, cuando no es editable",
    steps: "string[]!",
    runCount: "integer!",
    errorCount: "integer!",
    lastRunAt: "date?!",
    lastError: "string?!",
    createdAt: "date",
    updatedAt: "date",
  });
  const flow = object({
    name: "string!",
    description: "string!",
    enabled: "boolean!",
    trigger: object({
      type: oneOf(["event", "schedule", "http", "manual"]),
      eventName: "string",
      schedule: "string",
      timezone: "string",
    }),
    steps: "string[]!",
    runnable: "boolean! Si se puede lanzar a mano",
    nextRunAt: "date?!",
    updatedAt: "date",
  }, { required: ["trigger"] });
  const run = object({
    objectId: "string!",
    trigger: object({ type: "string!" }),
    status: oneOf(["pending", "succeeded", "failed"]),
    steps: listOf(object({ action: "string!", skipped: "boolean", error: "string?!" })),
    stoppedAt: "object? { step, action }: el paso, contado desde 1, en que falló",
    attempts: "integer!",
    error: "string?!",
    nextAttemptAt: "date?!",
    completedAt: "date?!",
    createdAt: "date",
  }, { required: ["trigger", "status", "steps"] });
  const found = object({
    results: listOf(object({ objectId: "string!", username: "string?!", email: "string?" })),
  }, { required: ["results"] });
  const post = {
    objectId: "string!",
    title: "string!",
    slug: "string!",
    status: oneOf(["draft", "published", "archived"]),
    isPremium: "boolean!",
    author: pointer,
    excerpt: "string!",
    viewCount: "integer!",
    voteCount: "integer!",
    publishedAt: "date?!",
    createdAt: "date",
  };
  const thread = {
    objectId: "string!",
    title: "string!",
    closed: "boolean!",
    solved: "boolean!",
    isPinned: "boolean!",
    isPremium: "boolean!",
    author: pointer,
    category: pointer,
    replyCount: "integer!",
    viewCount: "integer!",
    lastReplyAt: "date?!",
    createdAt: "date",
  };
  const category = object({
    objectId: "string!",
    name: "string!",
    description: "string!",
    position: "number!",
    isPrivate: "boolean!",
    postCount: "integer!",
  });
  const grant = object({
    userId: "string!",
    user: pointer,
    note: "string!",
    expiresAt: "date?!",
    createdAt: "date",
  });
  const member = object({
    objectId: "string!",
    user: pointer,
    role: oneOf(ROLES),
    status: oneOf(STATES),
    joinedAt: "date?!",
  });
  describeAnswers(routes, {
    "GET /admin/automations": paged(rule),
    "GET /admin/automations/people": object({
      results: listOf(object({ objectId: "string!", username: "string!" })),
    }, { required: ["results"] }),
    "GET /admin/automations/:objectId": rule,
    "GET /admin/automations/:objectId/runs": paged(object({
      objectId: "string!",
      status: oneOf(["success", "partial", "error"]),
      actionsRun: "integer!",
      durationMs: "integer!",
      error: "string?!",
      attempts: "integer!",
      nextAttemptAt: "date?!",
      createdAt: "date",
    })),
    "POST /admin/automations": { 201: rule },
    "PUT /admin/automations/:objectId": rule,
    "DELETE /admin/automations/:objectId": ok,
    "GET /admin/workflows": results(flow),
    "GET /admin/workflows/:name": flow,
    "PUT /admin/workflows/:name": flow,
    "POST /admin/workflows/:name/run": run,
    "GET /admin/workflows/:name/runs": results(run, { count: "integer!" }),
    "POST /admin/workflows/:name/runs/:runId/retry": run,
    "GET /admin/push": results(
      object({
        objectId: "string!",
        title: "string!",
        message: "string!",
        status: oneOf(PUSH_STATES),
        to: oneOf(["everyone", "audience", "other"]),
        audience: "string?!",
        pushTime: "date!",
        count: "integer!",
        numSent: "integer!",
        numFailed: "integer!",
        errors: listOf(object({ error: "string!", count: "integer!" })),
        errorMessage: "string?!",
        createdAt: "date",
      }),
      { count: "integer!", available: "boolean!" },
    ),
    "GET /admin/push/audiences": results(object({ objectId: "string!", name: "string!" })),
    "GET /admin/push/reach": object({ devices: "integer!" }),
    "POST /admin/push": { 201: object({ objectId: "string!", status: "string!" }) },
    "DELETE /admin/push/:objectId": ok,
    "GET /admin/community/posts": paged(object(post)),
    "GET /admin/community/posts/:objectId": object({ ...post, text: "string!", names }),
    "PUT /admin/community/posts/:objectId": object(post),
    "DELETE /admin/community/posts/:objectId": ok,
    "GET /admin/community/threads": paged(object(thread)),
    "GET /admin/community/threads/:objectId": object({ ...thread, text: "string!", names }),
    "GET /admin/community/threads/:objectId/replies": paged(object({
      objectId: "string!",
      text: "string!",
      author: pointer,
      isAccepted: "boolean!",
      voteCount: "integer!",
      createdAt: "date",
    })),
    "PUT /admin/community/threads/:objectId": object(thread),
    "DELETE /admin/community/threads/:objectId": ok,
    "DELETE /admin/community/replies/:objectId": ok,
    "GET /admin/community/categories": results(category),
    "POST /admin/community/categories": { 201: category },
    "PUT /admin/community/categories/:objectId": category,
    "GET /admin/community/premium": paged(grant),
    "GET /admin/community/people": found,
    "PUT /admin/community/premium/:userId": grant,
    "DELETE /admin/community/premium/:userId": ok,
    "GET /admin/workspaces": results(
      object({ workspaceId: "string!", members: "integer!", admins: "integer!" }),
      { count: "integer!" },
    ),
    "GET /admin/workspaces/people": found,
    "GET /admin/workspaces/:workspaceId/members": paged(member),
    "POST /admin/workspaces/:workspaceId/members": { 201: member },
    "PUT /admin/workspaces/members/:memberId": member,
    "DELETE /admin/workspaces/members/:memberId": ok,
    "GET /admin/workspaces/:workspaceId/invitations": paged(object({
      objectId: "string!",
      email: "string!",
      role: oneOf(ROLES),
      expiresAt: "date!",
      invitedBy: pointer,
      createdAt: "date",
    })),
    "DELETE /admin/workspaces/invitations/:invitationId": ok,
  });
  return routes;
}

/** The conditions and actions of a simple rule, for the reference. */
const ruleParts = () => ({
  conditions: listOf(
    object({ field: "string!", op: oneOf([...OPS]), value: "any" }, { required: ["op", "value"] }),
    "Se tienen que cumplir todas",
  ),
  actions: listOf(object({
    type: oneOf(Object.keys(SIMPLE_ACTIONS)),
    title: "string",
    body: "string",
    assignTo: "string",
    userId: "string",
    priority: "string",
    dueInDays: "integer",
  }, { required: ["type"] })),
});
