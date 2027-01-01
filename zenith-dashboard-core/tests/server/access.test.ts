import { assert, assertEquals } from "@std/assert";
import { bodyRefusal, refusal } from "../../server/access.ts";

const GUARD = new URL("../../../zenith-backend/src/traits/rest/crud.guard.ts", import.meta.url);

Deno.test("access: every class the engine reserves is closed here, as a class and named by an aggregate", async () => {
  // Read as text: the engine does not export the list, and the panel does not depend on its code.
  const source = await Deno.readTextFile(GUARD);
  const list = source.match(/const RESERVED_CLASSES = new Map\(\[([\s\S]*?)\n\]\);/)?.[1] ?? "";
  const names = [...list.matchAll(/"(_\w+)"/g)].map((m) => m[1]);
  assert(names.length > 10 && names.includes("_SCHEMA"), `the engine's list was not found: ${names}`);
  const why = "This class belongs to Zenith and is not available from the dashboard.";
  for (const name of names) {
    const asked = (path: string[], query?: Record<string, string>) =>
      refusal({
        method: "GET",
        path,
        query: new URLSearchParams(query),
        readOnly: false,
        preventSchemaEdits: false,
        preventDataExport: false,
      });
    assertEquals(asked(["classes", name]), why, name);
    assertEquals(asked(["aggregate", name]), why, name);
    const pipeline = JSON.stringify([{ $lookup: { from: name, as: "x" } }]);
    assertEquals(asked(["aggregate", "Order"], { pipeline }), why, `${name} in $lookup`);
  }
});

Deno.test("access: Parse's typed GraphQL gives no session, no token and no way around preventSchemaEdits", () => {
  const ask = (query: string, more: Record<string, unknown> = {}, variables?: unknown) =>
    bodyRefusal({ method: "POST", path: ["graphql"], readOnly: false, ...more }, { query, variables });
  for (
    const query of [
      `mutation { logIn(input: { username: "a", password: "b" }) { viewer { t: sessionToken } } }`,
      `mutation { a: signUp(input: { fields: { username: "a" } }) { clientMutationId } }`,
      `mutation { logInWith(input: { authData: {} }) { clientMutationId } }`,
      `{ sessions { edges { node { t: sessionToken } } } }`,
      `{ sessions(where: { tokenHash: { matchesRegex: "^a" } }) { count } }`,
      `{ sessions(order: [sessionToken_ASC]) { edges { node { objectId } } } }`,
    ]
  ) assert(ask(query), query);
  assert(ask("query ($o: [SessionOrder!]) { sessions(order: $o) { count } }", {}, { o: ["sessionToken_DESC"] }));
  assertEquals(ask("{ sessions { edges { node { objectId createdAt } } } }"), null);
  assertEquals(ask(`mutation { createNote(input: { fields: { title: "x" } }) { note { id } } }`), null);

  const edit = `mutation { deleteClass(input: { name: "Note" }) { clientMutationId } }`;
  assertEquals(ask(edit), null);
  assert(ask(edit, { preventSchemaEdits: true }));
  assert(
    ask(`mutation { updateDashboardConfig(input: {}) { clientMutationId } }`, { settingsClasses: ["DashboardConfig"] }),
  );
});

Deno.test("access: a read-only user reads the flags and the devices, and changes neither", () => {
  const ask = (method: string, path: string) =>
    refusal({
      method,
      path: path.split("/"),
      query: new URLSearchParams(),
      readOnly: true,
      preventSchemaEdits: false,
      preventDataExport: false,
    });
  for (const path of ["zen/flags", "zen/flags/beta/evaluate", "iot/devices"]) {
    assertEquals(ask("GET", path), null, path);
  }
  for (const [method, path] of [["POST", "zen/flags"], ["PUT", "zen/flags/beta"], ["POST", "iot/devices"]]) {
    assert(ask(method, path), `${method} ${path}`);
  }
});
