/**
 * @module @zenith/traits/calendar/caldav
 *
 * The adapter the engine brings for the calendar provider `caldav` (RFC 4791). An app that registers its own adapter for
 * `caldav` replaces it.
 *
 * - **Where it connects:** only by HTTPS and to the addresses the channel's `url` was checked with, never by resolving the
 *   name again. Redirects are not followed: the credentials would go to a place nobody checked.
 * - **What it reads:** the first time, what has not ended a week ago; then only what changed, with the `sync-token` of the
 *   server (RFC 6578) or, where there is none, by comparing `ctag` and `etag`.
 * - **What it writes:** a change goes over the object the server has now, and only if nobody changed it meanwhile
 *   (`If-Match`); what Zenith does not know of it stays.
 * - **What it reads is not trusted:** objects and answers have a limit, and an object that cannot be read is counted
 *   (`skipped`) without stopping the others.
 */
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import {
  pinnedHttps,
  type PinnedRequest,
  type PinnedResponse,
  ResponseTooLargeError,
} from "../../security/pinned-https.ts";
import type {
  CalendarAdapterDef,
  CalendarChannel,
  CalendarSyncPage,
  CalendarSyncPosition,
} from "./calendar.sync.trait.ts";
import { changeObject, newObject, readEvents } from "./ics-read.ts";
import {
  CALDAV,
  CALSERVER,
  childOf,
  DAV,
  type DavResponse,
  multistatus,
  XmlError,
  xmlText,
} from "./webdav.ts";

export interface CaldavLimits {
  /** Bytes of one calendar object, and of one answer with many. */
  readonly objectBytes: number;
  readonly answerBytes: number;
  /** Objects asked for in one request. */
  readonly pageSize: number;
  readonly idleMs: number;
  /** PEM of a CA to trust instead of the ones of the system: for the tests. */
  readonly ca?: string;
}

export const CALDAV_LIMITS: CaldavLimits = {
  objectBytes: 1024 * 1024,
  answerBytes: 10 * 1024 * 1024,
  pageSize: 25,
  idleMs: 20_000,
};

/** Rounds of a server that sends its changes in pieces. */
const MAX_ROUNDS = 1000;
const MAX_HREF = 1000;
const NS = 'xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"';

/** An answer of the server that is not what was asked for. */
class DavStatus extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

const CERTIFICATE = /CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_(?:VERIFY|GET)|ISSUER/;

/** What failed, for the owner of the channel, without the server's own words. */
function failure(host: string, e: unknown): ZenithError {
  if (e instanceof ZenithError) return e;
  const say = (what: string) => ZenithErrors.providerFailed(`CalDAV ${host}: ${what}`);
  if (e instanceof DavStatus) {
    if (e.status === 401) {
      return say("the server did not accept the user, or its password or permission.");
    }
    if (e.status === 403) return say("that user may not do it in this calendar (403).");
    if (e.status === 404 || e.status === 410) return say("there is no calendar at that url.");
    if (e.status === 412) return say("somebody changed the event at the same time.");
    if (e.status >= 300 && e.status < 400) {
      return say("the server sends to another address: write the final url of the calendar.");
    }
    return say(`the server answered ${e.status}.`);
  }
  if (e instanceof ResponseTooLargeError) return say("an answer of the server passed the limit.");
  if (e instanceof XmlError) return say("the answer is not CalDAV: is it the url of a calendar?");
  const err = (e ?? {}) as Record<string, any>;
  const code = [err.code, err.cause?.code].find((c) => typeof c === "string") ?? "";
  if (CERTIFICATE.test(code) || /certificate/i.test(String(err.message ?? ""))) {
    return say("the certificate is not valid for this host, so nothing was sent to it.");
  }
  if (/TIMEDOUT/.test(code) || err.name === "TimeoutError" || err.name === "AbortError") {
    return say("the server did not answer in time.");
  }
  return say(`the connection failed${/^[A-Za-z_]{1,40}$/.test(code) ? ` (${code})` : ""}.`);
}

interface Client {
  url: URL;
  request(
    path: string,
    init: Pick<PinnedRequest, "method" | "headers" | "body"> & { maxBytes?: number },
  ): Promise<PinnedResponse>;
  /** A request answered with a 207. */
  dav(
    method: string,
    depth: "0" | "1",
    body: string,
  ): Promise<{ responses: DavResponse[]; syncToken?: string }>;
  /** The path of an object of this calendar, or null for any other address. */
  own(href: string): string | null;
}

function clientOf(channel: CalendarChannel, limits: CaldavLimits, signal?: AbortSignal): Client {
  if (!channel.url) throw ZenithErrors.validationFailed("The channel has no url.");
  const url = new URL(channel.url);
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  const { user = channel.email, password, accessToken } = channel.credentials ?? {};
  if (
    accessToken === undefined &&
    (typeof password !== "string" || !password || typeof user !== "string")
  ) {
    throw ZenithErrors.validationFailed(
      "The channel needs credentials: { user, password } (user is its email when left out).",
    );
  }
  if (channel.hostsTrusted !== true && !channel.resolvedAddresses?.length) {
    throw ZenithErrors.validationFailed("The url was not checked.");
  }
  const addresses = channel.resolvedAddresses?.length
    ? channel.resolvedAddresses.slice(0, 3)
    : [url.hostname.replace(/^\[|\]$/g, "")];
  const basic = new TextEncoder().encode(`${user}:${password}`);
  const authorization = accessToken
    ? `Bearer ${accessToken}`
    : `Basic ${btoa(String.fromCharCode(...basic))}`;

  const request: Client["request"] = (path, { maxBytes, ...init }) =>
    pinnedHttps(new URL(path, url), {
      ...init,
      headers: { ...init.headers, authorization, "user-agent": "Zenith" },
      addresses,
      maxBytes: maxBytes ?? limits.answerBytes,
      idleMs: limits.idleMs,
      ...(signal ? { signal } : {}),
      ...(limits.ca ? { ca: limits.ca } : {}),
    });
  return {
    url,
    request,
    async dav(method, depth, body) {
      const res = await request(url.pathname, {
        method,
        headers: { depth, "content-type": 'application/xml; charset="utf-8"' },
        body: `<?xml version="1.0" encoding="utf-8"?>${body}`,
      });
      if (res.status !== 207) throw new DavStatus(res.status);
      return multistatus(new TextDecoder().decode(res.body));
    },
    own(href) {
      try {
        const u = new URL(href, url);
        const inside = u.origin === url.origin && u.pathname.startsWith(url.pathname) &&
          u.pathname !== url.pathname && u.pathname.length <= MAX_HREF;
        return inside ? u.pathname : null;
      } catch {
        return null;
      }
    },
  };
}

// ── Reading ──────────────────────────────────────────────────────────────────

interface CaldavState {
  token?: string;
  ctag?: string;
}

const etagOf = (r: DavResponse) => r.props.get(`${DAV}getetag`)?.text.trim() ?? "";
const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** What the calendar says of itself. */
async function describe(client: Client): Promise<CaldavState> {
  const { responses } = await client.dav(
    "PROPFIND",
    "0",
    `<propfind ${NS} xmlns:S="http://calendarserver.org/ns/"><prop><resourcetype/><sync-token/><S:getctag/></prop></propfind>`,
  );
  const props = responses[0]?.props;
  if (!childOf(props?.get(`${DAV}resourcetype`), `${CALDAV}calendar`)) {
    throw ZenithErrors.providerFailed(
      `CalDAV ${client.url.host}: that url is not the one of a calendar.`,
    );
  }
  const token = props?.get(`${DAV}sync-token`)?.text.trim();
  const ctag = props?.get(`${CALSERVER}getctag`)?.text.trim();
  return { ...(token ? { token } : {}), ...(ctag ? { ctag } : {}) };
}

/** The objects `ids` as they are now. Those the server does not have any more come in `removed`. */
async function objects(
  client: Client,
  ids: string[],
  zone: string,
  limits: CaldavLimits,
): Promise<CalendarSyncPage> {
  const page: Required<Omit<CalendarSyncPage, "state">> = { objects: [], removed: [], skipped: 0 };
  const read = async (id: string, version: string, text: string) => {
    // Each object may take a while: other requests are attended to between them.
    await new Promise((done) => setTimeout(done, 0));
    try {
      page.objects.push({ id, version, events: readEvents(id, text, zone) });
    } catch {
      page.skipped++; // not an iCalendar object, or over a limit
    }
  };
  let responses: DavResponse[];
  try {
    ({ responses } = await client.dav(
      "REPORT",
      "1",
      `<C:calendar-multiget ${NS}><prop><getetag/><C:calendar-data/></prop>${
        ids.map((id) => `<href>${xmlText(id)}</href>`).join("")
      }</C:calendar-multiget>`,
    ));
  } catch (e) {
    if (!(e instanceof ResponseTooLargeError)) throw e;
    // Together they are too large: one by one, and only the one that is too large is left out.
    for (const id of ids) {
      try {
        const res = await client.request(id, { method: "GET", maxBytes: limits.objectBytes });
        if (res.status === 404 || res.status === 410) page.removed.push(id);
        else if (res.status !== 200) throw new DavStatus(res.status);
        else await read(id, res.headers.etag ?? "", new TextDecoder().decode(res.body));
      } catch (one) {
        if (!(one instanceof ResponseTooLargeError)) throw one;
        page.skipped++;
      }
    }
    return page;
  }
  const asked = new Set(ids);
  for (const r of responses) {
    const id = client.own(r.href);
    if (!id || !asked.delete(id)) continue;
    const data = r.props.get(`${CALDAV}calendar-data`)?.text;
    if (r.status === 404 || r.status === 410) page.removed.push(id);
    else if (data === undefined || data.length > limits.objectBytes) page.skipped++;
    else await read(id, etagOf(r), data);
  }
  // Asked for and not answered: it is not known to be gone, so it stays as it is here.
  page.skipped += asked.size;
  return page;
}

/** The pages of the objects of `found` (id and etag) that are not known with that etag. */
async function* changedObjects(
  client: Client,
  found: Map<string, string>,
  position: CalendarSyncPosition,
  zone: string,
  limits: CaldavLimits,
): AsyncGenerator<CalendarSyncPage> {
  const all = [...found.keys()];
  for (let i = 0; i < all.length; i += 500) {
    const some = all.slice(i, i + 500);
    const known = await position.versions(some);
    const need = some.filter((id) => !found.get(id) || known.get(id) !== found.get(id));
    for (let j = 0; j < need.length; j += limits.pageSize) {
      yield await objects(client, need.slice(j, j + limits.pageSize), zone, limits);
    }
  }
}

/** Compares the whole calendar, from `since` on, with what is known. */
async function* compare(
  client: Client,
  state: CaldavState,
  position: CalendarSyncPosition,
  zone: string,
  limits: CaldavLimits,
): AsyncGenerator<CalendarSyncPage> {
  const { responses } = await client.dav(
    "REPORT",
    "1",
    `<C:calendar-query ${NS}><prop><getetag/></prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">` +
      `<C:time-range start="${
        utc(position.since)
      }"/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`,
  );
  const found = new Map<string, string>();
  for (const r of responses) {
    const id = client.own(r.href);
    if (id && (!r.status || r.status === 200)) found.set(id, etagOf(r));
  }
  yield* changedObjects(client, found, position, zone, limits);
  // What is known and was not found is asked for by its name: gone, or just out of the range.
  const missing = (await position.known()).filter((id) => !found.has(id));
  for (let i = 0; i < missing.length; i += limits.pageSize) {
    yield await objects(client, missing.slice(i, i + limits.pageSize), zone, limits);
  }
  yield { objects: [], removed: [], state };
}

/** What changed since `token`; `null` when the server does not know it any more. */
async function changesSince(client: Client, token: string) {
  const changed = new Map<string, string>();
  const removed = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const answer = await client.dav(
      "REPORT",
      "0",
      `<sync-collection ${NS}><sync-token>${
        xmlText(token)
      }</sync-token><sync-level>1</sync-level><prop><getetag/></prop></sync-collection>`,
    ).catch((e) => {
      // Said with a 403 or a 409 (RFC 6578 §3.2), and in practice with others.
      if (e instanceof DavStatus && [400, 403, 409, 410, 412, 501].includes(e.status)) return null;
      throw e;
    });
    if (!answer?.syncToken) return null;
    for (const r of answer.responses) {
      const id = client.own(r.href);
      if (!id) continue;
      if (r.status === 404 || r.status === 410) {
        removed.add(id);
        changed.delete(id);
      } else if (!r.status || r.status === 200) {
        changed.set(id, etagOf(r));
        removed.delete(id);
      }
    }
    // The calendar itself with a 507: there is more.
    const more = answer.responses.some((r) => r.status === 507);
    if (!more || answer.syncToken === token) {
      return { changed, removed: [...removed], token: answer.syncToken };
    }
    token = answer.syncToken;
  }
  return null;
}

async function* readCalendar(
  channel: CalendarChannel,
  position: CalendarSyncPosition,
  limits: CaldavLimits,
): AsyncGenerator<CalendarSyncPage> {
  let host = "";
  try {
    const client = clientOf(channel, limits, position.signal);
    host = client.url.host;
    const saved = (position.state ?? {}) as CaldavState;
    const changes = saved.token ? await changesSince(client, saved.token) : null;
    if (changes) {
      if (changes.removed.length) yield { objects: [], removed: changes.removed };
      yield* changedObjects(client, changes.changed, position, channel.timezone, limits);
      yield { objects: [], removed: [], state: { token: changes.token } };
      return;
    }
    // Asked before reading: what changes meanwhile is for the next time.
    const now = await describe(client);
    if (!now.token && now.ctag && now.ctag === saved.ctag) return;
    yield* compare(client, now, position, channel.timezone, limits);
  } catch (e) {
    throw failure(host, position.signal.aborted ? { code: "ETIMEDOUT" } : e);
  }
}

// ── Writing ──────────────────────────────────────────────────────────────────

const ICS = { "content-type": "text/calendar; charset=utf-8" };
const taken = (status: number) => status >= 200 && status < 300;

/** Changes the object of `externalId` over what the server has. If somebody else did meanwhile, over that, once. */
async function change(
  client: Client,
  externalId: string,
  event: Record<string, any>,
  changes: Record<string, any>,
  zone: string,
  limits: CaldavLimits,
): Promise<void> {
  const id = client.own(externalId.split("#")[0]);
  if (!id) throw new DavStatus(404);
  for (let attempt = 0;; attempt++) {
    const current = await client.request(id, { method: "GET", maxBytes: limits.objectBytes });
    if (current.status !== 200) throw new DavStatus(current.status);
    const body = changeObject(
      id,
      new TextDecoder().decode(current.body),
      externalId,
      event,
      changes,
      zone,
    );
    if (!body) throw ZenithErrors.providerFailed("The event is not in the calendar any more.");
    const etag = current.headers.etag;
    const res = await client.request(id, {
      method: "PUT",
      headers: { ...ICS, ...(etag ? { "if-match": etag } : {}) },
      body,
    });
    if (taken(res.status)) return;
    if (res.status !== 412 || attempt > 0) throw new DavStatus(res.status);
  }
}

/** The adapter of the provider `caldav`. `limits` are for the tests. */
export function caldavAdapter(limits: CaldavLimits = CALDAV_LIMITS): CalendarAdapterDef {
  const writing = async <T>(
    channel: CalendarChannel,
    fn: (client: Client) => Promise<T>,
  ): Promise<T> => {
    let host = "";
    try {
      const client = clientOf(channel, limits, AbortSignal.timeout(limits.idleMs * 3));
      host = client.url.host;
      return await fn(client);
    } catch (e) {
      throw failure(host, e);
    }
  };
  return {
    provider: "caldav",
    syncEvents: (channel, position) => readCalendar(channel, position, limits),
    async fetchEvents(channel, from) {
      const events: Record<string, any>[] = [];
      const pages = readCalendar(channel, {
        state: null,
        since: from,
        signal: AbortSignal.timeout(150_000),
        versions: () => Promise.resolve(new Map()),
        known: () => Promise.resolve([]),
      }, limits);
      for await (const page of pages) events.push(...page.objects.flatMap((o) => o.events));
      return events;
    },
    createEvent: (channel, event) =>
      writing(channel, async (client) => {
        const uid = crypto.randomUUID();
        const id = `${client.url.pathname}${uid}.ics`;
        const res = await client.request(id, {
          method: "PUT",
          headers: { ...ICS, "if-none-match": "*" },
          body: newObject(uid, event, channel.email, channel.timezone),
        });
        if (!taken(res.status)) throw new DavStatus(res.status);
        return { externalId: id, version: res.headers.etag };
      }),
    updateEvent: (channel, externalId, event, changes) =>
      writing(
        channel,
        (client) => change(client, externalId, event, changes ?? event, channel.timezone, limits),
      ),
    deleteEvent: (channel, externalId) =>
      writing(channel, async (client) => {
        // One occurrence of a series: that one is cancelled, and the series goes on.
        if (externalId.includes("#")) {
          const cancelled = { status: "cancelled" };
          return await change(client, externalId, cancelled, cancelled, channel.timezone, limits);
        }
        const id = client.own(externalId);
        if (!id) return;
        const res = await client.request(id, { method: "DELETE" });
        // Gone already is what was asked for.
        if (!taken(res.status) && res.status !== 404 && res.status !== 410) {
          throw new DavStatus(res.status);
        }
      }),
  };
}
