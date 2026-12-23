/**
 * ZenithFavoritesTags — SDK client for /zen/favorites and /zen/tags
 */
import type { Zenith } from "../core/Zenith.ts";
import { RESTController } from "../rest/RESTController.js";

export interface ZenithFavorite  { objectId: string; user: any; targetClassName: string; targetId: string; position: number; createdAt: string; }
export interface ZenithTag       { objectId: string; name: string; color: string; icon?: string; description?: string; workspaceId?: string; createdAt: string; }
export interface ZenithTagAssign { objectId: string; tag: any; targetClassName: string; targetId: string; assignedBy?: any; createdAt: string; }

const enc = encodeURIComponent;

export class ZenithFavoritesTags {
  // Every call goes through RESTController.send: the server's refusal is a ZenithError, a 209 ends the session and a
  // cookie session renews first.
  constructor(_z?: typeof Zenith) {}

  // ── Favorites ──────────────────────────────────────────────────────────────

  async listFavorites(): Promise<{ results: ZenithFavorite[] }> {
    return await RESTController.send("GET", "/zen/favorites");
  }

  /** Toggle: agrega si no existe, quita si existe */
  async toggleFavorite(targetClassName: string, targetId: string): Promise<{ added: boolean; favorite?: ZenithFavorite }> {
    return await RESTController.send("POST", "/zen/favorites/toggle", { body: { targetClassName, targetId } });
  }

  /** Drag & drop — enviar array de objectIds en el nuevo orden */
  async reorderFavorites(ids: string[]): Promise<{ success: boolean }> {
    return await RESTController.send("PUT", "/zen/favorites/reorder", { body: { ids } });
  }

  // ── Tags CRUD ──────────────────────────────────────────────────────────────

  async listTags(workspaceId?: string): Promise<{ results: ZenithTag[] }> {
    return await RESTController.send("GET", "/zen/tags", { query: { workspaceId } });
  }

  async createTag(data: { name: string; color?: string; icon?: string; description?: string; workspaceId?: string }): Promise<ZenithTag> {
    return await RESTController.send("POST", "/zen/tags", { body: data });
  }

  async updateTag(objectId: string, data: Partial<ZenithTag>): Promise<ZenithTag> {
    return await RESTController.send("PUT", `/zen/tags/${enc(objectId)}`, { body: data });
  }

  async deleteTag(objectId: string): Promise<{ success: boolean; removedAssignments: number }> {
    return await RESTController.send("DELETE", `/zen/tags/${enc(objectId)}`);
  }

  // ── Tag Assignments ────────────────────────────────────────────────────────

  async assignTag(tagId: string, targetClassName: string, targetId: string): Promise<ZenithTagAssign> {
    return await RESTController.send("POST", `/zen/tags/${enc(tagId)}/assign`, { body: { targetClassName, targetId } });
  }

  async unassignTag(tagId: string, targetClassName: string, targetId: string): Promise<{ success: boolean }> {
    return await RESTController.send("POST", `/zen/tags/${enc(tagId)}/unassign`, { body: { targetClassName, targetId } });
  }

  async getTagsForRecord(targetClassName: string, targetId: string): Promise<{ results: ZenithTag[] }> {
    return await RESTController.send("GET", `/zen/tags/record/${enc(targetClassName)}/${enc(targetId)}`);
  }

  async getRecordsByTag(tagId: string): Promise<{ results: ZenithTagAssign[] }> {
    return await RESTController.send("GET", `/zen/tags/${enc(tagId)}/records`);
  }
}
