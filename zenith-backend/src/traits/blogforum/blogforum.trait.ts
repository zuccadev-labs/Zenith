/**
 * Blog & Forum Trait — Contenido monetizable y comunidad.
 *
 * Blog: posts con rich-text, tags, SEO, draft/published, author, monetización (paywall).
 * Forum: categorías, hilos, respuestas, votos, resolución de respuesta.
 *
 * Who may do what (the routes are open to signed-in users, `access: "user"`, except creating categories and
 * granting premium access):
 * - A published post is read by every user; a draft or an archived post only by its author. A premium post is
 *   listed without its body (`locked: true`) for anyone who is not its author nor entitled; so is a premium forum
 *   thread, which also hides its replies and takes no reply from them. A user is entitled
 *   when the billing piece says it has an active subscription (`hasActiveSubscription`, optionally to the prices
 *   set with `configurePremium`) or when an operator granted it access (`PremiumGrant`, master-only routes under
 *   `/zen/blog/premium/grants`). Without billing composed, only grants count.
 * - Forum categories, threads and replies are read by every user, except those of a private category: they are
 *   read (and posted to) by its members only, and anyone else gets a 404. Members are the users in the category's
 *   member list (`ForumCategoryMember`) and, if the category is tied to a workspace (`workspaceId`), the active
 *   members of that workspace. The list is managed by the master key and by the admins of that workspace.
 * - The server sets the author (the session user). Writes are allowlisted. Authors edit and delete their own
 *   posts, threads and replies; the author of a thread accepts a reply.
 * - Moderation is the master key's: categories, premium posts, pinning, closing threads, anyone's content.
 * - Votes go to posts, threads and replies the caller can read, one per user and target.
 * - API keys are not accepted: a key is a service, not an author.
 */
import {
  describeAnswers,
  describeBodies,
  listOf,
  object,
  oneOf,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import {
  createOnce,
  defineTraitClasses,
  errRes,
  jsonRes,
  now,
  parsePage,
  pathParams,
  ptr,
  queryParams,
  sortResults,
} from "../../core/trait-utils.ts";

const CONTENT_SCHEMAS = {
  BlogPost: {
    title: { type: "String", required: true },
    slug: { type: "String", required: true }, // URL-friendly, único
    excerpt: { type: "String" },
    body: { type: "Object" }, // Rich-text JSON (Tiptap/Lexical)
    bodyText: { type: "String" }, // Texto plano para search
    coverImage: { type: "String" }, // URL
    tags: { type: "Array", defaultValue: [] },
    author: { type: "Pointer", targetClass: "_User" },
    status: { type: "String", defaultValue: "draft" }, // draft|published|archived
    isPremium: { type: "Boolean", defaultValue: false }, // Requiere suscripción
    readingTime: { type: "Number" }, // minutos estimados
    viewCount: { type: "Number", defaultValue: 0 },
    likeCount: { type: "Number", defaultValue: 0 },
    voteCount: { type: "Number", defaultValue: 0 },
    seoTitle: { type: "String" },
    seoDesc: { type: "String" },
    canonicalUrl: { type: "String" },
    publishedAt: { type: "Date" },
  },
  ForumCategory: {
    name: { type: "String", required: true },
    slug: { type: "String", required: true },
    description: { type: "String" },
    icon: { type: "String" },
    position: { type: "Number", defaultValue: 0 },
    postCount: { type: "Number", defaultValue: 0 },
    isPrivate: { type: "Boolean", defaultValue: false },
    workspaceId: { type: "String" }, // its active members are members of a private category
  },
  ForumCategoryMember: {
    category: { type: "Pointer", targetClass: "ForumCategory", required: true },
    user: { type: "Pointer", targetClass: "_User", required: true },
    addedBy: { type: "Pointer", targetClass: "_User" },
  },
  PremiumGrant: {
    user: { type: "Pointer", targetClass: "_User", required: true },
    grantedBy: { type: "Pointer", targetClass: "_User" },
    note: { type: "String" },
    expiresAt: { type: "Date" },
  },
  ForumThread: {
    title: { type: "String", required: true },
    body: { type: "Object" }, // Rich-text JSON
    bodyText: { type: "String" },
    category: { type: "Pointer", targetClass: "ForumCategory", required: true },
    author: { type: "Pointer", targetClass: "_User" },
    status: { type: "String", defaultValue: "open" }, // open|closed|pinned|solved
    tags: { type: "Array", defaultValue: [] },
    viewCount: { type: "Number", defaultValue: 0 },
    replyCount: { type: "Number", defaultValue: 0 },
    voteCount: { type: "Number", defaultValue: 0 },
    solvedReply: { type: "Pointer", targetClass: "ForumReply" }, // Respuesta aceptada
    lastReplyAt: { type: "Date" },
    isPinned: { type: "Boolean", defaultValue: false },
    isPremium: { type: "Boolean", defaultValue: false },
  },
  ForumReply: {
    body: { type: "Object" }, // Rich-text JSON
    bodyText: { type: "String" },
    thread: { type: "Pointer", targetClass: "ForumThread", required: true },
    author: { type: "Pointer", targetClass: "_User" },
    voteCount: { type: "Number", defaultValue: 0 },
    isAccepted: { type: "Boolean", defaultValue: false },
    editedAt: { type: "Date" },
    parent: { type: "Pointer", targetClass: "ForumReply" }, // Para respuestas anidadas
  },
  ContentVote: {
    targetClassName: { type: "String", required: true }, // "BlogPost"|"ForumThread"|"ForumReply"
    targetId: { type: "String", required: true },
    user: { type: "Pointer", targetClass: "_User", required: true },
    value: { type: "Number", defaultValue: 1 }, // 1 (upvote) | -1 (downvote)
  },
} as const;

/** Genera slug URL-safe desde un título */
function slugify(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

/** Estima minutos de lectura (promedio 200 palabras/min) */
function readingTime(bodyText?: string): number {
  return Math.max(1, Math.round((bodyText ?? "").split(/\s+/).length / 200));
}

// ─── Field allowlists ────────────────────────────────────────────────────────

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A link a page can show without running code: http(s) or a path on this server. */
const SAFE_URL = /^(https?:\/\/|\/(?!\/))/i;
const POST_STATUS = ["draft", "published", "archived"];
const THREAD_STATUS = ["open", "closed", "pinned", "solved"];

const POST_FIELDS: FieldRules = {
  title: { type: "string", max: 300 },
  slug: { type: "string", max: 80 },
  excerpt: { type: "string", max: 2000 },
  body: { type: "json" },
  bodyText: { type: "string", max: 200_000 },
  coverImage: { type: "string", max: 2000, nullable: true },
  tags: { type: "strings", max: 20, maxLength: 64 },
  status: { type: "enum", values: POST_STATUS },
  seoTitle: { type: "string", max: 300 },
  seoDesc: { type: "string", max: 1000 },
  canonicalUrl: { type: "string", max: 2000, nullable: true },
};
const MASTER_POST_FIELDS: FieldRules = { ...POST_FIELDS, isPremium: { type: "boolean" } };

const THREAD_FIELDS: FieldRules = {
  title: { type: "string", max: 300 },
  body: { type: "json" },
  bodyText: { type: "string", max: 100_000 },
  tags: { type: "strings", max: 20, maxLength: 64 },
};
const MASTER_THREAD_FIELDS: FieldRules = {
  ...THREAD_FIELDS,
  status: { type: "enum", values: THREAD_STATUS },
  isPinned: { type: "boolean" },
  isPremium: { type: "boolean" },
};
const REPLY_FIELDS: FieldRules = {
  body: { type: "json" },
  bodyText: { type: "string", max: 100_000 },
};
const CATEGORY_FIELDS: FieldRules = {
  name: { type: "string", max: 200 },
  slug: { type: "string", max: 80 },
  description: { type: "string", max: 2000 },
  icon: { type: "string", max: 64 },
  position: { type: "number" },
  isPrivate: { type: "boolean" },
  workspaceId: { type: "string", max: 64 },
};
const GRANT_FIELDS: FieldRules = {
  expiresAt: { type: "date", nullable: true },
  note: { type: "string", max: 500 },
};
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VOTE_TARGETS = ["BlogPost", "ForumThread", "ForumReply"];

function checkLinks(data: Record<string, any>) {
  for (const k of ["coverImage", "canonicalUrl"]) {
    if (typeof data[k] === "string" && data[k] && !SAFE_URL.test(data[k])) {
      throw ZenithErrors.validationFailed(`${k} must be an http(s) URL or a path.`);
    }
  }
  if (data.slug !== undefined && !SLUG.test(data.slug)) {
    throw ZenithErrors.validationFailed("slug must be lowercase letters, digits and dashes.");
  }
}

/**
 * Blog and forum trait: blog posts (drafts, tags, SEO, paywall) and forum categories, threads,
 * replies, votes and accepted answers, under `/zen/blog/*`, `/zen/forum/*` and `/zen/content/vote`.
 *
 * @barrits-trait ZenithBlogForum
 * @barrits-summary ZenithBlogForum
 * @barrits-provides blogforum_routes, blog, forum
 * @barrits-consumes db
 * @barrits-tags uses:events, uses:schema, uses:billing
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const BlogForumTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithBlogForum",
  provides: ["blogforum_routes", "blog", "forum"],
  consumes: ["db"],
  tags: ["uses:events", "uses:schema", "uses:billing"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Monetizable Blog (draft/publish/premium paywall, SEO, rich-text) and Community Forum (categories, threads, replies, votes, accepted answer).",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithBlogForum", CONTENT_SCHEMAS, {
      BlogPost: ["slug", "status,-publishedAt,objectId"],
      ForumThread: ["category.objectId,-lastReplyAt,objectId"],
      ForumReply: ["thread.objectId,createdAt"],
      ForumCategoryMember: ["user.objectId", "category.objectId"],
      PremiumGrant: ["user.objectId"],
      ContentVote: ["targetId,targetClassName"],
    });

    // ─── Who may do what ──────────────────────────────────────────────────────

    const userIdOf = (ctx: any): string | null =>
      ctx?.user?.objectId ? String(ctx.user.objectId) : null;
    const requireCaller = (ctx: any) => {
      if (!ctx?.master && !userIdOf(ctx)) throw ZenithErrors.unauthorized();
    };
    const isAuthor = (doc: any, ctx: any) =>
      !!userIdOf(ctx) && doc?.author?.objectId === userIdOf(ctx);
    const authorPtr = (ctx: any) => (userIdOf(ctx) ? ptr("_User", userIdOf(ctx)!) : null);

    const postVisible = (post: any, ctx: any) =>
      !!post && (ctx?.master || isAuthor(post, ctx) || post.status === "published");

    // ── Premium entitlement ──────────────────────────────────────────────────
    let premiumPriceIds: string[] = [];

    /** The user's grant if it is in force (not expired), else null. */
    const activeGrant = async (userId: string) => {
      const [g] = await db.find("PremiumGrant", { "user.objectId": userId });
      if (!g) return null;
      return !g.expiresAt || Date.parse(g.expiresAt) > Date.now() ? g : null;
    };
    /** Whether the user reads premium bodies: a grant in force, or an active subscription (billing). */
    const entitled = async (ctx: any): Promise<boolean> => {
      if (ctx?.master) return true;
      const me = userIdOf(ctx);
      if (!me) return false;
      if (await activeGrant(me)) return true;
      const billing = deps.traits["billing"];
      if (typeof billing?.hasActiveSubscription !== "function") return false;
      return await billing.hasActiveSubscription(me, { priceIds: premiumPriceIds });
    };
    /** Entitlement asked at most once per request, and only when a premium post shows up. */
    const entitlementOf = (ctx: any) => {
      let memo: Promise<boolean> | null = null;
      return () => (memo ??= entitled(ctx));
    };
    /** A premium post without its body, for anyone but its author, the master key and entitled users. */
    const postView = async (post: any, ctx: any, isEntitled: () => Promise<boolean>) => {
      if (!post?.isPremium || ctx?.master || isAuthor(post, ctx) || (await isEntitled())) {
        return post;
      }
      const { body: _b, bodyText: _t, ...rest } = post;
      return { ...rest, locked: true };
    };

    /** A premium thread without its body (and, opened, without its replies) for whoever postView would lock. */
    const threadView = async (thread: any, ctx: any, isEntitled: () => Promise<boolean>) => {
      if (!thread?.isPremium || ctx?.master || isAuthor(thread, ctx) || (await isEntitled())) {
        return thread;
      }
      const { body: _b, bodyText: _t, replies: _r, ...rest } = thread;
      return { ...rest, locked: true };
    };

    // ── Private categories ───────────────────────────────────────────────────

    /**
     * What one caller may see in the forum. Its category memberships and workspace memberships are read once,
     * and only when a private category shows up.
     */
    const viewerOf = (ctx: any) => {
      let memo: Promise<{ cats: Set<string>; ws: Map<string, string> }> | null = null;
      const load = () =>
        memo ??= (async () => {
          const me = userIdOf(ctx);
          if (!me) return { cats: new Set<string>(), ws: new Map<string, string>() };
          const cats = new Set<string>(
            (await db.find("ForumCategoryMember", { "user.objectId": me }))
              .map((m: any) => m.category?.objectId).filter(Boolean),
          );
          const ws = new Map<string, string>(
            (await db.find("WorkspaceMember", { "user.objectId": me, status: "active" }))
              .map((m: any) => [String(m.workspaceId), String(m.role ?? "member")]),
          );
          return { cats, ws };
        })();
      return {
        /** Public categories for everyone; a private one for its members. */
        visible: async (cat: any) => {
          if (!cat) return false;
          if (ctx?.master || !cat.isPrivate) return true;
          const { cats, ws } = await load();
          return cats.has(cat.objectId) || (!!cat.workspaceId && ws.has(cat.workspaceId));
        },
        /** Manages the member list: the master key, or an admin of the category's workspace. */
        moderates: async (cat: any) => {
          if (ctx?.master) return true;
          if (!cat?.workspaceId) return false;
          return (await load()).ws.get(cat.workspaceId) === "admin";
        },
      };
    };
    const threadVisible = async (thread: any, ctx: any, viewer = viewerOf(ctx)) =>
      !!thread &&
      (ctx?.master ||
        (await viewer.visible(await db.read("ForumCategory", thread.category?.objectId))));

    /** The document if the caller may see it (else 404); with `write`, only its author or the master key (else 403). */
    const guard = (
      className: string,
      id: string,
      doc: any,
      visible: boolean,
      ctx: any,
      write: boolean,
    ) => {
      if (!doc || !visible) throw ZenithErrors.notFound(className, id);
      if (write && !ctx?.master && !isAuthor(doc, ctx)) {
        throw ZenithErrors.forbidden("Only the author may change this.");
      }
      return doc;
    };
    const postFor = async (objectId: string, ctx: any, write = false) => {
      requireCaller(ctx);
      const post = await db.read("BlogPost", objectId);
      return guard("BlogPost", objectId, post, postVisible(post, ctx), ctx, write);
    };
    const threadFor = async (objectId: string, ctx: any, write = false) => {
      requireCaller(ctx);
      const thread = await db.read("ForumThread", objectId);
      return guard("ForumThread", objectId, thread, await threadVisible(thread, ctx), ctx, write);
    };
    const replyFor = async (objectId: string, ctx: any, write = false) => {
      requireCaller(ctx);
      const reply = await db.read("ForumReply", objectId);
      const thread = reply ? await db.read("ForumThread", reply.thread?.objectId) : null;
      const visible = !!thread && (await threadVisible(thread, ctx));
      return { reply: guard("ForumReply", objectId, reply, visible, ctx, write), thread };
    };

    const slugFree = async (slug: string, except?: string) => {
      const same = await db.find("BlogPost", { slug });
      if (same.some((p: any) => p.objectId !== except)) throw ZenithErrors.duplicate("slug", slug);
    };

    // ─── Blog API ──────────────────────────────────────────────────────────────

    const blog = {
      /** Posts the caller may read: published ones and its own (all of them for the master key). */
      async list(q: Record<string, any>, ctx: any) {
        requireCaller(ctx);
        const where: Record<string, any> = {};
        if (q.status !== undefined) {
          if (!POST_STATUS.includes(q.status)) {
            throw ZenithErrors.validationFailed(`status must be one of ${POST_STATUS.join(", ")}.`);
          }
          where.status = q.status;
        }
        if (q.tag !== undefined) {
          if (typeof q.tag !== "string") {
            throw ZenithErrors.validationFailed("tag must be a string.");
          }
          where.tags = q.tag;
        }
        const { limit, skip, order } = parsePage(q);
        // The published ones and the caller's own (`postVisible`), asked of the database.
        if (!ctx?.master) {
          const me = userIdOf(ctx);
          where.$or = [{ status: "published" }, ...(me ? [{ "author.objectId": me }] : [])];
        }
        const isEntitled = entitlementOf(ctx);
        const safeOrder = typeof order === "string" && /^-?[A-Za-z]{1,64}$/.test(order)
          ? order
          : "-publishedAt";
        const page = await db.find("BlogPost", where, {
          order: `${safeOrder},objectId`,
          skip: skip || 0,
          limit: limit || 100,
        });
        return {
          results: await Promise.all(
            page.filter((p: any) => postVisible(p, ctx)).map((p: any) =>
              postView(p, ctx, isEntitled)
            ),
          ),
        };
      },

      async getBySlug(slug: string, ctx: any) {
        requireCaller(ctx);
        const posts = typeof slug === "string" ? await db.find("BlogPost", { slug }) : [];
        const post = posts.find((p: any) => postVisible(p, ctx));
        if (!post) throw ZenithErrors.notFound("BlogPost", slug);
        await db.update("BlogPost", { objectId: post.objectId }, {
          viewCount: (post.viewCount ?? 0) + 1,
        }).catch(() => {});
        return await postView(post, ctx, entitlementOf(ctx));
      },

      async create(data: Record<string, any>, ctx: any) {
        requireCaller(ctx);
        const fields = pickFields(data, ctx?.master ? MASTER_POST_FIELDS : POST_FIELDS, ["title"]);
        const slug = fields.slug ?? slugify(fields.title);
        if (!slug) throw ZenithErrors.validationFailed("slug is required.");
        checkLinks({ ...fields, slug });
        await slugFree(slug);
        const post = await db.create("BlogPost", {
          tags: [],
          isPremium: false,
          ...fields,
          slug,
          status: fields.status ?? "draft",
          readingTime: readingTime(fields.bodyText),
          author: authorPtr(ctx),
          publishedAt: fields.status === "published" ? now() : null,
          viewCount: 0,
          likeCount: 0,
          voteCount: 0,
          createdAt: now(),
          updatedAt: now(),
        });
        if (events && post.status === "published") events.emit("Blog.published", post);
        return post;
      },

      async update(objectId: string, data: Record<string, any>, ctx: any) {
        const patch: Record<string, any> = pickFields(
          data,
          ctx?.master ? MASTER_POST_FIELDS : POST_FIELDS,
        );
        checkLinks(patch);
        const existing = await postFor(objectId, ctx, true);
        if (patch.slug !== undefined && patch.slug !== existing.slug) {
          await slugFree(patch.slug, objectId);
        }
        patch.updatedAt = now();
        if (patch.bodyText) patch.readingTime = readingTime(patch.bodyText);
        if (patch.status === "published" && existing.status !== "published") {
          patch.publishedAt = now();
        }
        const updated = await db.update("BlogPost", { objectId }, patch);
        if (events && patch.status === "published" && existing.status !== "published") {
          events.emit("Blog.published", updated ?? existing);
        }
        return updated;
      },

      async delete(objectId: string, ctx: any = { master: true }) {
        await postFor(objectId, ctx, true);
        await db.delete("BlogPost", { objectId });
        return { success: true };
      },

      /** Which subscriptions entitle to premium posts: those to `priceIds` (default: any active subscription). */
      configurePremium(cfg: { priceIds?: string[] } = {}) {
        premiumPriceIds = Array.isArray(cfg.priceIds)
          ? cfg.priceIds.filter((x) => typeof x === "string")
          : [];
      },

      /** Whether the caller reads premium bodies (master, a grant in force, or an active subscription). */
      isEntitled: (ctx: any) => entitled(ctx),

      /** Grants premium access to `userId` (master key; one grant per user, replaced on each call). */
      async grantPremium(
        userId: string,
        data: Record<string, any> = {},
        ctx: any = { master: true },
      ) {
        if (typeof userId !== "string" || !USER_ID.test(userId)) {
          throw ZenithErrors.validationFailed("userId must be a user objectId.");
        }
        const fields = pickFields(data ?? {}, GRANT_FIELDS);
        const [existing] = await db.find("PremiumGrant", { "user.objectId": userId });
        const doc = {
          note: fields.note ?? null,
          expiresAt: fields.expiresAt ?? null,
          grantedBy: authorPtr(ctx),
          updatedAt: now(),
        };
        if (existing) return db.update("PremiumGrant", { objectId: existing.objectId }, doc);
        return db.create("PremiumGrant", { ...doc, user: ptr("_User", userId), createdAt: now() });
      },

      /** Revokes `userId`'s grant (an active subscription still entitles it). */
      async revokePremium(userId: string) {
        if (typeof userId !== "string" || !USER_ID.test(userId)) {
          throw ZenithErrors.validationFailed("userId must be a user objectId.");
        }
        const grants = await db.find("PremiumGrant", { "user.objectId": userId });
        for (const g of grants) await db.delete("PremiumGrant", { objectId: g.objectId });
        return { success: true, revoked: grants.length };
      },

      async listGrants() {
        return { results: sortResults(await db.find("PremiumGrant", {}), "-updatedAt") };
      },
    };

    // ─── Forum API ─────────────────────────────────────────────────────────────

    const forum: Record<string, any> = {
      async listCategories(ctx: any = { master: true }) {
        requireCaller(ctx);
        const viewer = viewerOf(ctx);
        const results = [];
        for (const c of await db.find("ForumCategory", {})) {
          if (await viewer.visible(c)) results.push(c);
        }
        return { results: sortResults(results, "position") };
      },

      /** Master key only (the route is `master`). */
      async createCategory(data: Record<string, any>) {
        const fields = pickFields(data, CATEGORY_FIELDS, ["name"]);
        if (fields.workspaceId !== undefined && !USER_ID.test(fields.workspaceId)) {
          throw ZenithErrors.validationFailed("workspaceId must be an id.");
        }
        const slug = fields.slug ?? slugify(fields.name);
        checkLinks({ slug });
        return db.create("ForumCategory", {
          isPrivate: false,
          position: 0,
          ...fields,
          slug,
          postCount: 0,
          createdAt: now(),
          updatedAt: now(),
        });
      },

      /** Moderation: renames, reorders, makes private or public, or moves a category to a workspace. */
      async updateCategory(objectId: string, data: Record<string, any>) {
        const fields = pickFields(data, CATEGORY_FIELDS);
        if (
          fields.workspaceId !== undefined && fields.workspaceId !== null &&
          !USER_ID.test(fields.workspaceId)
        ) {
          throw ZenithErrors.validationFailed("workspaceId must be an id.");
        }
        if (fields.slug !== undefined) checkLinks({ slug: fields.slug });
        const current = await db.read("ForumCategory", objectId);
        if (!current) throw ZenithErrors.notFound("ForumCategory", objectId);
        return db.update("ForumCategory", { objectId }, { ...fields, updatedAt: now() });
      },

      async listThreads(q: Record<string, any>, ctx: any = { master: true }) {
        requireCaller(ctx);
        const where: Record<string, any> = {};
        if (q.categoryId !== undefined) {
          if (typeof q.categoryId !== "string") {
            throw ZenithErrors.validationFailed("categoryId must be a string.");
          }
          where["category.objectId"] = q.categoryId;
        }
        if (q.status !== undefined) {
          if (!THREAD_STATUS.includes(q.status)) {
            throw ZenithErrors.validationFailed(
              `status must be one of ${THREAD_STATUS.join(", ")}.`,
            );
          }
          where.status = q.status;
        }
        const { limit, skip, order } = parsePage(q);
        if (!ctx?.master) {
          const viewer = viewerOf(ctx);
          const open: string[] = [];
          for (
            const c of await db.find(
              "ForumCategory",
              q.categoryId ? { objectId: q.categoryId } : {},
            )
          ) {
            if (await viewer.visible(c)) open.push(c.objectId);
          }
          if (!open.length) return { results: [] };
          where["category.objectId"] = { $in: open };
        }
        const safeOrder = typeof order === "string" && /^-?[A-Za-z]{1,64}$/.test(order)
          ? order
          : "-lastReplyAt";
        const isEntitled = entitlementOf(ctx);
        const page = await db.find("ForumThread", where, {
          order: `${safeOrder},objectId`,
          skip: skip || 0,
          limit: limit || 100,
        });
        return { results: await Promise.all(page.map((t: any) => threadView(t, ctx, isEntitled))) };
      },

      /**
       * A thread with its replies (oldest first, `limit` and `skip` of them: at most 1000); a premium one is locked
       * like a premium post.
       */
      async getThread(
        objectId: string,
        ctx: any = { master: true },
        q: Record<string, any> = {},
      ) {
        const thread = await threadFor(objectId, ctx);
        await db.update("ForumThread", { objectId }, {
          viewCount: { __op: "Increment", amount: 1 },
        })
          .catch(() => {});
        const isEntitled = entitlementOf(ctx);
        const locked = await threadView(thread, ctx, isEntitled);
        if (locked !== thread) return locked;
        const { limit, skip } = parsePage({ limit: "1000", ...q });
        const replies = await db.find("ForumReply", { "thread.objectId": objectId }, {
          order: "createdAt,objectId",
          limit: limit || 1000,
          skip: skip || 0,
        });
        return { ...thread, replies };
      },

      async createThread(data: Record<string, any>, ctx: any) {
        requireCaller(ctx);
        const { categoryId, ...rest } = (data ?? {}) as Record<string, any>;
        const fields = pickFields(rest, ctx?.master ? MASTER_THREAD_FIELDS : THREAD_FIELDS, [
          "title",
        ]);
        if (typeof categoryId !== "string" || !categoryId) {
          throw ZenithErrors.validationFailed("categoryId is required.");
        }
        const cat = await db.read("ForumCategory", categoryId);
        if (!cat || !(await viewerOf(ctx).visible(cat))) {
          throw ZenithErrors.notFound("ForumCategory", categoryId);
        }
        const thread = await db.create("ForumThread", {
          tags: [],
          isPinned: false,
          isPremium: false,
          ...fields,
          category: ptr("ForumCategory", categoryId),
          author: authorPtr(ctx),
          status: fields.status ?? "open",
          viewCount: 0,
          replyCount: 0,
          voteCount: 0,
          createdAt: now(),
          updatedAt: now(),
          lastReplyAt: now(),
        });
        await db.update("ForumCategory", { objectId: categoryId }, {
          postCount: (cat.postCount ?? 0) + 1,
        });
        if (events) events.emit("Forum.threadCreated", thread);
        return thread;
      },

      async updateThread(objectId: string, data: Record<string, any>, ctx: any) {
        const patch = pickFields(data, ctx?.master ? MASTER_THREAD_FIELDS : THREAD_FIELDS);
        await threadFor(objectId, ctx, true);
        return db.update("ForumThread", { objectId }, { ...patch, updatedAt: now() });
      },

      /** Deletes a thread with its replies and their votes. */
      async deleteThread(objectId: string, ctx: any) {
        const thread = await threadFor(objectId, ctx, true);
        const replies = await db.find("ForumReply", { "thread.objectId": objectId });
        for (const r of replies) {
          await db.delete("ContentVote", { targetClassName: "ForumReply", targetId: r.objectId });
          await db.delete("ForumReply", { objectId: r.objectId });
        }
        await db.delete("ContentVote", { targetClassName: "ForumThread", targetId: objectId });
        await db.delete("ForumThread", { objectId });
        const cat = await db.read("ForumCategory", thread.category?.objectId);
        if (cat) {
          await db.update("ForumCategory", { objectId: cat.objectId }, {
            postCount: Math.max(0, (cat.postCount ?? 1) - 1),
          });
        }
        return { success: true };
      },

      async replyThread(threadId: string, data: Record<string, any>, ctx: any) {
        const { parentId, ...rest } = (data ?? {}) as Record<string, any>;
        const fields = pickFields(rest, REPLY_FIELDS, ["body"]);
        const thread = await threadFor(threadId, ctx);
        if (thread.status === "closed" && !ctx?.master) {
          throw ZenithErrors.forbidden("El hilo está cerrado.");
        }
        if ((await threadView(thread, ctx, entitlementOf(ctx))) !== thread) {
          throw ZenithErrors.forbidden("Premium thread: replying needs premium access.");
        }
        let parent = null;
        if (parentId !== undefined && parentId !== null) {
          const p = typeof parentId === "string" ? await db.read("ForumReply", parentId) : null;
          if (!p || p.thread?.objectId !== threadId) {
            throw ZenithErrors.validationFailed("parentId must be a reply of the same thread.");
          }
          parent = ptr("ForumReply", parentId);
        }
        const reply = await db.create("ForumReply", {
          ...fields,
          thread: ptr("ForumThread", threadId),
          ...(parent ? { parent } : {}),
          author: authorPtr(ctx),
          voteCount: 0,
          isAccepted: false,
          createdAt: now(),
          updatedAt: now(),
        });
        await db.update("ForumThread", { objectId: threadId }, {
          replyCount: (thread.replyCount ?? 0) + 1,
          lastReplyAt: now(),
          updatedAt: now(),
        });
        if (events) events.emit("Forum.replied", { thread, reply });
        return reply;
      },

      async updateReply(objectId: string, data: Record<string, any>, ctx: any) {
        const patch = pickFields(data, REPLY_FIELDS);
        await replyFor(objectId, ctx, true);
        return db.update("ForumReply", { objectId }, {
          ...patch,
          editedAt: now(),
          updatedAt: now(),
        });
      },

      async deleteReply(objectId: string, ctx: any) {
        const { reply, thread } = await replyFor(objectId, ctx, true);
        await db.delete("ContentVote", { targetClassName: "ForumReply", targetId: objectId });
        await db.delete("ForumReply", { objectId });
        const patch: Record<string, any> = {
          replyCount: Math.max(0, (thread.replyCount ?? 1) - 1),
          updatedAt: now(),
        };
        if (thread.solvedReply?.objectId === objectId) {
          patch.solvedReply = null;
        }
        await db.update("ForumThread", { objectId: reply.thread.objectId }, patch);
        // One that a moderator closed stays closed.
        if (patch.solvedReply === null) {
          await db.updateIf("ForumThread", thread.objectId, { status: "solved" }, {
            status: "open",
          });
        }
        return { success: true };
      },

      async acceptReply(replyId: string, ctx: any) {
        const { thread } = await replyFor(replyId, ctx);
        if (!ctx?.master && !isAuthor(thread, ctx)) {
          throw ZenithErrors.forbidden("Only the author of the thread can accept an answer.");
        }
        if (thread.solvedReply?.objectId && thread.solvedReply.objectId !== replyId) {
          await db.update("ForumReply", { objectId: thread.solvedReply.objectId }, {
            isAccepted: false,
            updatedAt: now(),
          });
        }
        await db.update("ForumReply", { objectId: replyId }, {
          isAccepted: true,
          updatedAt: now(),
        });
        await db.update("ForumThread", { objectId: thread.objectId }, {
          solvedReply: ptr("ForumReply", replyId),
          updatedAt: now(),
        });
        // One that a moderator closed stays closed.
        await db.updateIf("ForumThread", thread.objectId, { status: { $ne: "closed" } }, {
          status: "solved",
        });
        if (events) events.emit("Forum.solved", { threadId: thread.objectId, replyId });
        return { success: true };
      },

      /**
       * The category if the caller moderates its member list (master key, or an admin of its workspace). A
       * category the caller cannot see is a 404; one it sees but does not moderate, a 403.
       */
      async moderatedCategory(categoryId: unknown, ctx: any) {
        requireCaller(ctx);
        const cat = typeof categoryId === "string" && categoryId
          ? await db.read("ForumCategory", categoryId)
          : null;
        const viewer = viewerOf(ctx);
        if (!cat || !(await viewer.visible(cat))) {
          throw ZenithErrors.notFound("ForumCategory", String(categoryId));
        }
        if (!(await viewer.moderates(cat))) {
          throw ZenithErrors.forbidden("Only a moderator manages the members of this category.");
        }
        return cat;
      },

      async listCategoryMembers(categoryId: string, ctx: any = { master: true }) {
        await forum.moderatedCategory(categoryId, ctx);
        return {
          results: await db.find("ForumCategoryMember", { "category.objectId": categoryId }),
        };
      },

      /** Adds `userId` to the category's member list (idempotent). */
      async addCategoryMember(categoryId: string, userId: unknown, ctx: any = { master: true }) {
        await forum.moderatedCategory(categoryId, ctx);
        if (typeof userId !== "string" || !USER_ID.test(userId)) {
          throw ZenithErrors.validationFailed("userId must be a user objectId.");
        }
        const [existing] = await db.find("ForumCategoryMember", {
          "category.objectId": categoryId,
          "user.objectId": userId,
        });
        if (existing) return existing;
        return db.create("ForumCategoryMember", {
          category: ptr("ForumCategory", categoryId),
          user: ptr("_User", userId),
          addedBy: authorPtr(ctx),
          createdAt: now(),
        });
      },

      async removeCategoryMember(categoryId: string, userId: string, ctx: any = { master: true }) {
        await forum.moderatedCategory(categoryId, ctx);
        if (typeof userId !== "string" || !USER_ID.test(userId)) {
          throw ZenithErrors.validationFailed("userId must be a user objectId.");
        }
        await db.delete("ForumCategoryMember", {
          "category.objectId": categoryId,
          "user.objectId": userId,
        });
        return { success: true };
      },

      /** One vote per user and target (a post, thread or reply the caller can read); `value` is 1 or -1. */
      async vote(targetClassName: unknown, targetId: unknown, value: unknown, ctx: any) {
        if (!userIdOf(ctx)) throw ZenithErrors.unauthorized();
        if (typeof targetClassName !== "string" || !VOTE_TARGETS.includes(targetClassName)) {
          throw ZenithErrors.validationFailed(
            `targetClassName must be one of ${VOTE_TARGETS.join(", ")}.`,
          );
        }
        if (typeof targetId !== "string" || !targetId) {
          throw ZenithErrors.validationFailed("targetId is required.");
        }
        if (value !== 1 && value !== -1) {
          throw ZenithErrors.validationFailed("value must be 1 or -1.");
        }
        const target = targetClassName === "BlogPost"
          ? await postFor(targetId, ctx)
          : targetClassName === "ForumThread"
          ? await threadFor(targetId, ctx)
          : (await replyFor(targetId, ctx)).reply;

        const me = userIdOf(ctx)!;
        let change = 0;
        let [mine] = await db.find("ContentVote", {
          targetClassName,
          targetId,
          "user.objectId": me,
        });
        if (!mine) {
          const { row, created } = await createOnce(db, "ContentVote", [
            me,
            targetClassName,
            targetId,
          ], {
            targetClassName,
            targetId,
            value,
            user: ptr("_User", me),
            createdAt: now(),
          });
          mine = row;
          if (created) change = value;
        }
        // Whoever changes the vote adds the difference, once: nobody reads the votes of the others.
        if (
          mine.value !== value &&
          await db.updateIf("ContentVote", mine.objectId, { value: mine.value }, {
            value,
            updatedAt: now(),
          })
        ) change = value - mine.value;
        if (!change) return { voteCount: target.voteCount ?? 0 };
        const counted = await db.update(targetClassName, { objectId: targetId }, {
          voteCount: { __op: "Increment", amount: change },
          updatedAt: now(),
        });
        return { voteCount: counted?.voteCount ?? 0 };
      },
    };

    // ─── Rutas ────────────────────────────────────────────────────────────────

    const route = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      summary: string,
      tags: string[],
      run: (req: Request, ctx: any, p: Record<string, string>) => Promise<Response>,
      access: "user" | "master" = "user",
    ) => ({
      access,
      method,
      path,
      // Read-only master access reads these classes through /classes, which checks them.
      readOnly: false,
      _openapi: { summary, tags },
      handler: async (req: Request, ctx: any) => {
        try {
          return await run(req, ctx, pathParams(path, req.url) ?? {});
        } catch (e) {
          return errRes(e);
        }
      },
    });
    const gone = () => new Response(null, { status: 204 });
    const BLOG = ["Blog"];
    const FORUM = ["Forum"];

    const blogforum_routes = [
      // Blog
      route(
        "GET",
        "/zen/blog/posts",
        "Lista los posts del blog",
        BLOG,
        async (req, ctx) => jsonRes(await blog.list(queryParams(new URL(req.url)), ctx)),
      ),
      route(
        "GET",
        "/zen/blog/posts/:slug",
        "Lee un post por su slug",
        BLOG,
        async (_r, ctx, p) => jsonRes(await blog.getBySlug(p.slug, ctx)),
      ),
      route(
        "POST",
        "/zen/blog/posts",
        "Crea un post del blog",
        BLOG,
        async (req, ctx) => jsonRes(await blog.create(await req.json(), ctx), 201),
      ),
      route(
        "PUT",
        "/zen/blog/posts/:objectId",
        "Actualiza un post del blog",
        BLOG,
        async (req, ctx, p) => jsonRes(await blog.update(p.objectId, await req.json(), ctx)),
      ),
      route(
        "DELETE",
        "/zen/blog/posts/:objectId",
        "Borra un post del blog",
        BLOG,
        async (_r, ctx, p) => {
          await blog.delete(p.objectId, ctx);
          return gone();
        },
      ),
      // Premium access granted by an operator (an active subscription entitles without a grant).
      route(
        "GET",
        "/zen/blog/premium/grants",
        "Lista los accesos premium concedidos",
        BLOG,
        async () => jsonRes(await blog.listGrants()),
        "master",
      ),
      route(
        "PUT",
        "/zen/blog/premium/grants/:userId",
        "Concede acceso premium a un usuario (expiresAt y note opcionales)",
        BLOG,
        async (req, ctx, p) => {
          const text = await req.text();
          let body: unknown = {};
          try {
            if (text) body = JSON.parse(text);
          } catch (_e) {
            throw ZenithErrors.validationFailed("The body must be JSON.");
          }
          return jsonRes(await blog.grantPremium(p.userId, body as Record<string, any>, ctx));
        },
        "master",
      ),
      route(
        "DELETE",
        "/zen/blog/premium/grants/:userId",
        "Revoca el acceso premium de un usuario",
        BLOG,
        async (_r, _ctx, p) => jsonRes(await blog.revokePremium(p.userId)),
        "master",
      ),
      // Forum
      route(
        "GET",
        "/zen/forum/categories",
        "Lista las categorías del foro",
        FORUM,
        async (_r, ctx) => jsonRes(await forum.listCategories(ctx)),
      ),
      route(
        "POST",
        "/zen/forum/categories",
        "Crea una categoría",
        FORUM,
        async (req) => jsonRes(await forum.createCategory(await req.json()), 201),
        "master",
      ),
      route(
        "PUT",
        "/zen/forum/categories/:objectId",
        "Edita una categoría (moderación)",
        FORUM,
        async (req, _ctx, p) => jsonRes(await forum.updateCategory(p.objectId, await req.json())),
        "master",
      ),
      // Members of a private category: the master key or an admin of the category's workspace.
      route(
        "GET",
        "/zen/forum/categories/:objectId/members",
        "Lista los miembros de una categoría (moderadores)",
        FORUM,
        async (_r, ctx, p) => jsonRes(await forum.listCategoryMembers(p.objectId, ctx)),
      ),
      route(
        "POST",
        "/zen/forum/categories/:objectId/members",
        "Añade un miembro a una categoría (moderadores)",
        FORUM,
        async (req, ctx, p) => {
          const b = await req.json();
          return jsonRes(await forum.addCategoryMember(p.objectId, b?.userId, ctx), 201);
        },
      ),
      route(
        "DELETE",
        "/zen/forum/categories/:objectId/members/:userId",
        "Quita un miembro de una categoría (moderadores)",
        FORUM,
        async (_r, ctx, p) => jsonRes(await forum.removeCategoryMember(p.objectId, p.userId, ctx)),
      ),
      route(
        "GET",
        "/zen/forum/threads",
        "Lista los hilos del foro",
        FORUM,
        async (req, ctx) => jsonRes(await forum.listThreads(queryParams(new URL(req.url)), ctx)),
      ),
      route(
        "POST",
        "/zen/forum/threads",
        "Crea un hilo",
        FORUM,
        async (req, ctx) => jsonRes(await forum.createThread(await req.json(), ctx), 201),
      ),
      route(
        "GET",
        "/zen/forum/threads/:objectId",
        "Lee un hilo con sus respuestas",
        FORUM,
        async (req, ctx, p) =>
          jsonRes(await forum.getThread(p.objectId, ctx, queryParams(new URL(req.url)))),
      ),
      route(
        "PUT",
        "/zen/forum/threads/:objectId",
        "Edita un hilo (su autor; el estado y el fijado, la master key)",
        FORUM,
        async (req, ctx, p) => jsonRes(await forum.updateThread(p.objectId, await req.json(), ctx)),
      ),
      route(
        "DELETE",
        "/zen/forum/threads/:objectId",
        "Borra un hilo con sus respuestas",
        FORUM,
        async (_r, ctx, p) => {
          await forum.deleteThread(p.objectId, ctx);
          return gone();
        },
      ),
      route(
        "POST",
        "/zen/forum/threads/:threadId/replies",
        "Responde a un hilo",
        FORUM,
        async (req, ctx, p) =>
          jsonRes(await forum.replyThread(p.threadId, await req.json(), ctx), 201),
      ),
      route(
        "PUT",
        "/zen/forum/replies/:objectId",
        "Edita una respuesta",
        FORUM,
        async (req, ctx, p) => jsonRes(await forum.updateReply(p.objectId, await req.json(), ctx)),
      ),
      route(
        "DELETE",
        "/zen/forum/replies/:objectId",
        "Borra una respuesta",
        FORUM,
        async (_r, ctx, p) => {
          await forum.deleteReply(p.objectId, ctx);
          return gone();
        },
      ),
      route(
        "POST",
        "/zen/forum/replies/:replyId/accept",
        "Acepta una respuesta (la marca como solución)",
        FORUM,
        async (_r, ctx, p) => jsonRes(await forum.acceptReply(p.replyId, ctx)),
      ),
      // Votes (Blog + Forum)
      route(
        "POST",
        "/zen/content/vote",
        "Vota un contenido (post del blog, hilo del foro o respuesta)",
        ["Blog", "Forum"],
        async (req, ctx) => {
          const b = await req.json();
          return jsonRes(await forum.vote(b?.targetClassName, b?.targetId, b?.value, ctx));
        },
      ),
    ];

    const MASTER_ONLY = "boolean Solo con la master key";
    const MODERATION = {
      status: oneOf(THREAD_STATUS, "Solo con la master key"),
      isPinned: MASTER_ONLY,
      isPremium: MASTER_ONLY,
    };
    describeBodies(blogforum_routes, {
      "POST /zen/blog/posts": ruled(POST_FIELDS, ["title"], { isPremium: MASTER_ONLY }),
      "PUT /zen/blog/posts/:objectId": ruled(POST_FIELDS, [], { isPremium: MASTER_ONLY }),
      "PUT /zen/blog/premium/grants/:userId": ruled(GRANT_FIELDS),
      "POST /zen/forum/categories": ruled(CATEGORY_FIELDS, ["name"]),
      "PUT /zen/forum/categories/:objectId": ruled(CATEGORY_FIELDS),
      "POST /zen/forum/categories/:objectId/members": object({ userId: "string!" }),
      "POST /zen/forum/threads": ruled(THREAD_FIELDS, ["title"], {
        categoryId: "string!",
        ...MODERATION,
      }),
      "PUT /zen/forum/threads/:objectId": ruled(THREAD_FIELDS, [], MODERATION),
      "POST /zen/forum/threads/:threadId/replies": ruled(REPLY_FIELDS, ["body"], {
        parentId: "string La respuesta a la que contesta",
      }),
      "PUT /zen/forum/replies/:objectId": ruled(REPLY_FIELDS),
      "POST /zen/forum/replies/:replyId/accept": null,
      "POST /zen/content/vote": object({
        targetClassName: oneOf(VOTE_TARGETS),
        targetId: "string",
        value: { type: "integer", enum: [1, -1] },
      }, { required: ["targetClassName", "targetId", "value"] }),
    });

    const locked = { locked: "boolean Es premium y quien llama no lo tiene: sin el texto" };
    const post = stored(CONTENT_SCHEMAS.BlogPost, locked);
    const category = stored(CONTENT_SCHEMAS.ForumCategory);
    const member = stored(CONTENT_SCHEMAS.ForumCategoryMember);
    const grant = stored(CONTENT_SCHEMAS.PremiumGrant);
    const thread = stored(CONTENT_SCHEMAS.ForumThread, locked);
    const reply = stored(CONTENT_SCHEMAS.ForumReply);
    const success = object({ success: "boolean!" });
    describeAnswers(blogforum_routes, {
      "GET /zen/blog/posts": results(post),
      "GET /zen/blog/posts/:slug": post,
      "POST /zen/blog/posts": { 201: post },
      "PUT /zen/blog/posts/:objectId": post,
      "DELETE /zen/blog/posts/:objectId": null,
      "GET /zen/blog/premium/grants": results(grant),
      "PUT /zen/blog/premium/grants/:userId": grant,
      "DELETE /zen/blog/premium/grants/:userId": object({
        success: "boolean!",
        revoked: "integer!",
      }),
      "GET /zen/forum/categories": results(category),
      "POST /zen/forum/categories": { 201: category },
      "PUT /zen/forum/categories/:objectId": category,
      "GET /zen/forum/categories/:objectId/members": results(member),
      "POST /zen/forum/categories/:objectId/members": { 201: member },
      "DELETE /zen/forum/categories/:objectId/members/:userId": success,
      "GET /zen/forum/threads": results(thread),
      "POST /zen/forum/threads": { 201: thread },
      "GET /zen/forum/threads/:objectId": stored(CONTENT_SCHEMAS.ForumThread, {
        ...locked,
        replies: listOf(reply),
      }),
      "PUT /zen/forum/threads/:objectId": thread,
      "DELETE /zen/forum/threads/:objectId": null,
      "POST /zen/forum/threads/:threadId/replies": { 201: reply },
      "PUT /zen/forum/replies/:objectId": reply,
      "DELETE /zen/forum/replies/:objectId": null,
      "POST /zen/forum/replies/:replyId/accept": success,
      "POST /zen/content/vote": object({ voteCount: "integer!" }),
    });

    return { blogforum_routes, blog, forum };
  },
});
