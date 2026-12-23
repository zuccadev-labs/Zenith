import { RESTController } from "../rest/RESTController.js";

type Row = Record<string, unknown> & { objectId: string; createdAt: string; updatedAt: string };
export type ZenithComment = Row & { body: string; targetClassName: string; targetId: string; mentions?: { objectId: string; username?: string }[]; editedAt?: string };
export type ZenithNote = Row & { title?: string; body?: unknown; bodyText?: string; isPinned?: boolean; targetClassName: string; targetId: string };
export type ZenithAttachment = Row & { name: string; mimeType: string; size: number; url: string; targetClassName: string; targetId: string; downloadUrl?: string };
export type ZenithTaskStatus = "todo" | "in_progress" | "done";
export type ZenithTask = Row & {
  title: string;
  body?: string;
  status: ZenithTaskStatus;
  priority?: "low" | "medium" | "high" | "urgent";
  dueAt?: string | null;
  completedAt?: string;
  position?: number;
  targetClassName?: string;
  targetId?: string;
};
export interface ZenithTaskInput {
  title: string;
  body?: string;
  status?: ZenithTaskStatus;
  priority?: "low" | "medium" | "high" | "urgent";
  /** ISO 8601, or null. */
  dueAt?: string | null;
  position?: number;
  /** Only yourself, unless the master key. */
  assigneeId?: string | null;
  targetClassName?: string;
  targetId?: string;
}

const enc = encodeURIComponent;
const results = (res: any) => (Array.isArray(res?.results) ? res.results : []);

/**
 * Comments, notes, attachments and tasks on records (`/zen/comments`, `/zen/notes`, `/zen/attachments`,
 * `/zen/tasks`), with the user's session. The record must be readable by you through `/classes` (otherwise code 101);
 * only the author changes or deletes (code 119).
 */
export class ZenithCollaboration {
  // ── Comments ──
  public static async comments(targetClassName: string, targetId: string): Promise<ZenithComment[]> {
    return results(await RESTController.request("GET", `/zen/comments/${enc(targetClassName)}/${enc(targetId)}`));
  }
  public static async addComment(
    targetClassName: string,
    targetId: string,
    body: string,
    mentions?: { objectId: string; username?: string }[],
  ): Promise<ZenithComment> {
    return await RESTController.request("POST", "/zen/comments", { targetClassName, targetId, body, ...(mentions ? { mentions } : {}) });
  }
  public static async editComment(objectId: string, body: string, mentions?: { objectId: string; username?: string }[]): Promise<ZenithComment> {
    return await RESTController.request("PUT", `/zen/comments/${enc(objectId)}`, { body, ...(mentions ? { mentions } : {}) });
  }
  public static async deleteComment(objectId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/comments/${enc(objectId)}`);
  }

  // ── Notes ──
  public static async notes(targetClassName: string, targetId: string): Promise<ZenithNote[]> {
    return results(await RESTController.request("GET", `/zen/notes/${enc(targetClassName)}/${enc(targetId)}`));
  }
  public static async addNote(
    targetClassName: string,
    targetId: string,
    note: { title?: string; body?: unknown; bodyText?: string; isPinned?: boolean },
  ): Promise<ZenithNote> {
    return await RESTController.request("POST", "/zen/notes", { ...note, targetClassName, targetId });
  }
  public static async editNote(objectId: string, changes: { title?: string; body?: unknown; bodyText?: string; isPinned?: boolean }): Promise<ZenithNote> {
    return await RESTController.request("PUT", `/zen/notes/${enc(objectId)}`, changes);
  }
  public static async deleteNote(objectId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/notes/${enc(objectId)}`);
  }

  // ── Attachments ──
  /** The record's attachments, newest first, each with a `downloadUrl` signed for an hour. */
  public static async attachments(targetClassName: string, targetId: string): Promise<ZenithAttachment[]> {
    return results(await RESTController.request("GET", `/zen/attachments/${enc(targetClassName)}/${enc(targetId)}`));
  }
  /** Uploads a file to the record (multipart). Too large is 413, a refused type 415 (both code 130). */
  public static async attach(targetClassName: string, targetId: string, file: Blob, fileName?: string): Promise<ZenithAttachment> {
    const form = new FormData();
    form.append("file", file, fileName ?? ((file as File).name || "file"));
    return await RESTController.send("POST", "/zen/attachments", { query: { targetClassName, targetId }, rawBody: form });
  }
  public static async deleteAttachment(objectId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/attachments/${enc(objectId)}`);
  }

  // ── Tasks ──
  /**
   * Tasks: a record's (`targetClassName` and `targetId` together) or, without them, those you wrote or are
   * assigned. `order` is a field, `-` for descending (`position` by default).
   */
  public static async tasks(filter: {
    status?: ZenithTaskStatus;
    assigneeId?: string;
    order?: string;
    targetClassName?: string;
    targetId?: string;
  } = {}): Promise<ZenithTask[]> {
    return results(await RESTController.send("GET", "/zen/tasks", { query: filter }));
  }
  public static async createTask(task: ZenithTaskInput): Promise<ZenithTask> {
    return await RESTController.request("POST", "/zen/tasks", task);
  }
  /** The author changes anything; the assignee only `status` and `position`. */
  public static async updateTask(objectId: string, changes: Omit<Partial<ZenithTaskInput>, "targetClassName" | "targetId">): Promise<ZenithTask> {
    return await RESTController.request("PUT", `/zen/tasks/${enc(objectId)}`, changes);
  }
  public static async deleteTask(objectId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/tasks/${enc(objectId)}`);
  }
}
