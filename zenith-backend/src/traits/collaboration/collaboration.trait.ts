/**
 * Collaboration Trait — Notes, Tasks, Comments, Attachments.
 *
 * Patrón Target polimórfico (igual que Twenty CRM):
 *   Una Note/Task/Comment/Attachment puede estar vinculada a CUALQUIER
 *   clase de datos (Contact, Deal, Lead, Product, etc.) mediante un
 *   campo `targetClassName + targetId` en lugar de un Pointer tipado.
 *
 * Who may do what (the routes are open to signed-in users, `access: "user"`):
 * - An item attached to a record is as visible as the record: a user reads and adds notes, tasks, comments and
 *   attachments on a record only if it may read that record through `/classes` (CLP `get` and read ACL,
 *   rest/record-access.ts). Otherwise the record and its items are a 404.
 * - The server sets the author (the session user). Writes are allowlisted per class.
 * - Only the author changes or deletes an item. The assignee of a task may move it (`status`, `position`).
 * - A task without a record belongs to its author and its assignee. A user assigns tasks only to itself.
 * - The master key does everything. API keys are not accepted: a key is a service, not an author.
 */
import {
  describeAnswers,
  describeBodies,
  fileForm,
  listOf,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { clientPaging } from "../rest/crud.guard.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import {
  defineTraitClasses,
  errRes,
  jsonRes,
  now,
  pathParams,
  ptr,
  sortResults,
} from "../../core/trait-utils.ts";
import { callerOf } from "../rest/crud.trait.ts";
import { canReadRecord, recordRef } from "../rest/record-access.ts";
import {
  contentRefusal,
  declaredType,
  readLimited,
  storedFileName,
  TooLargeError,
  uploadPolicy,
} from "../storage/upload-policy.ts";

// ─── Schemas ─────────────────────────────────────────────────────────────────

const COLLAB_SCHEMAS = {
  Note: {
    title: { type: "String" },
    body: { type: "Object" }, // Block editor JSON (Notion-style / Tiptap)
    bodyText: { type: "String" }, // Texto plano para full-text search
    targetClassName: { type: "String", required: true }, // "Contact"|"Deal"|"Lead"|...
    targetId: { type: "String", required: true },
    author: { type: "Pointer", targetClass: "_User" },
    isPinned: { type: "Boolean", defaultValue: false },
  },
  Task: {
    title: { type: "String", required: true },
    body: { type: "String" },
    status: { type: "String", defaultValue: "todo" }, // todo|in_progress|done
    priority: { type: "String", defaultValue: "medium" }, // low|medium|high|urgent
    dueAt: { type: "Date" },
    completedAt: { type: "Date" },
    assignee: { type: "Pointer", targetClass: "_User" },
    author: { type: "Pointer", targetClass: "_User" },
    targetClassName: { type: "String" },
    targetId: { type: "String" },
    position: { type: "Number", defaultValue: 0 }, // Para kanban drag & drop
  },
  Comment: {
    body: { type: "String", required: true },
    author: { type: "Pointer", targetClass: "_User", required: true },
    targetClassName: { type: "String", required: true },
    targetId: { type: "String", required: true },
    mentions: { type: "Array", defaultValue: [] }, // [{objectId, username}]
    editedAt: { type: "Date" },
  },
  Attachment: {
    name: { type: "String", required: true },
    mimeType: { type: "String" },
    size: { type: "Number" },
    url: { type: "String", required: true }, // URL del archivo en el StorageTrait
    fileId: { type: "String" }, // objectId en _File
    fileName: { type: "String" }, // nombre guardado en _File (para firmar la descarga)
    targetClassName: { type: "String", required: true },
    targetId: { type: "String", required: true },
    author: { type: "Pointer", targetClass: "_User" },
  },
} as const;

// ─── Field allowlists ────────────────────────────────────────────────────────

const TARGET: FieldRules = {
  targetClassName: { type: "string", max: 64 },
  targetId: { type: "string", max: 64 },
};
const NOTE_FIELDS: FieldRules = {
  title: { type: "string", max: 500 },
  body: { type: "json" },
  bodyText: { type: "string", max: 100_000 },
  isPinned: { type: "boolean" },
};
const TASK_STATUS = ["todo", "in_progress", "done"];
const TASK_FIELDS: FieldRules = {
  title: { type: "string", max: 500 },
  body: { type: "string", max: 100_000 },
  status: { type: "enum", values: TASK_STATUS },
  priority: { type: "enum", values: ["low", "medium", "high", "urgent"] },
  dueAt: { type: "date", nullable: true },
  position: { type: "number" },
  assigneeId: { type: "string", max: 64, nullable: true },
};
/** What the assignee of a task (not its author) may change. */
const TASK_ASSIGNEE_FIELDS = new Set(["status", "position"]);
const COMMENT_FIELDS: FieldRules = { body: { type: "string", max: 10_000 } };
const MENTION_FIELDS: FieldRules = {
  objectId: { type: "string", max: 64 },
  username: { type: "string", max: 128 },
};
const MAX_MENTIONS = 50;

/** A refused upload, as `POST /files` answers it (code 130). */
const fileError = (status: number, msg: string) =>
  new ZenithError(ZenithErrorCode.FILE_SAVE_ERROR, msg, status);

function mentionsOf(v: unknown): Record<string, any>[] {
  if (!Array.isArray(v) || v.length > MAX_MENTIONS) {
    throw ZenithErrors.validationFailed(
      `mentions must be a list of at most ${MAX_MENTIONS} items.`,
    );
  }
  return v.map((m) => pickFields(m, MENTION_FIELDS, ["objectId"]));
}

/**
 * Collaboration trait: notes, tasks, comments and attachments that can be linked to a record of
 * any class through `targetClassName` + `targetId` (`/zen/notes`, `/zen/tasks`, `/zen/comments`,
 * `/zen/attachments`).
 *
 * @barrits-trait ZenithCollaboration
 * @barrits-summary ZenithCollaboration
 * @barrits-provides collaboration_routes, collaboration
 * @barrits-consumes db, fileStore, schema, storage
 * @barrits-tags uses:events
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const CollaborationTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCollaboration",
  provides: ["collaboration_routes", "collaboration"],
  consumes: ["db", "fileStore", "schema", "storage"],
  tags: ["uses:events"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Notes (rich text), Tasks (with kanban position), Comments (@mentions), Attachments — all linked to any record via polymorphic Target pattern.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];
    const schema = deps.traits["schema"];
    const fileStore = deps.traits["storage"] ?? deps.traits["fileStore"];

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithCollaboration", COLLAB_SCHEMAS, {
      Note: ["targetId,targetClassName"],
      Task: ["targetId,targetClassName", "author.objectId", "assignee.objectId"],
      Comment: ["targetId,targetClassName"],
      Attachment: ["targetId,targetClassName"],
    });

    // ── Who may do what ───────────────────────────────────────────────────────

    const userIdOf = (ctx: any): string | null =>
      ctx?.user?.objectId ? String(ctx.user.objectId) : null;

    const requireCaller = (ctx: any) => {
      if (!ctx?.master && !userIdOf(ctx)) throw ZenithErrors.unauthorized();
    };

    /** The record `className/objectId` if the caller may read it; else 404 (whether it exists or not). */
    const requireTarget = async (className: unknown, objectId: unknown, ctx: any) => {
      requireCaller(ctx);
      const ref = recordRef(className, objectId);
      if (!(await canReadRecord({ db, schema }, ref.className, ref.objectId, callerOf(ctx)))) {
        throw ZenithErrors.notFound(ref.className, ref.objectId);
      }
      return ref;
    };

    /** The people a comment names, each one a user that exists: whoever is mentioned gets a notification. */
    const mentioned = async (value: unknown) => {
      const list = mentionsOf(value);
      const ids = [...new Set(list.map((m) => m.objectId as string))];
      const found = ids.length
        ? await db.find("_User", { objectId: { $in: ids } }, { limit: ids.length })
        : [];
      const known = new Set(found.map((u: any) => u.objectId));
      const missing = ids.find((id) => !known.has(id));
      if (missing) {
        throw ZenithErrors.validationFailed(
          `mentions: there is no user ${JSON.stringify(missing)}.`,
        );
      }
      return list;
    };

    const isAuthor = (item: any, ctx: any) =>
      !!userIdOf(ctx) && item?.author?.objectId === userIdOf(ctx);
    const isAssignee = (item: any, ctx: any) =>
      !!userIdOf(ctx) && item?.assignee?.objectId === userIdOf(ctx);

    /** Whether the caller may see `item`: its record is readable, or (a task without one) it is author or assignee. */
    const itemVisible = async (item: any, ctx: any) => {
      if (ctx?.master) return true;
      if (!item.targetClassName && !item.targetId) {
        return isAuthor(item, ctx) || isAssignee(item, ctx);
      }
      return await canReadRecord(
        { db, schema },
        item.targetClassName,
        item.targetId,
        callerOf(ctx),
      );
    };

    /**
     * The item `className/objectId` if the caller may see it (else 404). With `write`, only its author (or the
     * master key) passes; another user who sees it gets a 403.
     */
    const itemFor = async (className: string, objectId: string, ctx: any, write = false) => {
      requireCaller(ctx);
      const item = await db.read(className, objectId);
      if (!item || !(await itemVisible(item, ctx))) {
        throw ZenithErrors.notFound(className, objectId);
      }
      if (write && !ctx?.master && !isAuthor(item, ctx)) {
        throw ZenithErrors.forbidden(`Only the author may change this ${className.toLowerCase()}.`);
      }
      return item;
    };

    const author = (ctx: any) => (userIdOf(ctx) ? ptr("_User", userIdOf(ctx)!) : null);

    /** `assigneeId` as a pointer: a user assigns only itself; the master key anyone. */
    const assigneeOf = (assigneeId: unknown, ctx: any) => {
      if (assigneeId === null) return null;
      if (!ctx?.master && assigneeId !== userIdOf(ctx)) {
        throw ZenithErrors.forbidden("A user may assign a task only to itself.");
      }
      return ptr("_User", String(assigneeId));
    };

    // ── traitApi ──────────────────────────────────────────────────────────────
    // Every method takes the caller's context and applies the rules above; internal callers pass
    // `{ master: true }`.

    const api = {
      // ── Notes ────────────────────────────────────────────────────────────────

      async listNotes(targetClassName: string, targetId: string, ctx: any) {
        const t = await requireTarget(targetClassName, targetId, ctx);
        const results = await db.find("Note", {
          targetClassName: t.className,
          targetId: t.objectId,
        });
        return { results: sortResults(results, "-createdAt") };
      },
      async createNote(data: Record<string, any>, ctx: any) {
        const fields = pickFields(data, { ...NOTE_FIELDS, ...TARGET }, [
          "targetClassName",
          "targetId",
        ]);
        await requireTarget(fields.targetClassName, fields.targetId, ctx);
        const note = await db.create("Note", {
          isPinned: false,
          ...fields,
          author: author(ctx),
          createdAt: now(),
          updatedAt: now(),
        });
        if (events) events.emit("Note.created", note);
        return note;
      },
      async updateNote(objectId: string, data: Record<string, any>, ctx: any) {
        const patch = pickFields(data, NOTE_FIELDS);
        await itemFor("Note", objectId, ctx, true);
        return db.update("Note", { objectId }, { ...patch, updatedAt: now() });
      },
      async deleteNote(objectId: string, ctx: any) {
        await itemFor("Note", objectId, ctx, true);
        await db.delete("Note", { objectId });
        return { success: true };
      },

      // ── Tasks ─────────────────────────────────────────────────────────────────

      /**
       * Tasks of a record (`targetClassName` + `targetId`, which the caller must be able to read) or, without a
       * record, the caller's own (author or assignee). The master key lists anything.
       */
      async listTasks(query: Record<string, any>, ctx: any) {
        requireCaller(ctx);
        const extra: Record<string, any> = {};
        if (query.status !== undefined) {
          if (!TASK_STATUS.includes(query.status)) {
            throw ZenithErrors.validationFailed(`status must be one of ${TASK_STATUS.join(", ")}.`);
          }
          extra.status = query.status;
        }
        if (query.assigneeId !== undefined) {
          if (typeof query.assigneeId !== "string" || query.assigneeId.length > 64) {
            throw ZenithErrors.validationFailed("assigneeId must be an objectId.");
          }
          extra["assignee.objectId"] = query.assigneeId;
        }
        const order = typeof query.order === "string" && /^-?[A-Za-z]{1,64}$/.test(query.order)
          ? query.order
          : "position";
        let where = extra;
        if (query.targetClassName !== undefined || query.targetId !== undefined) {
          const t = await requireTarget(query.targetClassName, query.targetId, ctx);
          where = { ...extra, targetClassName: t.className, targetId: t.objectId };
        } else if (!ctx?.master) {
          const me = userIdOf(ctx)!;
          where = { ...extra, $or: [{ "author.objectId": me }, { "assignee.objectId": me }] };
        }
        const { limit, skip } = clientPaging(query.limit ?? 1000, query.skip);
        return {
          // By objectId among equals, so that no page repeats or loses a task.
          results: limit > 0
            ? await db.find("Task", where, { limit, skip, order: `${order},objectId` })
            : [],
          ...(query.count === "1" ? { count: await db.count("Task", where) } : {}),
        };
      },
      async createTask(data: Record<string, any>, ctx: any) {
        requireCaller(ctx);
        const fields = pickFields(data, { ...TASK_FIELDS, ...TARGET }, ["title"]);
        if (fields.targetClassName !== undefined || fields.targetId !== undefined) {
          await requireTarget(fields.targetClassName, fields.targetId, ctx);
        }
        const { assigneeId, ...rest } = fields;
        const task = await db.create("Task", {
          ...rest,
          author: author(ctx),
          assignee: assigneeId !== undefined ? assigneeOf(assigneeId, ctx) : author(ctx),
          status: rest.status ?? "todo",
          priority: rest.priority ?? "medium",
          position: rest.position ?? Date.now(),
          completedAt: rest.status === "done" ? now() : null,
          createdAt: now(),
          updatedAt: now(),
        });
        if (events) events.emit("Task.created", task);
        return task;
      },

      async updateTask(objectId: string, data: Record<string, any>, ctx: any) {
        const fields = pickFields(data, TASK_FIELDS);
        const existing = await itemFor("Task", objectId, ctx);
        if (!ctx?.master && !isAuthor(existing, ctx)) {
          const onlyMoves = Object.keys(fields).every((k) => TASK_ASSIGNEE_FIELDS.has(k));
          if (!isAssignee(existing, ctx) || !onlyMoves) {
            throw ZenithErrors.forbidden(
              "Only the author may change this task; its assignee may change status and position.",
            );
          }
        }
        const { assigneeId, ...rest } = fields;
        const patch: Record<string, any> = { ...rest, updatedAt: now() };
        if (assigneeId !== undefined) patch.assignee = assigneeOf(assigneeId, ctx);
        if (rest.status === "done" && existing.status !== "done") patch.completedAt = now();
        const updated = await db.update("Task", { objectId }, patch);
        if (events) events.emit("Task.updated", updated);
        return updated;
      },
      async deleteTask(objectId: string, ctx: any) {
        await itemFor("Task", objectId, ctx, true);
        await db.delete("Task", { objectId });
        return { success: true };
      },

      // ── Comments ──────────────────────────────────────────────────────────────

      async listComments(targetClassName: string, targetId: string, ctx: any) {
        const t = await requireTarget(targetClassName, targetId, ctx);
        const results = await db.find("Comment", {
          targetClassName: t.className,
          targetId: t.objectId,
        });
        return { results: sortResults(results, "createdAt") };
      },
      async createComment(data: Record<string, any>, ctx: any) {
        const { mentions, ...rest } = (data ?? {}) as Record<string, any>;
        const fields = pickFields(rest, { ...COMMENT_FIELDS, ...TARGET }, [
          "body",
          "targetClassName",
          "targetId",
        ]);
        await requireTarget(fields.targetClassName, fields.targetId, ctx);
        const comment = await db.create("Comment", {
          ...fields,
          author: author(ctx),
          mentions: mentions === undefined ? [] : await mentioned(mentions),
          createdAt: now(),
          updatedAt: now(),
        });
        if (events) events.emit("Comment.created", comment);
        return comment;
      },
      async updateComment(objectId: string, data: Record<string, any>, ctx: any) {
        const { mentions, ...rest } = (data ?? {}) as Record<string, any>;
        const fields = pickFields(rest, COMMENT_FIELDS, ["body"]);
        await itemFor("Comment", objectId, ctx, true);
        return db.update("Comment", { objectId }, {
          ...fields,
          ...(mentions === undefined ? {} : { mentions: await mentioned(mentions) }),
          editedAt: now(),
          updatedAt: now(),
        });
      },
      async deleteComment(objectId: string, ctx: any) {
        await itemFor("Comment", objectId, ctx, true);
        await db.delete("Comment", { objectId });
        return { success: true };
      },

      // ── Attachments ───────────────────────────────────────────────────────────

      /**
       * Attachments of a record. For a user, each one carries `downloadUrl`: a signed URL valid for an hour (the
       * file itself is readable by its uploader only, so readers of the record download it through this URL).
       */
      async listAttachments(targetClassName: string, targetId: string, ctx: any) {
        const t = await requireTarget(targetClassName, targetId, ctx);
        const results = await db.find("Attachment", {
          targetClassName: t.className,
          targetId: t.objectId,
        });
        const appQuery = typeof ctx?.appId === "string" && ctx.appId
          ? `&appId=${encodeURIComponent(ctx.appId)}`
          : "";
        const signed = await Promise.all(results.map(async (a: any) => {
          if (!a.fileName || typeof fileStore?.presignedUrl !== "function") return a;
          const url = await fileStore.presignedUrl(a.fileName, 3600).catch(() => null);
          return url ? { ...a, downloadUrl: `${url}${appQuery}` } : a;
        }));
        return { results: sortResults(signed, "-createdAt") };
      },
      /**
       * Multipart upload (`file`) attached to `?targetClassName=&targetId=`. A user's upload passes the same
       * limits as `POST /files` (size, accepted types, content matching its type) and the stored file is
       * readable by the uploader only.
       */
      async uploadAttachment(req: Request, ctx: any): Promise<any> {
        const url = new URL(req.url);
        const t = await requireTarget(
          url.searchParams.get("targetClassName"),
          url.searchParams.get("targetId"),
          ctx,
        );
        if (typeof fileStore?.upload !== "function") {
          throw ZenithErrors.invalidRequest("File storage is not available.");
        }
        const policy = typeof fileStore.uploadPolicy === "function"
          ? fileStore.uploadPolicy()
          : uploadPolicy();
        // The multipart envelope adds headers and boundaries around the file: allow some room for them.
        const limit = policy.maxBytes + 64 * 1024;
        const length = Number(req.headers.get("content-length") ?? NaN);
        let raw: Uint8Array;
        try {
          if (Number.isFinite(length) && length > limit) throw new TooLargeError(policy.maxBytes);
          raw = await readLimited(req.body, limit);
        } catch (e) {
          if (e instanceof TooLargeError) {
            throw fileError(413, e.message);
          }
          throw e;
        }
        const formData = await new Response(raw as BodyInit, {
          headers: { "content-type": req.headers.get("content-type") ?? "" },
        }).formData().catch(() => {
          throw ZenithErrors.validationFailed("The body must be multipart/form-data.");
        });
        const file = formData.get("file");
        if (!(file instanceof File)) {
          throw ZenithErrors.validationFailed("Campo 'file' requerido en el form.");
        }
        if (file.size > policy.maxBytes) {
          throw fileError(413, `The file is larger than ${policy.maxBytes} bytes.`);
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const name = storedFileName(file.name || "file");
        if (!name) throw ZenithErrors.validationFailed("Invalid file name.");
        const type = declaredType(file.type || null, file.name || "");
        const me = userIdOf(ctx);
        if (!ctx?.master) {
          const why = contentRefusal(type, bytes, policy);
          if (why) throw fileError(415, why);
        }
        const stored = await fileStore.upload(name, bytes, {
          ...(type ? { contentType: type } : {}),
          acl: me ? { [me]: { r: true, w: true } } : {},
          metadata: { owner: me, originalName: (file.name || "").slice(0, 256) },
          tenantId: ctx?.tenantId,
        });
        const attachment = await db.create("Attachment", {
          name: (file.name || name).slice(0, 256),
          mimeType: stored.contentType ?? type,
          size: file.size,
          url: stored.url,
          fileId: stored.objectId,
          fileName: stored.name,
          targetClassName: t.className,
          targetId: t.objectId,
          author: author(ctx),
          createdAt: now(),
          updatedAt: now(),
        });
        if (events) events.emit("Attachment.created", attachment);
        return attachment;
      },
      async deleteAttachment(objectId: string, ctx: any) {
        const existing = await itemFor("Attachment", objectId, ctx, true);
        await db.delete("Attachment", { objectId });
        if (existing.fileName && typeof fileStore?.delete === "function") {
          await fileStore.delete(existing.fileName).catch(() => {});
        }
        return { success: true };
      },
    };

    // ── Rutas ─────────────────────────────────────────────────────────────────

    const route = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      summary: string,
      run: (req: Request, ctx: any, p: Record<string, string>) => Promise<Response>,
    ) => ({
      access: "user" as const,
      method,
      path,
      // Read-only master access reads these classes through /classes, which checks them.
      readOnly: false,
      _openapi: { summary, tags: ["Collaboration"] },
      handler: async (req: Request, ctx: any) => {
        try {
          return await run(req, ctx, pathParams(path, req.url) ?? {});
        } catch (e) {
          return errRes(e);
        }
      },
    });
    const gone = () => new Response(null, { status: 204 });
    const query = (req: Request) => Object.fromEntries(new URL(req.url).searchParams);

    const collaboration_routes = [
      // Notes
      route(
        "GET",
        "/zen/notes/:targetClassName/:targetId",
        "Lista las notas de un registro",
        async (_r, ctx, p) => jsonRes(await api.listNotes(p.targetClassName, p.targetId, ctx)),
      ),
      route(
        "POST",
        "/zen/notes",
        "Crea una nota",
        async (req, ctx) => jsonRes(await api.createNote(await req.json(), ctx), 201),
      ),
      route(
        "PUT",
        "/zen/notes/:objectId",
        "Actualiza una nota",
        async (req, ctx, p) => jsonRes(await api.updateNote(p.objectId, await req.json(), ctx)),
      ),
      route("DELETE", "/zen/notes/:objectId", "Borra una nota", async (_r, ctx, p) => {
        await api.deleteNote(p.objectId, ctx);
        return gone();
      }),
      // Tasks
      route(
        "GET",
        "/zen/tasks",
        "Lista las tareas",
        async (req, ctx) => jsonRes(await api.listTasks(query(req), ctx)),
      ),
      route(
        "POST",
        "/zen/tasks",
        "Crea una tarea",
        async (req, ctx) => jsonRes(await api.createTask(await req.json(), ctx), 201),
      ),
      route(
        "PUT",
        "/zen/tasks/:objectId",
        "Actualiza una tarea",
        async (req, ctx, p) => jsonRes(await api.updateTask(p.objectId, await req.json(), ctx)),
      ),
      route("DELETE", "/zen/tasks/:objectId", "Borra una tarea", async (_r, ctx, p) => {
        await api.deleteTask(p.objectId, ctx);
        return gone();
      }),
      // Comments
      route(
        "GET",
        "/zen/comments/:targetClassName/:targetId",
        "Lista los comentarios de un registro",
        async (_r, ctx, p) => jsonRes(await api.listComments(p.targetClassName, p.targetId, ctx)),
      ),
      route(
        "POST",
        "/zen/comments",
        "Crea un comentario",
        async (req, ctx) => jsonRes(await api.createComment(await req.json(), ctx), 201),
      ),
      route(
        "PUT",
        "/zen/comments/:objectId",
        "Edita un comentario",
        async (req, ctx, p) => jsonRes(await api.updateComment(p.objectId, await req.json(), ctx)),
      ),
      route("DELETE", "/zen/comments/:objectId", "Borra un comentario", async (_r, ctx, p) => {
        await api.deleteComment(p.objectId, ctx);
        return gone();
      }),
      // Attachments
      route(
        "GET",
        "/zen/attachments/:targetClassName/:targetId",
        "Lista los adjuntos de un registro",
        async (_r, ctx, p) =>
          jsonRes(await api.listAttachments(p.targetClassName, p.targetId, ctx)),
      ),
      {
        ...route(
          "POST",
          "/zen/attachments",
          "Sube un adjunto (multipart/form-data)",
          async (req, ctx) => jsonRes(await api.uploadAttachment(req, ctx), 201),
        ),
        // uploadAttachment bounds the body itself (files.maxBytes plus the multipart envelope) while it streams.
        maxBodyBytes: "own" as const,
      },
      route("DELETE", "/zen/attachments/:objectId", "Borra un adjunto", async (_r, ctx, p) => {
        await api.deleteAttachment(p.objectId, ctx);
        return gone();
      }),
    ];

    const mentions = listOf(ruled(MENTION_FIELDS, ["objectId"]));
    describeBodies(collaboration_routes, {
      "POST /zen/notes": ruled({ ...NOTE_FIELDS, ...TARGET }, ["targetClassName", "targetId"]),
      "PUT /zen/notes/:objectId": ruled(NOTE_FIELDS),
      "POST /zen/tasks": ruled({ ...TASK_FIELDS, ...TARGET }, ["title"]),
      "PUT /zen/tasks/:objectId": ruled(TASK_FIELDS),
      "POST /zen/comments": ruled({ ...COMMENT_FIELDS, ...TARGET }, [
        "body",
        "targetClassName",
        "targetId",
      ], { mentions }),
      "PUT /zen/comments/:objectId": ruled(COMMENT_FIELDS, ["body"], { mentions }),
      "POST /zen/attachments": fileForm(),
    });

    const note = stored(COLLAB_SCHEMAS.Note);
    const task = stored(COLLAB_SCHEMAS.Task);
    const comment = stored(COLLAB_SCHEMAS.Comment);
    const attachment = stored(COLLAB_SCHEMAS.Attachment, { downloadUrl: "string" });
    describeAnswers(collaboration_routes, {
      "GET /zen/notes/:targetClassName/:targetId": results(note),
      "POST /zen/notes": { 201: note },
      "PUT /zen/notes/:objectId": note,
      "DELETE /zen/notes/:objectId": null,
      "GET /zen/comments/:targetClassName/:targetId": results(comment),
      "POST /zen/comments": { 201: comment },
      "PUT /zen/comments/:objectId": comment,
      "DELETE /zen/comments/:objectId": null,
      "GET /zen/attachments/:targetClassName/:targetId": results(attachment),
      "POST /zen/attachments": { 201: attachment },
      "DELETE /zen/attachments/:objectId": null,
      "GET /zen/tasks": results(task, { count: "integer Con count=1" }),
      "POST /zen/tasks": { 201: task },
      "PUT /zen/tasks/:objectId": task,
      "DELETE /zen/tasks/:objectId": null,
    });

    return { collaboration_routes, collaboration: api };
  },
});
