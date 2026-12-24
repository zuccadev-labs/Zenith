import { Zen } from "@zuccadev-labs/zenith";

// ─── Database Triggers ─────────────────────────────────────────────────────

/**
 * Automatically inject the current user as the owner of any 'Post' created via REST API.
 * This demonstrates the `beforeSave` trigger capabilities.
 */
Zen.Cloud.beforeSave("Post", async (request) => {
  const obj = request.object;

  // If the object is new (no objectId yet)
  if (!obj.objectId && !obj._id) {
    // Inject owner if authenticated
    if (request.user) {
      obj.owner = {
        __type: "Pointer",
        className: "_User",
        objectId: request.user.objectId || request.user._id,
      };
    }

    // Force some default fields
    obj.viewCount = 0;

    // Store the content as text: every HTML special character is escaped, so no markup (a <script>, an onerror
    // attribute, a <svg>) survives to be rendered. Filtering tags with a regular expression always misses some.
    if (typeof obj.content === "string") {
      const entities: Record<string, string> = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      };
      obj.content = obj.content.replace(/[&<>"']/g, (c: string) => entities[c]);
    }
  }
});
