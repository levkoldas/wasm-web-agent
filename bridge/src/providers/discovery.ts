import { llmProxyOrigin, openCodeProxyOrigin } from "workbench-assets";
import presets from "./presets.json";

type ProviderApi = "responses" | "chat";

interface ProviderPreset {
  id: string;
  label: string;
  api: ProviderApi;
  baseUrl: string;
  modelsUrl?: string;
  requiresKey: boolean;
}

export interface DiscoveredConnection {
  provider: string;
  label: string;
  api: ProviderApi;
  baseUrl: string;
  model: string;
  models: string[];
  keyKind: string;
}

export class ProviderDiscoveryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ProviderDiscoveryError";
  }
}

// Endpoints follow each provider's OpenAI-compatible API documentation:
// OpenAI models: https://developers.openai.com/api/reference/resources/models/methods/list
// OpenRouter: https://openrouter.ai/docs/api_reference/overview
// Groq: https://console.groq.com/docs/openai
// DeepSeek: https://api-docs.deepseek.com/
// xAI: https://docs.x.ai/docs/overview
// Mistral: https://docs.mistral.ai/getting-started/quickstart/
// OpenCode: https://opencode.ai/docs/console/models
// OpenCode Go: https://opencode.ai/docs/console/go
// Ollama: https://docs.ollama.com/api/openai-compatibility
// OpenAI remains on the Responses API because it carries response state and tools.
const providerPresets = presets as Record<string, ProviderPreset>;

const NON_CHAT = /(embed|embedding|moderation|tts|whisper|transcrib|dall-e|image|audio|realtime|rerank|guard|sora|video|decision|systemone)/i;
const CODING_MODEL = /(gpt-6|gpt-5|gpt-4\.1|gpt-4\.5|o3|o4|codex|coder|claude|sonnet|opus|deepseek|qwen|kimi|grok|mistral-large|llama)/i;
const SMALL_MODEL = /(mini|nano|small|flash|lite)/i;

function providerPreset(provider: string): ProviderPreset | null {
  return Object.hasOwn(providerPresets, provider) ? providerPresets[provider] ?? null : null;
}

function classifyKey(key: string): string {
  if (key.startsWith("sk-proj-")) return "OpenAI project key";
  if (key.startsWith("sk-svcacct-")) return "OpenAI service-account key";
  if (key.startsWith("sk-admin-")) return "OpenAI admin key";
  if (key.startsWith("sk-or-")) return "OpenRouter key";
  if (key.startsWith("gsk_")) return "Groq key";
  if (key.startsWith("xai-")) return "xAI key";
  if (key.startsWith("sk-ant-")) return "Anthropic key";
  if (key.startsWith("oc_sk_")) return "OpenCode key";
  if (key.startsWith("AIza")) return "Google API key";
  if (key.startsWith("sk-")) return "API key";
  return "API key";
}

function keyProvider(key: string): string | null {
  if (key.startsWith("sk-or-")) return "openrouter";
  if (key.startsWith("gsk_")) return "groq";
  if (key.startsWith("xai-")) return "xai";
  if (key.startsWith("sk-ant-")) return "anthropic";
  if (key.startsWith("AIza")) return "google";
  return null;
}

export async function discoverConnection(
  provider: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<DiscoveredConnection> {
  const preset = providerPreset(provider);
  if (!preset) {
    throw new ProviderDiscoveryError(`unsupported provider: ${provider}`, 400);
  }
  const key = apiKey.trim();
  if (preset.requiresKey && !key) {
    throw new ProviderDiscoveryError(`${preset.label} requires an API key`, 400);
  }
  const ambiguous = keyProvider(key);
  if (ambiguous && ambiguous !== preset.id) {
    throw new ProviderDiscoveryError(
      `${classifyKey(key)} does not match the selected ${preset.label} provider`,
      400,
    );
  }
  const openCode = preset.id === "opencode" || preset.id === "opencode-go";
  const proxy = (preset.requiresKey ? llmProxyOrigin : null) ?? (openCode ? openCodeProxyOrigin : null);
  const baseUrl = proxy ? `${proxy}/${preset.id}` : preset.baseUrl;
  const modelsUrl = (proxy ? null : preset.modelsUrl) ?? `${baseUrl}/models`;
  const timeout = AbortSignal.timeout(15_000);
  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(modelsUrl, {
      method: "GET",
      headers: preset.requiresKey ? { authorization: `Bearer ${key}` } : {},
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      const message = response.status === 401 || response.status === 403
        ? `${preset.label} rejected the API key`
        : `${preset.label} models request failed with HTTP ${response.status}`;
      throw new ProviderDiscoveryError(message, response.status === 401 || response.status === 403 ? 401 : 502);
    }
    try {
      payload = await response.json();
    } catch {
      throw new ProviderDiscoveryError(`${preset.label} returned an invalid models response`, 502);
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ProviderDiscoveryError) throw error;
    throw new ProviderDiscoveryError(
      proxy
        ? `Could not reach ${preset.label} through the configured proxy. Check the proxy URL and allowed site origin.`
        : `Could not reach ${preset.label} from this origin. Check connectivity and the provider's browser access policy.`,
      502,
    );
  }
  const discovered = extractModels(payload).filter((model) => {
    if (model.tools === false) return false;
    if (NON_CHAT.test(model.id) || /^openrouter\/auto$/i.test(model.id)) return false;
    if (preset.id === "opencode" && /-free$/i.test(model.id)) return false;
    return true;
  });
  if (!discovered.length) {
    throw new ProviderDiscoveryError(`${preset.label} returned no chat models for this key`, 502);
  }
  return {
    provider: preset.id,
    label: preset.label,
    api: preset.api,
    baseUrl,
    model: selectModel(discovered),
    models: discovered.map((model) => model.id),
    keyKind: classifyKey(key),
  };
}

function extractModels(payload: unknown): Array<{ id: string; created: number; tools?: boolean }> {
  const body = payload as { data?: unknown; models?: unknown } | null;
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const byId = new Map<string, { created: number; tools?: boolean }>();
  for (const row of rows) {
    if (typeof row === "string") {
      byId.set(row, { created: 0 });
      continue;
    }
    if (!row || typeof row !== "object") continue;
    const item = row as {
      id?: unknown;
      name?: unknown;
      baseModelId?: unknown;
      created?: unknown;
      created_at?: unknown;
      capabilities?: { tools?: { supported?: unknown } };
    };
    const id = String(item.id ?? item.baseModelId ?? item.name ?? "").trim();
    if (!id || /[|\r\n]/.test(id)) continue;
    const created = typeof item.created === "number"
      ? item.created
      : typeof item.created_at === "string"
        ? Date.parse(item.created_at) / 1000
        : 0;
    byId.set(id, {
      created: Number.isFinite(created) ? created : 0,
      tools: typeof item.capabilities?.tools?.supported === "boolean" ? item.capabilities.tools.supported : undefined,
    });
  }
  return [...byId.entries()].map(([id, value]) => ({ id, ...value }));
}

function selectModel(models: Array<{ id: string; created: number }>): string {
  const scored = models.map((model) => {
    const id = model.id;
    let score = 0;
    if (CODING_MODEL.test(id)) score += 100;
    if (/coder|codex/i.test(id)) score += 25;
    if (SMALL_MODEL.test(id)) score -= 12;
    if (id.includes(":free")) score -= 4;
    if (id.includes("/")) score += 2;
    return { id, score, created: model.created };
  });
  scored.sort((a, b) => b.score - a.score || b.created - a.created || a.id.localeCompare(b.id));
  return scored[0]!.id;
}
