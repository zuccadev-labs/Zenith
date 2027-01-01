/**
 * ZenithNotifications — SDK client for /zen/notifications
 * SSE real-time stream + CRUD mark-read/delete.
 */
import type { Zenith } from "../core/Zenith.ts";
import { RESTController } from "../rest/RESTController.js";

export interface ZenithNotification {
  objectId:  string;
  userId:    string;
  type:      "info" | "success" | "warning" | "error" | "mention" | "task" | "comment";
  title?:    string;
  body:      string;
  link?:     string;
  isRead:    boolean;
  readAt?:   string;
  source?:   string;
  createdAt: string;
}

export class ZenithNotifications {
  // Every call goes through RESTController.send: the server's refusal is a ZenithError, a 209 ends the session and a
  // cookie session renews first. The server URL and headers are read at call time, so the client can be built before
  // Zenith.initialize() and keeps working after a login or logout.
  constructor(_zenith?: typeof Zenith) {}

  /** Listar todas las notificaciones del usuario */
  async list(opts?: { limit?: number; skip?: number; unreadOnly?: boolean }): Promise<{ results: ZenithNotification[]; unreadCount: number }> {
    return await RESTController.send("GET", "/zen/notifications", {
      query: { limit: opts?.limit || undefined, skip: opts?.skip || undefined, unreadOnly: opts?.unreadOnly ? "true" : undefined },
    });
  }

  /** Marcar una notificación como leída */
  async markRead(objectId: string): Promise<ZenithNotification> {
    // The engine declares this route as PUT (notifications.trait.ts); POST answered 404.
    return await RESTController.send("PUT", `/zen/notifications/${encodeURIComponent(objectId)}/read`);
  }

  /** Marcar todas como leídas */
  async markAllRead(): Promise<{ markedRead: number }> {
    return await RESTController.send("POST", "/zen/notifications/read-all");
  }

  /** Eliminar notificación */
  async delete(objectId: string): Promise<void> {
    await RESTController.send("DELETE", `/zen/notifications/${encodeURIComponent(objectId)}`);
  }

  /**
   * Suscribirse a notificaciones en tiempo real vía SSE.
   * @param onNotification Callback que se llama con cada notificación.
   * @param onError Llamado si la conexión no se abre o se corta (un `ZenithError` si el servidor la rechazó).
   * @returns AbortController para cancelar la suscripción.
   *
   * @example
   * const ctl = notifications.subscribe(n => console.log(n.body));
   * // Cuando quieras desconectar:
   * ctl.abort();
   */
  subscribe(onNotification: (n: ZenithNotification) => void, onError?: (e: unknown) => void): AbortController {
    const ctl = new AbortController();
    (async () => {
      const res: Response = await RESTController.send("GET", "/zen/notifications/stream", {
        headers: { accept: "text/event-stream" },
        signal: ctl.signal,
        as: "response",
      });
      if (!res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const dataLine = part.split("\n").find(l => l.startsWith("data: "));
          if (!dataLine) continue;
          try {
            const { event, data } = JSON.parse(dataLine.slice(6));
            if (event === "notification") onNotification(data);
          } catch { /* ignore parse errors */ }
        }
      }
    })().catch((e) => {
      if (!ctl.signal.aborted) onError?.(e);
    });
    return ctl;
  }
}
