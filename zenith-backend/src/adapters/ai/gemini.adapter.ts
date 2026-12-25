/**
 * Gemini, over the REST API of Google AI (`v1beta`, `generateContent`), with the key in its header. The model's turns
 * go back as they came: their parts may carry a `thoughtSignature` that has to return unchanged.
 */
import {
  type AiAdapter,
  type AiAdapterConfig,
  type AiMessage,
  type AiReply,
  type AiRequest,
  type AiStopReason,
  DEFAULT_TIMEOUT_MS,
  providerError,
  splitSystem,
  toolInput,
} from "./types.ts";

const PROVIDER = "gemini";
const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

interface Part {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}
interface Content {
  role: "user" | "model";
  parts: Part[];
}
interface GenerateContentResponse {
  candidates?: Array<{ content?: { parts?: Part[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  modelVersion?: string;
}

const STOP: Record<string, AiStopReason> = {
  STOP: "end",
  MAX_TOKENS: "length",
  SAFETY: "refusal",
  RECITATION: "refusal",
  BLOCKLIST: "refusal",
  PROHIBITED_CONTENT: "refusal",
  SPII: "refusal",
};

/** Ids this adapter gave to a call Gemini sent without one: they must not go back. */
const OWN_ID = "zenith-call-";

function contentsOf(messages: Exclude<AiMessage, { role: "system" }>[]): Content[] {
  const out: Content[] = [];
  let results: Part[] | null = null;
  for (const m of messages) {
    if (m.role === "tool") {
      if (!results) out.push({ role: "user", parts: results = [] });
      results.push({
        functionResponse: {
          ...(m.toolCallId.startsWith(OWN_ID) ? {} : { id: m.toolCallId }),
          name: m.name,
          response: m.isError ? { error: m.content } : { result: m.content },
        },
      });
      continue;
    }
    results = null;
    if (m.role === "user") out.push({ role: "user", parts: [{ text: m.content }] });
    else if (m.raw?.provider === PROVIDER) out.push({ role: "model", parts: m.raw.turn as Part[] });
    else {
      const parts: Part[] = [
        ...(m.content ? [{ text: m.content }] : []),
        ...(m.toolCalls ?? []).map((c) => ({
          functionCall: { name: c.name, args: c.input ?? {} },
        })),
      ];
      if (parts.length) out.push({ role: "model", parts });
    }
  }
  return out;
}

function replyOf(
  parts: Part[],
  finish: string | undefined,
  last: GenerateContentResponse,
  model: string,
): AiReply {
  const text = parts.map((p) => p.thought ? "" : p.text ?? "").join("");
  const calls = parts.flatMap((p, i) =>
    p.functionCall
      ? [{
        id: p.functionCall.id ?? `${OWN_ID}${i}`,
        name: p.functionCall.name,
        input: toolInput(p.functionCall.args ?? {}),
      }]
      : []
  );
  let stopReason: AiStopReason = last.promptFeedback?.blockReason && !finish
    ? "refusal"
    : STOP[finish ?? ""] ?? "other";
  if (stopReason === "end" && calls.length) stopReason = "tool_use";
  const toolCalls = stopReason === "tool_use" ? calls : [];
  const u = last.usageMetadata;
  return {
    text,
    toolCalls,
    stopReason,
    usage: {
      inputTokens: u?.promptTokenCount ?? 0,
      outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
    },
    model: last.modelVersion ?? model,
    message: {
      role: "assistant",
      content: text,
      ...(toolCalls.length ? { toolCalls } : {}),
      ...(parts.length ? { raw: { provider: PROVIDER, turn: parts } } : {}),
    },
  };
}

/** The `data:` payloads of a server-sent event stream. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let buffer = "";
  for await (const chunk of body.pipeThrough(new TextDecoderStream() as TransformStream)) {
    buffer += chunk;
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop()!;
    for (const e of events) yield dataOf(e);
  }
  if (buffer.trim()) yield dataOf(buffer);
}
const dataOf = (event: string) =>
  event.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart())
    .join("\n");

/** Gemini's adapter. `fetchFn` is for tests. */
export function createGeminiAdapter(
  config: AiAdapterConfig,
  fetchFn: typeof fetch = fetch,
): AiAdapter {
  const base = (config.baseURL ?? BASE_URL).replace(/\/+$/, "");
  const path = (model: string) => `models/${encodeURIComponent(model.replace(/^models\//, ""))}`;

  const post = async (url: string, body: unknown, signal?: AbortSignal): Promise<Response> => {
    const timeout = AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchFn(`${base}/${url}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": config.apiKey ?? "" },
        body: JSON.stringify(body),
        redirect: "error", // the key does not follow to another host
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (e) {
      throw providerError(config, undefined, (e as Error).message);
    }
    if (res.ok) return res;
    throw providerError(config, res.status, await res.text().catch(() => ""));
  };

  const bodyOf = (request: AiRequest) => {
    const { system, rest } = splitSystem(request.messages);
    const { generationConfig, ...params } = config.params ?? {};
    const generation = {
      ...(generationConfig as Record<string, unknown> | undefined),
      ...(request.maxTokens === undefined ? {} : { maxOutputTokens: request.maxTokens }),
      ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    };
    return {
      ...params,
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: contentsOf(rest),
      ...(request.tools?.length
        ? {
          tools: [{
            functionDeclarations: request.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parametersJsonSchema: t.parameters,
            })),
          }],
        }
        : {}),
      ...(Object.keys(generation).length ? { generationConfig: generation } : {}),
    };
  };

  return {
    async chat(request) {
      const res = await post(
        `${path(request.model)}:generateContent`,
        bodyOf(request),
        request.signal,
      );
      const body = await res.json() as GenerateContentResponse;
      const c = body.candidates?.[0];
      return replyOf(c?.content?.parts ?? [], c?.finishReason, body, request.model);
    },

    async *stream(request) {
      const res = await post(
        `${path(request.model)}:streamGenerateContent?alt=sse`,
        bodyOf(request),
        request.signal,
      );
      const parts: Part[] = [];
      let finish: string | undefined;
      let last: GenerateContentResponse = {};
      try {
        for await (const data of sseData(res.body!)) {
          if (!data) continue;
          last = { ...last, ...JSON.parse(data) as GenerateContentResponse };
          const c = last.candidates?.[0];
          finish = c?.finishReason ?? finish;
          for (const p of c?.content?.parts ?? []) {
            parts.push(p);
            if (p.text && !p.thought) yield { type: "text", text: p.text };
          }
          last.candidates = undefined;
        }
      } catch (e) {
        throw providerError(config, undefined, (e as Error).message);
      }
      if (!finish && !last.promptFeedback?.blockReason) {
        throw providerError(config, undefined, "the stream ended early");
      }
      yield { type: "done", reply: replyOf(parts, finish, last, request.model) };
    },

    async embed(texts, { model, dimensions }) {
      const res = await post(`${path(model)}:batchEmbedContents`, {
        requests: texts.map((text) => ({
          model: `models/${model.replace(/^models\//, "")}`,
          content: { parts: [{ text }] },
          ...(dimensions ? { embedContentConfig: { outputDimensionality: dimensions } } : {}),
        })),
      });
      const body = await res.json() as { embeddings?: Array<{ values?: number[] }> };
      return (body.embeddings ?? []).map((e) => e.values ?? []);
    },
  };
}
