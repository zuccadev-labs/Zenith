/**
 * The model providers of `zen.config.ts` (`aiConfig`): which adapter each one uses, its model and its key, which comes
 * from the environment.
 */
import { createAnthropicAdapter } from "../../adapters/ai/anthropic.adapter.ts";
import { createGeminiAdapter } from "../../adapters/ai/gemini.adapter.ts";
import { createOpenAIAdapter } from "../../adapters/ai/openai.adapter.ts";
import type { AiAdapter } from "../../adapters/ai/types.ts";
import type { AiTenantConnectionsConfig } from "./tenant-connections.ts";

/** The API a provider speaks. `openai-compatible`: any server with OpenAI's (Ollama, vLLM, LM Studio…). */
export type AiProviderKind = "anthropic" | "openai" | "openai-compatible" | "gemini";

/** One provider of {@link AiConfig}. */
export interface AiProviderConfig {
  readonly kind: AiProviderKind;
  /** The model used when a call names none. */
  readonly model?: string;
  /** Required for `openai-compatible`, with its version path (`http://ollama:11434/v1`). */
  readonly baseURL?: string;
  /** Model for embeddings. With it, `vectordb` uses this provider when it has no embedder of its own. */
  readonly embeddingModel?: string;
  readonly embeddingDimensions?: number;
  /** Per-request timeout, ms (2 minutes by default). */
  readonly timeoutMs?: number;
  /** Fields added to every chat request as they are, for options of that API (`reasoning_effort`, `output_config`…). */
  readonly params?: Record<string, unknown>;
}

/** How many model calls a caller may cause. */
export interface AiLimits {
  /** Per user (or API key) and minute; 20 by default. Requests without either share one count. */
  readonly perUserPerMinute?: number;
  /** Per user (or API key) and day (UTC); none by default. */
  readonly perUserPerDay?: number;
}

/**
 * The `aiConfig` section of `zen.config.ts`. Keys come from the environment: `ZENITH_AI_<NAME>_API_KEY`, or the
 * provider's usual variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`).
 */
export interface AiConfig {
  /**
   * The provider used when a call names none: a name of `providers`. Without `providers`, the kind of the only one:
   * `anthropic`, `openai`, `gemini`, `ollama` or `custom` (with `customOpenAIEndpoint`).
   */
  readonly defaultProvider?: string;
  /** The default provider's model. */
  readonly defaultModel?: string;
  /** Providers by name. */
  readonly providers?: Readonly<Record<string, AiProviderConfig>>;
  readonly limits?: AiLimits;
  /**
   * Customers may bring their own AI service and key, used with `provider: "tenant"`. It needs syncbin's engine-llm
   * 0.10.0 or later, and `ZENITH_CHANNEL_SECRETS_KEY` in production.
   */
  readonly tenantConnections?: true | AiTenantConnectionsConfig;
  /** With `defaultProvider: "ollama"` (default `http://localhost:11434`). */
  readonly ollamaUrl?: string;
  /** With `defaultProvider: "custom"`: the base URL of a server with OpenAI's API. */
  readonly customOpenAIEndpoint?: string;
  /** Better in the environment (`OPENAI_API_KEY`). */
  readonly openAIApiKey?: string;
  /** Better in the environment (`ANTHROPIC_API_KEY`). */
  readonly anthropicApiKey?: string;
  /** Better in the environment (`GEMINI_API_KEY`). */
  readonly geminiApiKey?: string;
}

/** A provider ready to use. */
export interface AiProvider {
  name: string;
  kind: AiProviderKind;
  adapter: AiAdapter;
  model?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
}

const NAME = /^[a-z][a-z0-9_-]{0,31}$/;
/** Never for `openai-compatible`: OpenAI's key would go to somebody else's server. */
const USUAL_KEY: Partial<Record<AiProviderKind, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
};

/** The environment variable of a provider's key: `local-llm` → `ZENITH_AI_LOCAL_LLM_API_KEY`. */
export const aiKeyEnv = (name: string) =>
  `ZENITH_AI_${name.toUpperCase().replaceAll("-", "_")}_API_KEY`;

/** A provider from its settings; throws naming what is missing. */
export function createAiProvider(
  name: string,
  config: AiProviderConfig,
  apiKey: string | undefined,
): AiProvider {
  const usual = USUAL_KEY[config.kind];
  if (usual && !apiKey) {
    throw new Error(`aiConfig.providers.${name}: set ${aiKeyEnv(name)} or ${usual}.`);
  }
  if (config.baseURL !== undefined && !/^https?:\/\//.test(config.baseURL)) {
    throw new Error(`aiConfig.providers.${name}.baseURL: http(s)://…`);
  }
  const options = {
    name,
    apiKey,
    baseURL: config.baseURL,
    timeoutMs: config.timeoutMs,
    params: config.params,
  };
  const adapterOf = (): AiAdapter => {
    switch (config.kind) {
      case "anthropic":
        return createAnthropicAdapter(options);
      case "gemini":
        return createGeminiAdapter(options);
      case "openai":
        return createOpenAIAdapter({ ...options, compatible: false });
      case "openai-compatible":
        if (!config.baseURL) throw new Error(`aiConfig.providers.${name}: baseURL is required.`);
        return createOpenAIAdapter({ ...options, compatible: true });
      default:
        throw new Error(
          `aiConfig.providers.${name}: unknown kind ${JSON.stringify(config.kind)}.`,
        );
    }
  };
  const adapter = adapterOf();
  if (config.embeddingModel && !adapter.embed) {
    throw new Error(`aiConfig.providers.${name}: ${config.kind} has no embeddings.`);
  }
  return {
    name,
    kind: config.kind,
    adapter,
    model: config.model,
    embeddingModel: config.embeddingModel,
    embeddingDimensions: config.embeddingDimensions,
  };
}

/** The short form (`defaultProvider` and `defaultModel`, without `providers`) as a provider. */
function shortForm(config: AiConfig): Record<string, AiProviderConfig> {
  const kind = config.defaultProvider;
  switch (kind) {
    case undefined:
      return {};
    case "anthropic":
    case "openai":
    case "gemini":
      return { [kind]: { kind } };
    case "ollama": {
      const url = (config.ollamaUrl ?? "http://localhost:11434").replace(/\/+$/, "");
      return { ollama: { kind: "openai-compatible", baseURL: `${url}/v1` } };
    }
    case "custom":
      return { custom: { kind: "openai-compatible", baseURL: config.customOpenAIEndpoint } };
    default:
      throw new Error(`aiConfig.defaultProvider: ${JSON.stringify(kind)} is not in providers.`);
  }
}

/** The providers of a configuration and the default one's name. Throws naming the first problem. */
export function aiProvidersFromConfig(
  config: AiConfig | undefined,
  env: (k: string) => string | undefined = (k) => Deno.env.get(k),
): { providers: Map<string, AiProvider>; defaultName: string | null } {
  const providers = new Map<string, AiProvider>();
  if (!config) return { providers, defaultName: null };
  const inline: Partial<Record<AiProviderKind, string>> = {
    anthropic: config.anthropicApiKey,
    openai: config.openAIApiKey,
    gemini: config.geminiApiKey,
  };
  const declared = config.providers ?? shortForm(config);
  const defaultName = config.defaultProvider ?? Object.keys(declared)[0] ?? null;
  if (defaultName && !Object.hasOwn(declared, defaultName)) {
    throw new Error(
      `aiConfig.defaultProvider: ${JSON.stringify(defaultName)} is not in providers.`,
    );
  }
  for (const [name, p] of Object.entries(declared)) {
    if (!NAME.test(name)) {
      throw new Error(`aiConfig.providers.${name}: names are lowercase letters, digits, _ and -.`);
    }
    const usual = USUAL_KEY[p.kind];
    const key = env(aiKeyEnv(name)) || (usual && (inline[p.kind] || env(usual))) || undefined;
    const model = (name === defaultName ? config.defaultModel : undefined) ?? p.model;
    providers.set(name, createAiProvider(name, { ...p, model }, key));
  }
  return { providers, defaultName };
}
