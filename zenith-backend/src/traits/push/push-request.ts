/**
 * The body of `POST /push`, as Parse's REST API defines it: who, what and when, checked; and what each device gets of
 * it (its language, its badge).
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";

type Doc = Record<string, unknown>;

/** What `POST /push` and `push.send` take. */
export interface PushRequest {
  /** Installations subscribed to any of these channels. */
  channels?: string[];
  /** A query over `_Installation`. */
  where?: Doc;
  /** Not in Parse: installations whose user holds one of these roles. */
  roles?: string[];
  /** Not in Parse: installations whose user is in one of these segments. */
  segments?: string[];
  /** An `_Audience`: its query when there is no `where`, and its use is counted. */
  audience_id?: string;
  /** What is sent: `alert`, `title`, `badge`, and any field of the app. */
  data: Doc;
  /** When it goes: an ISO date with its time zone, or seconds since 1970. */
  push_time?: string | number;
  /** When it stops being worth sending: as `push_time`. */
  expiration_time?: string | number;
  /** The same, in seconds from `push_time` (or now). */
  expiration_interval?: number;
}

/** Parse's error for everything wrong with a push. */
export const pushError = (message: string, status = 400, extra?: Doc) =>
  new ZenithError(ZenithErrorCode.PUSH_MISCONFIGURED, message, status, extra);

const isObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

/** An instant in ms, from an ISO date or seconds since 1970. */
function instant(value: unknown, field: string): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0 && value < 1e11) {
    return Math.round(value * 1000);
  }
  if (typeof value === "string") {
    const at = Date.parse(value);
    if (/^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(at)) {
      if (/(Z|[+-]\d{2}:?\d{2})$/i.test(value)) return at;
      // Parse takes it as the local time of each device.
      throw pushError(
        `${field} needs a time zone ("Z" or "+02:00"): sending at each device's local time is not supported.`,
      );
    }
  }
  throw pushError(`${field}: an ISO date or seconds since 1970.`);
}

/** The checked request, with its times in ms. `now` is when it arrived. */
export function readPushRequest(body: unknown, now: number) {
  if (!isObject(body)) throw pushError("The push must be a JSON object.");
  const { channels, where, data } = body;
  if (!isObject(data) || Object.keys(data).length === 0) {
    throw pushError("data: an object with what to send, such as { alert }.");
  }
  if (channels !== undefined) {
    if (
      !Array.isArray(channels) || channels.length === 0 || channels.length > 1000 ||
      channels.some((c) => typeof c !== "string" || !c)
    ) throw pushError("channels: a list of 1 to 1000 names.");
  }
  if (where !== undefined && !isObject(where)) throw pushError("where: a query object.");
  if (
    body.audience_id !== undefined && (typeof body.audience_id !== "string" || !body.audience_id)
  ) {
    throw pushError("audience_id: the objectId of an audience.");
  }
  // Without a target Parse refuses it: `where: {}` is how to ask for every device.
  if (
    !["channels", "where", "roles", "segments", "audience_id"].some((k) => body[k] !== undefined)
  ) throw pushError("Sending a push requires channels or a where query.");

  const { badge } = data;
  const op = isObject(badge) && badge.__op === "Increment" && Number.isInteger(badge.amount);
  if (
    badge !== undefined && !op && !Number.isInteger(badge) &&
    !(typeof badge === "string" && /^increment$/i.test(badge))
  ) {
    throw pushError('data.badge: an integer, "Increment" or {"__op": "Increment", "amount": 1}.');
  }

  const at = body.push_time === undefined ? now : instant(body.push_time, "push_time");
  // One in the past goes now, as in Parse.
  const scheduled = at > now;
  const start = scheduled ? at : now;
  let expiry: number | null = null;
  if (body.expiration_time !== undefined) {
    if (body.expiration_interval !== undefined) {
      throw pushError("expiration_time and expiration_interval cannot both be set.");
    }
    expiry = instant(body.expiration_time, "expiration_time");
  } else if (body.expiration_interval !== undefined) {
    const s = body.expiration_interval;
    if (!Number.isInteger(s) || (s as number) <= 0 || (s as number) > 1e9) {
      throw pushError("expiration_interval: a positive number of seconds.");
    }
    expiry = start + (s as number) * 1000;
  }
  if (expiry !== null && expiry <= start) throw pushError("The push expires before it is sent.");
  return {
    channels: channels as string[] | undefined,
    where: where as Doc | undefined,
    roles: body.roles,
    segments: body.segments,
    audienceId: body.audience_id as string | undefined,
    data,
    scheduled,
    at: start,
    expiry,
  };
}

const lang = (s: string) => s.replaceAll("_", "-").toLowerCase();

/**
 * `data` for a device whose language is `locale`: `alert-es` and `title-es` take the place of `alert` and `title` for
 * `es` and `es-MX`, the longest match first. The other languages are not sent.
 */
export function localized(data: Doc, locale: unknown): Doc {
  const mine = typeof locale === "string" ? lang(locale) : "";
  const out: Doc = {};
  const best: Record<string, number> = {};
  for (const [k, v] of Object.entries(data)) {
    const m = /^(alert|title)-(.+)$/.exec(k);
    if (!m) {
      if (!(k in best)) out[k] = v;
      continue;
    }
    const wanted = lang(m[2]);
    const fits = mine === wanted || mine.startsWith(`${wanted}-`);
    if (fits && wanted.length > (best[m[1]] ?? 0)) {
      best[m[1]] = wanted.length;
      out[m[1]] = v;
    }
  }
  return out;
}

/** What `badge` asks for: a value for everybody, or how much to add to each device's. */
export function badgeOf(data: Doc): { set: number } | { add: number } | null {
  const { badge } = data;
  if (badge === undefined) return null;
  if (typeof badge === "number") return { set: badge };
  return { add: isObject(badge) ? badge.amount as number : 1 };
}
