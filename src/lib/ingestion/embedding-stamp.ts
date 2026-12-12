/**
 * The name the ingestion pipeline stamps on `Document.embeddingModel`.
 *
 * The stamp is `embeddingProvider.getModelName()` of the provider that
 * `createEmbeddingProvider()` builds. Several screens need to know that name
 * WITHOUT building a provider (the "indexed with a different model" banner,
 * the re-queue on config save). Each used to rebuild it from `embeddingProvider`
 * + `embeddingModel` alone, and missed the routing policy: with Ollama selected
 * and `virtualInferenceModeEmbedding = 'cloud-only'`, the factory builds an
 * OpenRouter provider that stamps `openrouter/<openRouterEmbeddingModel>`,
 * while the banner expected `ollama/<model>` and flagged every new document.
 *
 * Keep this in step with `createEmbeddingProvider()`; the factory test checks
 * both against each other. Pure and import-free so client code can use it.
 */

export const DEFAULT_OPENROUTER_EMBEDDING_MODEL = 'qwen/qwen3-embedding-4b';

export interface EmbeddingStampConfig {
  embeddingProvider?: string | null;
  embeddingModel?: string | null;
  ollamaModel?: string | null;
  virtualInferenceModeEmbedding?: string | null;
  openRouterEnabled?: boolean | null;
  openRouterEmbeddingModel?: string | null;
}

export function expectedEmbeddingStamp(config: EmbeddingStampConfig): string {
  const openRouterStamp = () =>
    `openrouter/${config.openRouterEmbeddingModel || DEFAULT_OPENROUTER_EMBEDDING_MODEL}`;

  switch (config.embeddingProvider) {
    case 'openai':
      return config.embeddingModel || 'text-embedding-3-small';
    case 'claude':
      return config.embeddingModel || 'claude-3-sonnet-20240229';
    case 'ollama':
      // 'all-sources' stamps the LOCAL name (see AllSourcesEmbeddingProvider.getModelName).
      if (config.virtualInferenceModeEmbedding === 'cloud-only' && config.openRouterEnabled) {
        return openRouterStamp();
      }
      return `ollama/${config.ollamaModel || config.embeddingModel || 'all-minilm'}`;
    case 'openrouter':
      if (config.openRouterEnabled) return openRouterStamp();
      return config.embeddingModel || 'Xenova/all-MiniLM-L6-v2';
    default:
      return config.embeddingModel || 'Xenova/all-MiniLM-L6-v2';
  }
}
