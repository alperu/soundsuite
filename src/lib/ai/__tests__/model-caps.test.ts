import {
  getModelCaps,
  clampEffort,
  shapeOpenAICompatParams,
  supportsAdaptiveEffort,
  AI_PROVIDERS,
  AI_PROVIDER_KEYS,
  DEFAULT_MODELS,
  FAST_MODELS,
  catalogModelId,
  currentModelId,
  type AIProviderKey,
} from '../models';

describe('getModelCaps', () => {
  it('returns reasoning-model caps for GPT-6', () => {
    const caps = getModelCaps('openai', 'gpt-6.2-sol');
    expect(caps.tokenParam).toBe('max_completion_tokens');
    expect(caps.temperature).toBe(false);
    // chat/completions can answer `max` with HTTP 400
    expect(caps.effort).toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('falls back to permissive defaults for unknown models (custom Ollama)', () => {
    const caps = getModelCaps('ollama', 'some-user-pulled-model:7b');
    expect(caps.tokenParam).toBe('max_tokens');
    expect(caps.temperature).toBe(true);
    expect(caps.effort).toBeNull();
  });
});

describe('clampEffort', () => {
  it('keeps a supported value', () => {
    expect(clampEffort('high', ['low', 'medium', 'high'])).toBe('high');
  });

  it('clamps down to the nearest supported level, not the default', () => {
    // GPT-6 tops out at xhigh here — the user should get that, not medium.
    expect(clampEffort('max', ['low', 'medium', 'high', 'xhigh'])).toBe('xhigh');
    expect(clampEffort('max', ['low', 'medium', 'high'])).toBe('high');
    expect(clampEffort('xhigh', ['low', 'medium', 'high'])).toBe('high');
  });
});

describe('shapeOpenAICompatParams (regression: the OpenAI 400)', () => {
  // The bug that motivated this module: gpt-5 rejected `max_tokens`
  // ("Use 'max_completion_tokens' instead") and non-default temperature.
  it('sends max_completion_tokens, no temperature, and clamped effort for reasoning models', () => {
    const params = shapeOpenAICompatParams('openai', 'gpt-6.2-sol', {
      maxTokens: 64000,
      temperature: 0.3,
      effort: 'max', // stale persisted value the endpoint can reject
    });
    expect(params).toEqual({
      max_completion_tokens: 112000,
      reasoning_effort: 'xhigh',
    });
    expect(params).not.toHaveProperty('max_tokens');
    expect(params).not.toHaveProperty('temperature');
  });

  it('keeps classic params for non-reasoning models', () => {
    const params = shapeOpenAICompatParams('openrouter', 'deepseek/deepseek-v4-flash', {
      maxTokens: 8192,
      temperature: 0.3,
      effort: 'max',
    });
    expect(params).toEqual({ max_tokens: 8192, temperature: 0.3 });
    expect(params).not.toHaveProperty('reasoning_effort');
  });

  it('clamps the budget to the model cap', () => {
    const params = shapeOpenAICompatParams('openrouter', 'deepseek/deepseek-v4-flash', {
      maxTokens: 64000,
      temperature: 0.3,
    });
    expect(params.max_tokens).toBe(32768);
  });

  it('sends reasoning_effort for Gemini 4 Carbon, clamped to its low/medium/high range', () => {
    const params = shapeOpenAICompatParams('gemini', 'gemini-4-carbon', {
      maxTokens: 4096,
      temperature: 0.3,
      effort: 'xhigh',
    });
    expect(params.reasoning_effort).toBe('high');
  });

  it('shapes Gemini 3.x requests: budget capped, temperature omitted, effort clamped', () => {
    // Google's 3.x guidance: temperature silently degrades reasoning — must
    // be omitted, not passed through.
    const params = shapeOpenAICompatParams('gemini', 'gemini-3.6-flash', {
      maxTokens: 100000,
      temperature: 0.3,
      effort: 'max',
    });
    expect(params).toEqual({
      max_tokens: 65536,
      reasoning_effort: 'high',
    });
    expect(params).not.toHaveProperty('temperature');
  });

  it('always adds the room for reasoning on top of the limit for the answer', () => {
    // The search page asks for 2048 tokens by default.
    const small = shapeOpenAICompatParams('gemini', 'gemini-helium', { maxTokens: 2048, temperature: 0.3, effort: 'high' });
    expect(small).toEqual({ max_tokens: 34048, reasoning_effort: 'high' });
    const large = shapeOpenAICompatParams('gemini', 'gemini-helium', { maxTokens: 32768, temperature: 0.3, effort: 'high' });
    expect(large.max_tokens).toBe(64768);
  });

  it('holds Gemini 4 Carbon to 32,768 tokens only when the call does not stream', () => {
    const opts = { maxTokens: 16384, temperature: 0.3, effort: 'high' as const };
    expect(shapeOpenAICompatParams('gemini', 'gemini-4-carbon', opts).max_tokens).toBe(32768);
    expect(shapeOpenAICompatParams('gemini', 'gemini-4-carbon', { ...opts, stream: true }).max_tokens).toBe(48384);
  });

  it('gives a reasoning model low effort and extra room when the caller passed no effort', () => {
    // The document summary asks for 100 tokens; reasoning alone would use them.
    const params = shapeOpenAICompatParams('openai', 'gpt-6-luna', { maxTokens: 100, temperature: 0.1 });
    expect(params).toEqual({ max_completion_tokens: 8100, reasoning_effort: 'low' });
  });
});

describe('models that left the catalog', () => {
  const inCatalog = (p: AIProviderKey, id: string) => AI_PROVIDERS[p].models.some((m) => m.id === id);

  it.each([
    ['anthropic', 'claude-opus-4-8', 'claude-opus-5-5'],
    ['anthropic', 'claude-opus-5', 'claude-opus-5-5'],
    ['anthropic', 'claude-sonnet-5', 'claude-sonnet-5-6'],
    ['openai', 'gpt-5.5', 'gpt-6.2-sol'],
    ['gemini', 'gemini-2.5-pro', 'gemini-helium'],
    ['groq', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b'],
    ['grok', 'grok-4.5', 'grok-4.7'],
    ['grok', 'grok-4-1-fast-reasoning', 'grok-4.3'],
    ['openai', 'gpt-4o-mini', 'gpt-6-luna'],
  ] as const)('%s %s → %s, and the replacement is offered', (provider, old, next) => {
    expect(inCatalog(provider, old)).toBe(false);
    expect(currentModelId(provider, old)).toBe(next);
    expect(inCatalog(provider, next)).toBe(true);
  });

  it('leaves current, unknown and Ollama ids alone', () => {
    expect(currentModelId('anthropic', 'claude-opus-5-6')).toBe('claude-opus-5-6');
    expect(currentModelId('anthropic', 'claude-future-9')).toBe('claude-future-9');
    expect(currentModelId('openai', 'constructor')).toBe('constructor');
    expect(catalogModelId('ollama', 'my-model:7b')).toBe('my-model:7b');
  });

  it('gives an unknown or missing id the default, not the first (most costly) model', () => {
    expect(catalogModelId('anthropic', 'claude-made-up')).toBe('claude-sonnet-5-6');
    expect(catalogModelId('anthropic', undefined)).toBe('claude-sonnet-5-6');
  });

  it('offers every default and every fast model in the catalog', () => {
    for (const p of AI_PROVIDER_KEYS) if (p !== 'ollama') expect(inCatalog(p, DEFAULT_MODELS[p])).toBe(true);
    for (const [p, id] of Object.entries(FAST_MODELS)) expect(inCatalog(p as AIProviderKey, id)).toBe(true);
  });
});

describe('catalog consistency', () => {
  it('never routes Anthropic effort through reasoning_effort', () => {
    for (const m of AI_PROVIDERS.anthropic.models) {
      if (m.caps?.effort) expect(m.caps.effortParam).toBe('output_config.effort');
    }
  });

  it('supportsAdaptiveEffort matches the anthropic adaptive catalog entries', () => {
    for (const m of AI_PROVIDERS.anthropic.models) {
      expect(supportsAdaptiveEffort(m.id)).toBe(m.caps?.effortParam === 'output_config.effort');
    }
    // Kept for persisted selections even though it left the catalog:
    expect(supportsAdaptiveEffort('claude-opus-4-7')).toBe(true);
  });
});
