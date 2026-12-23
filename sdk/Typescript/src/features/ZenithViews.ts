import { RESTController } from "../rest/RESTController.js";

type Op = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "notIn" | "like" | "ilike" | "is" | "isNot" | "startsWith" | "endsWith";

/** A saved view of a list (table, kanban…), with its filters, sorts and columns. */
export interface ZenithViewInput {
  name: string;
  objectType: string;
  type?: "table" | "kanban" | "calendar" | "list" | "board";
  icon?: string;
  isDefault?: boolean;
  /** Shared with a workspace: needs `workspaceId`. */
  isShared?: boolean;
  workspaceId?: string | null;
  kanbanFieldName?: string | null;
  position?: number;
  filters?: { fieldName: string; operator: Op; value?: string | null; displayValue?: string | null; isActive?: boolean; position?: number }[];
  sorts?: { fieldName: string; direction?: "asc" | "desc"; position?: number }[];
  fields?: { fieldName: string; isVisible?: boolean; width?: number; position?: number }[];
}

export interface ZenithView extends ZenithViewInput {
  objectId: string;
  owner?: { __type: "Pointer"; className: "_User"; objectId: string };
  createdAt: string;
  updatedAt: string;
}

const enc = encodeURIComponent;

/** Saved views (`/zen/views`), with the user's session: yours, and the shared ones of your workspaces. */
export class ZenithViews {
  /** The views of `objectType`, by position. Without filters, sorts and fields: read one with `get`. */
  public static async list(objectType: string): Promise<ZenithView[]> {
    const res = await RESTController.request("GET", "/zen/views", { objectType });
    return Array.isArray(res?.results) ? res.results : [];
  }

  /** One view, with its filters, sorts and fields. */
  public static async get(objectId: string): Promise<ZenithView> {
    return await RESTController.request("GET", `/zen/views/${enc(objectId)}`);
  }

  /** Creates a view (each list up to 100 items). */
  public static async create(view: ZenithViewInput): Promise<ZenithView> {
    return await RESTController.request("POST", "/zen/views", view);
  }

  /** Changes your view; a `filters`, `sorts` or `fields` list sent replaces the stored one. */
  public static async update(objectId: string, changes: Partial<ZenithViewInput>): Promise<ZenithView> {
    return await RESTController.request("PUT", `/zen/views/${enc(objectId)}`, changes);
  }

  /** Deletes your view and its items. */
  public static async delete(objectId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/views/${enc(objectId)}`);
  }

  /**
   * A record's timeline (`/zen/timeline/:class/:id`): its notes, tasks, comments, attachments and activities, newest
   * first, each with `_timelineType` and `_icon`. `limit` up to 100. A record you cannot read is code 101.
   */
  public static async timeline(
    className: string,
    objectId: string,
    opts: { limit?: number; skip?: number } = {},
  ): Promise<{ results: (Record<string, unknown> & { _timelineType: string; _icon: string })[]; total: number; hasMore: boolean }> {
    return await RESTController.send("GET", `/zen/timeline/${enc(className)}/${enc(objectId)}`, { query: opts });
  }
}
