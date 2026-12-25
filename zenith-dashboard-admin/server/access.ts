/**
 * The routes of Zenith this dashboard uses, and no other. Zenith decides what each person may do with them (roles,
 * permissions, owner, ACL and customer); this list only keeps the rest of the engine out of a browser's reach: routes
 * that answer with a token, run commands or are not part of any screen.
 */
import { matches } from "../../zenith-dashboard-core/server/access.ts";

const CRM = ["contacts", "accounts", "leads", "deals", "activities"].map((list) => `/admin/crm/${list}`);
const ERP = ["products", "suppliers", "orders", "invoices", "employees"].map((list) => `/admin/erp/${list}`);

const CUSTOMER = "/admin/tenants/*";
const SUBSCRIPTION = "/admin/billing/subscriptions/*";
const ENTRY = "/zen/cms/entries/*";

const ROUTES: Record<string, string[]> = {
  GET: [
    // Who am I and what may I do.
    "/admin/me",
    "/users/me",
    // My account.
    "/account/mfa",
    "/account/passkeys",
    "/account/sessions",
    // Sales and operations.
    ...CRM.flatMap((list) => [list, `${list}/*`]),
    ...ERP.flatMap((list) => [list, `${list}/*`]),
    "/admin/erp/invoices/*/payments",
    "/admin/erp/series",
    "/admin/crm/people",
    "/admin/crm/pipeline/summary",
    // Content. The files are the ones it links to, signed by Zenith.
    "/zen/cms/entries",
    ENTRY,
    `${ENTRY}/versions`,
    "/zen/cms/media",
    "/zen/cms/types",
    "/files/*/*",
    // Customers and money.
    "/admin/tenants",
    CUSTOMER,
    `${CUSTOMER}/invitations`,
    `${CUSTOMER}/members`,
    "/admin/licenses",
    "/admin/licenses/apps",
    "/admin/plans/*/*",
    "/admin/usage",
    "/admin/usage.csv",
    "/admin/billing/people",
    "/admin/billing/prices",
    "/admin/billing/subscriptions",
    `${SUBSCRIPTION}/invoices`,
    // People and security.
    "/admin/audit",
    "/admin/roles",
    "/admin/roles/*/users",
    "/admin/users",
    "/admin/users/*",
    "/admin/users/*/roles",
    "/admin/users/*/sessions",
    // Home.
    "/zen/notifications",
    "/zen/tasks",
  ],
  POST: [
    ...CRM,
    ...ERP,
    "/admin/tenants",
    `${CUSTOMER}/erase`,
    `${CUSTOMER}/invitations`,
    `${CUSTOMER}/members`,
    "/admin/licenses",
    "/admin/billing/subscriptions",
    `${SUBSCRIPTION}/cancel`,
    "/admin/roles",
    "/admin/roles/*/users",
    "/admin/users/*/sessions/revoke",
    "/admin/crm/leads/*/convert",
    "/admin/crm/leads/*/qualify",
    "/admin/erp/invoices/*/payment",
    "/admin/erp/invoices/*/refund",
    "/admin/erp/invoices/*/status",
    "/admin/erp/orders/*/fulfill",
    "/admin/erp/orders/*/status",
    "/admin/erp/products/*/stock",
    "/admin/erp/series",
    "/files/*",
    "/zen/cms/entries",
    ...["preview-link", "publish", "schedule", "unpublish", "versions/*/restore"].map((step) => `${ENTRY}/${step}`),
    "/zen/cms/media",
    "/zen/cms/types",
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
  PUT: [
    ...[...CRM, ...ERP].map((list) => `${list}/*`),
    "/admin/erp/series/*",
    CUSTOMER,
    `${CUSTOMER}/members/*`,
    "/admin/licenses/*",
    "/admin/plans/*/*",
    "/admin/roles/*",
    ENTRY,
    "/zen/cms/media/*",
    "/zen/cms/types/*",
    "/account/passkeys/*",
    "/zen/notifications/*/read",
  ],
  DELETE: [
    ...[...CRM, "/admin/erp/products", "/admin/erp/suppliers"].map((list) => `${list}/*`),
    `${CUSTOMER}/invitations/*`,
    `${CUSTOMER}/members/*`,
    "/admin/plans/*/*",
    "/admin/roles/*",
    "/admin/roles/*/users/*",
    "/admin/users/*/sessions/*",
    ENTRY,
    `${ENTRY}/preview-link`,
    "/zen/cms/media/*",
    "/zen/cms/types/*",
    "/account/passkeys/*",
    "/account/sessions/*",
    "/zen/notifications/*",
  ],
};

export const allowed = (method: string, path: string[]): boolean =>
  (Object.hasOwn(ROUTES, method) ? ROUTES[method] : []).some((pattern) => matches(pattern, path));
