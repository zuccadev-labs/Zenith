/**
 * Agent sessions for users: `/zen/agents/:agentId/sessions…` is `user`; a user only reaches agents that declare
 * `userAccess` (the built-in ones read the whole CRM through their tools) and only its own sessions
 * (`ADKSession.userId`); the master reaches every agent and session. Through the router, so the declared access
 * is checked too.
 */
import { assertEquals } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { buildDynamicRouter } from "../../src/core/router.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";
import { fakeAi } from "./_fake_ai.ts";
import { fakeDb } from "./_fake_db.ts";
import { ADKAgentsTrait } from "../../src/traits/agents/adk.agents.trait.ts";

function boot() {
  const db = fakeDb();
  const engine = composeZenith([
    createTraitDescriptor({
      name: "Deps",
      provides: ["db", "ai"],
      consumes: [],
      state: [],
      runtimes: ["deno"],
      create: () => ({ db, ai: fakeAi(() => "ok") }),
    }),
    ADKAgentsTrait,
  ]).traits as Record<string, any>;
  engine.adkAgents.registerAgent({
    id: "notes_helper",
    name: "Notes helper",
    description: "Answers about the caller's own notes",
    systemPrompt: "Help.",
    tools: [],
    isBuiltin: false,
    userAccess: true,
  });
  const dispatch = buildDynamicRouter(engine).dispatch();
  const call = async (
    ctx: ZenithRequestContext,
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const res = await dispatch(
      new Request(`http://x${path}`, {
        method,
        ...(body
          ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
          : {}),
      }),
      ctx,
    );
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { db, call };
}

const user = (id: string): ZenithRequestContext => ({
  appId: "a",
  auth: { userId: id, roles: [] },
});
const master: ZenithRequestContext = { appId: "a", masterKey: true };
const anon: ZenithRequestContext = { appId: "a" };

Deno.test("agent sessions: a user creates, reads and talks in its own session of an open agent", async () => {
  const { db, call } = boot();
  const created = await call(user("u1"), "POST", "/zen/agents/notes_helper/sessions");
  assertEquals(created.status, 201);
  const sid = created.body.objectId;
  assertEquals(db.rows["ADKSession"][0].userId.objectId, "u1");

  const turn = await call(user("u1"), "POST", `/zen/agents/notes_helper/sessions/${sid}/messages`, {
    input: "hola",
  });
  assertEquals(turn.status, 200);
  assertEquals(turn.body.sessionId, sid);
  assertEquals(
    (await call(user("u1"), "GET", `/zen/agents/notes_helper/sessions/${sid}/messages`)).status,
    200,
  );
});

Deno.test("agent sessions: another user's session is a 404 for reading and for talking; the master reaches it", async () => {
  const { call } = boot();
  const sid = (await call(user("u1"), "POST", "/zen/agents/notes_helper/sessions")).body.objectId;
  const path = `/zen/agents/notes_helper/sessions/${sid}/messages`;
  assertEquals((await call(user("u2"), "GET", path)).status, 404);
  assertEquals((await call(user("u2"), "POST", path, { input: "x" })).status, 404);
  // Under another agent's path the session does not exist either.
  const other = (await call(master, "POST", "/zen/agents/crm_assistant/sessions")).body.objectId;
  assertEquals(
    (await call(user("u1"), "GET", `/zen/agents/notes_helper/sessions/${other}/messages`)).status,
    404,
  );
  assertEquals((await call(master, "GET", path)).status, 200);
  assertEquals((await call(master, "POST", path, { input: "x" })).status, 200);
});

Deno.test("agent sessions: agents without userAccess (the built-in ones) stay master-only; anonymous is 401", async () => {
  const { call } = boot();
  assertEquals((await call(user("u1"), "POST", "/zen/agents/crm_assistant/sessions")).status, 403);
  const sid = (await call(master, "POST", "/zen/agents/crm_assistant/sessions")).body.objectId;
  assertEquals(
    (await call(user("u1"), "GET", `/zen/agents/crm_assistant/sessions/${sid}/messages`)).status,
    403,
  );
  assertEquals((await call(anon, "POST", "/zen/agents/notes_helper/sessions")).status, 401);
  // Running an agent outside a session and the agent catalogue stay master.
  assertEquals(
    (await call(user("u1"), "POST", "/zen/agents/notes_helper/run", { input: "x" })).status,
    403,
  );
  assertEquals((await call(user("u1"), "GET", "/zen/agents")).status, 403);
  assertEquals((await call(master, "POST", "/zen/agents/nope/sessions")).status, 404);
});

Deno.test("agent sessions: two messages at once both stay in the conversation", async () => {
  const { call } = boot();
  const { body: { objectId } } = await call(
    user("u1"),
    "POST",
    "/zen/agents/notes_helper/sessions",
  );
  const path = `/zen/agents/notes_helper/sessions/${objectId}/messages`;
  await Promise.all(["a", "b"].map((input) => call(user("u1"), "POST", path, { input })));
  const { history } = (await call(user("u1"), "GET", path)).body;
  const asked = history.filter((m: any) => m.role === "user").map((m: any) => m.content);
  assertEquals([history.length, asked.sort()], [4, ["a", "b"]]);
});
