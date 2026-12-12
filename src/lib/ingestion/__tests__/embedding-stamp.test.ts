/**
 * @jest-environment node
 *
 * expectedEmbeddingStamp() must name exactly what createEmbeddingProvider()'s
 * provider stamps on Document.embeddingModel. A drift shows every freshly
 * indexed document as "indexed with a different model".
 */
import { expectedEmbeddingStamp } from '../embedding-stamp';

// @xenova/transformers is ESM-only and will not load under Jest. The stub
// keeps the real stamp rule: the model name as given, with the same default.
jest.mock('../transformers-embedding-provider', () => ({
  TransformersEmbeddingProvider: class {
    constructor(private modelName: string = 'Xenova/all-MiniLM-L6-v2') {}
    getModelName() { return this.modelName; }
    getDimensions() { return 384; }
  },
}));
import { createEmbeddingProvider, type EmbeddingProviderConfig } from '../embedding-provider-factory';

const cases: Array<[string, EmbeddingProviderConfig]> = [
  ['ollama local', { embeddingProvider: 'ollama', embeddingModel: 'm:8b', ollamaModel: 'm:8b' }],
  ['ollama, ollamaModel wins', { embeddingProvider: 'ollama', embeddingModel: 'a', ollamaModel: 'b' }],
  [
    'ollama + cloud-only routes to OpenRouter',
    {
      embeddingProvider: 'ollama',
      embeddingModel: 'qwen3-embedding:8b-fp16',
      ollamaModel: 'qwen3-embedding:8b-fp16',
      virtualInferenceModeEmbedding: 'cloud-only',
      openRouterEnabled: true,
      openRouterEmbeddingModel: 'qwen/qwen3-embedding-8b',
    },
  ],
  [
    'ollama + cloud-only, OpenRouter off stays local',
    { embeddingProvider: 'ollama', ollamaModel: 'm', virtualInferenceModeEmbedding: 'cloud-only', openRouterEnabled: false },
  ],
  ['openrouter enabled, default model', { embeddingProvider: 'openrouter', openRouterEnabled: true }],
  ['openrouter disabled falls back to transformers', { embeddingProvider: 'openrouter', openRouterEnabled: false, embeddingModel: 'Xenova/all-MiniLM-L6-v2' }],
  ['openai', { embeddingProvider: 'openai', embeddingModel: 'text-embedding-3-large', openaiApiKey: 'k' }],
  ['transformers default', { embeddingProvider: 'transformers', embeddingModel: 'Xenova/all-mpnet-base-v2' }],
];

describe('expectedEmbeddingStamp', () => {
  it.each(cases)('%s: matches the factory provider stamp', async (_label, config) => {
    const provider = await createEmbeddingProvider(config, 'test');
    expect(expectedEmbeddingStamp(config)).toBe(provider.getModelName());
  });

  it('cloud-only stamps openrouter/<model>, not ollama/<model>', () => {
    expect(
      expectedEmbeddingStamp({
        embeddingProvider: 'ollama',
        ollamaModel: 'qwen3-embedding:8b-fp16',
        virtualInferenceModeEmbedding: 'cloud-only',
        openRouterEnabled: true,
        openRouterEmbeddingModel: 'qwen/qwen3-embedding-8b',
      }),
    ).toBe('openrouter/qwen/qwen3-embedding-8b');
  });
});
