/** A real app on MongoDB with the `admin` piece, whose people sign in through engine-auth: for the tests of `/admin`. */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PASSWORD = "otra frase larga para zenith";
export const MISSING = !MONGO || !BIN || !LIB_DIR;

export type Answer = { status: number; body: any; text: string; headers: Headers };
export interface Person {
  id: string;
  token: string;
}

export async function adminLab(prefix: string, config: Record<string, unknown>) {
  const ea = await EngineAuth.start({}, { socket: true });
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(MONGO!).connect();
  const appId = `${prefix}${Date.now()}`;
  const master = crypto.randomUUID() + crypto.randomUUID();
  const options = {
    appId,
    masterKey: master,
    serverURL: "http://localhost:1/parse",
    port: 1,
    databaseURI: `${MONGO}/${appId}?directConnection=true`,
    ...config,
    engineAuth: {
      issuer: ea.url,
      accountSocket: ea.socket,
      clientId: "zenith",
      audience: AUD,
      libDir: LIB_DIR,
      sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
    },
  } as any;
  const { handler, engine } = await createZenithApp(options);
  /** `on` is the handler of another replica. */
  const callOn = (on: typeof handler) =>
  async (
    method: string,
    path: string,
    o: { body?: unknown; token?: string; master?: boolean; headers?: Record<string, string> } = {},
  ): Promise<Answer> => {
    const headers: Record<string, string> = {
      "X-Parse-Application-Id": appId,
      "content-type": "application/json",
      ...o.headers,
    };
    if (o.token) headers["X-Parse-Session-Token"] = o.token;
    if (o.master) headers["X-Parse-Master-Key"] = master;
    const req = new Request(`http://zenith.test${path}`, {
      method,
      headers,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    });
    (req as any).__socketAddr = { hostname: o.master ? "127.0.0.1" : "198.51.100.42" };
    const r = await on!(req);
    const text = await r.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch { /* A file. */ }
    return { status: r.status, body, text, headers: r.headers };
  };
  const call = callOn(handler);
  const asMaster = async (method: string, path: string, body?: unknown) => {
    const r = await call(method, path, { master: true, body });
    assert(r.status < 300, `${method} ${path}: ${r.text}`);
    return r.body;
  };
  const signup = async (name: string): Promise<Person> => {
    const r = await call("POST", "/users", {
      body: { username: name, email: `${name}@example.test`, password: PASSWORD },
    });
    assertEquals(r.status, 201, r.text);
    return { id: r.body.objectId, token: r.body.sessionToken };
  };
  const signin = async (name: string): Promise<Answer> =>
    await call("POST", "/login", { body: { username: name, password: PASSWORD } });
  /** Gives a role with the master key, creating it when it is not there. */
  const role = async (name: string, permissions: string[], userId: string) => {
    const where = encodeURIComponent(JSON.stringify({ name }));
    const [found] = (await asMaster("GET", `/classes/_Role?where=${where}`)).results;
    const users = {
      __op: "AddRelation",
      objects: [{ __type: "Pointer", className: "_User", objectId: userId }],
    };
    if (found) await asMaster("PUT", `/classes/_Role/${found.objectId}`, { users });
    else await asMaster("POST", "/classes/_Role", { name, permissions, ACL: {}, users });
  };
  return {
    appId,
    call,
    asMaster,
    signup,
    signin,
    role,
    engine: engine as Record<string, any>,
    /** Another engine of the same app on the same database. */
    replica: async () => {
      const other = await createZenithApp(options);
      return { call: callOn(other.handler), engine: other.engine as Record<string, any> };
    },
    db: client.db(appId),
    close: async () => {
      await client.db(appId).dropDatabase();
      await client.close();
      await ea.stop();
    },
  };
}
