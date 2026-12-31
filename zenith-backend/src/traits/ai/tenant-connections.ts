/**
 * The AI service each customer brings (`aiConfig.tenantConnections`): which one, its model and its key, kept in
 * `_AiConnection` with the key encrypted (`ZENITH_CHANNEL_SECRETS_KEY`, traits/rest/channel-credentials.ts). A call with
 * `provider: "tenant"` uses the one of the request's customer, and never the project's when it has none.
 */
import { openFeature } from "@zuccadev-labs/syncbin-ffi";
import {
  createEngineLlmAdapter,
  type EngineLlmConnection,
  type LlmEngine,
} from "../../adapters/ai/engine-llm.adapter.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { channelCredentials } from "../rest/channel-credentials.ts";
import type { AiProvider } from "./providers.ts";

export const AI_CONNECTION_CLASS = "_AiConnection";
/** The provider name that means the customer's own. */
export const TENANT_PROVIDER = "tenant";

/** `aiConfig.tenantConnections`. */
export interface AiTenantConnectionsConfig {
  /** Folder of engine-llm's library (default `$SYNCBIN_LIB_DIR`, then `$ZUTOOL_LIB_DIR`). */
  readonly libDir?: string;
  /** How long to wait for each answer, ms (2 minutes by default, 5 at most). */
  readonly timeoutMs?: number;
}

/** What a customer sets. */
export interface AiConnectionInput {
  /** A service of engine-llm: `openai`, `anthropic`, `gemini`, `openrouter`, `custom`… */
  service: string;
  model: string;
  /** Kept when left out, as long as the service and the address do not change. */
  key?: string;
  /** The service's address when it is not its own; `custom` needs it. Public and `https://`. */
  baseURL?: string;
  /** Calls and tokens a minute, and calls a day. In the memory of each process: a restart starts them again. */
  limits?: { rpm?: number; tpm?: number; rpd?: number };
}

/** What anybody may see of it: never the key. */
export interface AiConnectionView {
  tenantId: string;
  service: string;
  model: string;
  baseURL?: string;
  limits?: AiConnectionInput["limits"];
  hasKey: true;
  updatedAt?: string;
}

/** `ai.tenants`: the customers' own AI services. Whoever calls checks that the person may administer the customer. */
export interface AiTenantConnections {
  /** The services a customer may choose. */
  services(): Promise<Array<{ id: string; name: string; models: string[]; needsBaseURL: boolean }>>;
  get(tenantId: string): Promise<AiConnectionView | null>;
  set(tenantId: string, input: AiConnectionInput): Promise<AiConnectionView>;
  /** Whether there was one. */
  remove(tenantId: string): Promise<boolean>;
}

type Row = {
  objectId: string;
  tenantId: string;
  service: string;
  model: string;
  baseURL?: string | null;
  api?: string | null;
  limits?: AiConnectionInput["limits"] | null;
  credentials?: unknown;
  updatedAt?: string;
};

const bad = (msg: string) => ZenithErrors.validationFailed(msg);
const LIMITS = ["rpm", "tpm", "rpd"] as const;
const FIELDS = ["service", "model", "key", "baseURL", "limits"];

const text = (v: unknown, name: string, max: number): string => {
  // deno-lint-ignore no-control-regex
  if (typeof v !== "string" || !v.trim() || v.length > max || /[\x00-\x1f\x7f]/.test(v.trim())) {
    throw bad(`${name}: a text of ${max} characters at most.`);
  }
  return v.trim();
};

/** An address a customer may write. That it is a public one is checked by the engine, on every call. */
function address(v: unknown): string {
  const raw = text(v, "baseURL", 2048);
  const u = URL.canParse(raw) ? new URL(raw) : null;
  if (u?.protocol !== "https:" || u.username || u.password || u.search || u.hash) {
    throw bad("baseURL: https://…, without user, password or parameters.");
  }
  return u.href.replace(/\/+$/, "");
}

function limitsOf(v: unknown): AiConnectionInput["limits"] {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw bad("limits: { rpm, tpm, rpd }.");
  }
  for (const [k, n] of Object.entries(v)) {
    if (!(LIMITS as readonly string[]).includes(k) || !Number.isSafeInteger(n) || n < 1) {
      throw bad("limits: rpm, tpm and rpd, positive integers.");
    }
  }
  return v as AiConnectionInput["limits"];
}

const view = (r: Row): AiConnectionView => ({
  tenantId: r.tenantId,
  service: r.service,
  model: r.model,
  ...(r.baseURL ? { baseURL: r.baseURL } : {}),
  ...(r.limits ? { limits: r.limits } : {}),
  hasKey: true,
  ...(r.updatedAt ? { updatedAt: r.updatedAt } : {}),
});

export interface TenantAi {
  api: AiTenantConnections;
  /** The provider of `tenantId`; 400 when it has none set. */
  provider(tenantId: string | undefined): Promise<AiProvider>;
  /** Encrypts with the key of now what is in clear or has the key before. */
  sealStored(): Promise<number>;
}

/** Opens the engine and checks that it takes a connection per call; throws, so the boot stops, when it does not. */
export async function openLlmEngine(libDir?: string): Promise<LlmEngine> {
  const engine = openFeature("llm", libDir ? { dir: libDir } : {});
  const service = await engine.callAsync<{ perCallConnection?: boolean }>("service");
  if (service.perCallConnection !== true) {
    engine.close();
    throw new Error("aiConfig.tenantConnections needs engine-llm 0.10.0 or later.");
  }
  return engine;
}

// deno-lint-ignore no-explicit-any
export function tenantAi(db: any, engine: LlmEngine, config: AiTenantConnectionsConfig): TenantAi {
  const { timeoutMs } = config;
  if (timeoutMs !== undefined && !(Number.isInteger(timeoutMs) && timeoutMs > 0)) {
    throw new Error("aiConfig.tenantConnections.timeoutMs: a positive integer.");
  }
  const secrets = channelCredentials(db, AI_CONNECTION_CLASS);
  let indexed: Promise<unknown> | undefined;
  const find = async (tenantId: string): Promise<Row | null> =>
    await db.findOne(AI_CONNECTION_CLASS, { tenantId });
  const known = async () =>
    await engine.callAsync<
      Array<{ id: string; name: string; textModels: string[]; custom: boolean; apis: string[] }>
    >("providers");
  /** The customer's own network is not this server's: a service of the operator's machine is not theirs to choose. */
  const offered = async () => (await known()).filter((s) => s.id !== "ollama");

  const api: AiTenantConnections = {
    services: async () =>
      (await offered()).map((s) => ({
        id: s.id,
        name: s.name,
        models: s.textModels,
        needsBaseURL: s.custom,
      })),
    get: async (tenantId) => {
      const row = await find(text(tenantId, "tenantId", 200));
      return row?.credentials ? view(row) : null;
    },
    set: async (tenantId, input) => {
      const id = text(tenantId, "tenantId", 200);
      const extra = Object.keys(input ?? {}).find((k) => !FIELDS.includes(k));
      if (!input || typeof input !== "object" || extra) {
        throw bad(`${extra ?? "body"}: only ${FIELDS.join(", ")}.`);
      }
      const service = (await offered()).find((s) => s.id === input.service);
      if (!service) throw bad("service: one of those the server offers.");
      const baseURL = input.baseURL ? address(input.baseURL) : null;
      if (service.custom && !baseURL) throw bad("baseURL is required for this service.");
      const before = await find(id);
      const same = !!before?.credentials && before.service === service.id &&
        (before.baseURL ?? null) === baseURL;
      // Another address with the stored key would send it to whoever is there.
      if (input.key === undefined && !same) throw bad("key is required.");
      const key = input.key === undefined ? undefined : text(input.key, "key", 4096);
      const fields = {
        service: service.id,
        model: text(input.model, "model", 200),
        baseURL,
        // Gemini's usual one here is for voice: it has no tools.
        api: service.id === "gemini" && service.apis.includes("gemini") ? "gemini" : null,
        limits: input.limits ? limitsOf(input.limits) : null,
      };
      await (indexed ??= Promise.resolve(
        ensureIndexes(db, "ai", [[AI_CONNECTION_CLASS, { tenantId: 1 }, { unique: true }]]),
      ));
      const row: Row = before ?? await db.create(AI_CONNECTION_CLASS, { tenantId: id, ACL: {} });
      // The key goes in with what it is for, in one write.
      await db.update(AI_CONNECTION_CLASS, row.objectId, {
        ...fields,
        ...(key ? { credentials: await secrets.protect(row.objectId, { key }) } : {}),
      });
      return view((await find(id))!);
    },
    remove: async (tenantId) => {
      const row = await find(text(tenantId, "tenantId", 200));
      if (!row) return false;
      await db.delete(AI_CONNECTION_CLASS, row.objectId);
      return !!row.credentials;
    },
  };

  return {
    api,
    sealStored: () => secrets.sealStored(),
    provider: async (tenantId) => {
      if (!tenantId) throw bad('provider "tenant": the request belongs to no customer.');
      const row = await find(tenantId);
      if (!row?.credentials) {
        throw new ZenithError(
          ZenithErrorCode.MISSING_PROVIDER,
          "This organization has not set its AI service.",
          400,
          { reason: "ai_not_configured" },
        );
      }
      const { key } = (await secrets.open(row)).credentials as { key: string };
      const connection: EngineLlmConnection = {
        service: row.service,
        key,
        model: row.model,
        ...(row.baseURL ? { base: row.baseURL } : {}),
        ...(row.api ? { api: row.api } : {}),
        ...(row.limits ? { limits: row.limits } : {}),
      };
      return {
        name: TENANT_PROVIDER,
        kind: "openai-compatible",
        model: row.model,
        adapter: createEngineLlmAdapter(engine, tenantId, connection, timeoutMs),
      };
    },
  };
}
