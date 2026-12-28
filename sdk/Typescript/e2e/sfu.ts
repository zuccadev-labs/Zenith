/**
 * Two real Zeniths with a LiveKit for the browser test of large calls (sfu.e2e.mjs), and as many users as its argument
 * says. What it needs is in zenith-backend/tests/integration/_sfu_lab.ts. Prints `ready <json>` and cleans up on
 * SIGTERM.
 */
import { READY, sfuLab } from "../../../zenith-backend/tests/integration/_sfu_lab.ts";
import { Zen } from "../../../zenith-backend/src/mod.ts";

if (!READY) throw new Error("ZENITH_TEST_LIVEKIT, ENGINE_AUTH_BIN and the rest are not set.");
const lab = await sfuLab({ maxParticipants: 20 });
let ending = false;
for (const s of ["SIGINT", "SIGTERM"] as const) {
  Deno.addSignalListener(s, async () => {
    if (ending) return;
    ending = true;
    await lab.stop();
    Deno.exit(0);
  });
}
const users: { id: string; token: string }[] = [];
for (let i = 0; i < Number(Deno.args[0] ?? 2); i++) users.push(await lab.signup(`person${i}`));
// The first one moderates; the last one only listens.
Zen.Cloud.beforeWatch((req) => {
  if (!req.permissions) return;
  if (req.user?.objectId === users[0].id) req.permissions.moderate = true;
  if (req.user?.objectId === users.at(-1)!.id) req.permissions.publish = [];
  if (req.roomId === "secret") req.permissions.e2ee = true;
});
/** What the metering piece counted and what was recorded, for the tests to read. */
const usage = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async () => {
  // deno-lint-ignore no-explicit-any
  for (const x of [lab.a, lab.b]) await (x.engine as any).metering.flush();
  const { recordings, contents, egress } = await lab.recorded("town-hall");
  return Response.json({
    recordings,
    contents,
    egress,
    hooks: lab.hooks,
    rows: await lab.db.collection("_UsageDay").find({ operation: "media:seconds" }).toArray(),
  });
});
console.log(`ready ${
  JSON.stringify({
    appId: lab.appId,
    urls: [lab.a, lab.b].map((x) => `http://127.0.0.1:${(x.srv.server.addr as Deno.NetAddr).port}`),
    users,
    usage: `http://127.0.0.1:${usage.addr.port}`,
  })
}`);
