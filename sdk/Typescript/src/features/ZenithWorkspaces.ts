import { RESTController } from "../rest/RESTController.js";

export type ZenithWorkspaceRole = "admin" | "member" | "guest";

/** A member of a workspace. */
export interface ZenithWorkspaceMember {
  objectId: string;
  user: { __type: "Pointer"; className: "_User"; objectId: string };
  workspaceId: string;
  role: ZenithWorkspaceRole;
  status: "active" | "inactive" | "suspended";
  invitedBy?: unknown;
  joinedAt?: string;
  avatarUrl?: string;
  createdAt: string;
  updatedAt: string;
}

/** A pending invitation; `inviteUrl` carries its token and comes only in the answer that creates it. */
export interface ZenithWorkspaceInvitation {
  objectId: string;
  email: string;
  role: ZenithWorkspaceRole;
  workspaceId: string;
  expiresAt: string;
  status: "pending";
  inviteUrl?: string;
}

const enc = encodeURIComponent;

/** Workspaces (`/zen/workspace`), with the user's session. A workspace you are not an active member of is code 101. */
export class ZenithWorkspaces {
  /** The members of a workspace you belong to. */
  public static async members(workspaceId: string): Promise<ZenithWorkspaceMember[]> {
    const res = await RESTController.request("GET", `/zen/workspace/${enc(workspaceId)}/members`);
    return Array.isArray(res?.results) ? res.results : [];
  }

  /**
   * Invites `email` (admins only; otherwise code 119), valid 7 days. Send the answer's `inviteUrl` (it carries the
   * token) to the person; it is not shown again.
   */
  public static async invite(workspaceId: string, email: string, role: ZenithWorkspaceRole = "member"): Promise<ZenithWorkspaceInvitation> {
    return await RESTController.request("POST", `/zen/workspace/${enc(workspaceId)}/invitations`, { email, role });
  }

  /** Accepts an invitation with its token; the account's e-mail must be the invited one. Returns the membership. */
  public static async accept(token: string): Promise<ZenithWorkspaceMember> {
    return await RESTController.request("POST", "/zen/workspace/invitations/accept", { token });
  }

  /** One membership. */
  public static async member(memberId: string): Promise<ZenithWorkspaceMember> {
    return await RESTController.request("GET", `/zen/workspace/members/${enc(memberId)}`);
  }

  /** Changes a membership: an admin anything, anyone else only their own `avatarUrl`. */
  public static async updateMember(
    memberId: string,
    changes: { role?: ZenithWorkspaceRole; status?: "active" | "inactive" | "suspended"; avatarUrl?: string },
  ): Promise<ZenithWorkspaceMember> {
    return await RESTController.request("PUT", `/zen/workspace/members/${enc(memberId)}`, changes);
  }

  /** Removes a member (admins), or leaves (your own membership). */
  public static async removeMember(memberId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/workspace/members/${enc(memberId)}`);
  }
}
