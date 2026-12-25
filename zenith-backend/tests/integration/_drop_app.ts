/** The end of a test that booted an app on MongoDB: nothing of it stays in the server. */
import type { MongoClient } from "mongodb";
import { stopBackground } from "../../src/core/lifecycle.ts";

/**
 * Stops the background work of `apps` and drops `name` until it stays dropped: the indexes a boot creates without
 * waiting for them would bring the database back.
 */
export async function dropApp(
  client: MongoClient,
  name: string,
  ...apps: ({ engine: unknown } | undefined)[]
): Promise<void> {
  for (const app of apps) if (app) await stopBackground(app.engine as Record<string, unknown>);
  for (let quiet = 0; quiet < 2;) {
    await client.db(name).dropDatabase();
    await new Promise((r) => setTimeout(r, 200));
    quiet = (await client.db(name).listCollections().toArray()).length ? 0 : quiet + 1;
  }
}
