/**
 * AI provider and model definitions.
 *
 * Static registry of supported LLM providers, their models, and
 * the corresponding AppConfig key that holds the API key.
 */

import { OPENROUTER_CHAT_MODELS } from '@/lib/openrouter/models';

export type AIProviderKey = 'openai' | 'anthropic' | 'gemini' | 'groq' | 'grok' | 'ollama' | 'openrouter';

/** UI effort levels, ascending. Not every model accepts every level. */
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

const EFFORT_ORDER: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * Per-model request capabilities. Drives both the settings UI (which controls
 * to show, which values to offer) and server-side request shaping (which
 * parameter names to use, what to clamp/omit) so a stale persisted setting can
 * never 400 a request.
 */
export interface AIModelCaps {
  /** Which param carries the output budget. OpenAI reasoning models reject `max_tokens`. */
  tokenParam: 'max_tokens' | 'max_completion_tokens';
  /** Legal effort values, ascending. null = model has no effort knob. */
  effort: readonly EffortLevel[] | null;
  /** Where the effort value goes in the request body. */
  effortParam?: 'reasoning_effort' | 'output_config.effort';
  /** false = temperature must be omitted (or forced to default) or the API 400s. */
  temperature: boolean;
  /** Provider-documented max output tokens. */
  maxTokensCap: number;
  /** Lower limit for calls that do not stream, when the model has one. */
  bufferedTokensCap?: number;
  /** Whether the user-facing Thinking toggle means anything for this model. */
  thinking: boolean;
  /** The model reasons in every call, and that uses up the output budget. */
  reasons?: boolean;
}

export interface AIModelDef {
  id: string;
  label: string;
  caps?: AIModelCaps;
}

const DEFAULT_CAPS: AIModelCaps = {
  tokenParam: 'max_tokens',
  effort: null,
  temperature: true,
  maxTokensCap: 32768,
  thinking: true,
};

/** GPT-5.6 and GPT-6: reasoning models — no max_tokens, no temperature. OpenAI
 *  confirms `max` effort for the Responses API only; on chat/completions, which
 *  this app calls, it can give HTTP 400, so `xhigh` is the top here. */
const OPENAI_REASONING_CAPS: AIModelCaps = {
  tokenParam: 'max_completion_tokens',
  effort: ['low', 'medium', 'high', 'xhigh'],
  effortParam: 'reasoning_effort',
  temperature: false,
  maxTokensCap: 128000,
  thinking: false,
  reasons: true,
};

/** Anthropic adaptive-thinking surface (Fable, Opus, Sonnet and Haiku 5.x):
 *  no temperature, adaptive thinking with output_config.effort. */
const ANTHROPIC_ADAPTIVE_CAPS: AIModelCaps = {
  tokenParam: 'max_tokens',
  effort: ['low', 'medium', 'high', 'xhigh', 'max'],
  effortParam: 'output_config.effort',
  temperature: false,
  maxTokensCap: 128000,
  thinking: true,
};

const ANTHROPIC_CLASSIC_CAPS: AIModelCaps = {
  tokenParam: 'max_tokens',
  effort: null,
  temperature: true,
  maxTokensCap: 64000,
  thinking: true,
};

/** Gemini via the OpenAI-compat endpoint: Google says to remove temperature/
 *  top_p/top_k from all requests since 3.x — they don't 400, they are ignored
 *  or degrade reasoning. `minimal` effort has no UI EffortLevel member. */
const GEMINI_3X_CAPS: AIModelCaps = {
  tokenParam: 'max_tokens',
  effort: ['low', 'medium', 'high'],
  effortParam: 'reasoning_effort',
  temperature: false,
  maxTokensCap: 65536,
  thinking: false,
  reasons: true,
};

/** Gemini Helium and 4 Neon also take `xhigh`. */
const GEMINI_4_CAPS: AIModelCaps = {
  ...GEMINI_3X_CAPS,
  effort: ['low', 'medium', 'high', 'xhigh'],
};

/** GPT-OSS on Groq always reasons; effort is low | medium | high. */
const GROQ_GPT_OSS_CAPS: AIModelCaps = {
  tokenParam: 'max_tokens',
  effort: ['low', 'medium', 'high'],
  effortParam: 'reasoning_effort',
  temperature: true,
  maxTokensCap: 65536,
  thinking: false,
  reasons: true,
};

const GROK_CAPS: AIModelCaps = {
  tokenParam: 'max_tokens',
  effort: ['low', 'medium', 'high', 'xhigh'],
  effortParam: 'reasoning_effort',
  temperature: true,
  maxTokensCap: 128000,
  thinking: false,
  reasons: true,
};

export interface AIProviderDef {
  name: string;
  /** Key in AppConfig that stores the API key for this provider */
  configKey: string;
  models: AIModelDef[];
}

/**
 * OpenRouter fans out to whichever upstream actually serves a model, so its
 * request-shaping quirks (temperature/effort support, token param) are not
 * knowable statically the way they are for a single vendor above — leave caps
 * unset here and let callers fall back to DEFAULT_CAPS.
 */

export const AI_PROVIDERS: Record<AIProviderKey, AIProviderDef> = {
  openai: {
    name: 'OpenAI',
    configKey: 'openaiApiKey',
    // Catalog policy: the newest model of each line, plus the previous
    // generation. An id that leaves this list goes into RETIRED_MODELS below.
    models: [
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', caps: OPENAI_REASONING_CAPS },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', caps: OPENAI_REASONING_CAPS },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', caps: OPENAI_REASONING_CAPS },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', caps: OPENAI_REASONING_CAPS },
      { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', caps: OPENAI_REASONING_CAPS },
      { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', caps: OPENAI_REASONING_CAPS },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', caps: OPENAI_REASONING_CAPS },
    ],
  },
  anthropic: {
    name: 'Anthropic',
    configKey: 'claudeApiKey',
    // Catalog policy: latest two generations per family only. Fable and Opus
    // 5.6 need 30-day data retention at Anthropic; an account with zero data
    // retention gets HTTP 400 from them. Opus 5.5, Sonnet and Haiku do not.
    models: [
      { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', caps: ANTHROPIC_ADAPTIVE_CAPS },
      { id: 'claude-fable-5-1', label: 'Claude Fable 5.1', caps: ANTHROPIC_ADAPTIVE_CAPS },
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', caps: ANTHROPIC_ADAPTIVE_CAPS },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', caps: ANTHROPIC_ADAPTIVE_CAPS },
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', caps: ANTHROPIC_ADAPTIVE_CAPS },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', caps: ANTHROPIC_ADAPTIVE_CAPS },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', caps: ANTHROPIC_ADAPTIVE_CAPS },
      { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', caps: ANTHROPIC_CLASSIC_CAPS },
    ],
  },
  gemini: {
    name: 'Google Gemini',
    configKey: 'geminiApiKey',
    // `gemini-helium` is the full id; it has no "4" in it. Preview ids can
    // retire without a deprecation window — hence the label.
    models: [
      { id: 'gemini-helium', label: 'Gemini Helium', caps: GEMINI_4_CAPS },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', caps: GEMINI_4_CAPS },
      // Tops out at 'high', and at 32,768 tokens when the call does not stream.
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', caps: { ...GEMINI_3X_CAPS, bufferedTokensCap: 32768 } },
      { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', caps: GEMINI_3X_CAPS },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', caps: GEMINI_3X_CAPS },
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (Preview)', caps: GEMINI_3X_CAPS },
    ],
  },
  groq: {
    name: 'Groq',
    configKey: 'groqApiKey',
    // Production text models. The two Llama models shut down for normal keys
    // on 2026-08-16; Groq names these two as the replacements.
    models: [
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', caps: GROQ_GPT_OSS_CAPS },
      { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B', caps: GROQ_GPT_OSS_CAPS },
    ],
  },
  grok: {
    name: 'Grok (xAI)',
    configKey: 'grokApiKey',
    models: [
      { id: 'grok-4.7', label: 'Grok 4.7', caps: GROK_CAPS },
      { id: 'grok-4.6', label: 'Grok 4.6', caps: GROK_CAPS },
      // xAI's pages disagree on 'high' for 4.3; low and medium are on all of them.
      { id: 'grok-4.3', label: 'Grok 4.3', caps: { ...GROK_CAPS, effort: ['low', 'medium'] } },
    ],
  },
  openrouter: {
    name: 'OpenRouter',
    configKey: 'openRouterApiKey',
    // This registry is STATIC and cannot hold OpenRouter's 445+ chat-model
    // catalogue. Model list here is seeded from OPENROUTER_CHAT_MODELS
    // (src/lib/openrouter/models.ts) — the hand-curated shortlist: DeepSeek
    // for cheap long-context search/completion, Kimi K3 for 1M-token context.
    // The FULL catalogue is browsed at /admin/openrouter and resolved at
    // runtime via validateModel()/the live /models endpoint — deliberately
    // not flattened into this static file.
    models: OPENROUTER_CHAT_MODELS.map((m) => ({ id: m.id, label: m.label })),
  },
  ollama: {
    name: 'Ollama (Local)',
    configKey: 'ollamaHost', // Uses host URL instead of API key
    models: [
      { id: 'llama3.3:70b', label: 'Llama 3.3 70B (48GB VRAM)' },
      { id: 'llama3.1:70b', label: 'Llama 3.1 70B (48GB VRAM)' },
      { id: 'qwen2.5:72b', label: 'Qwen 2.5 72B (48GB VRAM)' },
      { id: 'qwen3.5:14b', label: 'Qwen 3.5 14B (12GB VRAM)' },
      { id: 'qwen3.5:9b', label: 'Qwen 3.5 9B (8GB VRAM)' },
      { id: 'qwen2.5:14b', label: 'Qwen 2.5 14B (12GB VRAM)' },
      { id: 'llama3.1:8b', label: 'Llama 3.1 8B (8GB VRAM)' },
      { id: 'deepseek-r1:70b', label: 'DeepSeek R1 70B (48GB VRAM)' },
      { id: 'mistral:7b', label: 'Mistral 7B (8GB VRAM)' },
    ],
  },
};

/** All provider keys as array. */
export const AI_PROVIDER_KEYS = Object.keys(AI_PROVIDERS) as AIProviderKey[];

/** Default model per provider: capable, but not the most costly one. */
export const DEFAULT_MODELS: Record<AIProviderKey, string> = {
  ollama: 'qwen2.5:14b',
  groq: 'openai/gpt-oss-120b',
  openai: 'gpt-6.2-sol',
  anthropic: 'claude-sonnet-5-6',
  gemini: 'gemini-helium',
  grok: 'grok-4.7',
  openrouter: 'deepseek/deepseek-v4-flash',
};

/** Low-cost model per provider for small jobs such as document summaries. */
export const FAST_MODELS: Record<'groq' | 'openai' | 'anthropic' | 'gemini' | 'grok', string> = {
  groq: 'openai/gpt-oss-20b',
  openai: 'gpt-6-luna',
  anthropic: 'claude-haiku-5-5',
  gemini: 'gemini-3.5-flash-lite',
  grok: 'grok-4.3',
};

/**
 * Model ids that left the catalog → the model that takes their place. Saved
 * settings, presets and sessions still hold the old ids. The new model is of
 * the same kind, so nobody moves to a more costly tier without a choice.
 * Old Opus ids go to Opus 5.5 and not to 5.6, because 5.6 needs 30-day data
 * retention at Anthropic.
 */
const RETIRED_MODELS: Partial<Record<AIProviderKey, Record<string, string>>> = {
  openai: {
    'gpt-5.5': 'gpt-6.2-sol',
    'gpt-5': 'gpt-6.2-sol',
    'gpt-5-mini': 'gpt-6.1-terra',
    'gpt-5-nano': 'gpt-6-luna',
    'o3': 'gpt-6.2-sol',
    'o4-mini': 'gpt-6.1-terra',
    'gpt-4.1': 'gpt-6.2-sol',
    'gpt-4o': 'gpt-6.2-sol',
    'gpt-4.1-mini': 'gpt-6-luna',
    'gpt-4o-mini': 'gpt-6-luna',
  },
  anthropic: {
    'claude-fable-5': 'claude-fable-5-2',
    'claude-opus-5': 'claude-opus-5-5',
    'claude-opus-4-8': 'claude-opus-5-5',
    'claude-opus-4-7': 'claude-opus-5-5',
    'claude-opus-4-6': 'claude-opus-5-5',
    'claude-opus-4-5-20251101': 'claude-opus-5-5',
    'claude-sonnet-5': 'claude-sonnet-5-6',
    'claude-sonnet-4-6': 'claude-sonnet-5-6',
    'claude-sonnet-4-5-20250929': 'claude-sonnet-5-6',
    'claude-sonnet-4-20250514': 'claude-sonnet-5-6',
    'claude-haiku-4-5': 'claude-haiku-4-5-20251001',
  },
  gemini: {
    'gemini-3.5-flash': 'gemini-helium',
    'gemini-2.5-pro': 'gemini-helium',
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  },
  groq: {
    'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
    'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
    'deepseek-r1-distill-llama-70b': 'openai/gpt-oss-120b',
    'meta-llama/llama-4-maverick-17b-128e-instruct': 'openai/gpt-oss-120b',
    'meta-llama/llama-4-scout-17b-16e-instruct': 'openai/gpt-oss-20b',
    'qwen/qwen-3-32b': 'openai/gpt-oss-20b',
  },
  grok: {
    'grok-4.5': 'grok-4.7',
    'grok-3': 'grok-4.7',
    'grok-3-mini': 'grok-4.3',
    'grok-4-1-fast-reasoning': 'grok-4.3',
    'grok-4-1-fast-non-reasoning': 'grok-4.3',
  },
};

/** The id to use for a saved model: its replacement when it left the catalog,
 *  else the same id. Unknown ids come back unchanged. */
export function currentModelId(provider: string, model: string): string {
  const map = RETIRED_MODELS[provider as AIProviderKey];
  return map && Object.prototype.hasOwnProperty.call(map, model) ? map[model] : model;
}

/** As `currentModelId`, but an id that is not in the catalog becomes the
 *  provider's default. Ollama ids are free-form and stay as they are. */
export function catalogModelId(provider: AIProviderKey, model: string | undefined): string {
  if (provider === 'ollama') return model || AI_PROVIDERS.ollama.models[0].id;
  const id = model ? currentModelId(provider, model) : '';
  return AI_PROVIDERS[provider].models.some((m) => m.id === id) ? id : DEFAULT_MODELS[provider];
}

/** Capabilities for a model, falling back to permissive defaults for models
 *  outside the catalog (e.g. user-typed Ollama models). */
export function getModelCaps(provider: AIProviderKey, model: string | undefined): AIModelCaps {
  if (!model) return DEFAULT_CAPS;
  const def = AI_PROVIDERS[provider]?.models.find((m) => m.id === model);
  return def?.caps ?? DEFAULT_CAPS;
}

/** Clamp an effort value to a model's supported list: nearest supported level
 *  at or below the request (a user who asked for `max` on a model that tops
 *  out at `xhigh` gets `xhigh`, not the default), else the lowest above. */
export function clampEffort(effort: EffortLevel, allowed: readonly EffortLevel[]): EffortLevel {
  if (allowed.includes(effort)) return effort;
  const idx = EFFORT_ORDER.indexOf(effort);
  for (let i = idx - 1; i >= 0; i--) {
    if (allowed.includes(EFFORT_ORDER[i])) return EFFORT_ORDER[i];
  }
  for (let i = idx + 1; i < EFFORT_ORDER.length; i++) {
    if (allowed.includes(EFFORT_ORDER[i])) return EFFORT_ORDER[i];
  }
  return effort;
}

/** Output room for reasoning, per effort. Reasoning and the answer share one
 *  limit, so a small limit can be used up before the first word. */
export const REASONING_ROOM: Record<EffortLevel, number> = {
  low: 8_000,
  medium: 16_000,
  high: 32_000,
  xhigh: 48_000,
  max: 48_000,
};

/**
 * Request-body params for the OpenAI-compatible providers (openai/groq/grok),
 * shaped to what the model actually accepts. Single choke point used by both
 * the streaming and buffered builders, so a stale persisted setting can never
 * 400 a request:
 * - budget goes under caps.tokenParam, clamped to caps.maxTokensCap
 * - temperature omitted when the model rejects it (OpenAI reasoning models)
 * - effort clamped to the supported list, sent only as top-level
 *   reasoning_effort (the Anthropic branch does its own shaping)
 */
export function shapeOpenAICompatParams(
  provider: AIProviderKey,
  model: string,
  opts: { maxTokens: number; temperature: number; effort?: EffortLevel; stream?: boolean },
): Record<string, unknown> {
  const caps = getModelCaps(provider, model);
  // A call without an effort value is a small helper call (a summary of 100
  // tokens, for example), so ask for little reasoning. The caller's limit is
  // for the answer; the room for reasoning always comes on top.
  const effort = opts.effort ?? (caps.reasons ? 'low' : undefined);
  const room = caps.reasons && effort ? REASONING_ROOM[effort] : 0;
  const cap = opts.stream ? caps.maxTokensCap : caps.bufferedTokensCap ?? caps.maxTokensCap;
  return {
    [caps.tokenParam]: Math.min(opts.maxTokens + room, cap),
    ...(caps.temperature ? { temperature: opts.temperature } : {}),
    ...(caps.effort && caps.effortParam === 'reasoning_effort' && effort
      ? { reasoning_effort: clampEffort(effort, caps.effort) }
      : {}),
  };
}

/**
 * Claude models from before adaptive thinking (Claude 2/3, 4 to 4.6, Haiku
 * 4.5). They take `temperature`, a forced tool call, and no effort value.
 */
const CLAUDE_CLASSIC = /^claude-(?:[1-3](?:[.-]|$)|instant|(?:opus|sonnet|haiku)-4(?:-[0-6])?(?:-\d{8})?$)/;

/** Adaptive models that do not think unless the request asks for it. */
const CLAUDE_THINKS_ON_REQUEST = /^claude-opus-4-[78](?:-\d{8})?$/;

/** Adaptive models that still take a forced tool call (`tool_choice: tool`). */
const CLAUDE_TAKES_FORCED_TOOL = /^claude-(?:opus-4-[78]|(?:opus|sonnet|fable)-5|haiku-5-5)(?:-\d{8})?$/;

/**
 * Claude models on the adaptive-thinking request surface: no `temperature`,
 * `thinking: {type:'adaptive'}` only, and `output_config.effort`. Single
 * source of truth for the Effort selector (search toolbar + draft panel) and
 * the request shaping in ai-provider.ts / deep-search.ts.
 *
 * The rule names the OLD models, so a Claude id we do not know yet gets the
 * newest request shape. That shape leaves out what new models refuse.
 */
export function supportsAdaptiveEffort(model: string | undefined): boolean {
  return !!model && model.startsWith('claude-') && !CLAUDE_CLASSIC.test(model);
}

/** True when the model thinks even if the request does not mention thinking.
 *  Thinking counts toward `max_tokens`, so such calls need extra room. */
export function thinksByDefault(model: string | undefined): boolean {
  return supportsAdaptiveEffort(model) && !CLAUDE_THINKS_ON_REQUEST.test(model!);
}

/** False when `tool_choice: {type:'tool'}` gives HTTP 400 (Fable 5.1+, Opus
 *  5.5+, Sonnet 5.5+, and any newer model we do not know yet). */
export function acceptsForcedTool(model: string): boolean {
  return !supportsAdaptiveEffort(model) || CLAUDE_TAKES_FORCED_TOOL.test(model);
}
