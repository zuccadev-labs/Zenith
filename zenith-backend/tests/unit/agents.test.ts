/**
 * Agents: the model gets the agent's tools and only those run; a failure of the model is an error and never an
 * answer; the CRM tools read and write as whoever asks; an automation runs an agent as the server.
 */
// deno-lint-ignore-file no-explicit-any
import { assertEquals, assertRejects } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { ADKAgentsTrait } from "../../src/traits/agents/adk.agents.trait.ts";
import { AgentOrchestratorTrait } from "../../src/traits/agents/agent.orchestrator.trait.ts";
import { fakeAi, type FakeReply } from "./_fake_ai.ts";
import { fakeDb } from "./_fake_db.ts";

function boot(next: ((messages: any[]) => FakeReply) | null, pieces: Record<string, unknown> = {}) {
  const db = fakeDb();
  const ai = next && fakeAi(next);
  const deps: Record<string, unknown> = { db, ...(ai ? { ai } : {}), ...pieces };
  const engine = composeZenith([
    createTraitDescriptor({
      name: "Deps",
      provides: Object.keys(deps),
      consumes: [],
      state: [],
      runtimes: ["deno"],
      create: () => deps,
    }),
    ADKAgentsTrait,
    AgentOrchestratorTrait,
  ]).traits as Record<string, any>;
  return { engine, db, ai: ai! };
}
/** Asks for `calls` first and then answers. */
const thenSay = (calls: FakeReply) => (messages: any[]) =>
  messages.at(-1).role === "tool" ? "done" : calls;
const MASTER = { master: true };
const ana = { user: { objectId: "ana", roles: [] } };

Deno.test("agents.adk: the model gets the agent's tools, with a schema, and the project's default model", async () => {
  const { engine, ai, db } = boot(thenSay([{ name: "search_contacts", input: { q: "eva" } }]));
  await db.create("Contact", { name: "Eva" });
  const r = await engine.adkAgents.run("lead_scorer", "score Eva", MASTER);
  assertEquals(r.finalAnswer, "done");
  assertEquals(r.iterations[0].observation.map((c: any) => c.name), ["Eva"]);
  const { provider, options } = ai.calls[0];
  assertEquals([provider, options.model, options.temperature], [undefined, undefined, undefined]);
  assertEquals(options.tools.map((t: any) => t.name), ["search_contacts", "get_deal_pipeline"]);
  assertEquals(options.tools[0].parameters.required, ["q"]);
});

Deno.test("agents: a failure of the model, or no model, is an error and not the user's own text", async () => {
  const down = () => {
    throw new ZenithError(100, "The AI provider failed.", 502);
  };
  for (
    const [next, status] of [[down, 502], [null, 501]] as Array<
      [((m: any[]) => FakeReply) | null, number]
    >
  ) {
    const { engine } = boot(next);
    await engine.agents.registerAgent({ name: "a", systemPrompt: "Help." });
    for (
      const run of [
        () => engine.adkAgents.run("crm_assistant", "hello", MASTER),
        () => engine.agents.runAgent("a", "hello", { context: MASTER }),
      ]
    ) {
      assertEquals((await assertRejects(run, ZenithError)).httpStatus, status);
    }
  }
});

Deno.test("agents.adk: a tool outside the agent's list does not run", async () => {
  const { engine } = boot(thenSay([{ name: "secret", input: {} }]));
  let ran = false;
  engine.adkAgents.registerTool({
    name: "secret",
    description: "",
    parameters: {},
    handler: () => Promise.resolve(ran = true),
  });
  const r = await engine.adkAgents.run("lead_scorer", "x", MASTER);
  assertEquals([ran, r.iterations[0].observation.error], [false, "There is no tool secret."]);
});

Deno.test("agents.adk: the CRM tools act as whoever asks", async () => {
  const tasks: any[] = [];
  const sent: any[] = [];
  const calls = [
    { name: "search_contacts", input: { q: "e" } },
    { name: "get_deal_pipeline", input: {} },
    { name: "create_task", input: { title: "Call", targetClassName: "Contact", targetId: "c1" } },
    { name: "send_notification", input: { userId: "bob", message: "hi" } },
    { name: "send_notification", input: { userId: "ana", message: "hi" } },
  ];
  const { engine, db } = boot(thenSay(calls), {
    collaboration: { createTask: (t: any, ctx: any) => (tasks.push([t.title, ctx.user]), t) },
    notifications: {
      create: (id: string, n: any) => (sent.push([id, n.body]), { objectId: "n1" }),
    },
  });
  await db.create("Contact", { name: "Eva", ACL: { ana: { r: true } } });
  await db.create("Contact", { name: "Pepe", ACL: { bob: { r: true } } });
  await db.create("Deal", { stage: "won", amount: 5, ACL: { bob: { r: true } } });
  engine.adkAgents.registerAgent({
    ...engine.adkAgents.getAgent("crm_assistant"),
    id: "mine",
    userAccess: true,
  });
  const r = await engine.adkAgents.run("mine", "x", ana);
  const seen = r.iterations.map((i: any) => i.observation);
  assertEquals(seen[0].map((c: any) => c.name), ["Eva"]);
  assertEquals(seen[1], {});
  assertEquals(tasks, [["Call", ana.user]]);
  assertEquals(seen[3].error, "A user's agent can only notify that user.");
  assertEquals([seen[4], sent], [{ sent: true }, [["ana", "hi"]]]);
  const all = await engine.adkAgents.run("mine", "x", MASTER);
  assertEquals(all.iterations[0].observation.length, 2);
});

Deno.test("agents.adk: a tool whose piece is off tells the model so, instead of a made-up result", async () => {
  const { engine } = boot(thenSay([{ name: "segment_users", input: { criteria: "vip" } }]));
  const r = await engine.adkAgents.run("segment_analyzer", "x", MASTER);
  assertEquals(r.iterations[0].observation, {
    error: "This tool needs the search piece, which is off.",
  });
});

Deno.test("agents.orchestrator: every tool call of a turn runs, with who asks, and unknown fields are refused", async () => {
  const { engine, ai } = boot(thenSay([
    { name: "add", input: { a: 1 } },
    { name: "add", input: { a: "no" } },
  ]));
  engine.agents.registerTool({
    name: "add",
    description: "Adds",
    parameters: { type: "object", properties: { a: { type: "number" } }, required: ["a"] },
    handler: async ({ a }: any, ctx: any) =>
      await Promise.resolve({ a: a + 1, by: ctx.user.objectId }),
  });
  await engine.agents.registerAgent({ name: "sum", systemPrompt: "Add.", tools: ["add"] });
  const r = await engine.agents.runAgent("sum", "go", { context: ana });
  assertEquals(r.iterations.map((i: any) => i.observation), [
    { a: 2, by: "ana" },
    { error: "a must be number." },
    undefined,
  ]);
  // Each result reaches the model with the id of its call.
  assertEquals(ai.calls[1].messages.slice(-2).map((m: any) => m.toolCallId), ["call_0", "call_1"]);
  await assertRejects(
    () => engine.agents.registerAgent({ name: "x", systemPrompt: "x", handler: "y" }),
    Error,
    "cannot be set",
  );
  await engine.agents.registerAgent({ name: "bad", systemPrompt: "x", tools: ["nope"] });
  await assertRejects(() => engine.agents.runAgent("bad", "x"), Error, "no tool named");
});

Deno.test("agents.adk: a run stops at its time and at its tokens, with an error", async () => {
  const { engine } = boot(() => [{ name: "slow", input: {} }]);
  let runs = 0;
  engine.adkAgents.registerTool({
    name: "slow",
    description: "",
    parameters: {},
    handler: () => ++runs === 1 ? Promise.resolve("ok") : new Promise(() => {}),
  });
  const base = { ...engine.adkAgents.getAgent("lead_scorer"), tools: ["slow"] };
  engine.adkAgents.registerAgent({ ...base, id: "hangs", timeoutMs: 50 });
  engine.adkAgents.registerAgent({ ...base, id: "spends", maxRunTokens: 2 });
  const late = await assertRejects(() => engine.adkAgents.run("hangs", "x", MASTER), ZenithError);
  assertEquals([late.httpStatus, runs], [504, 2]);
  await assertRejects(() => engine.adkAgents.run("spends", "x", MASTER), ZenithError, "tokens");
  assertEquals(runs, 2);
});
