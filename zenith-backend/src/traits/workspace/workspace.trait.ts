// deno-lint-ignore-file no-unused-vars
/**
 * Workspace Trait — Gestión de miembros, roles e invitaciones.
 *
 * Equivalente al sistema de Workspace Members de Twenty CRM.
 * Roles: admin | member | guest
 *
 * Las API keys no viven aquí: hay un solo sistema, `security/api-keys` (`/zen/api-keys`, ADR-015).
 * Este trait tenía otro (`/zen/apikeys`, clase ZenithApiKey): las keys se guardaban con SHA-256 sin
 * sal y ningún middleware las aceptaba.
 */
import {
  describeAnswers,
  describeBodies,
  object,
  oneOf,
  results,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import {
  defineTraitClasses,
  errRes,
  isDuplicate,
  jsonRes,
  now,
  pathParams,
  ptr,
} from "../../core/trait-utils.ts";
import { randomHex, sha256Hex } from "../../core/crypto.ts";

const WORKSPACE_SCHEMAS = {
  WorkspaceMember: {
    user: { type: "Pointer", targetClass: "_User", required: true },
    workspaceId: { type: "String", required: true },
    role: { type: "String", defaultValue: "member" }, // admin|member|guest
    status: { type: "String", defaultValue: "active" }, // active|inactive|suspended
    invitedBy: { type: "Pointer", targetClass: "_User" },
    joinedAt: { type: "Date" },
    avatarUrl: { type: "String" },
  },
  WorkspaceInvitation: {
    email: { type: "String", required: true },
    role: { type: "String", defaultValue: "member" },
    workspaceId: { type: "String", required: true },
    tokenHash: { type: "String", required: true }, // SHA-256 del token: el token solo se entrega una vez
    invitedBy: { type: "Pointer", targetClass: "_User" },
    expiresAt: { type: "Date", required: true },
    acceptedAt: { type: "Date" },
    status: { type: "String", defaultValue: "pending" }, // pending|accepted|expired|revoked
  },
} as const;

/**
 * Workspace trait: workspace members, their roles (`admin`, `member`, `guest`) and invitations
 * under `/zen/workspace/*`.
 */
/**
 * Who joins when an invitation is accepted. A user joins as themselves (`ctx.user`): a `userId` in
 * the body that is not theirs is 403, so holding a token never lets anyone sign someone else up. Only
 * the master key (an administration tool) may name the member in the body.
 */
export function invitedMember(body: { userId?: unknown }, ctx: any): string {
  const self = ctx?.user?.objectId ? String(ctx.user.objectId) : undefined;
  const named = body?.userId;
  if (named !== undefined && (typeof named !== "string" || !named)) {
    throw ZenithErrors.validationFailed("userId must be a string.");
  }
  if (ctx?.master === true) {
    const member = (named as string | undefined) ?? self;
    if (!member) throw ZenithErrors.validationFailed("userId is required with the master key.");
    return member;
  }
  if (!self) throw ZenithErrors.unauthorized("A session is needed to accept the invitation.");
  if (named !== undefined && named !== self) {
    throw ZenithErrors.forbidden("You can only accept an invitation for yourself.");
  }
  return self;
}

/**
 * Workspace trait: members, roles (`admin`, `member`, `guest`) and invitations of a workspace.
 *
 * @barrits-trait ZenithWorkspace
 * @barrits-summary ZenithWorkspace
 * @barrits-provides workspace_routes, workspace
 * @barrits-consumes db
 * @barrits-tags uses:events, uses:schema
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const WorkspaceTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithWorkspace",
  provides: ["workspace_routes", "workspace"],
  consumes: ["db"],
  tags: ["uses:events", "uses:schema"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Workspace Members (roles Admin/Member/Guest) and Invitations by email with a one-time token (stored hashed).",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithWorkspace", WORKSPACE_SCHEMAS, {
      WorkspaceMember: ["user.objectId,status", "workspaceId"],
    });

    /**
     * A person in; null when another request made them a member first. The id is their own in that workspace, so the
     * database refuses the second of two at once.
     */
    const join = async (workspaceId: string, userId: string, role: string, invitedBy: unknown) => {
      const at = now();
      try {
        const member = await db.create("WorkspaceMember", {
          objectId: (await sha256Hex(JSON.stringify([workspaceId, userId]))).slice(0, 24),
          user: ptr("_User", userId),
          workspaceId,
          role,
          status: "active",
          invitedBy,
          joinedAt: at,
          createdAt: at,
          updatedAt: at,
        });
        if (events) events.emit("Workspace.memberJoined", member);
        return member;
      } catch (e) {
        if (isDuplicate(e)) return null;
        throw e;
      }
    };

    // ── traitApi ──────────────────────────────────────────────────────────────

    /** What of a member may be changed. */
    const memberPatch = (data: Record<string, any>): { role?: string; status?: string } =>
      Object.fromEntries(
        Object.entries(data).filter(([k]) => ["role", "status", "avatarUrl"].includes(k)),
      );

    const api = {
      // ── Members ──────────────────────────────────────────────────────────────

      async listMembers(workspaceId: string) {
        const results = await db.find("WorkspaceMember", { workspaceId });
        return { results };
      },
      async getMember(objectId: string) {
        const m = await db.read("WorkspaceMember", objectId);
        if (!m) throw ZenithErrors.notFound("WorkspaceMember", objectId);
        return m;
      },
      async updateMember(objectId: string, data: { role?: string; status?: string }, ctx: any) {
        const existing = await db.read("WorkspaceMember", objectId);
        if (!existing) throw ZenithErrors.notFound("WorkspaceMember", objectId);
        return db.update("WorkspaceMember", { objectId }, {
          ...memberPatch(data),
          updatedAt: now(),
        });
      },
      async removeMember(objectId: string, ctx: any) {
        const existing = await db.read("WorkspaceMember", objectId);
        if (!existing) throw ZenithErrors.notFound("WorkspaceMember", objectId);
        await db.delete("WorkspaceMember", { objectId });
        if (events) {
          events.emit("Workspace.memberRemoved", { objectId, workspaceId: existing.workspaceId });
        }
        return { success: true };
      },

      // ── Invitations ───────────────────────────────────────────────────────────

      async invite(workspaceId: string, email: string, role: string, ctx: any) {
        if (!email) throw ZenithErrors.validationFailed("email is required.");
        const token = randomHex(32);
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(); // 7 días
        const invitation = await db.create("WorkspaceInvitation", {
          email,
          role: role ?? "member",
          workspaceId,
          tokenHash: await sha256Hex(token),
          expiresAt,
          status: "pending",
          invitedBy: ctx.user ? ptr("_User", ctx.user.objectId) : null,
          createdAt: now(),
          updatedAt: now(),
        });
        if (events) events.emit("Workspace.invited", { email, role, workspaceId, token });
        // token se retorna SOLO en la respuesta inicial — nunca más
        const { tokenHash: _hash, ...safe } = invitation;
        return { ...safe, inviteUrl: `/zen/workspace/invitations/accept?token=${token}` };
      },
      /**
       * Accepts an invitation for `userId`. With `forUser` (a user accepting through the route), the user's email
       * in `_User` must be the invited one, case aside: before, anyone holding the link (a forwarded email, a
       * shared screen, a log) joined the workspace with the invited role. The master key and server code may name
       * any user.
       */
      async acceptInvitation(token: string, userId: string, opts: { forUser?: boolean } = {}) {
        if (typeof token !== "string" || !token) {
          throw ZenithErrors.validationFailed("token is required.");
        }
        if (typeof userId !== "string" || !userId) {
          throw ZenithErrors.validationFailed("userId is required.");
        }
        const invitations = await db.find("WorkspaceInvitation", {
          tokenHash: await sha256Hex(token),
          status: "pending",
        });
        const inv = invitations[0];
        if (!inv) throw ZenithErrors.notFound("WorkspaceInvitation");
        if (new Date(inv.expiresAt) < new Date()) {
          await db.update("WorkspaceInvitation", { objectId: inv.objectId }, { status: "expired" });
          throw ZenithErrors.invalidRequest("The invitation has expired.");
        }
        if (opts.forUser) {
          const profile = await db.read("_User", userId).catch(() => null);
          const email = typeof profile?.email === "string"
            ? profile.email.trim().toLowerCase()
            : "";
          if (!email || email !== String(inv.email ?? "").trim().toLowerCase()) {
            // The invitation stays pending: its rightful user may still accept it.
            throw ZenithErrors.forbidden("This invitation was sent to another email address.");
          }
          // An address the user has not proved is only a claim: anyone could sign up with it.
          if (profile?.emailVerified !== true) {
            throw ZenithErrors.forbidden(
              "Verify your email address before accepting this invitation.",
            );
          }
        }
        // Already a member: the invitation is used up, the membership stays as it is (no second row).
        const [already] = await db.find("WorkspaceMember", {
          workspaceId: inv.workspaceId,
          "user.objectId": userId,
        });
        if (already) {
          await db.update("WorkspaceInvitation", { objectId: inv.objectId }, {
            status: "accepted",
            acceptedAt: now(),
          });
          return already;
        }
        const member = await join(inv.workspaceId, userId, inv.role, inv.invitedBy);
        await db.update("WorkspaceInvitation", { objectId: inv.objectId }, {
          status: "accepted",
          acceptedAt: now(),
        });
        // Another invitation accepted at the same time: that membership stays.
        return member ?? await db.findOne("WorkspaceMember", {
          workspaceId: inv.workspaceId,
          "user.objectId": userId,
        });
      },
    };

    // ── The team ──────────────────────────────────────────────────────────────
    // What `/admin/workspaces` (traits/admin/admin-engage.ts) and the routes below do for a person, once each has
    // checked its permissions. A workspace that has an active administrator keeps one: only the master key may leave it
    // without.

    const nobodyLeft = () =>
      new ZenithError(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "This is the workspace's last administrator.",
        409,
      );
    const activeAdmin = (m: any) => m.role === "admin" && m.status === "active";
    const team = {
      /** The workspaces with members, by name. */
      async list(where: Record<string, unknown>, page: { limit: number; skip: number }) {
        const groups = [
          { $match: where },
          {
            $group: {
              objectId: "$workspaceId",
              members: { $sum: 1 },
              admins: {
                $sum: {
                  $cond: [
                    { $and: [{ $eq: ["$role", "admin"] }, { $eq: ["$status", "active"] }] },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ];
        const [rows, total] = await Promise.all([
          page.limit
            ? db.aggregate("WorkspaceMember", [
              ...groups,
              { $sort: { objectId: 1 } },
              { $skip: page.skip },
              { $limit: page.limit },
            ])
            : [],
          db.aggregate("WorkspaceMember", [...groups, { $count: "count" }]),
        ]);
        return {
          results: rows.map((r: any) => ({
            workspaceId: String(r.objectId),
            members: r.members,
            admins: r.admins,
          })),
          count: total[0]?.count ?? 0,
        };
      },
      /** A person in, without an invitation. */
      async add(workspaceId: string, userId: string, role: string, by: string) {
        const same = { workspaceId, "user.objectId": userId };
        const already = () => ZenithErrors.duplicate("member", userId);
        if (await db.findOne("WorkspaceMember", same)) throw already();
        const member = await join(workspaceId, userId, role, ptr("_User", by));
        if (!member) throw already();
        return member;
      },
      async change(objectId: string, patch: { role?: string; status?: string }) {
        const before = await api.getMember(objectId);
        const after = await db.update("WorkspaceMember", { objectId }, {
          ...patch,
          updatedAt: now(),
        });
        // Asked after writing, and put back: two at once cannot both pass.
        if (
          activeAdmin(before) && !activeAdmin({ ...before, ...patch }) &&
          !await db.findOne("WorkspaceMember", {
            workspaceId: before.workspaceId,
            role: "admin",
            status: "active",
          })
        ) {
          await db.update("WorkspaceMember", { objectId }, {
            role: before.role,
            status: before.status,
          });
          throw nobodyLeft();
        }
        return after;
      },
      async remove(objectId: string) {
        // Out first as anybody else is, so that the last administrator is refused.
        await team.change(objectId, { status: "inactive" });
        await api.removeMember(objectId, { master: true });
      },
      async revokeInvitation(objectId: string) {
        const revoked = await db.updateIf("WorkspaceInvitation", objectId, { status: "pending" }, {
          status: "revoked",
          updatedAt: now(),
        });
        if (!revoked) throw ZenithErrors.notFound("WorkspaceInvitation", objectId);
      },
    };

    // ── Who may do what ───────────────────────────────────────────────────────
    // The routes are open to signed-in users (access user), and each one checks the caller's membership of the
    // workspace it touches: reading takes an active member, changing others takes an admin. A workspace the
    // caller is not in does not exist for it (404). The master key does everything. API keys are not accepted: a
    // key is a service, not a member.

    const ROLES = ["admin", "member", "guest"];
    const STATUSES = ["active", "inactive", "suspended"];

    /** The caller's active membership of `workspaceId`, or null. */
    const membershipOf = async (workspaceId: unknown, ctx: any) => {
      const userId = ctx?.user?.objectId;
      if (!userId || typeof workspaceId !== "string" || !workspaceId) return null;
      const [m] = await db.find("WorkspaceMember", {
        workspaceId,
        "user.objectId": String(userId),
        status: "active",
      });
      return m ?? null;
    };

    /** Throws unless the caller is the master or an active member (`admin` if `adminOnly`) of the workspace. */
    const requireMember = async (workspaceId: unknown, ctx: any, adminOnly = false) => {
      if (ctx?.master) return null;
      if (!ctx?.user?.objectId) throw ZenithErrors.unauthorized();
      const m = await membershipOf(workspaceId, ctx);
      if (!m) throw ZenithErrors.notFound("Workspace", String(workspaceId));
      if (adminOnly && m.role !== "admin") {
        throw ZenithErrors.forbidden("Only a workspace admin may do this.");
      }
      return m;
    };

    /** The member `objectId` if the caller may see it (any active member of its workspace), else 404. */
    const visibleMember = async (objectId: string, ctx: any) => {
      const target = await db.read("WorkspaceMember", objectId);
      if (!target) throw ZenithErrors.notFound("WorkspaceMember", objectId);
      if (ctx?.master) return { target, me: null };
      const me = await membershipOf(target.workspaceId, ctx);
      if (!me) throw ZenithErrors.notFound("WorkspaceMember", objectId);
      return { target, me };
    };

    // ── Rutas ─────────────────────────────────────────────────────────────────

    const workspace_routes = [
      // Members
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/workspace/:workspaceId/members",
        readOnly: false,
        _openapi: { summary: "Lista los miembros del workspace", tags: ["Workspace"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/workspace/:workspaceId/members", req.url)!;
            await requireMember(p.workspaceId, ctx);
            return jsonRes(await api.listMembers(p.workspaceId));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/workspace/members/:objectId",
        readOnly: false,
        _openapi: { summary: "Lee un miembro", tags: ["Workspace"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/workspace/members/:objectId", req.url)!;
            return jsonRes((await visibleMember(p.objectId, ctx)).target);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "PUT" as const,
        path: "/zen/workspace/members/:objectId",
        _openapi: { summary: "Actualiza el rol o el estado de un miembro", tags: ["Workspace"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/workspace/members/:objectId", req.url)!;
            const body = await req.json();
            if (!body || typeof body !== "object" || Array.isArray(body)) {
              throw ZenithErrors.validationFailed("The body must be a JSON object.");
            }
            if (body.role !== undefined && !ROLES.includes(body.role)) {
              throw ZenithErrors.validationFailed(`role must be one of ${ROLES.join(", ")}.`);
            }
            if (body.status !== undefined && !STATUSES.includes(body.status)) {
              throw ZenithErrors.validationFailed(`status must be one of ${STATUSES.join(", ")}.`);
            }
            if (body.avatarUrl !== undefined && typeof body.avatarUrl !== "string") {
              throw ZenithErrors.validationFailed("avatarUrl must be a string.");
            }
            const { target, me } = await visibleMember(p.objectId, ctx);
            // An admin changes anyone in its workspace; a member only its own avatar.
            if (me && me.role !== "admin") {
              const self = target.objectId === me.objectId;
              const onlyAvatar = Object.keys(body).every((k) => k === "avatarUrl");
              if (!self || !onlyAvatar) {
                throw ZenithErrors.forbidden("Only a workspace admin may change members.");
              }
            }
            return jsonRes(
              me
                ? await team.change(p.objectId, memberPatch(body))
                : await api.updateMember(p.objectId, body, ctx),
            );
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "DELETE" as const,
        path: "/zen/workspace/members/:objectId",
        _openapi: { summary: "Quita un miembro del workspace", tags: ["Workspace"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/workspace/members/:objectId", req.url)!;
            const { target, me } = await visibleMember(p.objectId, ctx);
            // An admin removes anyone in its workspace; anyone may leave.
            if (me && me.role !== "admin" && target.objectId !== me.objectId) {
              throw ZenithErrors.forbidden("Only a workspace admin may remove members.");
            }
            await (me ? team.remove(p.objectId) : api.removeMember(p.objectId, ctx));
            return new Response(null, { status: 204 });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      // Invitations
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/workspace/:workspaceId/invitations",
        _openapi: { summary: "Invita a un miembro al workspace", tags: ["Workspace"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/workspace/:workspaceId/invitations", req.url)!;
            await requireMember(p.workspaceId, ctx, true);
            const b = await req.json();
            if (typeof b?.email !== "string") {
              throw ZenithErrors.validationFailed("email is required.");
            }
            if (b.role !== undefined && !ROLES.includes(b.role)) {
              throw ZenithErrors.validationFailed(`role must be one of ${ROLES.join(", ")}.`);
            }
            return jsonRes(await api.invite(p.workspaceId, b.email, b.role, ctx), 201);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/workspace/invitations/accept",
        _openapi: { summary: "Acepta una invitación", tags: ["Workspace"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const b = await req.json();
            return jsonRes(
              await api.acceptInvitation(b.token, invitedMember(b, ctx), {
                forUser: ctx?.master !== true,
              }),
            );
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeBodies(workspace_routes, {
      "PUT /zen/workspace/members/:objectId": object({
        role: oneOf(ROLES),
        status: oneOf(STATUSES),
        avatarUrl: "string",
      }),
      "POST /zen/workspace/:workspaceId/invitations": object({
        email: "string!",
        role: oneOf(ROLES),
      }),
      "POST /zen/workspace/invitations/accept": object({
        token: "string!",
        userId: "string Con la master key, quien entra",
      }),
    });

    const member = stored(WORKSPACE_SCHEMAS.WorkspaceMember);
    describeAnswers(workspace_routes, {
      "GET /zen/workspace/:workspaceId/members": results(member),
      "GET /zen/workspace/members/:objectId": member,
      "PUT /zen/workspace/members/:objectId": member,
      "DELETE /zen/workspace/members/:objectId": null,
      "POST /zen/workspace/:workspaceId/invitations": {
        201: stored(WORKSPACE_SCHEMAS.WorkspaceInvitation, { inviteUrl: "string" }),
      },
      "POST /zen/workspace/invitations/accept": member,
    });

    return { workspace_routes, workspace: Object.assign(api, { team }) };
  },
});
