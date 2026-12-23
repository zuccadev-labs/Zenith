import { RESTController } from "../rest/RESTController.js";

type Row = Record<string, unknown> & { objectId: string; createdAt: string; updatedAt: string };
/** A post; a premium one comes without `body` and with `locked: true` to a reader who is not entitled. */
export type ZenithBlogPost = Row & { title: string; slug: string; status: "draft" | "published" | "archived"; tags?: string[]; locked?: true };
export interface ZenithBlogPostInput {
  title: string;
  /** Lowercase words joined by `-`; from the title when left out. */
  slug?: string;
  excerpt?: string;
  body?: unknown;
  bodyText?: string;
  coverImage?: string | null;
  tags?: string[];
  status?: "draft" | "published" | "archived";
  seoTitle?: string;
  seoDesc?: string;
  canonicalUrl?: string | null;
}
export type ZenithForumCategory = Row & { name: string; slug: string; description?: string; isPrivate?: boolean; workspaceId?: string };
export type ZenithForumThread = Row & { title: string; status: "open" | "closed" | "pinned" | "solved"; tags?: string[]; replies?: ZenithForumReply[]; locked?: true };
export type ZenithForumReply = Row & { body: unknown; bodyText?: string; isAccepted?: boolean; editedAt?: string };

const enc = encodeURIComponent;
const results = (res: any) => (Array.isArray(res?.results) ? res.results : []);

/** The blog (`/zen/blog/posts`), with the user's session: published posts and your own. Only the author edits. */
export class ZenithBlog {
  public static async posts(filter: { status?: "draft" | "published" | "archived"; tag?: string; limit?: number; skip?: number; order?: string } = {}): Promise<ZenithBlogPost[]> {
    return results(await RESTController.send("GET", "/zen/blog/posts", { query: filter }));
  }
  /** A post by its slug (counts a view). */
  public static async post(slug: string): Promise<ZenithBlogPost> {
    return await RESTController.request("GET", `/zen/blog/posts/${enc(slug)}`);
  }
  /** A slug already taken is code 137. */
  public static async create(post: ZenithBlogPostInput): Promise<ZenithBlogPost> {
    return await RESTController.request("POST", "/zen/blog/posts", post);
  }
  public static async update(objectId: string, changes: Partial<ZenithBlogPostInput>): Promise<ZenithBlogPost> {
    return await RESTController.request("PUT", `/zen/blog/posts/${enc(objectId)}`, changes);
  }
  public static async delete(objectId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/blog/posts/${enc(objectId)}`);
  }
  /** Votes a post, thread or reply (`1` or `-1`, replacing your vote). Returns the new total. */
  public static async vote(targetClassName: "BlogPost" | "ForumThread" | "ForumReply", targetId: string, value: 1 | -1): Promise<{ voteCount: number }> {
    return await RESTController.request("POST", "/zen/content/vote", { targetClassName, targetId, value });
  }
}

/** The forum (`/zen/forum`), with the user's session. Only the author edits; moderators manage category members. */
export class ZenithForum {
  public static async categories(): Promise<ZenithForumCategory[]> {
    return results(await RESTController.request("GET", "/zen/forum/categories"));
  }
  public static async threads(filter: { categoryId?: string; status?: "open" | "closed" | "pinned" | "solved"; limit?: number; skip?: number; order?: string } = {}): Promise<ZenithForumThread[]> {
    return results(await RESTController.send("GET", "/zen/forum/threads", { query: filter }));
  }
  /** A thread with its replies, oldest first (counts a view). */
  public static async thread(objectId: string): Promise<ZenithForumThread> {
    return await RESTController.request("GET", `/zen/forum/threads/${enc(objectId)}`);
  }
  public static async createThread(thread: { categoryId: string; title: string; body?: unknown; bodyText?: string; tags?: string[] }): Promise<ZenithForumThread> {
    return await RESTController.request("POST", "/zen/forum/threads", thread);
  }
  public static async updateThread(objectId: string, changes: { title?: string; body?: unknown; bodyText?: string; tags?: string[] }): Promise<ZenithForumThread> {
    return await RESTController.request("PUT", `/zen/forum/threads/${enc(objectId)}`, changes);
  }
  public static async deleteThread(objectId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/forum/threads/${enc(objectId)}`);
  }
  /** Replies, or answers another reply of the same thread (`parentId`). A closed thread is code 119. */
  public static async reply(threadId: string, reply: { body: unknown; bodyText?: string; parentId?: string }): Promise<ZenithForumReply> {
    return await RESTController.request("POST", `/zen/forum/threads/${enc(threadId)}/replies`, reply);
  }
  public static async editReply(objectId: string, changes: { body?: unknown; bodyText?: string }): Promise<ZenithForumReply> {
    return await RESTController.request("PUT", `/zen/forum/replies/${enc(objectId)}`, changes);
  }
  public static async deleteReply(objectId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/forum/replies/${enc(objectId)}`);
  }
  /** Marks a reply as the solution (the thread's author). */
  public static async acceptReply(replyId: string): Promise<void> {
    await RESTController.request("POST", `/zen/forum/replies/${enc(replyId)}/accept`, {});
  }
  /** A category's members (moderators: an admin of its workspace). */
  public static async categoryMembers(categoryId: string): Promise<Row[]> {
    return results(await RESTController.request("GET", `/zen/forum/categories/${enc(categoryId)}/members`));
  }
  public static async addCategoryMember(categoryId: string, userId: string): Promise<Row> {
    return await RESTController.request("POST", `/zen/forum/categories/${enc(categoryId)}/members`, { userId });
  }
  public static async removeCategoryMember(categoryId: string, userId: string): Promise<void> {
    await RESTController.request("DELETE", `/zen/forum/categories/${enc(categoryId)}/members/${enc(userId)}`);
  }
}
