import { Zenith } from "../core/Zenith.js";
import { ZenithQuery } from "../objects/ZenithQuery.js";
import { ZenithObject } from "../objects/ZenithObject.js";
import { ZenithErrorCode } from "../core/ZenithError.js";
import { type ChannelMessage, ZenithChannel } from "./ZenithChannel.js";

// ─── Types ────────────────────────────────────────────────────────────────────

export type LiveQueryEvent = "create" | "enter" | "update" | "leave" | "delete";
export type LiveQueryErrorCallback = (code: number, message: string) => void;
export type SubscriptionCallback<T extends ZenithObject<any> = ZenithObject> = (object: T) => void;

interface LiveQueryMessage {
  op: string;
  clientId?: string;
  requestId?: number;
  object?: any;
  code?: number;
  error?: string;
  /** On an `error`: `false` means the server will refuse this connection again (Parse Server's flag). */
  reconnect?: boolean;
}

/**
 * @class ZenithLiveQuerySubscription
 * Represents an active subscription to a query.
 *
 * @example
 * const query = new ZenithQuery("Message").equalTo("room", roomId);
 * const sub = LiveQueryClient.subscribe(query);
 * sub.on("create", (msg) => console.log("New message:", msg.get("text")));
 * sub.on("error", (code, msg) => console.error(`[${code}] ${msg}`));
 */
export class ZenithLiveQuerySubscription<T extends ZenithObject<any> = ZenithObject> {
  private _className: string;
  private _where: any;
  readonly requestId: number;
  private _eventListeners: Map<LiveQueryEvent | "error" | "close" | "open", Set<Function>> = new Map();

  constructor(className: string, where: any, requestId: number) {
    this._className = className;
    this._where = where;
    this.requestId = requestId;
  }

  public get classNameStr() { return this._className; }
  public get whereClause() { return this._where; }

  /**
   * Register a callback for a data event or lifecycle event.
   */
  public on(event: LiveQueryEvent, callback: SubscriptionCallback<T>): this;
  public on(event: LiveQueryEvent | "error" | "close" | "open", callback: Function): this;
  public on(event: LiveQueryEvent | "error" | "close" | "open", callback: Function): this {
    if (!this._eventListeners.has(event)) {
      this._eventListeners.set(event, new Set());
    }
    this._eventListeners.get(event)!.add(callback);
    return this;
  }

  /** Remove a specific listener */
  public off(event: LiveQueryEvent | "error" | "close" | "open", callback: Function): this {
    this._eventListeners.get(event)?.delete(callback);
    return this;
  }

  /** @internal — called by ZenithLiveQueryClient */
  _emit(event: LiveQueryEvent, data: any): void {
    const object = new ZenithObject(this._className, data) as T;
    this._eventListeners.get(event)?.forEach(cb => cb(object));
  }

  /** @internal — emit error event */
  _emitError(code: number, message: string): void {
    this._eventListeners.get("error")?.forEach(cb => (cb as LiveQueryErrorCallback)(code, message));
  }

  /** @internal — emit lifecycle events */
  _emitLifecycle(event: "close" | "open"): void {
    this._eventListeners.get(event)?.forEach(cb => (cb as () => void)());
  }
}

// ─── Client ───────────────────────────────────────────────────────────────────

const DATA_EVENTS = new Set<string>(["create", "enter", "update", "leave", "delete"]);
let _requestIdCounter = 1;

/**
 * @class ZenithLiveQueryClient
 * Manages a single WebSocket connection to the Zenith LiveQuery server.
 * Handles reconnection with exponential backoff, subscription tracking,
 * and full Parse Server LiveQuery protocol compliance.
 */
export class ZenithLiveQueryClient {
  private _ws: WebSocket | null = null;
  private _subscriptions: Map<number, ZenithLiveQuerySubscription> = new Map();
  private _channels: Map<string, ZenithChannel> = new Map();
  private _reconnectDelay = 1000;
  private _isConnected = false;
  /**
   * Set by close() and by a server error that says not to reconnect (`reconnect: false`, e.g. 209 for an ended
   * session): the socket that closes next is not reopened. open() (or the next subscribe()) clears it.
   */
  private _noReconnect = false;
  /** The session token sent in the last `connect`: a 209 for it drops the session everywhere. */
  private _connectToken: string | undefined;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Opens the WebSocket connection. Called automatically by subscribe().
   */
  public open(): void {
    if (this._ws && (this._ws.readyState === WebSocket.OPEN || this._ws.readyState === WebSocket.CONNECTING)) return;
    this._noReconnect = false;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    const config = Zenith.getConfig();
    const wsUrl = config.serverURL.replace(/^http/, "ws") + "/livequery?appId=" + config.appId;

    const ws = new WebSocket(wsUrl);
    this._ws = ws;

    this._ws.onopen = () => {
      this._reconnectDelay = 1000;
      // Send connect handshake. The customer (Zenith.setTenant / initialize({ tenantId })) scopes the socket: the
      // server checks the membership and sends only that customer's objects.
      const tenantId = Zenith.tenantId;
      this._connectToken = Zenith.sessionToken;
      this._ws!.send(JSON.stringify({
        op: "connect",
        applicationId: config.appId,
        sessionToken: this._connectToken,
        clientVersion: "1.0.0",
        ...(tenantId ? { tenantId } : {}),
      }));
    };

    this._ws.onmessage = (evt: MessageEvent) => {
      try {
        const msg: LiveQueryMessage = JSON.parse(evt.data);
        this._handleMessage(msg);
      } catch (e) {
        console.error("[ZenithLiveQuery] Failed to parse message:", e);
      }
    };

    this._ws.onclose = (evt?: CloseEvent) => {
      // A socket this client already replaced (close() then subscribe()) says nothing about the current one.
      if (this._ws !== null && this._ws !== ws) return;
      this._isConnected = false;
      // Notify all subs
      this._subscriptions.forEach(sub => sub._emitLifecycle("close"));
      this._channels.forEach(channel => channel._closed());
      // close() was called, or the server said not to come back (`reconnect: false`); or it refused this session or
      // customer (4001: session ended, 4003: not allowed here). Reconnecting with the same credentials would be
      // refused again, in a loop. The next subscribe() opens a new socket.
      if (this._noReconnect || (evt && (evt.code === 4001 || evt.code === 4003))) {
        this._ws = null;
        return;
      }
      // Exponential backoff reconnect
      this._reconnectTimer = setTimeout(() => {
        this._reconnectTimer = null;
        if (this._noReconnect) return;
        this._reconnectDelay = Math.min(this._reconnectDelay * 2, 30_000);
        this.open();
      }, this._reconnectDelay);
    };

    this._ws.onerror = (e: Event) => {
      console.error("[ZenithLiveQuery] WebSocket error:", e);
    };
  }

  private _handleMessage(msg: LiveQueryMessage): void {
    switch (msg.op) {
      case "connected":
        this._isConnected = true;
        // Every subscription once: the ones made while connecting and, after a reconnection, the old ones.
        // (Before, a subscription made while connecting was in both lists and was sent twice.)
        this._subscriptions.forEach(sub => this._sendSubscribe(sub));
        this._channels.forEach(channel => channel._join());
        break;

      case "subscribed":
        // Server acknowledged subscription
        if (msg.requestId !== undefined && this._subscriptions.has(msg.requestId)) {
          this._subscriptions.get(msg.requestId)!._emitLifecycle("open");
        }
        break;

      case "unsubscribed":
        // Acknowledged unsubscribe
        break;

      case "error": {
        const code = msg.code ?? ZenithErrorCode.INTERNAL_SERVER_ERROR;
        const error = msg.error ?? "Unknown LiveQuery error";
        // The server will refuse this connection again (209: the session ended): do not come back on close.
        if (msg.reconnect === false) this._noReconnect = true;
        // The session this socket signed in with ended: drop it in every tab, as a REST 209 does.
        if (Number(code) === ZenithErrorCode.INVALID_SESSION_TOKEN && !msg.requestId && this._connectToken &&
          this._connectToken === Zenith.sessionToken) {
          void Zenith.endSession("invalid");
        }
        if (msg.requestId && [...this._channels.values()].some(c => c._failed(msg.requestId!, code, error))) break;
        // Route to specific subscription if requestId given
        if (msg.requestId && this._subscriptions.has(msg.requestId)) {
          this._subscriptions.get(msg.requestId)!._emitError(code, error);
        } else {
          // Global error — notify all
          this._subscriptions.forEach(sub => sub._emitError(code, error));
          this._channels.forEach(channel => channel._refused(code, error));
          // Only the code goes to the log: the server's text reaches every subscription through its
          // `error` event, and never into the console where it could forge entries.
          console.error(`[ZenithLiveQuery] Error ${Number(code)} (sent to every subscription's error handler)`);
        }
        break;
      }

      case "channel_joined":
      case "channel_left":
      case "channel_sent":
      case "channel_message":
      case "channel_presence":
        this._channels.get((msg as unknown as ChannelMessage).channel)?._receive(msg as unknown as ChannelMessage);
        break;

      default:
        // Data events: create, enter, update, leave, delete
        if (DATA_EVENTS.has(msg.op) && msg.object) {
          if (msg.requestId !== undefined && this._subscriptions.has(msg.requestId)) {
            this._subscriptions.get(msg.requestId)!._emit(msg.op as LiveQueryEvent, msg.object);
          } else {
            // Broadcast to className-matching subs
            this._subscriptions.forEach(sub => {
              if (sub.classNameStr === msg.object?.className) {
                sub._emit(msg.op as LiveQueryEvent, msg.object);
              }
            });
          }
        }
    }
  }

  /**
   * Subscribes to a query and returns a subscription object.
   * Automatically opens the connection if needed.
   */
  public subscribe<T extends ZenithObject<any> = ZenithObject>(
    query: ZenithQuery<T>
  ): ZenithLiveQuerySubscription<T> {
    const requestId = _requestIdCounter++;
    const sub = new ZenithLiveQuerySubscription<T>(
      query.className,
      query._whereClause,
      requestId
    );
    this._subscriptions.set(requestId, sub as any);

    if (!this._ws || this._ws.readyState === WebSocket.CLOSED || this._ws.readyState === WebSocket.CLOSING) {
      this.open();
    } else if (this._isConnected) {
      this._sendSubscribe(sub as any);
    }
    // Otherwise it is sent when "connected" arrives, with the others.

    return sub;
  }

  /**
   * Unsubscribes from a subscription and stops receiving events.
   */
  public unsubscribe(sub: ZenithLiveQuerySubscription): void {
    this._subscriptions.delete(sub.requestId);
    if (this._ws?.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify({
        op: "unsubscribe",
        requestId: sub.requestId,
      }));
    }
  }

  /**
   * Joins a channel (`Zen.Channels.define` on the server says who may) and returns it at once; `joined` comes when the
   * server lets it in. It joins again by itself after a reconnection. The same name gives the same channel until
   * `leave()`.
   */
  public channel(name: string, options: { state?: unknown } = {}): ZenithChannel {
    const existing = this._channels.get(name);
    if (existing) return existing;
    const channel = new ZenithChannel(name, options.state, {
      send: (message) => {
        if (!this._isConnected || this._ws?.readyState !== WebSocket.OPEN) return undefined;
        const requestId = _requestIdCounter++;
        this._ws.send(JSON.stringify({ ...message, requestId }));
        return requestId;
      },
      forget: () => {
        if (this._channels.get(name) === channel) this._channels.delete(name);
      },
    });
    this._channels.set(name, channel);
    if (!this._ws || this._ws.readyState === WebSocket.CLOSED || this._ws.readyState === WebSocket.CLOSING) {
      this.open();
    } else {
      channel._join();
    }
    return channel;
  }

  /**
   * Closes the WebSocket connection entirely.
   */
  public close(): void {
    // An explicit close never reconnects, whatever close code the socket reports.
    this._noReconnect = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._ws?.close();
    this._ws = null;
    this._isConnected = false;
  }

  private _sendSubscribe(sub: ZenithLiveQuerySubscription): void {
    if (this._ws?.readyState !== WebSocket.OPEN) return;
    this._ws.send(JSON.stringify({
      op: "subscribe",
      requestId: sub.requestId,
      query: {
        className: sub.classNameStr,
        where: sub.whereClause,
      },
      sessionToken: Zenith.sessionToken,
    }));
  }
}

/** Singleton client — use across the app. */
export const LiveQueryClient = new ZenithLiveQueryClient();
