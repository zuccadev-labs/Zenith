/**
 * A real Zenith for trying the dashboard: the engine of this repository on MongoDB, with the business pieces on, one
 * person per role and two customers. The people sign in through engine-auth, so it needs ENGINE_AUTH_BIN and
 * ZUTOOL_LIB_DIR.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=… \
 *     deno run -A --unstable-kv --config zenith-backend/deno.json zenith-dashboard-admin/e2e/zenith.ts [origin]
 *
 * `origin` is the dashboard's address, which engine-auth has to know for passkeys. Prints `ready <json>` with its own
 * address, and drops its database when it ends.
 */
import { createZenithApp } from "../../zenith-backend/src/mod.ts";
import { createStripeAdapter } from "../../zenith-backend/src/adapters/billing/stripe.adapter.ts";
import { stripe } from "../../zenith-backend/tests/integration/_stripe_double.ts";
import { fakeEnginePush } from "../../zenith-backend/tests/unit/_fake_engine_push.ts";
import { AUD, EngineAuth, LIB_DIR, PASSWORD } from "../../zenith-backend/tests/integration/_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO") ?? "mongodb://127.0.0.1:27017";
const origin = Deno.args[0] ?? "http://localhost:4041";
Deno.env.set("AUDIT_SIGNING_KEY", crypto.randomUUID());
const appId = `admin${Date.now()}`;
const masterKey = crypto.randomUUID() + crypto.randomUUID();

const ea = await EngineAuth.start({
  mfa: { totp: true, providers: ["local"], issuerLabel: "Zenith test" },
  webauthn: {
    rpId: "localhost",
    rpName: "Zenith test",
    origins: [origin],
    passwordless: true,
    secondFactor: true,
  },
}, { socket: true });

// What delivers to the phones, in memory: nothing leaves this computer either.
const phones = await fakeEnginePush();

// Customers may bring their own AI service, when engine-llm is here (ENGINE_LLM_LIB_DIR). No service is called.
const llm = Deno.env.get("ENGINE_LLM_LIB_DIR");
// And their own bucket, with engine-storage and an S3 server.
const storage = Deno.env.get("ENGINE_STORAGE_LIB_DIR"), s3 = Deno.env.get("ZENITH_TEST_S3_URL");
if (llm || storage) Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", crypto.randomUUID());

const nothing = () => Promise.resolve();
const nowhere = {
  sendMail: nothing,
  sendPasswordResetEmail: nothing,
  sendVerificationEmail: nothing,
};

// A CAPTCHA provider of our own, for the widget that the test puts in place of hCaptcha's. Off until a test turns it on.
Deno.env.set("ZENITH_CAPTCHA_SECRET", "for the double");
const captcha = {
  provider: {
    name: "double",
    verify: ({ token }: { token: string }) =>
      Promise.resolve(
        token.startsWith("solved-") ? { result: "passed", hostname: "localhost" } : { result: "refused", codes: [] },
      ),
  },
  hostnames: ["localhost"],
  routes: ["login"],
};

const { handler, engine } = await createZenithApp({
  appId,
  masterKey,
  serverURL: "http://127.0.0.1:1409",
  port: 1409,
  databaseURI: `${MONGO}/${appId}?directConnection=true`,
  cloudCodePath: new URL("./cloud/main.ts", import.meta.url).pathname,
  // The dashboard's server is the proxy in front: the caller's address comes from it.
  trustedProxies: ["127.0.0.1"],
  // A person does not open twenty pages in a minute; these tests do, all from one address.
  rateLimit: { requestsPerMinute: 1000 },
  captcha,
  ...(llm ? { aiConfig: { tenantConnections: { libDir: llm } } } : {}),
  ...(storage && s3 ? { files: { tenantStorage: { libDir: storage, allowHosts: [s3] } } } : {}),
  features: JSON.parse(
    Deno.env.get("E2E_FEATURES") ??
      '{"admin":true,"ai":true,"multiTenant":true,"licenses":true,"metering":true,"compliance":true,"cms":true,"workflow":true,"push":true,"segmentation":true,"featureFlags":true,"captcha":true,"saas":true,"apps":true,"devices":true}',
  ),
  // Without them the engine does not let anyone change their password: it has to tell them by mail.
  email: { from: "Lumen <no-reply@example.test>", adapter: nowhere },
  accountLinks: {
    resetPassword: `${origin}/r?t={token}`,
    verifyEmail: `${origin}/v?t={token}`,
  },
  cms: { panel: true, tenantRoles: { admin: ["cms:read", "cms:edit"] } },
  logs: { store: true },
  enginePush: { socket: phones.path },
  engineAuth: {
    issuer: ea.url,
    accountSocket: ea.socket,
    clientId: "zenith",
    audience: AUD,
    libDir: LIB_DIR,
    sessionKey: btoa(
      String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
    ),
    passkeys: true,
    mfa: { enabled: true, requiredRoles: ["must-have-code"] },
  },
  // deno-lint-ignore no-explicit-any
} as any);

// The real adapter, against a Stripe of our own: nothing leaves this computer.
// deno-lint-ignore no-explicit-any
(engine as any).billing.useAdapter(
  createStripeAdapter("sk_test_not_a_key", { fetch: stripe().fetch }),
);

const server = Deno.serve({
  hostname: "127.0.0.1",
  port: 0,
  onListen: () => {},
}, (req, info) => {
  // deno-lint-ignore no-explicit-any
  (req as any).__socketAddr = info.remoteAddr;
  return handler!(req);
});
const url = `http://127.0.0.1:${server.addr.port}`;

/** Zenith counts the requests of each address: the seed's sessions come from several. The master key has no proxy in front. */
let calls = 0;
const call = async (
  method: string,
  path: string,
  body?: unknown,
  token?: string,
  tenant?: string,
) => {
  const res = await fetch(url + path, {
    method,
    headers: {
      "X-Parse-Application-Id": appId,
      "content-type": "application/json",
      ...(tenant ? { "Zen-Tenant-Id": tenant } : {}),
      ...(token === undefined ? { "X-Parse-Master-Key": masterKey } : token
        ? {
          "X-Parse-Session-Token": token,
          "x-forwarded-for": `198.51.100.${Math.floor(calls++ / 40)}`,
        }
        : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  }
  return data;
};

/** Who there is: the role each one has, if any. */
const PEOPLE: Record<string, string | null> = {
  sofia: "superadmin",
  andres: "admin",
  berta: "billing",
  // He also writes, and does not publish.
  samuel: "support",
  vera: "viewer",
  // Must sign in with a second factor and has none yet.
  mario: "must-have-code",
  // No role: a customer of the business, and a colleague nobody has given access to.
  carla: null,
  nadia: null,
  // For the tests that change the account itself.
  tomas: "viewer",
  pilar: "viewer",
};

/** An app of the business with three versions, and carla's computer with the first. */
async function given(carla: string) {
  await call("POST", "/functions/createApp", {
    appId: "lumen-desk",
    name: "Lumen Desk",
    kind: "desktop",
    description: "The till of the showroom.",
  });
  for (const [version, publish] of [["1.0.0", true], ["1.1.0", true], ["1.2.0", false]]) {
    await call("POST", "/functions/createAppRelease", {
      appId: "lumen-desk",
      version,
      platform: "linux-x64",
      artifactUrl: `https://downloads.example.test/lumen-desk-${version}.tar.gz`,
      sha256: "ab".repeat(32),
      notes: `What changes in ${version}`,
      publish,
    });
  }
  await call("POST", "/functions/registerDevice", {
    deviceId: "showroom-1",
    name: "Showroom till",
    platform: "linux",
    arch: "x86_64",
    apps: [{ appId: "lumen-desk", version: "1.0.0" }],
  }, carla);
}

async function seed() {
  await call("POST", "/roles", {
    name: "must-have-code",
    ACL: {},
    permissions: ["users:read"],
  });
  await call("POST", "/roles", {
    name: "writer",
    ACL: {},
    permissions: ["cms:read", "cms:edit"],
  });
  const ids: Record<string, string> = {};
  let carla = "", sofia = "";
  for (const [username, role] of Object.entries(PEOPLE)) {
    const { objectId, sessionToken } = await call("POST", "/users", {
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
    }, "");
    ids[username] = objectId;
    if (username === "sofia") sofia = sessionToken;
    else if (username === "carla") carla = sessionToken;
    else await call("POST", "/logout", {}, sessionToken);
    if (!role) continue;
    const { results } = await call(
      "GET",
      `/roles?where=${encodeURIComponent(JSON.stringify({ name: role }))}`,
    );
    await call("PUT", `/roles/${results[0].objectId}`, {
      users: {
        __op: "AddRelation",
        objects: [{ __type: "Pointer", className: "_User", objectId }],
      },
    });
  }
  await business(sofia, ids);
  await content(sofia);
  await around(sofia, carla, ids);
  await given(carla);
  const { results: [writer] } = await call(
    "GET",
    `/roles?where=${encodeURIComponent('{"name":"writer"}')}`,
  );
  await call("PUT", `/roles/${writer.objectId}`, {
    users: {
      __op: "AddRelation",
      objects: [{
        __type: "Pointer",
        className: "_User",
        objectId: ids.samuel,
      }],
    },
  });
  await call("POST", "/tenants", {
    tenantId: "acme",
    name: "Aceros del Norte",
  });
  await call("POST", "/tenants", { tenantId: "globex", name: "Lumen Works" });
  await call("POST", "/tenants", { tenantId: "ribera", name: "Taller Ribera" });
  await call("PUT", "/tenants/ribera", { status: "suspended" });
  await call("POST", "/tenants/acme/members", {
    userId: ids.carla,
    role: "admin",
  });
  await call("POST", "/licenses", {
    tenantId: "acme",
    app: "store",
    plan: "team",
  });
  await call("POST", "/licenses", {
    tenantId: "globex",
    app: "store",
    plan: "solo",
  });
  // A customer at work: carla, in her company.
  for (let i = 0; i < 3; i++) {
    await call("GET", "/zen/notifications", undefined, carla, "acme");
  }
  // What her company writes is hers: the project's own team does not see it from here.
  await call(
    "POST",
    "/zen/cms/entries",
    {
      type: "article",
      fields: {
        title: { en: "Plans of Aceros" },
        body: { en: paragraph("For Aceros only.") },
      },
    },
    carla,
    "acme",
  );
  await call("POST", "/logout", {}, carla);
  for (
    const [title, body] of [
      ["Order 1042 is ready", "Pick it up from Monday."],
      [
        "New price list",
        "Valid from January.",
      ],
    ]
  ) {
    await call("POST", "/zen/notifications", {
      userId: ids.sofia,
      type: "info",
      title,
      body,
    });
  }
  return ids;
}

/** The company's own business, written by sofia with her role as anyone would. */
async function business(token: string, ids: Record<string, string>) {
  const add = async (path: string, body: unknown): Promise<string> =>
    (await call("POST", `/admin/${path}`, body, token)).objectId;
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  const norte = await add("crm/accounts", {
    name: "Aceros del Norte",
    industry: "Metalworking",
    email: "compras@acerosnorte.test",
    phone: "+34 942 555 010",
    website: "https://acerosnorte.test",
    size: 84,
    taxId: "B00000001",
    address: "Pol. Ind. Raos 14, Santander",
  });
  const ribera = await add("crm/accounts", {
    name: "Taller Ribera",
    industry: "Joinery",
    email: "hola@tallerribera.test",
  });
  const delta = await add("crm/accounts", {
    name: "Hotel Delta",
    industry: "Hospitality",
    ownerId: ids.andres,
  });
  const elena = await add("crm/contacts", {
    name: "Elena Ruiz",
    email: "elena@acerosnorte.test",
    phone: "+34 600 555 011",
    title: "Head of purchasing",
    accountId: norte,
    tags: ["purchasing", "trade fair"],
  });
  const pablo = await add("crm/contacts", {
    name: "Pablo Sáez",
    email: "pablo@tallerribera.test",
    title: "Owner",
    accountId: ribera,
  });
  const marta = await add("crm/contacts", {
    name: "Marta Vidal",
    email: "marta@hoteldelta.test",
    title: "Operations manager",
    accountId: delta,
    ownerId: ids.andres,
  });
  // Enough to need a second page.
  for (let i = 1; i <= 27; i++) {
    const n = String(i).padStart(2, "0");
    await add("crm/contacts", {
      name: `Visitor ${n}`,
      email: `visitor${n}@fair.test`,
      source: "campaign",
      tags: ["trade fair"],
    });
  }
  const hall = await add("crm/deals", {
    title: "Shelving for the new hall",
    stage: "proposal",
    amount: 12400,
    currency: "EUR",
    accountId: norte,
    contactId: elena,
    closeDate: day(20),
  });
  for (
    const [title, stage, amount, currency, accountId, ownerId] of [
      ["Lamps, spring order", "negotiation", 3150.5, "EUR", ribera, ids.sofia],
      ["Lighting for 60 rooms", "qualified", 28900, "EUR", delta, ids.andres],
      ["Workbenches, Porto branch", "proposal", 4200, "USD", norte, ids.sofia],
      ["Emergency lights", "won", 1890, "EUR", delta, ids.andres],
    ]
  ) {
    await add("crm/deals", {
      title,
      stage,
      amount,
      currency,
      accountId,
      ownerId,
    });
  }
  await add("crm/leads", {
    contactId: pablo,
    stage: "contacted",
    value: 5200,
    currency: "EUR",
  });
  await add("crm/leads", {
    contactId: marta,
    stage: "new",
    value: 900,
    currency: "EUR",
    ownerId: ids.andres,
  });
  await add("crm/activities", {
    type: "meeting",
    subject: "Visit to measure the hall",
    notes: "They need it finished before the summer.",
    date: day(-6),
    completedAt: day(-6),
    dealId: hall,
    accountId: norte,
    contactId: elena,
  });
  await add("crm/activities", {
    type: "call",
    subject: "Confirm the delivery date",
    dueAt: day(-1),
    dealId: hall,
    accountId: norte,
  });
  const lamp = await add("erp/products", {
    name: "Pendant lamp Alba",
    sku: "L-100",
    salePrice: 89.9,
    costPrice: 41.25,
    stockQty: 40,
    minStockQty: 10,
    category: "Lamps",
  });
  await add("erp/products", {
    name: "Desk lamp Nido",
    sku: "L-200",
    salePrice: 54,
    costPrice: 22,
    stockQty: 3,
    minStockQty: 8,
    category: "Lamps",
  });
  await add("erp/products", {
    name: "Steel shelf 200",
    sku: "S-200",
    salePrice: 129.5,
    costPrice: 70,
    stockQty: 120,
    category: "Shelving",
  });
  const maker = await add("erp/suppliers", {
    name: "Vidrios Levante",
    contactName: "Rosa Pla",
    email: "rosa@vidrioslevante.test",
  });
  await add("erp/orders", {
    type: "sale",
    accountId: ribera,
    currency: "EUR",
    items: [{ productId: lamp, qty: 6, price: 89.9, tax: 21 }],
  });
  await add("erp/orders", {
    type: "purchase",
    vendorId: maker,
    currency: "EUR",
    items: [{ productId: lamp, qty: 20, price: 41.25, tax: 21 }],
  });
  await add("erp/employees", {
    name: "Iván Costa",
    email: "ivan@example.test",
    role: "Warehouse lead",
    department: "Warehouse",
    salary: 31250,
    currency: "EUR",
    startDate: "2021-03-01T12:00:00.000Z",
  });
  await call("POST", "/zen/tasks", {
    title: "Call Aceros del Norte",
    status: "todo",
  }, token);
}

/** What goes on around the app: what its people write, where they work, and what runs on its own. */
async function around(
  sofia: string,
  carla: string,
  ids: Record<string, string>,
) {
  const text = "Our workshop faces north and we never had enough light.\n\nThis is what we changed, bench by bench.";
  const post = async (title: string, publish: boolean) => {
    const { objectId } = await call("POST", "/zen/blog/posts", {
      title,
      body: {},
      bodyText: text,
    }, carla);
    if (publish) {
      await call(
        "PUT",
        `/zen/blog/posts/${objectId}`,
        { status: "published" },
        carla,
      );
    }
  };
  await post("A darker workshop", true);
  await post("Notes for a second part", false);
  const help = await call("POST", "/zen/forum/categories", {
    name: "Installation",
    description: "How to put it up, and what to do when it does not fit.",
    position: 1,
  });
  await call("POST", "/zen/forum/categories", {
    name: "Trade",
    description: "Prices and terms.",
    position: 2,
    isPrivate: true,
  });
  const { objectId: thread } = await call("POST", "/zen/forum/threads", {
    title: "Which screws for a plaster wall?",
    categoryId: help.objectId,
    bodyText: "The lamp weighs four kilos.",
  }, carla);
  for (const bodyText of ["Eight millimetre plugs.", "BUY CHEAP WATCHES"]) {
    await call("POST", `/zen/forum/threads/${thread}/replies`, {
      body: {},
      bodyText,
    }, carla);
  }
  await call("POST", "/zen/workspace/showroom/invitations", {
    email: "marco@example.test",
    role: "member",
  });
  for (
    const [user, role] of [["carla", "admin"], ["tomas", "member"]] as const
  ) {
    await call("POST", "/admin/workspaces/showroom/members", {
      userId: ids[user],
      role,
    }, sofia);
  }

  // Runs that the business only follows. The first one fails until somebody tries it again.
  let answers = 0;
  // deno-lint-ignore no-explicit-any
  (engine as any).cloud.define("closeTheDay", () => {
    if (!answers++) throw new Error("The till has not answered");
    return { ok: true };
  });
  const run = { type: "cloud-function", config: { function: "closeTheDay" } };
  await call("POST", "/workflows", {
    name: "close-the-day",
    description: "Adds up the sales and sends them to accounting.",
    trigger: {
      type: "schedule",
      schedule: "0 21 * * 1-5",
      timezone: "Europe/Madrid",
    },
    retry: { maxAttempts: 1 },
    actions: [run, {
      type: "db-write",
      config: { className: "Till", data: { closed: true } },
    }],
  });
  await call("POST", "/workflows/close-the-day/execute", {});
  await call("POST", "/workflows", {
    name: "welcome",
    trigger: { type: "event", eventName: "User.created" },
    actions: [run],
    enabled: false,
  });
  await call("POST", "/zen/automation/rules", {
    name: "Tell the warehouse",
    trigger: { event: "ERP.orderCreated" },
    actions: [{
      type: "send_webhook",
      params: { url: "https://warehouse.example.test/hook?key=not-to-be-seen" },
    }],
  });

  for (const [i, city] of ["Vigo", "Vigo", "Lugo"].entries()) {
    await call("POST", "/installations", {
      installationId: `phone-${i}`,
      deviceType: "android",
      pushType: "fcm",
      deviceToken: `token-of-phone-${i}`,
      city,
    });
  }
  // What happens in the server: a job of the queue that nobody could do, and one at its time.
  // deno-lint-ignore no-explicit-any
  const { queue, observability } = engine as any;
  let paper = false;
  queue.registerWorker("print-invoice", () => {
    if (paper) return "done";
    paper = true;
    throw new Error("The printer has no paper");
  });
  await queue.enqueue("print-invoice", { card: "not-to-be-seen" }, {
    maxAttempts: 1,
  });
  await queue.enqueue("send-newsletter", {}, { delayMs: 3_600_000 });
  await call("POST", "/cloud_code/jobs", {
    job_schedule: {
      jobName: "tidyUp",
      description: "Deletes what nobody uses.",
      cron: "0 4 * * *",
      params: { key: "not-to-be-seen" },
    },
  });
  observability.logger.warn("The till of the showroom is offline");
  observability.logger.error("Payment refused", {
    url: "https://u:not-to-be-seen@bank.example.test",
  });

  await call("POST", "/push_audiences", {
    name: "People in Vigo",
    query: { city: "Vigo" },
  });
}

const paragraph = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** What the company publishes: two types and a few entries, in both languages. */
async function content(token: string) {
  const type = (body: unknown) => call("POST", "/zen/cms/types", body, token);
  const entry = async (
    type: string,
    fields: unknown,
    publish = true,
  ): Promise<string> => {
    const { objectId, rev } = await call("POST", "/zen/cms/entries", {
      type,
      fields,
    }, token);
    if (publish) {
      await call(
        "POST",
        `/zen/cms/entries/${objectId}/publish`,
        { rev },
        token,
      );
    }
    return objectId;
  };
  await type({
    name: "author",
    label: "Author",
    fields: [
      { name: "name", type: "String", label: "Name", required: true },
      { name: "bio", type: "Text", label: "About them" },
    ],
    public: true,
    slug: false,
  });
  await type({
    name: "article",
    label: "Article",
    description: "News and advice for customers",
    locales: ["en", "es"],
    defaultLocale: "en",
    public: true,
    slug: true,
    slugFrom: "title",
    fields: [
      {
        name: "title",
        type: "String",
        label: "Title",
        required: true,
        localized: true,
        maxLength: 120,
      },
      {
        name: "summary",
        type: "Text",
        label: "Summary",
        localized: true,
        description: "Two lines for the list of news.",
      },
      {
        name: "body",
        type: "RichText",
        label: "Text",
        required: true,
        localized: true,
      },
      { name: "cover", type: "File", label: "Cover" },
      {
        name: "topic",
        type: "Select",
        label: "Topic",
        options: [{ value: "advice", label: "Advice" }, {
          value: "news",
          label: "News",
        }],
      },
      {
        name: "author",
        type: "Pointer",
        label: "Author",
        targetClass: "author",
      },
      { name: "tags", type: "Array", label: "Keywords" },
      {
        name: "notes",
        type: "Text",
        label: "Notes for the team",
        private: true,
      },
      { name: "extra", type: "JSON", label: "Extra data" },
    ],
  });
  const rosa = await entry("author", {
    name: "Rosa Pla",
    bio: "Lighting designer.",
  });
  await entry("author", { name: "Iván Costa" });
  await entry("article", {
    title: { en: "How to light a workshop", es: "Cómo iluminar un taller" },
    summary: { en: "Where the light should come from, and how much of it." },
    body: {
      en: paragraph("Start with the bench."),
      es: paragraph("Empieza por el banco."),
    },
    topic: "advice",
    author: rosa,
    tags: ["workshop", "light"],
    extra: { source: "import" },
  });
  // Written by another tool, with a block this dashboard does not have.
  await entry("article", {
    title: { en: "Opening hours at Christmas" },
    body: {
      en: {
        type: "doc",
        content: [...paragraph("We close on the 25th.").content, {
          type: "callout",
          attrs: { tone: "warm" },
        }],
      },
    },
    topic: "news",
  }, false);
  for (let i = 1; i <= 26; i++) {
    await entry("article", {
      title: { en: `Catalogue note ${String(i).padStart(2, "0")}` },
      body: { en: paragraph("…") },
    }, false);
  }
}

let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await server.shutdown().catch(() => {});
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(`${MONGO}/?directConnection=true`)
    .connect();
  await client.db(appId).dropDatabase();
  await client.close();
  await phones.close();
  await ea.stop();
  Deno.exit(0);
}
for (const s of ["SIGINT", "SIGTERM"] as const) {
  Deno.addSignalListener(s, close);
}

try {
  // People sign in while the data is written.
  await call("PUT", "/zen/features/captcha", { enabled: false });
  const ids = await seed();
  console.log(
    `ready ${JSON.stringify({ url, appId, masterKey, password: PASSWORD, ids })}`,
  );
} catch (e) {
  console.error(e);
  await close();
}
