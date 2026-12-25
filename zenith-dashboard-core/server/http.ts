/** What every dashboard server does with a request before knowing what it asks: who sends it, from where and its JSON. */

/** The largest JSON body a dashboard reads for itself. */
const MAX_JSON = 16 * 1024;
const PROXY_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip"];

export interface Client {
  ip: string;
  local: boolean;
  https: boolean;
  /** What its browser says it is: Zenith names the session by it. */
  agent: string;
}

export const fail = (status: number, error: string, extra: Record<string, unknown> = {}, headers?: HeadersInit) =>
  Response.json({ error, ...extra }, { status, headers });

/** The JSON object of the body, or null: another type, too large or not an object. */
export async function readJson(req: Request, max = MAX_JSON): Promise<Record<string, unknown> | null> {
  if (!/^application\/json\b/.test(req.headers.get("content-type") ?? "")) return null;
  const reader = req.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  try {
    const value = JSON.parse(await new Blob(chunks as BlobPart[]).text());
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Who sends the request. `address` is the socket's: a header counts only with `trustProxy`. */
export function clientOf(req: Request, address: string, trustProxy: boolean): Client {
  let ip = address;
  let https = new URL(req.url).protocol === "https:";
  const relayed = PROXY_HEADERS.some((h) => req.headers.has(h));
  if (trustProxy) {
    // The last hop is the one the trusted proxy wrote; the ones before it are the client's word.
    ip = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || address;
    https ||= req.headers.get("x-forwarded-proto")?.split(",").at(-1)?.trim() === "https";
  }
  return {
    ip,
    https,
    agent: req.headers.get("user-agent")?.slice(0, 512) ?? "",
    local: !relayed && /^(127\.|::1$|::ffff:127\.)/.test(address),
  };
}

/** Whether the request comes from a page of this dashboard, or from no page at all. */
export function sameOrigin(req: Request, trustProxy: boolean): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = trustProxy && req.headers.get("x-forwarded-host") || req.headers.get("host");
  return URL.canParse(origin) && new URL(origin).host === (host ?? new URL(req.url).host);
}
