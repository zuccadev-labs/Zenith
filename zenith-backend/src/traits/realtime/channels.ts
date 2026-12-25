/**
 * @module @zenith/traits/realtime/channels
 *
 * Channels over the LiveQuery WebSocket: messages between the clients of a channel, and who is in it. Nothing is
 * stored: a client that is not connected misses the message.
 *
 * After `connect`, a client sends:
 *
 * - `channel_join {requestId, channel, state?}` → `channel_joined {requestId, channel, clientId, members}`
 * - `channel_leave {requestId, channel}` → `channel_left`
 * - `channel_broadcast {requestId?, channel, event, payload, self?}` → `channel_sent` when it has a `requestId`
 * - `channel_state {requestId?, channel, state}` → changes what the others see of it
 *
 * and receives `channel_message {channel, event, payload, clientId?, userId?}` and `channel_presence {channel, action,
 * members}` (`join`, `leave` or `update`). When the rule stops allowing a member, `channel_left` comes with `code` and
 * `error`. A refusal is the protocol's `error` with the `requestId`.
 *
 * Who may do each thing is the channel's rule (core/channel-rules.ts); without one, nobody. In a customer's
 * connection the channel is that customer's: the same name in another one is another channel.
 *
 * Between replicas, messages go through a fan-out like LiveQuery's and members through a {@link PresenceStore}.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import type { SocketCaller } from "../../core/ws.ts";
import {
  CHANNEL_NAME,
  type ChannelAccess,
  type ChannelRequest,
  channelRule,
} from "../../core/channel-rules.ts";
import { hasScope } from "../../security/api-keys/scopes.ts";
import type { ApiKeyScope } from "../../security/api-keys/types.ts";
import { type LiveQueryFanout, localFanout } from "./fanout.ts";
import type { ChannelMember, PresenceStore } from "./channel-presence.ts";

type Doc = Record<string, unknown>;

/** The connection of livequery.ts, as the channels use it. */
export interface ChannelClient {
  readonly clientId: string;
  readonly caller: SocketCaller;
  readonly tenantId?: string;
  readonly guard: { send(message: unknown): boolean };
}

export interface ChannelLimits {
  /** Channels one connection may be in. */
  maxChannelsPerConnection: number;
  /** Members of a channel with presence. */
  maxMembers: number;
  /** Size of a message's `payload`, as JSON. */
  maxPayloadBytes: number;
  /** Size of a member's `state`, as JSON. */
  maxStateBytes: number;
}

export const DEFAULT_CHANNEL_LIMITS: ChannelLimits = {
  maxChannelsPerConnection: 50,
  maxMembers: 1000,
  maxPayloadBytes: 32 * 1024,
  maxStateBytes: 4 * 1024,
};

/** A member's lease in the shared presence; its replica renews it three times in that time. */
export const PRESENCE_LEASE_MS = 45_000;

type Wire =
  | { k: "message"; key: string; message: Doc }
  | { k: "presence"; key: string; action: "join" | "leave" | "update"; member: ChannelMember };

interface Channel {
  readonly name: string;
  readonly presence: boolean;
  readonly local: Map<string, ChannelClient>;
  /** Members on every replica. */
  readonly members: Map<string, ChannelMember>;
  /** The shared members, being read for the first time. */
  loading?: Promise<void>;
  /** Who left since the last renewal: a read of the shared members that was on its way must not bring them back. */
  readonly left: Set<string>;
}

export interface ChannelHub {
  /** A `channel_*` message of a connected client. Throws a ZenithError for the client. */
  handle(client: ChannelClient, message: Doc): Promise<void>;
  /** The socket closed. */
  drop(client: ChannelClient): void;
  /** Applies the rules again to a client whose roles may have changed. */
  recheck(client: ChannelClient): Promise<void>;
  /** A message from the server to everybody in the channel, on every replica. */
  broadcast(
    channel: string,
    event: string,
    payload: unknown,
    options?: { tenantId?: string },
  ): Promise<void>;
  members(channel: string, options?: { tenantId?: string }): Promise<ChannelMember[]>;
  /** Shares the channels with the other replicas. Before any client joins. */
  share(options: { fanout: LiveQueryFanout; presence: PresenceStore; renewEveryMs?: number }): void;
  setLimits(limits: Partial<ChannelLimits>): void;
  stop(): Promise<void>;
}

const EVENT_NAME = /^[\w:.-]{1,64}$/;
const refuse = (message: string, code = ZenithErrorCode.OPERATION_FORBIDDEN) =>
  new ZenithError(code, message, 400);
const keyOf = (channel: string, tenantId?: string) => `${tenantId ?? ""}|${channel}`;

/** `value` if it fits as JSON in `max` bytes. */
function sized(what: string, value: unknown, max: number): unknown {
  const json = JSON.stringify(value);
  if (json !== undefined && new TextEncoder().encode(json).length > max) {
    throw refuse(`${what} is larger than ${max} bytes.`, ZenithErrorCode.OBJECT_TOO_LARGE);
  }
  return value;
}

function channelName(value: unknown): string {
  if (typeof value !== "string" || !CHANNEL_NAME.test(value)) {
    throw refuse("channel must be a channel name.", ZenithErrorCode.INVALID_CHANNEL_NAME);
  }
  return value;
}

function eventName(value: unknown): string {
  if (typeof value !== "string" || !EVENT_NAME.test(value)) {
    throw refuse(
      "event must have 1 to 64 letters, digits, _ : . or -",
      ZenithErrorCode.INVALID_EVENT_NAME,
    );
  }
  return value;
}

export function createChannelHub(
  log: (message: string, error?: unknown) => void = (m, e) => console.error(`[Channels] ${m}`, e),
): ChannelHub {
  let limits = DEFAULT_CHANNEL_LIMITS;
  let fanout: LiveQueryFanout = localFanout();
  let store: PresenceStore | null = null;
  let renewEveryMs = PRESENCE_LEASE_MS / 3;
  let started: Promise<void> | undefined;
  let renewal: ReturnType<typeof setInterval> | undefined;
  const channels = new Map<string, Channel>();
  /** clientId → keys of its channels. */
  const joined = new Map<string, Set<string>>();

  const send = (ch: Channel, message: Doc, except?: string) => {
    for (const [id, client] of ch.local) if (id !== except) client.guard.send(message);
  };

  const publish = (wire: Wire): Promise<void> =>
    // As text: the payload is the client's JSON, whatever its keys are.
    fanout.publish({ op: "create", className: "_Channel", object: { m: JSON.stringify(wire) } })
      .catch((e) => log("fan-out publish failed", e));

  /** A member of any replica came, changed or left: the local ones are told once. */
  const present = (
    key: string,
    action: "join" | "leave" | "update",
    member: ChannelMember,
  ): void => {
    const ch = channels.get(key);
    if (!ch) return;
    if (action === "leave") {
      ch.left.add(member.clientId);
      if (!ch.members.delete(member.clientId)) return;
    } else {
      ch.left.delete(member.clientId);
      action = ch.members.has(member.clientId) ? "update" : "join";
      ch.members.set(member.clientId, member);
    }
    send(
      ch,
      { op: "channel_presence", channel: ch.name, action, members: [member] },
      member.clientId,
    );
  };

  const receive = (wire: Wire) => {
    if (wire.k === "presence") return present(wire.key, wire.action, wire.member);
    const ch = channels.get(wire.key);
    if (ch) send(ch, wire.message);
  };

  /** Compares the shared members with the ones known here: a replica that died, or an event that got lost. */
  const reconcile = async () => {
    const local = [...channels].filter(([, ch]) => ch.presence);
    const mine = local.flatMap(([key, ch]) =>
      [...ch.local.keys()].flatMap((id) => {
        const m = ch.members.get(id);
        return m ? [[key, m] as const] : [];
      })
    );
    if (!store || !local.length) return;
    if (!(await store.renew(mine.length))) {
      for (const [key, m] of mine) await store.put(key, m);
    }
    // Those of the round before are out of the database by now.
    for (const [, ch] of local) ch.left.clear();
    const before = new Map(local.map(([key, ch]) => [key, new Set(ch.members.keys())]));
    for (const [key, list] of await store.list(local.map(([key]) => key))) {
      const ch = channels.get(key);
      if (!ch) continue;
      const alive = new Set(list.map((m) => m.clientId));
      for (const m of list) {
        if (!ch.members.has(m.clientId) && !ch.left.has(m.clientId)) present(key, "join", m);
      }
      for (const id of before.get(key)!) {
        const gone = ch.members.get(id);
        if (gone && !alive.has(id) && !ch.local.has(id)) present(key, "leave", gone);
      }
    }
  };

  const start = () =>
    started ??= (async () => {
      await fanout.start((e) => receive(JSON.parse(String(e.object.m))));
      if (store) {
        renewal = setInterval(
          () => void reconcile().catch((e) => log("presence renewal failed", e)),
          renewEveryMs,
        );
        Deno.unrefTimer?.(renewal as unknown as number);
      }
    })().catch((e) => {
      started = undefined;
      throw e;
    });

  const allowed = async (
    access: ChannelAccess,
    client: ChannelClient,
    request: ChannelRequest,
  ): Promise<boolean> => {
    if (client.caller.master) return true;
    if (access === "user") return !!client.caller.user;
    if (typeof access === "string") {
      return !!client.caller.user?.roles.includes(access.slice("role:".length));
    }
    return typeof access === "function" && (await access(request)) === true;
  };

  /** The channel's rule if `client` may do `action`; otherwise throws, the same whether a rule exists or not. */
  const authorize = async (
    client: ChannelClient,
    channel: string,
    action: "join" | "broadcast",
  ): Promise<{ presence: boolean }> => {
    const { caller } = client;
    const found = channelRule(channel);
    const no = refuse(`You may not ${action === "join" ? "join" : "send to"} ${channel}.`);
    if (!found) {
      if (caller.master) return { presence: true };
      throw no;
    }
    const { rule, match } = found;
    if (caller.app && caller.app !== rule.app) throw no;
    if (action === "broadcast" && caller.apiKey && !caller.master) {
      if (!hasScope(caller.apiKey.scopes as ApiKeyScope[], "data:write" as ApiKeyScope)) {
        throw refuse("This API key needs the scope data:write.");
      }
    }
    const access = action === "join" ? rule.join : rule.broadcast;
    if (access !== undefined) {
      const request: ChannelRequest = {
        channel,
        match,
        action,
        clientId: client.clientId,
        ...(caller.user ? { user: caller.user } : {}),
        ...(client.tenantId ? { tenantId: client.tenantId } : {}),
        ...(caller.apiKey ? { apiKeyId: caller.apiKey.id } : {}),
      };
      let ok = false;
      try {
        ok = await allowed(access, client, request);
      } catch (e) {
        // An error with a code was written for the client; any other is a fault of the rule.
        if (typeof (e as { code?: unknown })?.code === "number") {
          throw refuse((e as Error).message);
        }
        log(`the rule of ${channel} failed`, e);
      }
      if (!ok) throw no;
    }
    return { presence: rule.presence !== false };
  };

  const memberOf = (client: ChannelClient, channel: string) => {
    const key = keyOf(channel, client.tenantId);
    const ch = channels.get(key);
    if (!ch?.local.has(client.clientId)) {
      throw refuse(`Join ${channel} first.`, ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR);
    }
    return { key, ch };
  };

  const open = async (key: string, name: string, presence: boolean): Promise<Channel> => {
    let ch = channels.get(key);
    if (!ch) {
      channels.set(
        key,
        ch = { name, presence, local: new Map(), members: new Map(), left: new Set() },
      );
      if (presence && store) {
        const opened = ch;
        opened.loading = store.list([key]).then((all) => {
          for (const m of all.get(key)!) {
            if (!opened.left.has(m.clientId) && !opened.members.has(m.clientId)) {
              opened.members.set(m.clientId, m);
            }
          }
        }).finally(() => {
          opened.loading = undefined;
        });
      }
    }
    await ch.loading;
    return ch;
  };

  const closeIfEmpty = (key: string, ch: Channel) => {
    if (ch.local.size === 0 && channels.get(key) === ch) channels.delete(key);
  };

  const join = async (client: ChannelClient, msg: Doc) => {
    const channel = channelName(msg.channel);
    const { presence } = await authorize(client, channel, "join");
    const key = keyOf(channel, client.tenantId);
    const mine = joined.get(client.clientId) ?? new Set<string>();
    if (mine.has(key)) {
      throw refuse(`Already in ${channel}.`, ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR);
    }
    if (mine.size >= limits.maxChannelsPerConnection) {
      throw refuse(
        `At most ${limits.maxChannelsPerConnection} channels per connection.`,
        ZenithErrorCode.LIVEQUERY_QUOTA_EXCEEDED,
      );
    }
    const state = sized("state", msg.state, limits.maxStateBytes);
    await start();
    const ch = await open(key, channel, presence);
    if (presence && ch.members.size >= limits.maxMembers) {
      closeIfEmpty(key, ch);
      throw refuse(`${channel} is full.`, ZenithErrorCode.LIVEQUERY_QUOTA_EXCEEDED);
    }
    // Another join may have emptied and closed it while this one waited.
    channels.set(key, ch);
    ch.local.set(client.clientId, client);
    joined.set(client.clientId, mine.add(key));
    const member: ChannelMember = {
      clientId: client.clientId,
      userId: client.caller.user?.objectId ?? null,
      joinedAt: new Date().toISOString(),
      ...(state === undefined ? {} : { state }),
    };
    if (presence) {
      ch.left.delete(client.clientId);
      ch.members.set(client.clientId, member);
      try {
        await store?.put(key, member);
      } catch (e) {
        remove(client, key);
        throw e;
      }
    }
    // The socket may have closed while the member was being stored.
    if (!ch.local.has(client.clientId)) {
      if (presence) await store?.remove(key, client.clientId);
      return;
    }
    client.guard.send({
      op: "channel_joined",
      requestId: msg.requestId,
      channel,
      clientId: client.clientId,
      members: presence ? [...ch.members.values()] : [],
    });
    if (presence) {
      send(
        ch,
        { op: "channel_presence", channel, action: "join", members: [member] },
        client.clientId,
      );
      await publish({ k: "presence", key, action: "join", member });
    }
  };

  /** Takes a client out of a channel and tells the others. */
  function remove(client: ChannelClient, key: string): void {
    const ch = channels.get(key);
    const mine = joined.get(client.clientId);
    mine?.delete(key);
    if (mine?.size === 0) joined.delete(client.clientId);
    if (!ch?.local.delete(client.clientId)) return;
    const member = ch.members.get(client.clientId);
    if (member) {
      present(key, "leave", member);
      // Out of the database first: a replica that hears about it must not find it there.
      void (store?.remove(key, client.clientId) ?? Promise.resolve())
        .catch((e) => log("presence removal failed", e))
        .then(() => publish({ k: "presence", key, action: "leave", member }));
    }
    closeIfEmpty(key, ch);
  }

  const deliver = async (key: string, message: Doc, except?: string) => {
    const ch = channels.get(key);
    if (ch) send(ch, message, except);
    await publish({ k: "message", key, message });
  };

  return {
    async handle(client, msg) {
      switch (msg.op) {
        case "channel_join":
          return await join(client, msg);
        case "channel_leave": {
          const channel = channelName(msg.channel);
          remove(client, memberOf(client, channel).key);
          client.guard.send({ op: "channel_left", requestId: msg.requestId, channel });
          return;
        }
        case "channel_broadcast": {
          const channel = channelName(msg.channel);
          const { key } = memberOf(client, channel);
          const event = eventName(msg.event);
          const payload = sized("payload", msg.payload, limits.maxPayloadBytes);
          await authorize(client, channel, "broadcast");
          await deliver(key, {
            op: "channel_message",
            channel,
            event,
            payload: payload ?? null,
            clientId: client.clientId,
            userId: client.caller.user?.objectId ?? null,
          }, msg.self === true ? undefined : client.clientId);
          break;
        }
        case "channel_state": {
          const channel = channelName(msg.channel);
          const { key, ch } = memberOf(client, channel);
          const before = ch.members.get(client.clientId);
          if (!before) throw refuse(`${channel} has no presence.`);
          const state = sized("state", msg.state, limits.maxStateBytes) ?? null;
          const member = { ...before, state };
          present(key, "update", member);
          await store?.put(key, member);
          await publish({ k: "presence", key, action: "update", member });
          break;
        }
        default:
          throw refuse(`Unknown op ${JSON.stringify(msg.op)}.`, ZenithErrorCode.INVALID_JSON);
      }
      if (msg.requestId !== undefined) {
        client.guard.send({ op: "channel_sent", requestId: msg.requestId, channel: msg.channel });
      }
    },

    drop(client) {
      for (const key of [...(joined.get(client.clientId) ?? [])]) remove(client, key);
    },

    async recheck(client) {
      for (const key of [...(joined.get(client.clientId) ?? [])]) {
        const channel = channels.get(key)?.name;
        if (!channel) continue;
        try {
          await authorize(client, channel, "join");
        } catch (e) {
          remove(client, key);
          client.guard.send({
            op: "channel_left",
            channel,
            code: (e as ZenithError).code,
            error: (e as Error).message,
          });
        }
      }
    },

    async broadcast(channel, event, payload, options = {}) {
      const name = channelName(channel);
      await deliver(keyOf(name, options.tenantId), {
        op: "channel_message",
        channel: name,
        event: eventName(event),
        payload: sized("payload", payload, limits.maxPayloadBytes) ?? null,
      });
    },

    async members(channel, options = {}) {
      const key = keyOf(channelName(channel), options.tenantId);
      if (store) return (await store.list([key])).get(key)!;
      return [...(channels.get(key)?.members.values() ?? [])];
    },

    share(options) {
      if (started) throw new Error("The channels are already in use.");
      fanout = options.fanout;
      store = options.presence;
      renewEveryMs = options.renewEveryMs ?? renewEveryMs;
    },

    setLimits(next) {
      for (const [name, value] of Object.entries(next)) {
        if (!(name in DEFAULT_CHANNEL_LIMITS) || !Number.isInteger(value) || value < 1) {
          throw new Error(`liveQuery.channels.${name} must be a whole number from 1 up.`);
        }
      }
      limits = { ...DEFAULT_CHANNEL_LIMITS, ...next };
    },

    async stop() {
      if (renewal !== undefined) clearInterval(renewal);
      renewal = undefined;
      const members = [...channels].flatMap(([key, ch]) =>
        [...ch.local.keys()].flatMap((id) => {
          const member = ch.members.get(id);
          return member ? [{ key, member }] : [];
        })
      );
      channels.clear();
      joined.clear();
      for (const m of members) await publish({ k: "presence", action: "leave", ...m });
      if (started) await store?.clear().catch((e) => log("presence cleanup failed", e));
      await fanout.stop();
      started = undefined;
    },
  };
}
