/** A password engine-auth 0.6.9 refuses as leaked: one `reason` on sign-up and on a change, and no other refusal gets it. */
import { assertEquals } from "@std/assert";
import { AccountApiError } from "../../src/traits/auth/account-client.ts";
import { accountError } from "../../src/traits/auth/account-flows.ts";
import { engineRefusal } from "../../src/traits/auth/engine-auth.ts";

Deno.test("a leaked password has its own reason; a weak one keeps its own", () => {
  const change = (message: string) =>
    accountError(new AccountApiError("weak_password", message), () => {});
  for (const e of [engineRefusal("breached", "x"), change("password refused (breached)")]) {
    assertEquals([e.code, e.status, e.extra?.reason], [142, 400, "breached_password"]);
  }
  assertEquals(change("password refused (too_short)").extra?.reason, "weak_password");
});
