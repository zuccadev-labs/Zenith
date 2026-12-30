/**
 * The HTTP side of cookie sessions (cookie-session.ts): the sign-in routes answer with a cookie when asked
 * (`Zen-Session-Mode: cookie`), and `POST /session/refresh` and `POST /session/logout` use it.
 */
import {
  describeAnswers,
  describeBodies,
  empty,
  free,
  parseDate,
} from "../../core/openapi-body.ts";
import { AccountApiError } from "./account-client.ts";
import {
  allowedOrigin,
  clearRefreshCookie,
  type CookieSessionsOptions,
  MODE_HEADER,
  parseProof,
  PROOF_CTX,
  PROOF_HEADER,
  proofClaimsRefusal,
  proofMessage,
  ProofReplay,
  readRefreshCookie,
  REFRESH_PATH,
  sessionKeyOf,
  type SessionSigner,
  setRefreshCookie,
  wantsCookie,
} from "./cookie-session.ts";
import { type CookieGrant, type EngineAuthFacade, P, ParseError } from "./engine-auth.ts";

type Handler = (req: Request, ctx: any) => Promise<Response>;

/** The sign-in routes that may answer with a cookie session. */
export const COOKIE_SIGN_IN_ROUTES = new Set([
  "POST /users",
  "POST /login",
  "POST /login/mfa",
  "POST /login/passkey",
]);

const date = (ms: number) => ({ __type: "Date", iso: new Date(ms).toISOString() });

function answer(body: unknown, status = 200, cookie?: string): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  if (cookie) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

function refusal(e: ParseError, clear = false): Response {
  return answer(
    { ...(e.extra ?? {}), code: e.code, error: e.message },
    e.status,
    clear ? clearRefreshCookie() : undefined,
  );
}

const forbidden = () =>
  new ParseError(P.OPERATION_FORBIDDEN, "Cookie sessions are not allowed from this origin.", 403);
const invalid = () => new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);

/** What the routes need: the facade, the browser-key signer and the options. Null signer: cookie sessions off. */
export interface CookieSessionDeps {
  facade: () => EngineAuthFacade;
  signer: () => SessionSigner | null;
  options: () => CookieSessionsOptions | null;
  replay?: ProofReplay;
  /** Records a proof id for every replica; false when one of them already took it. */
  claimProof?: (jti: string, ttlSeconds: number) => Promise<boolean>;
  now?: () => number;
}

/** The fields a granted cookie session adds to a sign-in or refresh answer. */
function grantFields(g: CookieGrant) {
  return {
    sessionToken: g.sessionToken,
    accessExpiresAt: date(g.accessUntil),
    sessionExpiresAt: date(g.expiresAt),
  };
}

function signerFailure(e: unknown): ParseError {
  if (e instanceof AccountApiError && e.code === "bad_args") {
    return new ParseError(P.VALIDATION_ERROR, "sessionKey is not a valid key.", 400);
  }
  console.warn(`[engine-auth] the signatures capability failed: ${(e as Error)?.message ?? e}`);
  return new ParseError(P.INTERNAL_SERVER_ERROR, "Signatures are not available right now.", 503);
}

/**
 * Wraps a sign-in handler: without `Zen-Session-Mode: cookie` it runs as is. With it, the origin must be listed,
 * the body must carry `sessionKey` ({alg: "mldsa65-ed25519", pub}), and a successful sign-in becomes a cookie
 * session: the answer's `sessionToken` is the short access handle, plus `accessExpiresAt` and `sessionExpiresAt`,
 * and the refresh secret goes in `Set-Cookie`. A sign-in that owes a second factor (210) passes through unchanged.
 */
export function withCookieSignIn(handler: Handler, deps: CookieSessionDeps): Handler {
  return async (req, ctx) => {
    if (!wantsCookie(req)) return await handler(req, ctx);
    const opts = deps.options();
    const signer = deps.signer();
    if (!opts || !signer) {
      return refusal(
        new ParseError(
          P.OTHER_CAUSE,
          "Cookie sessions are not configured on this server (engineAuth.cookieSessions).",
          501,
        ),
      );
    }
    if (!allowedOrigin(req, opts.origins)) return refusal(forbidden());
    let body: Record<string, unknown> | null = null;
    try {
      const b = await req.json();
      if (b && typeof b === "object" && !Array.isArray(b)) body = b as Record<string, unknown>;
    } catch { /* refused below */ }
    const key = body ? sessionKeyOf(body.sessionKey) : null;
    if (!body || !key) {
      return refusal(
        new ParseError(
          P.VALIDATION_ERROR,
          'A cookie session needs sessionKey: {alg: "mldsa65-ed25519", pub} (1984 bytes, base64url).',
          400,
        ),
      );
    }
    // `sessionKey` is not a profile field: the sign-in route gets the body without it.
    const { sessionKey: _key, ...rest } = body;
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    const inner = new Request(req.url, { method: req.method, headers, body: JSON.stringify(rest) });
    let kid: string;
    try {
      kid = (await signer.thumbprint(key)).kid;
    } catch (e) {
      return refusal(signerFailure(e));
    }
    const res = await handler(inner, ctx);
    if (res.status !== 200 && res.status !== 201) return res;
    let out: Record<string, unknown>;
    try {
      out = await res.clone().json();
    } catch {
      return res;
    }
    const token = typeof out?.sessionToken === "string" ? out.sessionToken : "";
    if (!token) return res;
    const f = deps.facade();
    try {
      const g = await f.bindCookie(token, { ...key, kid }, opts.accessSeconds);
      return answer(
        { ...out, ...grantFields(g) },
        res.status,
        setRefreshCookie(g.secret, (g.expiresAt - Date.now()) / 1000),
      );
    } catch (e) {
      // The sign-in succeeded but the cookie could not be set up: no half session is left behind.
      await f.logOut(token).catch(() => {});
      return refusal(e instanceof ParseError ? e : invalid());
    }
  };
}

/** `POST /session/refresh` and `POST /session/logout`. */
export function cookieSessionRoutes(deps: CookieSessionDeps) {
  const replay = deps.replay ?? new ProofReplay();
  const now = deps.now ?? (() => Date.now());
  const off = () =>
    refusal(
      new ParseError(
        P.OTHER_CAUSE,
        "Cookie sessions are not configured on this server (engineAuth.cookieSessions).",
        501,
      ),
    );
  const routes = [
    {
      access: "public" as const,
      method: "POST" as const,
      path: REFRESH_PATH,
      _openapi: {
        summary: "Renueva una sesión por cookie",
        description:
          `Con la cookie de la sesión y la cabecera ${PROOF_HEADER} (la prueba firmada con la clave del navegador). Responde como POST /login, con un sessionToken nuevo, accessExpiresAt y sessionExpiresAt, y una cookie nueva; la anterior deja de valer. Una cookie desconocida, una prueba que no vale o una cookie ya usada (que revoca la sesión) responden 400 (209) y borran la cookie; una carrera con otra pestaña, 409 (reason: refresh_raced): reintenta. Solo desde los orígenes de engineAuth.cookieSessions; sin configurar, 501.`,
        tags: ["User Management"],
      },
      handler: async (req: Request) => {
        const opts = deps.options();
        const signer = deps.signer();
        if (!opts || !signer) return off();
        const origin = allowedOrigin(req, opts.origins);
        if (!origin) return refusal(forbidden());
        const secret = readRefreshCookie(req);
        if (!secret) return refusal(invalid(), true);
        const proof = parseProof(req.headers.get(PROOF_HEADER));
        if (!proof || proofClaimsRefusal(proof, origin, Math.floor(now() / 1000))) {
          return refusal(invalid(), true);
        }
        const f = deps.facade();
        let grant: CookieGrant;
        try {
          grant = await f.refreshCookie(secret, async (key) => {
            if (proof.kid !== key.kid) throw invalid();
            if (!replay.claim(proof.jti, now())) throw invalid();
            let valid = false;
            try {
              valid = (await signer.verify({
                alg: key.alg,
                pub: key.pub,
                msg: proofMessage(proof),
                sig: proof.sig,
                ctx: PROOF_CTX,
              })).valid;
            } catch (e) {
              throw signerFailure(e);
            }
            if (!valid) throw invalid();
            const first = await deps.claimProof?.(proof.jti, replay.ttlMs / 1000).catch((e) => {
              console.warn(
                `[session] the proof could not be recorded: ${(e as Error)?.message ?? e}`,
              );
              throw new ParseError(P.INTERNAL_SERVER_ERROR, "Try again in a moment.", 503);
            });
            if (first === false) throw invalid();
          }, opts.accessSeconds);
        } catch (e) {
          const err = e instanceof ParseError ? e : invalid();
          return refusal(err, err.code === P.INVALID_SESSION_TOKEN);
        }
        let user: Record<string, unknown> = {};
        try {
          user = await f.me(grant.sessionToken) as Record<string, unknown>;
        } catch { /* the session is valid; the profile is read on the next request */ }
        return answer(
          { ...user, ...grantFields(grant) },
          200,
          setRefreshCookie(grant.secret, (grant.expiresAt - Date.now()) / 1000),
        );
      },
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/session/logout",
      _openapi: {
        summary: "Cierra una sesión por cookie",
        description:
          "Con la cookie de la sesión: la cierra (también en engine-auth) y borra la cookie. Responde {} aunque la cookie no exista. Solo desde los orígenes de engineAuth.cookieSessions; sin configurar, 501.",
        tags: ["User Management"],
      },
      handler: async (req: Request) => {
        const opts = deps.options();
        if (!opts || !deps.signer()) return off();
        if (!allowedOrigin(req, opts.origins)) return refusal(forbidden());
        const secret = readRefreshCookie(req);
        if (secret) await deps.facade().logOutCookie(secret).catch(() => {});
        return answer({}, 200, clearRefreshCookie());
      },
    },
  ];

  describeBodies(routes, {
    "POST /session/refresh": null,
    "POST /session/logout": null,
  });

  describeAnswers(routes, {
    "POST /session/refresh": free("El usuario, con los campos de su perfil, y su sesión", {
      objectId: "string!",
      username: "string",
      email: "string?",
      sessionToken: "string!",
      accessExpiresAt: parseDate,
      sessionExpiresAt: parseDate,
    }),
    "POST /session/logout": empty,
  });
  return routes;
}

export { MODE_HEADER };
