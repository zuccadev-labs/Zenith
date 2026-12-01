/**
 * Blog & Forum Trait — Contenido monetizable y comunidad.
 *
 * Blog: posts con rich-text, tags, SEO, draft/published, author, monetización (paywall).
 * Forum: categorías, hilos, respuestas, votos, resolución de respuesta.
 *
 * Who may do what (the routes are open to signed-in users, `access: "user"`, except creating categories):
 * - A published post is read by every user; a draft or an archived post only by its author. A premium post is
 *   listed without its body for anyone but its author: there is no subscription check yet.
 * - Forum categories, threads and replies are read by every user, except those of a private category, which
 *   are the master key's (there is no membership model for them yet).
 * - The server sets the author (the session user). Writes are allowlisted. Authors edit and delete their own
 *   posts, threads and replies; the author of a thread accepts a reply.
 * - Moderation is the master key's: categories, premium posts, pinning, closing threads, anyone's content.
 * - Votes go to posts, threads and replies the caller can read, one per user and target.
 * - API keys are not accepted: a key is a service, not an author.
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import {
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
};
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
 * @barrits-consumes cloud, db
 * @barrits-tags uses:events
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const BlogForumTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithBlogForum",
  provides: ["blogforum_routes", "blog", "forum"],
  consumes: ["cloud", "db"],
  tags: ["uses:events"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Monetizable Blog (draft/publish/premium paywall, SEO, rich-text) and Community Forum (categories, threads, replies, votes, accepted answer).",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];

    if (deps.traits["cloud"]?.defineSchema) {
      for (const [name, fields] of Object.entries(CONTENT_SCHEMAS)) {
        deps.traits["cloud"].defineSchema(name, fields, {});
      }
    }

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
    /** A premium post without its body, for anyone but its author and the master key. */
    const postView = (post: any, ctx: any) => {
      if (!post?.isPremium || ctx?.master || isAuthor(post, ctx)) return post;
      const { body: _b, bodyText: _t, ...rest } = post;
      return { ...rest, locked: true };
    };
    const categoryVisible = (cat: any, ctx: any) => ctx?.master || (!!cat && !cat.isPrivate);
    const threadVisible = async (thread: any, ctx: any) =>
      !!thread &&
      (ctx?.master ||
        categoryVisible(await db.read("ForumCategory", thread.category?.objectId), ctx));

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
        let results = await db.find("BlogPost", where);
        if (q.tag) {
          results = results.filter((p: any) => Array.isArray(p.tags) && p.tags.includes(q.tag));
        }
        results = results.filter((p: any) => postVisible(p, ctx)).map((p: any) => postView(p, ctx));
        const safeOrder = typeof order === "string" && /^-?[A-Za-z]{1,64}$/.test(order)
          ? order
          : "-publishedAt";
        return {
          results: sortResults(results, safeOrder).slice(skip || 0, (skip || 0) + (limit || 100)),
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
        return postView(post, ctx);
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
    };

    // ─── Forum API ─────────────────────────────────────────────────────────────

    const forum = {
      async listCategories(ctx: any = { master: true }) {
        requireCaller(ctx);
        const results = await db.find("ForumCategory", {});
        return {
          results: sortResults(results.filter((c: any) => categoryVisible(c, ctx)), "position"),
        };
      },

      /** Master key only (the route is `master`). */
      async createCategory(data: Record<string, any>) {
        const fields = pickFields(data, CATEGORY_FIELDS, ["name"]);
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
        let all = await db.find("ForumThread", where);
        if (!ctx?.master) {
          const open = new Set(
            (await db.find("ForumCategory", {}))
              .filter((c: any) => categoryVisible(c, ctx))
              .map((c: any) => c.objectId),
          );
          all = all.filter((t: any) => open.has(t.category?.objectId));
        }
        const safeOrder = typeof order === "string" && /^-?[A-Za-z]{1,64}$/.test(order)
          ? order
          : "-lastReplyAt";
        return {
          results: sortResults(all, safeOrder).slice(skip || 0, (skip || 0) + (limit || 100)),
        };
      },

      /** A thread with its replies (oldest first). */
      async getThread(objectId: string, ctx: any = { master: true }) {
        const thread = await threadFor(objectId, ctx);
        await db.update("ForumThread", { objectId }, { viewCount: (thread.viewCount ?? 0) + 1 })
          .catch(() => {});
        const replies = await db.find("ForumReply", { "thread.objectId": objectId });
        return { ...thread, replies: sortResults(replies, "createdAt") };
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
        if (!cat || !categoryVisible(cat, ctx)) {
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
          patch.status = "open";
        }
        await db.update("ForumThread", { objectId: reply.thread.objectId }, patch);
        return { success: true };
      },

      async acceptReply(replyId: string, ctx: any) {
        const { thread } = await replyFor(replyId, ctx);
        if (!ctx?.master && !isAuthor(thread, ctx)) {
          throw ZenithErrors.forbidden("Solo el autor del hilo puede aceptar una respuesta.");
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
          status: "solved",
          solvedReply: ptr("ForumReply", replyId),
          updatedAt: now(),
        });
        if (events) events.emit("Forum.solved", { threadId: thread.objectId, replyId });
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
        if (targetClassName === "BlogPost") await postFor(targetId, ctx);
        else if (targetClassName === "ForumThread") await threadFor(targetId, ctx);
        else await replyFor(targetId, ctx);

        const me = userIdOf(ctx)!;
        const existing = await db.find("ContentVote", {
          targetClassName,
          targetId,
          "user.objectId": me,
        });
        if (existing.length > 0) {
          await db.update("ContentVote", { objectId: existing[0].objectId }, {
            value,
            updatedAt: now(),
          });
        } else {
          await db.create("ContentVote", {
            targetClassName,
            targetId,
            value,
            user: ptr("_User", me),
            createdAt: now(),
          });
        }
        // Recalcular voteCount
        const allVotes = await db.find("ContentVote", { targetClassName, targetId });
        const voteCount = allVotes.reduce((sum: number, v: any) => sum + (v.value ?? 0), 0);
        await db.update(targetClassName, { objectId: targetId }, { voteCount, updatedAt: now() });
        return { voteCount };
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
        "Listar Blog Posts",
        BLOG,
        async (req, ctx) => jsonRes(await blog.list(queryParams(new URL(req.url)), ctx)),
      ),
      route(
        "GET",
        "/zen/blog/posts/:slug",
        "Obtener Post por slug",
        BLOG,
        async (_r, ctx, p) => jsonRes(await blog.getBySlug(p.slug, ctx)),
      ),
      route(
        "POST",
        "/zen/blog/posts",
        "Crear Blog Post",
        BLOG,
        async (req, ctx) => jsonRes(await blog.create(await req.json(), ctx), 201),
      ),
      route(
        "PUT",
        "/zen/blog/posts/:objectId",
        "Actualizar Blog Post",
        BLOG,
        async (req, ctx, p) => jsonRes(await blog.update(p.objectId, await req.json(), ctx)),
      ),
      route(
        "DELETE",
        "/zen/blog/posts/:objectId",
        "Eliminar Blog Post",
        BLOG,
        async (_r, ctx, p) => {
          await blog.delete(p.objectId, ctx);
          return gone();
        },
      ),
      // Forum
      route(
        "GET",
        "/zen/forum/categories",
        "Listar Categorías del Foro",
        FORUM,
        async (_r, ctx) => jsonRes(await forum.listCategories(ctx)),
      ),
      route(
        "POST",
        "/zen/forum/categories",
        "Crear Categoría",
        FORUM,
        async (req) => jsonRes(await forum.createCategory(await req.json()), 201),
        "master",
      ),
      route(
        "GET",
        "/zen/forum/threads",
        "Listar Hilos",
        FORUM,
        async (req, ctx) => jsonRes(await forum.listThreads(queryParams(new URL(req.url)), ctx)),
      ),
      route(
        "POST",
        "/zen/forum/threads",
        "Crear Hilo",
        FORUM,
        async (req, ctx) => jsonRes(await forum.createThread(await req.json(), ctx), 201),
      ),
      route(
        "GET",
        "/zen/forum/threads/:objectId",
        "Obtener Hilo con sus respuestas",
        FORUM,
        async (_r, ctx, p) => jsonRes(await forum.getThread(p.objectId, ctx)),
      ),
      route(
        "PUT",
        "/zen/forum/threads/:objectId",
        "Editar Hilo (autor; estado y fijado: master)",
        FORUM,
        async (req, ctx, p) => jsonRes(await forum.updateThread(p.objectId, await req.json(), ctx)),
      ),
      route(
        "DELETE",
        "/zen/forum/threads/:objectId",
        "Eliminar Hilo con sus respuestas",
        FORUM,
        async (_r, ctx, p) => {
          await forum.deleteThread(p.objectId, ctx);
          return gone();
        },
      ),
      route(
        "POST",
        "/zen/forum/threads/:threadId/replies",
        "Responder Hilo",
        FORUM,
        async (req, ctx, p) =>
          jsonRes(await forum.replyThread(p.threadId, await req.json(), ctx), 201),
      ),
      route(
        "PUT",
        "/zen/forum/replies/:objectId",
        "Editar Respuesta",
        FORUM,
        async (req, ctx, p) => jsonRes(await forum.updateReply(p.objectId, await req.json(), ctx)),
      ),
      route(
        "DELETE",
        "/zen/forum/replies/:objectId",
        "Eliminar Respuesta",
        FORUM,
        async (_r, ctx, p) => {
          await forum.deleteReply(p.objectId, ctx);
          return gone();
        },
      ),
      route(
        "POST",
        "/zen/forum/replies/:replyId/accept",
        "Aceptar Respuesta (marcar como solución)",
        FORUM,
        async (_r, ctx, p) => jsonRes(await forum.acceptReply(p.replyId, ctx)),
      ),
      // Votes (Blog + Forum)
      route(
        "POST",
        "/zen/content/vote",
        "Votar (Blog Post / Forum Thread / Reply)",
        ["Blog", "Forum"],
        async (req, ctx) => {
          const b = await req.json();
          return jsonRes(await forum.vote(b?.targetClassName, b?.targetId, b?.value, ctx));
        },
      ),
    ];

    return { blogforum_routes, blog, forum };
  },
});
