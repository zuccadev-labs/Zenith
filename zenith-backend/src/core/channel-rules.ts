/**
 * @module @zenith/core/channel-rules
 *
 * Who may use each realtime channel (`Zen.Channels.define`). A channel without a rule does not exist for clients: a
 * join is refused. The channels themselves live in traits/realtime/channels.ts.
 */
import { AppMap } from "./app-scope.ts";

/** What a rule function receives. */
export interface ChannelRequest {
  /** The channel's whole name, such as `room:42`. */
  readonly channel: string;
  /** What the pattern's `*` stands for (`42` in `room:*`); empty for an exact name. */
  readonly match: string;
  readonly action: "join" | "broadcast";
  /** The signed-in user; absent for an API key without a session. */
  readonly user?: { readonly objectId: string; readonly roles: readonly string[] };
  /** The customer of the connection (multiTenant piece). */
  readonly tenantId?: string;
  /** The API key of the connection, when it came with one. */
  readonly apiKeyId?: string;
  readonly clientId: string;
}

/**
 * - `"user"`: any signed-in user.
 * - `"role:<name>"`: users with that role.
 * - a function: whoever it answers `true` for. Throwing refuses with that message.
 * - `false`: nobody but the server (`Zen.Channels.broadcast`) and the master key.
 */
export type ChannelAccess =
  | "user"
  | `role:${string}`
  | false
  | ((request: ChannelRequest) => boolean | Promise<boolean>);

export interface ChannelRule {
  /** Who may join, and so receive the messages and see who is there. */
  readonly join: ChannelAccess;
  /** Who of the members may send. By default, any member. */
  readonly broadcast?: ChannelAccess;
  /** Whether members see each other (default `true`). */
  readonly presence?: boolean;
  /** The micro-app whose limited sessions may use it, besides full sessions. */
  readonly app?: string;
}

export const CHANNEL_NAME = /^[A-Za-z0-9_][A-Za-z0-9_:./@-]{0,127}$/;
const PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_:./@-]{0,127}\*?$/;

const rules = new AppMap<string, ChannelRule>();

const isAccess = (a: unknown) =>
  a === "user" || a === false || typeof a === "function" ||
  (typeof a === "string" && /^role:.+/.test(a));

/** `pattern` is a channel name, or a prefix that ends in `*`. Defining it again replaces it. */
export function defineChannel(pattern: string, rule: ChannelRule): void {
  if (typeof pattern !== "string" || !PATTERN.test(pattern)) {
    throw new Error(
      `Zen.Channels.define: ${
        JSON.stringify(pattern)
      } is not a channel name or a prefix ending in *.`,
    );
  }
  if (!rule || !isAccess(rule.join)) {
    throw new Error(
      `Zen.Channels.define(${pattern}): join must be "user", "role:<name>", false or a function.`,
    );
  }
  if (rule.broadcast !== undefined && !isAccess(rule.broadcast)) {
    throw new Error(
      `Zen.Channels.define(${pattern}): broadcast must be "user", "role:<name>", false or a function.`,
    );
  }
  rules.set(pattern, rule);
}

/** The rule of `channel`: its exact name, else the longest prefix that matches. */
export function channelRule(channel: string): { rule: ChannelRule; match: string } | null {
  const exact = rules.get(channel);
  if (exact) return { rule: exact, match: "" };
  let best = "";
  for (const pattern of rules.keys()) {
    if (
      pattern.endsWith("*") && pattern.length > best.length &&
      channel.startsWith(pattern.slice(0, -1))
    ) best = pattern;
  }
  return best ? { rule: rules.get(best)!, match: channel.slice(best.length - 1) } : null;
}

/** For tests. */
export const clearChannelRules = (): void => rules.clear();
