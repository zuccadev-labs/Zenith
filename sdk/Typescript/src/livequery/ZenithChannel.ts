import { ZenithError, ZenithErrorCode } from "../core/ZenithError.js";

/** Someone in a channel: one open connection, so a person with two tabs is there twice. */
export interface ChannelMember {
  clientId: string;
  /** `null` for a server that joined with an API key or the master key. */
  userId: string | null;
  joinedAt: string;
  /** What it says about itself: the `state` it joined with, or the last `setState()`. */
  state?: unknown;
}

/** Who sent a message. Both are missing when it was the server. */
export interface ChannelSender {
  clientId?: string;
  userId?: string | null;
}

export interface ChannelEvents {
  /** The server let this client in, also after a reconnection. */
  joined: (members: ChannelMember[]) => void;
  /** The list of members changed, for whatever reason. */
  sync: (members: ChannelMember[]) => void;
  join: (member: ChannelMember) => void;
  leave: (member: ChannelMember) => void;
  update: (member: ChannelMember) => void;
  /** The connection dropped; it comes back by itself. */
  close: () => void;
  /** The server refused the channel, or took this client out of it. It does not try again. */
  error: (code: number, message: string) => void;
}

/** @internal What the server sends about a channel. */
export interface ChannelMessage {
  op: string;
  channel: string;
  requestId?: number;
  event?: string;
  payload?: unknown;
  clientId?: string;
  userId?: string | null;
  action?: "join" | "leave" | "update";
  members?: ChannelMember[];
  code?: number;
  error?: string;
}

interface Transport {
  /** The request id, or undefined without an open connection. */
  send(message: Record<string, unknown>): number | undefined;
  forget(): void;
}

type Listener = (payload: any, from: ChannelSender) => void;

/**
 * A channel: messages between the clients that are in it, and who they are. Get one from `LiveQueryClient.channel()`.
 *
 * @example
 * const room = LiveQueryClient.channel("room:42", { state: { name: "Ana" } });
 * room.onMessage("chat", (text, from) => console.log(from.userId, text));
 * room.on("sync", (members) => render(members));
 * await room.ready();
 * await room.send("chat", "hello");
 */
export class ZenithChannel {
  readonly name: string;
  private _state: unknown;
  private readonly _transport: Transport;
  private readonly _members = new Map<string, ChannelMember>();
  private readonly _listeners = new Map<string, Set<Function>>();
  private readonly _messages = new Map<string, Set<Listener>>();
  private readonly _pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  private _joinRequest: number | undefined;
  private _joined = false;
  private _clientId: string | undefined;

  /** @internal */
  constructor(name: string, state: unknown, transport: Transport) {
    this.name = name;
    this._state = state;
    this._transport = transport;
  }

  /** Whether this client is in the channel now. */
  get joined(): boolean {
    return this._joined;
  }

  /** This connection's id among the members. It changes with each reconnection. */
  get clientId(): string | undefined {
    return this._clientId;
  }

  /** Who is in the channel, this client included. */
  get members(): ChannelMember[] {
    return [...this._members.values()];
  }

  /** Resolves when this client is in; rejects if the server refuses. */
  ready(): Promise<void> {
    if (this._joined) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        this.off("joined", ok).off("error", no);
      };
      const ok = () => {
        done();
        resolve();
      };
      const no = (code: number, message: string) => {
        done();
        reject(new ZenithError(code, message));
      };
      this.on("joined", ok).on("error", no);
    });
  }

  on<E extends keyof ChannelEvents>(event: E, callback: ChannelEvents[E]): this {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event)!.add(callback);
    return this;
  }

  off<E extends keyof ChannelEvents>(event: E, callback: ChannelEvents[E]): this {
    this._listeners.get(event)?.delete(callback);
    return this;
  }

  /** Messages of one event, or of all with `"*"`. Returns what stops listening. */
  onMessage<T = any>(event: string, callback: (payload: T, from: ChannelSender) => void): () => void {
    if (!this._messages.has(event)) this._messages.set(event, new Set());
    this._messages.get(event)!.add(callback);
    return () => void this._messages.get(event)?.delete(callback);
  }

  /**
   * Sends to the others in the channel (and to this client too with `self`). Resolves when the server accepted it; who
   * is not connected at that moment misses it.
   */
  send(event: string, payload?: unknown, options: { self?: boolean } = {}): Promise<void> {
    return this._ask({ op: "channel_broadcast", event, payload, ...(options.self ? { self: true } : {}) });
  }

  /** Changes what the others see of this client in `members`. Kept for the next reconnection. */
  async setState(state: unknown): Promise<void> {
    this._state = state;
    await this._ask({ op: "channel_state", state });
    const mine = this._clientId === undefined ? undefined : this._members.get(this._clientId);
    if (mine) {
      this._members.set(mine.clientId, { ...mine, state });
      this._emit("sync", this.members);
    }
  }

  /** Leaves the channel for good. */
  leave(): void {
    if (this._joined || this._joinRequest !== undefined) this._transport.send({ op: "channel_leave", channel: this.name });
    this._out("The channel was left.");
    this._transport.forget();
  }

  private _ask(message: Record<string, unknown>): Promise<void> {
    const requestId = this._joined ? this._transport.send({ ...message, channel: this.name }) : undefined;
    if (requestId === undefined) {
      return Promise.reject(new ZenithError(ZenithErrorCode.CONNECTION_FAILED, `Not in the channel ${this.name}.`));
    }
    return new Promise((resolve, reject) => this._pending.set(requestId, { resolve, reject }));
  }

  private _emit(event: keyof ChannelEvents, ...args: unknown[]): void {
    this._listeners.get(event)?.forEach((cb) => cb(...args));
  }

  private _out(reason: string): void {
    this._joined = false;
    this._joinRequest = undefined;
    this._members.clear();
    const pending = [...this._pending.values()];
    this._pending.clear();
    for (const p of pending) p.reject(new ZenithError(ZenithErrorCode.CONNECTION_FAILED, reason));
  }

  /** @internal The connection is ready: join, unless already asked. */
  _join(): void {
    if (this._joined || this._joinRequest !== undefined) return;
    this._joinRequest = this._transport.send({ op: "channel_join", channel: this.name, state: this._state });
  }

  /** @internal The connection closed; it joins again with the next one. */
  _closed(): void {
    this._out("The connection closed.");
    this._emit("close");
  }

  /** @internal The server does not let this client be here. */
  _refused(code: number, message: string): void {
    this._out(message);
    this._transport.forget();
    this._emit("error", code, message);
  }

  /** @internal An error for a request; whether it was one of this channel. */
  _failed(requestId: number, code: number, message: string): boolean {
    if (requestId === this._joinRequest) {
      this._refused(code, message);
      return true;
    }
    const pending = this._pending.get(requestId);
    this._pending.delete(requestId);
    pending?.reject(new ZenithError(code, message));
    return pending !== undefined;
  }

  /** @internal */
  _receive(msg: ChannelMessage): void {
    switch (msg.op) {
      case "channel_joined":
        // The answer to an earlier `channel()` of the same name, left before it came.
        if (msg.requestId !== this._joinRequest) return;
        this._joinRequest = undefined;
        this._joined = true;
        this._clientId = msg.clientId;
        this._members.clear();
        for (const m of msg.members ?? []) this._members.set(m.clientId, m);
        this._emit("joined", this.members);
        this._emit("sync", this.members);
        return;
      case "channel_sent":
        this._pending.get(msg.requestId!)?.resolve();
        this._pending.delete(msg.requestId!);
        return;
      case "channel_left":
        // Without a code it is the answer to leave().
        if (msg.code !== undefined) this._refused(msg.code, msg.error ?? "Taken out of the channel.");
        return;
      case "channel_message": {
        const from: ChannelSender = msg.clientId === undefined ? {} : { clientId: msg.clientId, userId: msg.userId };
        for (const event of [msg.event!, "*"]) this._messages.get(event)?.forEach((cb) => cb(msg.payload, from));
        return;
      }
      case "channel_presence":
        for (const m of msg.members ?? []) {
          if (msg.action === "leave") this._members.delete(m.clientId);
          else this._members.set(m.clientId, m);
          this._emit(msg.action!, m);
        }
        this._emit("sync", this.members);
    }
  }
}
