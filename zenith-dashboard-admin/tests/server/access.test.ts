import { assertEquals } from "@std/assert";
import { allowed } from "../../server/access.ts";

Deno.test("only the routes of the screens go through, each with its method", () => {
  const may = (method: string, path: string) => allowed(method, path.split("/").slice(1));
  for (
    const [method, path] of [
      ["GET", "/admin/crm/deals"],
      ["PUT", "/admin/crm/deals/d1"],
      ["DELETE", "/admin/erp/suppliers/s1"],
      ["POST", "/admin/erp/invoices/i1/payment"],
      ["POST", "/admin/erp/products/p1/stock"],
      ["POST", "/admin/erp/invoices/i1/refund"],
      ["GET", "/admin/erp/invoices/i1/payments"],
      ["PUT", "/admin/erp/series/s1"],
      ["POST", "/admin/tenants/t1/erase"],
      ["PUT", "/admin/tenants/t1/members/u1"],
      ["DELETE", "/admin/tenants/t1/invitations/i1"],
      ["GET", "/admin/usage.csv"],
      ["DELETE", "/admin/plans/store/team"],
      ["POST", "/admin/billing/subscriptions/s1/cancel"],
      ["GET", "/admin/audit"],
      ["GET", "/admin/roles/admin/users"],
      ["DELETE", "/admin/roles/admin/users/u1"],
      ["DELETE", "/admin/users/u1/sessions/s1"],
      ["POST", "/admin/users/u1/sessions/revoke"],
      ["GET", "/zen/cms/entries/e1"],
      ["PUT", "/zen/cms/entries/e1"],
      ["POST", "/zen/cms/entries/e1/versions/3/restore"],
      ["DELETE", "/zen/cms/entries/e1/preview-link"],
      ["GET", "/files/f1/lamp.png"],
      ["POST", "/files/lamp.png"],
    ]
  ) assertEquals([method, path, may(method, path)], [method, path, true]);
  for (
    const [method, path] of [
      // What Zenith keeps for good, and what no screen does.
      ["DELETE", "/admin/erp/invoices/i1"],
      ["DELETE", "/admin/erp/employees/e1"],
      ["DELETE", "/admin/erp/series/s1"],
      ["PUT", "/admin/erp/invoices/i1/payments"],
      ["POST", "/admin/crm/deals/d1"],
      ["DELETE", "/admin/tenants/t1"],
      ["DELETE", "/admin/licenses/l1"],
      ["POST", "/admin/plans/store/team"],
      ["GET", "/tenants/t1"],
      ["GET", "/t/t1/keys"],
      ["GET", "/metering/usage"],
      ["GET", "/billing/subscription"],
      ["GET", "/admin/erp/products/p1/stock"],
      ["PUT", "/admin/crm/people"],
      ["GET", "/zen/crm/deals"],
      ["GET", "/zen/erp/products"],
      ["GET", "/classes/ERP_Audit"],
      ["PUT", "/admin/users/u1"],
      ["DELETE", "/admin/users/u1"],
      ["POST", "/admin/audit"],
      ["GET", "/compliance/audit"],
      ["GET", "/classes/_AuditLog"],
      ["GET", "/account/users/u1/sessions"],
      ["GET", "/files/lamp.png"],
      ["DELETE", "/files/lamp.png"],
      ["GET", "/zen/cms/panel"],
      ["GET", "/zen/cms/preview/t1"],
      ["GET", "/zen/cms/content/article"],
      ["PUT", "/zen/cms/entries/e1/versions/3"],
      ["constructor", "/admin/crm/deals"],
    ]
  ) assertEquals([method, path, may(method, path)], [method, path, false]);
});
