/**
 * The routes of Zenith this dashboard uses, and no other. Zenith decides what each person may do with them (roles,
 * permissions, owner, ACL and customer); this list only keeps the rest of the engine out of a browser's reach: routes
 * that answer with a token, run commands or are not part of any screen.
 */
import { matches } from "../../zenith-dashboard-core/server/access.ts";

const ROUTES: Record<string, string[]> = {
  GET: [
    // Who am I and what may I do.
    "/admin/me",
    "/users/me",
    // My account.
    "/account/mfa",
    "/account/passkeys",
    "/account/sessions",
    // Home.
    "/admin/licenses",
    "/admin/tenants",
    "/admin/usage",
    "/admin/users",
    "/zen/crm/pipeline/summary",
    "/zen/notifications",
    "/zen/tasks",
  ],
  POST: [
    "/account/mfa/disable",
    "/account/mfa/recovery",
    "/account/mfa/totp/confirm",
    "/account/mfa/totp/enroll",
    "/account/passkeys/register/options",
    "/account/passkeys/register/verify",
    "/account/password",
    "/account/sessions/revoke-others",
    "/zen/notifications/read-all",
  ],
  PUT: ["/account/passkeys/*", "/zen/notifications/*/read"],
  DELETE: ["/account/passkeys/*", "/account/sessions/*", "/zen/notifications/*"],
};

export const allowed = (method: string, path: string[]): boolean =>
  (Object.hasOwn(ROUTES, method) ? ROUTES[method] : []).some((pattern) => matches(pattern, path));
