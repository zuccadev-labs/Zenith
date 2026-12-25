/**
 * The cms piece wired as the engine wires it (permissions, customers, event bus, `/classes`, GraphQL, search), over
 * the real router with its gates and an in-memory db. Shared by the cms tests.
 */
import { buildDynamicRouter } from "../../src/core/router.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { RbacTrait } from "../../src/traits/rbac/rbac.trait.ts";
import { invalidateRoleCaches } from "../../src/security/roles.ts";
import { createEventBus } from "../../src/traits/events/event-bus.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { GraphQLTrait } from "../../src/traits/graphql/graphql.trait.ts";
import { SearchTrait } from "../../src/traits/search/search.trait.ts";
import { CmsTrait } from "../../src/traits/cms/cms.trait.ts";
import { cloudStub, schemaOf } from "./_query_db.ts";
import { errRes } from "../../src/core/trait-utils.ts";
import { memDb } from "./_route_harness.ts";

type Doc = Record<string, any>;

export function cmsDb() {
  const base = memDb();
  return {
    ...base,
    count: async (c: string, where: Doc = {}) => (await base.find(c, where)).length,
    deleteIf: async (c: string, id: string, cond: Doc) => {
      const [r] = await base.find(c, { ...cond, objectId: id });
      if (r) await base.delete(c, id);
      return !!r;
    },
  };
}

/** A file open to everyone and one of ana's; `signFileFields` signs what the caller's ACL allows, as storage does. */
const storageOf = (db: Doc) => ({
  delete: async (name: string) => {
    const [f] = await db.find("_File", { name });
    if (f) await db.delete("_File", f.objectId);
    return !!f;
  },
  urlBase: () => "http://files",
  signFileFields: async (objects: Doc[], caller: Doc) => {
    for (const f of objects) {
      if (caller.master || f.name === "open.png" || caller.user?.objectId === "ana") {
        f.url = `http://files/${f.name}?sig`;
      } else delete f.url;
    }
  },
});

export async function rig(db: any = cmsDb(), config: Doc = {}) {
  const events = createEventBus();
  const heard: Doc[] = [];
  events.on("*", (e) => void heard.push(e));
  const traits: Doc = {
    db,
    events,
    storage: storageOf(db),
    cloud: cloudStub(),
    // The worst case: somebody declared the stored classes and opened them to everyone.
    schema: schemaOf({
      _CmsEntry: { clp: { find: { "*": true }, get: { "*": true } }, fields: {} },
      _CmsVersion: { clp: { find: { "*": true }, get: { "*": true } }, fields: {} },
      _CmsType: { clp: { find: { "*": true }, get: { "*": true } }, fields: {} },
    }),
  };
  for (const T of [RbacTrait, TenantTrait, RestCrudTrait, GraphQLTrait, SearchTrait, CmsTrait]) {
    Object.assign(traits, (T as any).create({ traits }));
  }
  traits.cms.configure({ tenantRoles: { editor: ["cms:read", "cms:edit"] }, ...config });
  for (
    const [name, permissions] of [
      ["writer", ["cms:read", "cms:edit"]],
      ["boss", ["cms:*"]],
      ["reader", ["*:read"]],
    ] as const
  ) await db.create("_Role", { name, permissions });
  invalidateRoleCaches();
  for (
    const [name, acl] of [["open.png", { "*": { r: true } }], ["ana.png", { ana: { r: true } }]]
  ) {
    await db.create("_File", { name, ACL: acl });
  }
  const log = console.log;
  console.log = () => {};
  const router = (() => {
    try {
      return buildDynamicRouter({ traits } as never);
    } finally {
      console.log = log;
    }
  })();
  const dispatch = router.dispatch();
  const call = async (
    ctx: Doc,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await dispatch(
      new Request(`http://x${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      // The header reaches the gates as what was asked for, never as the customer (extractContext).
      {
        appId: "a",
        ...ctx,
        ...(headers["Zen-Tenant-Id"] ? { requestedTenantId: headers["Zen-Tenant-Id"] } : {}),
      } as never,
    ).catch(errRes); // as the pipeline answers what a handler throws
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  };
  return { db, traits, call, dispatch, heard, cms: traits.cms };
}

export const as = (id: string, ...roles: string[]) => ({ auth: { userId: id, roles } });
export const BOSS = as("ana", "boss");
export const WRITER = as("wil", "writer");
export const NOBODY = as("nob");
export const ANON = {};
export const inTenant = (id: string) => ({ "Zen-Tenant-Id": id });

/** `post`: public, in Spanish and English, with a private field and references. */
export const POST_TYPE = {
  name: "post",
  public: true,
  locales: ["es", "en"],
  defaultLocale: "es",
  slugFrom: "title",
  fields: [
    { name: "title", type: "String", required: true, localized: true },
    { name: "body", type: "RichText", localized: true },
    { name: "views", type: "Number" },
    { name: "tags", type: "Array" },
    { name: "notes", type: "String", private: true },
    { name: "author", type: "Pointer", targetClass: "author" },
    { name: "related", type: "Relation", targetClass: "post" },
    { name: "cover", type: "File" },
  ],
};
export const AUTHOR_TYPE = {
  name: "author",
  public: true,
  locales: ["es"],
  slugFrom: "name",
  fields: [
    { name: "name", type: "String", required: true },
    { name: "phone", type: "String", private: true },
  ],
};

export async function withTypes(r: Awaited<ReturnType<typeof rig>>) {
  for (const t of [POST_TYPE, AUTHOR_TYPE]) {
    const res = await r.call(BOSS, "POST", "/zen/cms/types", t);
    if (res.status !== 201) throw new Error(res.text);
  }
  const make = async (
    type: string,
    fields: Doc,
    publish = true,
    headers: Record<string, string> = {},
    who: Doc = BOSS,
  ) => {
    const c = await r.call(who, "POST", "/zen/cms/entries", { type, fields }, headers);
    if (c.status !== 201) throw new Error(c.text);
    const id = c.body.objectId as string;
    if (publish) {
      const p = await r.call(who, "POST", `/zen/cms/entries/${id}/publish`, undefined, headers);
      if (p.status !== 200) throw new Error(p.text);
    }
    return id;
  };
  return { ...r, make };
}
