/**
 * Configuration management utilities
 * 
 * Provides functions for reading and writing configuration values
 * to the Config table in the database.
 * 
 * Requirements: 18.1, 18.9, 18.10
 */

import { prisma } from './prisma';
import { clampWorkerCount } from '@/lib/openrouter/pool-settings';
import { currentModelId } from '@/lib/ai/models';

export interface AppConfig {
  embeddingProvider: 'transformers' | 'openai' | 'claude' | 'ollama' | 'openrouter';
  embeddingModel: string;
  openaiApiKey?: string;

  // --- OpenRouter (virtual inference) ---
  /** SECRET. Masked by toPublicConfig() and isSecretConfigKey(). */
  openRouterApiKey?: string;
  /** SECRET. A separate, low-spending-limit OpenRouter key for ss-rlm-sandbox
   *  only. The sandbox runs model-written code, so it must never get the main
   *  key. With no sandbox key set, no key goes to the sidecars. */
  openRouterSandboxApiKey?: string;
  /** Master kill switch — nothing reaches OpenRouter while this is false. */
  openRouterEnabled: boolean;
  /** Embedding model id for the TEXT embedding role (ss-embedding), used when
   *  embeddingProvider === 'openrouter'. */
  openRouterEmbeddingModel?: string;
  /** Embedding model id for the CODE embedding role (ss-code-embedding).
   *  Separate from the text model because the two roles run different local
   *  models at different widths — ss-embedding is 1024d, ss-code-embedding is
   *  2560d — so one setting cannot serve both without forcing a re-index. */
  openRouterCodeEmbeddingModel?: string;
  /** Rerank model id used when rerankProvider === 'openrouter'. */
  openRouterRerankModel?: string;
  /** Chat model id for search / completion via OpenRouter. */
  openRouterChatModel?: string;
  /** Per-role daily spend caps in USD, e.g. { reranker: 5, embedding: 10 }.
   *  Exceeding a cap reverts that role to local for the rest of the UTC day. */
  openRouterDailyCapUsd?: Record<string, number>;
  /**
   * Maximum concurrent cloud embedding requests.
   *
   * Cloud throughput has no reason to be bounded by how many sidecars happen to
   * hold the role — in cloud-only a sidecar is a proxy holding a key, not a GPU
   * doing work, and one host can carry many in-flight HTTPS calls. The real
   * ceiling is OpenRouter's per-key rate limit, which is shared across every
   * sidecar and the master because they all present the same key.
   *
   * Default 8: enough to make a re-embed meaningfully parallel, low enough to
   * leave headroom for the other master on the same key.
   */
  openRouterMaxConcurrency: number;
  /** OpenRouter worker pool: bulk requests in flight (1-8, default 6).
   *  See src/lib/openrouter/worker-pool.ts. */
  openRouterWorkers: number;
  /**
   * Routing mode for the two embedding roles — see
   * docs/SPEC-openrouter-virtual-inference.md §3.
   *
   * `hybrid` is deliberately NOT in this union: mixing local and OpenRouter
   * vectors inside one LanceDB table is the failure mode §2.1 documents (the
   * stored-dimension cache is sampled from one arbitrary row, and a mismatched
   * insert can trigger `VectorStore.addChunks()`'s drop-and-recreate fallback).
   * `all-sources` is legal ONLY when both sources serve the identical model at
   * the identical dimension — see AllSourcesEmbeddingProvider, which verifies
   * this up front and refuses (falling back to local-only) otherwise.
   */
  virtualInferenceModeEmbedding: 'local-only' | 'local-first' | 'cloud-only' | 'all-sources';
  virtualInferenceModeCodeEmbedding: 'local-only' | 'local-first' | 'cloud-only' | 'all-sources';
  /** Routing mode for the search/completion chat role. Unlike embedding,
   *  `hybrid` is legal here — chat calls are stateless, so there is no
   *  vector-space mixing risk. Default `local-only` (never call OpenRouter)
   *  until an operator opts in. */
  virtualInferenceModeCompletion: 'local-only' | 'local-first' | 'hybrid' | 'cloud-only';
  /**
   * Routing policy for reranking. Reranking already had `rerankProvider`, but
   * that answers "which provider" and cannot express "local, and fall back to
   * cloud" — the fallback was previously implicit whenever a key existed, with
   * no way to decline it. This field is the operator-facing control; the
   * settings route keeps `rerankProvider` in step with it so the two cannot
   * disagree about the same question.
   *
   * Rerank is ONE call over one document set, so there is no fan-out to divide:
   * 'all-sources' is accepted for a uniform UI but behaves exactly as
   * 'local-first', and the admin page says so rather than implying otherwise.
   */
  virtualInferenceModeReranker: 'local-only' | 'local-first' | 'all-sources' | 'cloud-only';
  /**
   * How resolveRlmEndpoint() (stream-rlm.ts) chooses between the self-hosted
   * ss-rlm fine-tune and the ss-rlm-sandbox hosted pattern.
   *
   *   'local-only'  (default) — ss-rlm or nothing. No sidecar running it means
   *                 no RLM, full stop. Preserves pre-sandbox behaviour.
   *   'local-first' — try ss-rlm, fall back to the sandbox. A run that falls
   *                 back logs DEGRADED and emits a `notice`.
   *   'cloud-only'  — go straight to the sandbox; never probe for ss-rlm.
   *
   * `cloud-only` is a slight abuse of the name shared with the other roles:
   * the sandbox still runs in a *container on a sidecar*, so this is not
   * "no local infrastructure" the way it is for embedding or rerank. It means
   * "do not use the self-hosted RLM model" — which is the operator intent
   * worth having, because probing for an ss-rlm that is deliberately not
   * deployed costs a fleet round-trip on every single call and logs a
   * DEGRADED warning for what is actually the chosen configuration.
   */
  virtualInferenceModeRlm: 'local-only' | 'local-first' | 'cloud-only';
  claudeApiKey?: string;
  geminiApiKey?: string;
  groqApiKey?: string;
  grokApiKey?: string;
  ollamaHost?: string;
  ollamaModel?: string;
  // Code-aware embedding model (ss-code-embedding mode). Separate from the
  // text embedding model (ollamaModel) — used for agent/code search. Set on
  // /admin/embedding; does not affect how text embedding works.
  codeOllamaModel?: string;
  ollamaCompletionHost?: string;
  ollamaCompletionModel?: string;
  /** Small Ollama model for local-profile decompose calls (report M-1).
   * Optional; `localDecomposeModel()` falls back to a small tag on the host, then
   * the completion model. Empty string means "auto" (resolve from the host). */
  ollamaDecomposeModel?: string;
  /** Small Ollama model for the local-profile evidence outline (report v4 N-3).
   * Optional; `localOutlineModel()` falls back to the preferred outline tag when
   * present on the host, then a small instruct tag, then the decompose model.
   * Empty string means "auto" (resolve from the host). */
  ollamaOutlineModel?: string;
  // RLM (Recursive Language Model) — long-context recursive reasoning role
  // served by vLLM. Picked on /admin/rlm and exposed as the ss-rlm mode.
  rlmModel?: string;
  rlmQuant?: 'fp16' | 'awq-int8' | 'awq-int4';
  rlmMaxContext?: number;
  /**
   * ss-rlm-sandbox — the RLM *pattern* run against a hosted OpenRouter chat
   * model instead of the self-hosted mit-oasys/rlm-qwen3-8b-v0.1 fine-tune.
   * Master falls back to this when no sidecar has ss-rlm running (see
   * resolveRlmEndpoint() in stream-rlm.ts). Picked on /admin/openrouter,
   * filtered there to models with both tools + reasoning support — a model
   * that cannot call tools cannot drive the RLM tool-use loop at all.
   */
  rlmSandboxModel?: string;
  // AI Services — primary/fallback selection used by MCP tools, AI search,
  // document summarization, analysis, and the tag-fill feature.
  aiPrimaryProvider?: string;
  aiPrimaryModel?: string;
  /** Anthropic prompt-cache TTL for the deep-search shared-prefix
   * breakpoint ('5m' | '1h'; default '1h' — TTL runs from request START,
   * so long streamed sections eat a 5m window). Task #15. */
  cacheTtl?: '5m' | '1h';
  aiFallbackEnabled?: boolean;
  aiFallbackProvider?: string;
  aiFallbackModel?: string;
  enableDocumentSummary?: boolean;
  workerPoolSize: number;
  minUiWorkers: number;
  minBgWorkers: number;
  pidKp: number;
  pidKi: number;
  pidKd: number;
  maxParsingWorkers: number;
  ocrProvider: 'local' | 'ollama';
  ocrOllamaHost?: string;
  ocrOllamaModel?: string;
  parsingWorkerCount: number;
  ocrThreshold: number;
  ocrConcurrency: number;
  /** Per-attempt Ollama OCR request timeout in ms. Default 90000.
   *  Cold model loads take 30-60s; median inference 30-40s (docs/TODO-ocr-speedups.md). */
  ocrTimeoutMs: number;
  /** Hybrid structured parsing (PLAN-ss-docparse §0.1): attach DocparseBlocks
   *  during ingestion (pdfjs geometry + ss-ocr table escalation). Default off. */
  docparseEnabled: boolean;
  // AI Readiness Score (ingestion quality gate)
  readinessEnabled: boolean;
  readinessThreshold: number;
  /** 'off' = don't score; 'warn' = score + surface only; 'block' = below-threshold docs go to ERROR. */
  readinessGating: 'off' | 'warn' | 'block';
  embeddingBatchSize: number;
  // Reranking settings
  rerankEnabled: boolean;
  rerankProvider: 'vllm' | 'openrouter' | 'none';
  rerankModel: string;
  rerankHost: string;
  rerankTopN: number;
  rerankAutoManage: boolean;
  rerankIdleTimeoutMin: number;
  rerankScoreValidation: boolean;
  rerankFallbackModel: string;
  /** Fetch timeout for vLLM /v1/rerank in ms. Default 90000.
   *  Cold-start of large rerankers (Qwen3-Reranker-8B) can take 30-60s. */
  rerankTimeoutMs: number;
  /** Shorter timeout (ms) for INTERACTIVE (user-facing) rerank calls. A live
   *  search should not block for the full cold-start budget — on timeout it
   *  falls back to first-stage order. Batch/background callers keep
   *  rerankTimeoutMs. Default 15000. */
  rerankInteractiveTimeoutMs: number;
  /** Whether the reranker vLLM runs with --enforce-eager. Default true (safe:
   *  flat VRAM, fast cold-start). Set false to enable CUDA graphs + torch.compile
   *  for higher prefill throughput at the cost of longer warm-up and more VRAM
   *  for graph capture — only safe with gpu-memory-utilization headroom (≤0.85).
   *  Pushed to the sidecar; toggles --enforce-eager in the reranker's vllmArgs. */
  rerankEnforceEager: boolean;
  /** Max candidates the reranker SCORES per call. vLLM scores every document
   *  sent (top_n only caps what's returned), so prefill cost scales with this.
   *  Trimmed by first-stage (hybrid) score before scoring. Master-side — no
   *  container restart. Default 150. Lower it to cut rerank latency on slow
   *  hosts at a small relevance cost. */
  rerankPoolSize: number;
  /** Per-document character cap before sending to /v1/rerank. Trims the tail
   *  to fit the model's context window. Default 30000 (~7500 tokens) for
   *  8K-context models like Qwen3-Reranker-8B. */
  rerankMaxDocChars: number;
  /** Hybrid-fusion RRF constant. Reciprocal Rank Fusion score is
   *  Σ 1/(k + rank). Default 60 (Cormack et al. 2009 / the production norm).
   *  Externalized so it can be tuned without a deploy; weighted/query-typed
   *  fusion is a separate opt-in. */
  fusionRrfK: number;
  /** Soft-boost multiplier applied to results whose metadata matches the
   *  caller's softBoostRefs (deep-search framing path). Default 1.2. A hint,
   *  not a hard filter — externalized for tuning. */
  fusionSoftBoost: number;
  // Per-model GPU idle timeouts (minutes, 0 = never stop)
  gpuIdleEmbeddingMin: number;
  gpuIdleCodeEmbeddingMin: number;
  gpuIdleCompletionMin: number;
  gpuIdleOcrMin: number;
  gpuIdleRerankerMin: number;
  gpuIdleRlmMin: number;
  // Per-model minimum online instances (0 = no minimum)
  gpuMinEmbedding: number;
  gpuMinCodeEmbedding: number;
  gpuMinCompletion: number;
  gpuMinOcr: number;
  gpuMinReranker: number;
  gpuMinRlm: number;
  // Per-model vLLM --gpu-memory-utilization (fraction 0-1). Only meaningful for
  // vLLM-served roles (reranker, rlm). Lower frees VRAM headroom; the value is
  // pushed to sidecars and flows into the container's vllmArgs. UNSET (undefined)
  // means "operator never chose" — the sidecar template default stands (reranker
  // 0.85, rlm 0.9). Only an explicitly-set value is pushed, so a reranker change
  // never silently re-tunes rlm.
  gpuMemUtilReranker?: number;
  gpuMemUtilRlm?: number;
  // Registered GPU sidecars (JSON string)
  gpuSidecars: string;
  /** URL each sidecar uses to connect back to this master. Pushed via /config
   *  on every register so the sidecar persists it for warm-boot without env. */
  masterUrl: string;
  // GPU orchestrator mode and auto-management
  gpuMode: 'indexing' | 'searching';
  gpuAutoManage: boolean;
  // Per-role "Use Orchestrator" toggles
  embeddingUseOrchestrator: boolean;
  completionUseOrchestrator: boolean;
  ocrUseOrchestrator: boolean;
  rerankUseOrchestrator: boolean;
  // Image preprocessing settings
  ocrUpscale: boolean;
  ocrMinWidth: number;
  ocrMinDpi: number;
  ocrGrayscale: boolean;
  ocrNormalize: boolean;
  ocrClahe: boolean;
  ocrClaheClipLimit: number;
  ocrSharpen: boolean;
  ocrSharpenSigma: number;
  ocrResize: boolean;
  ocrMaxWidth: number;
  ocrPngCompression: number;
  // Draft settings
  draftPageSize: 'letter' | 'a4' | 'legal';
  draftMarginTop: number;
  draftMarginBottom: number;
  draftMarginLeft: number;
  draftMarginRight: number;
  // Draft style defaults
  draftDefaultFont: string;
  draftDefaultFontSize: string;
  draftH1Size: string;
  draftH2Size: string;
  draftH3Size: string;
  draftH4Size: string;
  draftH5Size: string;
  draftLineSpacing: string;
  draftParagraphSpacing: string;
}

export interface ModelDownloadInfo {
  modelName: string;
  provider: string;
  status: 'not_downloaded' | 'downloading' | 'downloaded' | 'error';
  downloadProgress: number;
  sizeBytes?: bigint;
  downloadedAt?: Date;
  errorMessage?: string;
}

/** A saved cloud model that left the catalog reads as its replacement. */
function currentSavedModel(provider: string | undefined, model: string | undefined): string | undefined {
  return provider && model ? currentModelId(provider, model) : model;
}

/**
 * Get the current application configuration
 */
export async function getConfig(): Promise<AppConfig> {
  const configs = await prisma.config.findMany();
  
  const configMap = new Map(configs.map(c => [c.key, c.value]));
  
  return {
    embeddingProvider: (configMap.get('embedding.provider') as any) || 'transformers',
    embeddingModel: configMap.get('embedding.model') || 'Xenova/all-MiniLM-L6-v2',
    openaiApiKey: configMap.get('embedding.openaiApiKey'),

    // OpenRouter — default OFF so an upgrade never starts spending on its own.
    openRouterApiKey: configMap.get('openrouter.apiKey'),
    openRouterSandboxApiKey: configMap.get('openrouter.sandboxApiKey'),
    openRouterEnabled: configMap.get('openrouter.enabled') === 'true',
    openRouterEmbeddingModel: configMap.get('openrouter.embeddingModel') || 'qwen/qwen3-embedding-4b',
    // Defaults to the 4B: it is the only hosted model that matches
    // ss-code-embedding's local 2560 dims exactly, so it is the one choice that
    // needs no re-index.
    openRouterCodeEmbeddingModel: configMap.get('openrouter.codeEmbeddingModel') || 'qwen/qwen3-embedding-4b',
    openRouterRerankModel: configMap.get('openrouter.rerankModel') || 'qwen/qwen3-reranker-8b',
    openRouterChatModel: configMap.get('openrouter.chatModel') || 'deepseek/deepseek-v4-flash',
    openRouterMaxConcurrency: (() => {
      const n = parseInt(configMap.get('openrouter.maxConcurrency') || '', 10);
      return Number.isFinite(n) && n > 0 ? Math.min(n, 64) : 8;
    })(),
    openRouterWorkers: clampWorkerCount(configMap.get('openrouter.workers')),
    openRouterDailyCapUsd: (() => {
      const raw = configMap.get('openrouter.dailyCapUsd');
      if (!raw) return {};
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
      } catch {
        return {};
      }
    })(),
    virtualInferenceModeEmbedding: (configMap.get('virtualInference.mode.embedding') as AppConfig['virtualInferenceModeEmbedding']) || 'local-only',
    virtualInferenceModeCodeEmbedding: (configMap.get('virtualInference.mode.code-embedding') as AppConfig['virtualInferenceModeCodeEmbedding']) || 'local-only',
    virtualInferenceModeCompletion: (configMap.get('virtualInference.mode.completion') as AppConfig['virtualInferenceModeCompletion']) || 'local-only',
    virtualInferenceModeReranker: (configMap.get('virtualInference.mode.reranker') as AppConfig['virtualInferenceModeReranker']) || 'local-first',
    virtualInferenceModeRlm: (configMap.get('virtualInference.mode.rlm') as AppConfig['virtualInferenceModeRlm']) || 'local-only',
    claudeApiKey: configMap.get('embedding.claudeApiKey'),
    geminiApiKey: configMap.get('ai.geminiApiKey'),
    groqApiKey: configMap.get('ai.groqApiKey'),
    grokApiKey: configMap.get('ai.grokApiKey'),
    ollamaHost: configMap.get('embedding.ollamaHost'),
    ollamaModel: configMap.get('embedding.ollamaModel'),
    codeOllamaModel: configMap.get('embedding.codeOllamaModel'),
    ollamaCompletionHost: configMap.get('ai.ollamaCompletionHost'),
    ollamaCompletionModel: configMap.get('ai.ollamaCompletionModel'),
    ollamaDecomposeModel: configMap.get('ai.ollamaDecomposeModel'),
    ollamaOutlineModel: configMap.get('ai.ollamaOutlineModel'),
    rlmModel: configMap.get('rlm.model'),
    rlmSandboxModel: configMap.get('rlm.sandboxModel'),
    rlmQuant: (configMap.get('rlm.quant') as AppConfig['rlmQuant']) || undefined,
    rlmMaxContext: configMap.has('rlm.maxContext')
      ? parseInt(configMap.get('rlm.maxContext') || '32768', 10)
      : undefined,
    // AI Services selection
    aiPrimaryProvider: configMap.get('ai.primaryProvider'),
    aiPrimaryModel: currentSavedModel(configMap.get('ai.primaryProvider'), configMap.get('ai.primaryModel')),
    cacheTtl: (configMap.get('ai.cacheTtl') as '5m' | '1h' | undefined) || '1h',
    aiFallbackEnabled: configMap.get('ai.fallbackEnabled') === 'true',
    aiFallbackProvider: configMap.get('ai.fallbackProvider'),
    aiFallbackModel: currentSavedModel(configMap.get('ai.fallbackProvider'), configMap.get('ai.fallbackModel')),
    enableDocumentSummary: configMap.get('embedding.enableDocumentSummary') !== 'false',
    workerPoolSize: parseInt(configMap.get('workers.poolSize') || process.env.WORKER_POOL_SIZE || '20', 10),
    minUiWorkers: parseInt(configMap.get('workers.minUi') || process.env.MIN_UI_WORKERS || '3', 10),
    minBgWorkers: parseInt(configMap.get('workers.minBg') || process.env.MIN_BG_WORKERS || '2', 10),
    pidKp: parseFloat(configMap.get('workers.pidKp') || process.env.PID_KP || '2.0'),
    pidKi: parseFloat(configMap.get('workers.pidKi') || process.env.PID_KI || '0.5'),
    pidKd: parseFloat(configMap.get('workers.pidKd') || process.env.PID_KD || '0.1'),
    maxParsingWorkers: parseInt(configMap.get('parsing.maxWorkerCount') || process.env.MAX_PARSING_WORKERS || '4', 10),
    ocrProvider: (configMap.get('pipeline.ocrProvider') as any) || 'local',
    ocrOllamaHost: configMap.get('pipeline.ocrOllamaHost'),
    ocrOllamaModel: configMap.get('pipeline.ocrOllamaModel'),
    parsingWorkerCount: parseInt(configMap.get('parsing.workerCount') || '1', 10),
    ocrThreshold: parseInt(configMap.get('pipeline.ocrThreshold') || '50', 10),
    ocrConcurrency: parseInt(configMap.get('pipeline.ocrConcurrency') || '2', 10),
    ocrTimeoutMs: parseInt(configMap.get('pipeline.ocrTimeoutMs') || '90000', 10),
    docparseEnabled: configMap.get('pipeline.docparseEnabled') === 'true',
    readinessEnabled: configMap.get('pipeline.readinessEnabled') !== 'false',
    readinessThreshold: parseInt(configMap.get('pipeline.readinessThreshold') || '70', 10),
    readinessGating: (configMap.get('pipeline.readinessGating') as any) || 'warn',
    embeddingBatchSize: parseInt(configMap.get('pipeline.embeddingBatchSize') || '50', 10),
    // Image preprocessing settings (defaults match DEFAULT_PREPROCESS_SETTINGS)
    ocrUpscale: configMap.get('pipeline.ocrUpscale') !== 'false',
    ocrMinWidth: parseInt(configMap.get('pipeline.ocrMinWidth') || '1000', 10),
    ocrMinDpi: parseInt(configMap.get('pipeline.ocrMinDpi') || '150', 10),
    ocrGrayscale: configMap.get('pipeline.ocrGrayscale') !== 'false',
    ocrNormalize: configMap.get('pipeline.ocrNormalize') !== 'false',
    ocrClahe: configMap.get('pipeline.ocrClahe') !== 'false',
    ocrClaheClipLimit: parseInt(configMap.get('pipeline.ocrClaheClipLimit') || '3', 10),
    ocrSharpen: configMap.get('pipeline.ocrSharpen') !== 'false',
    ocrSharpenSigma: parseFloat(configMap.get('pipeline.ocrSharpenSigma') || '1.0'),
    ocrResize: configMap.get('pipeline.ocrResize') !== 'false',
    ocrMaxWidth: parseInt(configMap.get('pipeline.ocrMaxWidth') || '2048', 10),
    ocrPngCompression: parseInt(configMap.get('pipeline.ocrPngCompression') || '6', 10),
    // Draft settings
    draftPageSize: (configMap.get('draft.pageSize') as any) || 'letter',
    draftMarginTop: parseInt(configMap.get('draft.marginTop') || '96', 10),
    draftMarginBottom: parseInt(configMap.get('draft.marginBottom') || '96', 10),
    draftMarginLeft: parseInt(configMap.get('draft.marginLeft') || '96', 10),
    draftMarginRight: parseInt(configMap.get('draft.marginRight') || '96', 10),
    // Draft style defaults
    draftDefaultFont: configMap.get('draft.defaultFont') || 'Times New Roman',
    draftDefaultFontSize: configMap.get('draft.defaultFontSize') || '12pt',
    draftH1Size: configMap.get('draft.h1Size') || '24pt',
    draftH2Size: configMap.get('draft.h2Size') || '20pt',
    draftH3Size: configMap.get('draft.h3Size') || '16pt',
    draftH4Size: configMap.get('draft.h4Size') || '14pt',
    draftH5Size: configMap.get('draft.h5Size') || '12pt',
    draftLineSpacing: configMap.get('draft.lineSpacing') || '1.5',
    draftParagraphSpacing: configMap.get('draft.paragraphSpacing') || '12px',
    // Reranking
    rerankEnabled: configMap.get('rerank.enabled') === 'true',
    rerankProvider: (configMap.get('rerank.provider') as any) || 'vllm',
    rerankModel: configMap.get('rerank.model') || 'Qwen/Qwen3-Reranker-8B',
    rerankHost: configMap.get('rerank.host') || '',
    rerankTopN: parseInt(configMap.get('rerank.topN') || '10', 10),
    rerankAutoManage: configMap.get('rerank.autoManage') !== 'false', // default: true
    rerankIdleTimeoutMin: parseInt(configMap.get('rerank.idleTimeoutMin') || '5', 10),
    rerankScoreValidation: configMap.get('rerank.scoreValidation') !== 'false', // default: true
    rerankFallbackModel: configMap.get('rerank.fallbackModel') || '',
    rerankTimeoutMs: parseInt(configMap.get('rerank.timeoutMs') || '90000', 10),
    rerankInteractiveTimeoutMs: parseInt(configMap.get('rerank.interactiveTimeoutMs') || '30000', 10),
    rerankEnforceEager: configMap.get('rerank.enforceEager') !== 'false', // default true
    rerankMaxDocChars: parseInt(configMap.get('rerank.maxDocChars') || '18000', 10),
    rerankPoolSize: parseInt(configMap.get('rerank.poolSize') || '150', 10),
    fusionRrfK: parseInt(configMap.get('fusion.rrfK') || '60', 10),
    fusionSoftBoost: parseFloat(configMap.get('fusion.softBoost') || '1.2'),
    // Per-model GPU idle timeouts
    gpuIdleEmbeddingMin: parseInt(configMap.get('gpu.idle.embedding') || '0', 10),
    gpuIdleCodeEmbeddingMin: parseInt(configMap.get('gpu.idle.code-embedding') || '5', 10),
    gpuIdleCompletionMin: parseInt(configMap.get('gpu.idle.completion') || '10', 10),
    gpuIdleOcrMin: parseInt(configMap.get('gpu.idle.ocr') || '5', 10),
    gpuIdleRerankerMin: parseInt(configMap.get('gpu.idle.reranker') || '5', 10),
    gpuIdleRlmMin: parseInt(configMap.get('gpu.idle.rlm') || '10', 10),
    // Per-model minimum online instances
    gpuMinEmbedding: parseInt(configMap.get('gpu.min.embedding') || '0', 10),
    gpuMinCodeEmbedding: parseInt(configMap.get('gpu.min.code-embedding') || '0', 10),
    gpuMinCompletion: parseInt(configMap.get('gpu.min.completion') || '0', 10),
    gpuMinOcr: parseInt(configMap.get('gpu.min.ocr') || '0', 10),
    gpuMinReranker: parseInt(configMap.get('gpu.min.reranker') || '0', 10),
    gpuMinRlm: parseInt(configMap.get('gpu.min.rlm') || '0', 10),
    // Per-model vLLM gpu-memory-utilization (undefined when unset → template default)
    gpuMemUtilReranker: configMap.has('gpu.memUtil.reranker') ? parseFloat(configMap.get('gpu.memUtil.reranker')!) : undefined,
    gpuMemUtilRlm: configMap.has('gpu.memUtil.rlm') ? parseFloat(configMap.get('gpu.memUtil.rlm')!) : undefined,
    // Registered sidecars
    gpuSidecars: configMap.get('gpu.sidecars') || '[]',
    masterUrl: configMap.get('master.url') || process.env.SOUND_SUITE_MASTER_URL || '',
    // GPU orchestrator
    gpuMode: (configMap.get('gpu.mode') as any) || 'searching',
    gpuAutoManage: configMap.get('gpu.autoManage') === 'true',
    // Per-role "Use Orchestrator" toggles — backward compat: if key not set but gpuAutoManage is true, default to true
    embeddingUseOrchestrator: configMap.has('embedding.useOrchestrator')
      ? configMap.get('embedding.useOrchestrator') === 'true'
      : configMap.get('gpu.autoManage') === 'true',
    completionUseOrchestrator: configMap.has('ai.completionUseOrchestrator')
      ? configMap.get('ai.completionUseOrchestrator') === 'true'
      : configMap.get('gpu.autoManage') === 'true',
    ocrUseOrchestrator: configMap.has('pipeline.ocrUseOrchestrator')
      ? configMap.get('pipeline.ocrUseOrchestrator') === 'true'
      : configMap.get('gpu.autoManage') === 'true',
    rerankUseOrchestrator: configMap.has('rerank.useOrchestrator')
      ? configMap.get('rerank.useOrchestrator') === 'true'
      : configMap.get('gpu.autoManage') === 'true',
  };
}

// ---------------------------------------------------------------------------
// Read-side secret masking (v6 §4)
// ---------------------------------------------------------------------------

/**
 * The `AppConfig` fields that hold a provider credential. `getConfig()` still
 * returns them — every server-side consumer (`ai-provider.ts`, the embedding
 * providers, the rerank client) reads the real value from here. Only the HTTP
 * read paths mask, via `toPublicConfig()`.
 */
export const API_KEY_FIELDS = [
  'openRouterApiKey',
  'openRouterSandboxApiKey',
  'openaiApiKey',
  'claudeApiKey',
  'geminiApiKey',
  'groqApiKey',
  'grokApiKey',
] as const satisfies readonly (keyof AppConfig)[];

export type ApiKeyField = (typeof API_KEY_FIELDS)[number];

/** Provider label each key field belongs to — mirrors `/api/admin/ai-keys`. */
export const API_KEY_FIELD_PROVIDER: Record<ApiKeyField, string> = {
  openRouterApiKey: 'openrouter',
  openRouterSandboxApiKey: 'openrouter-sandbox',
  openaiApiKey: 'openai',
  claudeApiKey: 'anthropic',
  geminiApiKey: 'gemini',
  groqApiKey: 'groq',
  grokApiKey: 'grok',
};

export interface MaskedKey {
  configured: boolean;
  /** Last four characters, for "is this the key I think it is?". Absent when unconfigured. */
  last4?: string;
}

/** `AppConfig` with every credential field removed and summarised instead. */
export type PublicConfig = Omit<AppConfig, ApiKeyField> & {
  /** Keyed by provider (`openai`, `anthropic`, …), like `/api/admin/ai-keys`. */
  apiKeys: Record<string, MaskedKey>;
};

function maskKey(value: string | undefined): MaskedKey {
  if (typeof value !== 'string' || value.length === 0) return { configured: false };
  return { configured: true, last4: value.slice(-4) };
}

/**
 * Strip credentials from a config object for anything that crosses HTTP.
 *
 * The key fields are **removed**, not replaced with a placeholder: the admin
 * panels round-trip the GET body straight back into `POST /api/config`
 * (`admin-ai-services.tsx` does `{ ...cfg, ...patch }`), so any value left in
 * `openaiApiKey` would be written back over the real key. Absent fields hit
 * `updateConfig`'s `!== undefined` guard and leave the stored row alone.
 */
export function toPublicConfig(config: AppConfig): PublicConfig {
  const out = { ...config } as AppConfig & { apiKeys?: Record<string, MaskedKey> };
  const apiKeys: Record<string, MaskedKey> = {};
  for (const field of API_KEY_FIELDS) {
    apiKeys[API_KEY_FIELD_PROVIDER[field]] = maskKey(config[field]);
    delete (out as Partial<AppConfig>)[field];
  }
  out.apiKeys = apiKeys;
  return out as PublicConfig;
}

/** Convenience: `getConfig()` + `toPublicConfig()`. */
export async function getPublicConfig(): Promise<PublicConfig> {
  return toPublicConfig(await getConfig());
}

/**
 * Config-table rows that must never be returned over HTTP by the single-key
 * read (`GET /api/config?key=…`).
 *
 * `mcp.apiKeys` is the important one and the reason this is not a hand-written
 * list alone: it holds the credential that satisfies the guard above, so
 * leaking it defeats every gate on the server. The pattern catches it
 * (`apiKey` matches case-insensitively) along with `cloudflare.apiKey` and the
 * five provider rows; the explicit set is the belt to the pattern's braces.
 */
const SECRET_CONFIG_KEYS = new Set([
  'openrouter.apiKey',
  'openrouter.sandboxApiKey',
  'embedding.openaiApiKey',
  'embedding.claudeApiKey',
  'ai.geminiApiKey',
  'ai.groqApiKey',
  'ai.grokApiKey',
  'cloudflare.apiKey',
  'mcp.apiKeys',
]);

const SECRET_CONFIG_KEY_PATTERN = /api[-_]?key|secret|token|password|passphrase|credential/i;

export function isSecretConfigKey(key: string): boolean {
  return SECRET_CONFIG_KEYS.has(key) || SECRET_CONFIG_KEY_PATTERN.test(key);
}

// --- Per-sidecar idle timeout overrides ---

export type SidecarIdleTimeouts = { embedding?: number; completion?: number; ocr?: number; reranker?: number };

/** Derive a stable DB key segment from a sidecar URL. */
function sidecarIdFromUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

/** Get effective idle timeouts for a specific sidecar (per-sidecar overrides + global fallback). */
export async function getSidecarIdleTimeouts(sidecarUrl: string): Promise<SidecarIdleTimeouts> {
  const id = sidecarIdFromUrl(sidecarUrl);
  const configs = await prisma.config.findMany({
    where: { key: { startsWith: `gpu.idle.sidecar.${id}.` } },
  });
  const overrides: Record<string, number> = {};
  for (const c of configs) {
    const role = c.key.split('.').pop()!;
    overrides[role] = parseInt(c.value, 10);
  }
  return overrides;
}

/** Save per-sidecar idle timeout overrides. Only saves defined keys. */
export async function setSidecarIdleTimeouts(sidecarUrl: string, timeouts: SidecarIdleTimeouts): Promise<void> {
  const id = sidecarIdFromUrl(sidecarUrl);
  const ops = Object.entries(timeouts)
    .filter(([, v]) => v !== undefined)
    .map(([role, val]) =>
      prisma.config.upsert({
        where: { key: `gpu.idle.sidecar.${id}.${role}` },
        update: { value: String(val), updatedAt: new Date() },
        create: { key: `gpu.idle.sidecar.${id}.${role}`, value: String(val) },
      })
    );
  await Promise.all(ops);
}

/** Clear all per-sidecar idle timeout overrides (reset to global). */
export async function clearSidecarIdleTimeouts(sidecarUrl: string): Promise<void> {
  const id = sidecarIdFromUrl(sidecarUrl);
  await prisma.config.deleteMany({ where: { key: { startsWith: `gpu.idle.sidecar.${id}.` } } });
}

/** Get per-sidecar overrides for all given sidecar URLs. */
export async function getAllSidecarIdleTimeouts(sidecarUrls: string[]): Promise<Record<string, SidecarIdleTimeouts>> {
  const result: Record<string, SidecarIdleTimeouts> = {};
  const allConfigs = await prisma.config.findMany({
    where: { key: { startsWith: 'gpu.idle.sidecar.' } },
  });
  for (const url of sidecarUrls) {
    const id = sidecarIdFromUrl(url);
    const prefix = `gpu.idle.sidecar.${id}.`;
    const overrides: Record<string, number> = {};
    for (const c of allConfigs) {
      if (c.key.startsWith(prefix)) {
        const role = c.key.slice(prefix.length);
        overrides[role] = parseInt(c.value, 10);
      }
    }
    if (Object.keys(overrides).length > 0) {
      result[url] = overrides;
    }
  }
  return result;
}

/**
 * Update a configuration value
 */
export async function setConfigValue(key: string, value: string): Promise<void> {
  await prisma.config.upsert({
    where: { key },
    update: { value, updatedAt: new Date() },
    create: { key, value },
  });
}

/**
 * Update multiple configuration values
 */
export async function updateConfig(config: Partial<AppConfig>): Promise<void> {
  const updates: Array<{ key: string; value: string }> = [];
  
  if (config.embeddingProvider) {
    updates.push({ key: 'embedding.provider', value: config.embeddingProvider });
  }
  
  if (config.embeddingModel) {
    updates.push({ key: 'embedding.model', value: config.embeddingModel });
  }
  
  if (config.openaiApiKey !== undefined) {
    updates.push({ key: 'embedding.openaiApiKey', value: config.openaiApiKey });
  }

  if (config.openRouterApiKey !== undefined) {
    updates.push({ key: 'openrouter.apiKey', value: config.openRouterApiKey });
  }
  if (config.openRouterSandboxApiKey !== undefined) {
    updates.push({ key: 'openrouter.sandboxApiKey', value: config.openRouterSandboxApiKey });
  }
  if (config.openRouterEnabled !== undefined) {
    updates.push({ key: 'openrouter.enabled', value: String(config.openRouterEnabled) });
  }
  if (config.openRouterEmbeddingModel !== undefined) {
    updates.push({ key: 'openrouter.embeddingModel', value: config.openRouterEmbeddingModel });
  }
  if (config.openRouterCodeEmbeddingModel !== undefined) {
    updates.push({ key: 'openrouter.codeEmbeddingModel', value: config.openRouterCodeEmbeddingModel });
  }
  if (config.openRouterRerankModel !== undefined) {
    updates.push({ key: 'openrouter.rerankModel', value: config.openRouterRerankModel });
  }
  if (config.openRouterChatModel !== undefined) {
    updates.push({ key: 'openrouter.chatModel', value: config.openRouterChatModel });
  }
  if (config.openRouterMaxConcurrency !== undefined) {
    updates.push({ key: 'openrouter.maxConcurrency', value: String(config.openRouterMaxConcurrency) });
  }
  if (config.openRouterWorkers !== undefined) {
    updates.push({ key: 'openrouter.workers', value: String(clampWorkerCount(config.openRouterWorkers)) });
  }
  if (config.openRouterDailyCapUsd !== undefined) {
    updates.push({ key: 'openrouter.dailyCapUsd', value: JSON.stringify(config.openRouterDailyCapUsd) });
  }
  if (config.virtualInferenceModeEmbedding !== undefined) {
    updates.push({ key: 'virtualInference.mode.embedding', value: config.virtualInferenceModeEmbedding });
  }
  if (config.virtualInferenceModeCodeEmbedding !== undefined) {
    updates.push({ key: 'virtualInference.mode.code-embedding', value: config.virtualInferenceModeCodeEmbedding });
  }
  if (config.virtualInferenceModeReranker !== undefined) {
    updates.push({ key: 'virtualInference.mode.reranker', value: config.virtualInferenceModeReranker });
  }
  if (config.virtualInferenceModeCompletion !== undefined) {
    updates.push({ key: 'virtualInference.mode.completion', value: config.virtualInferenceModeCompletion });
  }
  if (config.virtualInferenceModeRlm !== undefined) {
    updates.push({ key: 'virtualInference.mode.rlm', value: config.virtualInferenceModeRlm });
  }

  if (config.claudeApiKey !== undefined) {
    updates.push({ key: 'embedding.claudeApiKey', value: config.claudeApiKey });
  }

  if (config.geminiApiKey !== undefined) {
    updates.push({ key: 'ai.geminiApiKey', value: config.geminiApiKey });
  }

  if (config.groqApiKey !== undefined) {
    updates.push({ key: 'ai.groqApiKey', value: config.groqApiKey });
  }

  if (config.grokApiKey !== undefined) {
    updates.push({ key: 'ai.grokApiKey', value: config.grokApiKey });
  }

  if (config.ollamaHost !== undefined) {
    updates.push({ key: 'embedding.ollamaHost', value: config.ollamaHost });
  }

  if (config.ollamaModel !== undefined) {
    updates.push({ key: 'embedding.ollamaModel', value: config.ollamaModel });
  }

  if (config.codeOllamaModel !== undefined) {
    updates.push({ key: 'embedding.codeOllamaModel', value: config.codeOllamaModel });
  }

  if (config.ollamaCompletionHost !== undefined) {
    updates.push({ key: 'ai.ollamaCompletionHost', value: config.ollamaCompletionHost });
  }

  if (config.ollamaCompletionModel !== undefined) {
    updates.push({ key: 'ai.ollamaCompletionModel', value: config.ollamaCompletionModel });
  }

  if (config.ollamaDecomposeModel !== undefined) {
    updates.push({ key: 'ai.ollamaDecomposeModel', value: config.ollamaDecomposeModel });
  }

  if (config.ollamaOutlineModel !== undefined) {
    updates.push({ key: 'ai.ollamaOutlineModel', value: config.ollamaOutlineModel });
  }

  if (config.rlmModel !== undefined) {
    updates.push({ key: 'rlm.model', value: config.rlmModel });
  }
  if (config.rlmQuant !== undefined) {
    updates.push({ key: 'rlm.quant', value: config.rlmQuant });
  }
  if (config.rlmMaxContext !== undefined) {
    updates.push({ key: 'rlm.maxContext', value: String(config.rlmMaxContext) });
  }
  if (config.rlmSandboxModel !== undefined) {
    updates.push({ key: 'rlm.sandboxModel', value: config.rlmSandboxModel });
  }

  // AI Services — primary/fallback selection
  if (config.aiPrimaryProvider !== undefined) {
    updates.push({ key: 'ai.primaryProvider', value: config.aiPrimaryProvider });
  }
  if (config.aiPrimaryModel !== undefined) {
    updates.push({ key: 'ai.primaryModel', value: config.aiPrimaryModel });
  }
  if (config.cacheTtl !== undefined) {
    updates.push({ key: 'ai.cacheTtl', value: config.cacheTtl });
  }
  if (config.aiFallbackEnabled !== undefined) {
    updates.push({ key: 'ai.fallbackEnabled', value: String(config.aiFallbackEnabled) });
  }
  if (config.aiFallbackProvider !== undefined) {
    updates.push({ key: 'ai.fallbackProvider', value: config.aiFallbackProvider });
  }
  if (config.aiFallbackModel !== undefined) {
    updates.push({ key: 'ai.fallbackModel', value: config.aiFallbackModel });
  }

  if (config.enableDocumentSummary !== undefined) {
    updates.push({ key: 'embedding.enableDocumentSummary', value: String(config.enableDocumentSummary) });
  }

  if (config.workerPoolSize !== undefined) {
    updates.push({ key: 'workers.poolSize', value: String(config.workerPoolSize) });
  }

  if (config.minUiWorkers !== undefined) {
    updates.push({ key: 'workers.minUi', value: String(config.minUiWorkers) });
  }

  if (config.minBgWorkers !== undefined) {
    updates.push({ key: 'workers.minBg', value: String(config.minBgWorkers) });
  }

  if (config.pidKp !== undefined) {
    updates.push({ key: 'workers.pidKp', value: String(config.pidKp) });
  }

  if (config.pidKi !== undefined) {
    updates.push({ key: 'workers.pidKi', value: String(config.pidKi) });
  }

  if (config.pidKd !== undefined) {
    updates.push({ key: 'workers.pidKd', value: String(config.pidKd) });
  }

  if (config.maxParsingWorkers !== undefined) {
    updates.push({ key: 'parsing.maxWorkerCount', value: String(config.maxParsingWorkers) });
  }

  if (config.ocrProvider !== undefined) {
    updates.push({ key: 'pipeline.ocrProvider', value: config.ocrProvider });
  }

  if (config.ocrOllamaHost !== undefined) {
    updates.push({ key: 'pipeline.ocrOllamaHost', value: config.ocrOllamaHost });
  }

  if (config.ocrOllamaModel !== undefined) {
    updates.push({ key: 'pipeline.ocrOllamaModel', value: config.ocrOllamaModel });
  }

  // Reranking settings
  if (config.rerankEnabled !== undefined) {
    updates.push({ key: 'rerank.enabled', value: String(config.rerankEnabled) });
  }
  if (config.rerankProvider !== undefined) {
    updates.push({ key: 'rerank.provider', value: config.rerankProvider });
  }
  if (config.rerankModel !== undefined) {
    updates.push({ key: 'rerank.model', value: config.rerankModel });
  }
  if (config.rerankHost !== undefined) {
    updates.push({ key: 'rerank.host', value: config.rerankHost });
  }
  if (config.rerankTopN !== undefined) {
    updates.push({ key: 'rerank.topN', value: String(config.rerankTopN) });
  }
  if (config.rerankAutoManage !== undefined) {
    updates.push({ key: 'rerank.autoManage', value: String(config.rerankAutoManage) });
  }
  if (config.rerankIdleTimeoutMin !== undefined) {
    updates.push({ key: 'rerank.idleTimeoutMin', value: String(config.rerankIdleTimeoutMin) });
  }
  if (config.rerankScoreValidation !== undefined) {
    updates.push({ key: 'rerank.scoreValidation', value: String(config.rerankScoreValidation) });
  }
  if (config.rerankFallbackModel !== undefined) {
    updates.push({ key: 'rerank.fallbackModel', value: config.rerankFallbackModel });
  }
  if (config.rerankTimeoutMs !== undefined) {
    updates.push({ key: 'rerank.timeoutMs', value: String(config.rerankTimeoutMs) });
  }
  if (config.rerankInteractiveTimeoutMs !== undefined) {
    updates.push({ key: 'rerank.interactiveTimeoutMs', value: String(config.rerankInteractiveTimeoutMs) });
  }
  if (config.rerankEnforceEager !== undefined) {
    updates.push({ key: 'rerank.enforceEager', value: String(config.rerankEnforceEager) });
  }
  if (config.rerankMaxDocChars !== undefined) {
    updates.push({ key: 'rerank.maxDocChars', value: String(config.rerankMaxDocChars) });
  }
  if (config.rerankPoolSize !== undefined) {
    updates.push({ key: 'rerank.poolSize', value: String(config.rerankPoolSize) });
  }
  if (config.fusionRrfK !== undefined) {
    updates.push({ key: 'fusion.rrfK', value: String(config.fusionRrfK) });
  }
  if (config.fusionSoftBoost !== undefined) {
    updates.push({ key: 'fusion.softBoost', value: String(config.fusionSoftBoost) });
  }

  // Per-model GPU idle timeouts
  if (config.gpuIdleEmbeddingMin !== undefined) {
    updates.push({ key: 'gpu.idle.embedding', value: String(config.gpuIdleEmbeddingMin) });
  }
  if (config.gpuIdleCompletionMin !== undefined) {
    updates.push({ key: 'gpu.idle.completion', value: String(config.gpuIdleCompletionMin) });
  }
  if (config.gpuIdleOcrMin !== undefined) {
    updates.push({ key: 'gpu.idle.ocr', value: String(config.gpuIdleOcrMin) });
  }
  if (config.gpuIdleRerankerMin !== undefined) {
    updates.push({ key: 'gpu.idle.reranker', value: String(config.gpuIdleRerankerMin) });
  }
  if (config.gpuIdleRlmMin !== undefined) {
    updates.push({ key: 'gpu.idle.rlm', value: String(config.gpuIdleRlmMin) });
  }
  // Per-model minimum online instances
  if (config.gpuMinEmbedding !== undefined) {
    updates.push({ key: 'gpu.min.embedding', value: String(config.gpuMinEmbedding) });
  }
  if (config.gpuMinCompletion !== undefined) {
    updates.push({ key: 'gpu.min.completion', value: String(config.gpuMinCompletion) });
  }
  if (config.gpuMinOcr !== undefined) {
    updates.push({ key: 'gpu.min.ocr', value: String(config.gpuMinOcr) });
  }
  if (config.gpuMinReranker !== undefined) {
    updates.push({ key: 'gpu.min.reranker', value: String(config.gpuMinReranker) });
  }
  if (config.gpuMinRlm !== undefined) {
    updates.push({ key: 'gpu.min.rlm', value: String(config.gpuMinRlm) });
  }
  // Per-model vLLM gpu-memory-utilization
  if (config.gpuMemUtilReranker !== undefined) {
    updates.push({ key: 'gpu.memUtil.reranker', value: String(config.gpuMemUtilReranker) });
  }
  if (config.gpuMemUtilRlm !== undefined) {
    updates.push({ key: 'gpu.memUtil.rlm', value: String(config.gpuMemUtilRlm) });
  }
  if (config.gpuSidecars !== undefined) {
    updates.push({ key: 'gpu.sidecars', value: config.gpuSidecars });
  }
  if (config.masterUrl !== undefined) {
    updates.push({ key: 'master.url', value: config.masterUrl });
  }
  if (config.gpuMode !== undefined) {
    updates.push({ key: 'gpu.mode', value: config.gpuMode });
  }
  if (config.gpuAutoManage !== undefined) {
    updates.push({ key: 'gpu.autoManage', value: String(config.gpuAutoManage) });
  }
  // Per-role "Use Orchestrator" toggles
  if (config.embeddingUseOrchestrator !== undefined) {
    updates.push({ key: 'embedding.useOrchestrator', value: String(config.embeddingUseOrchestrator) });
  }
  if (config.completionUseOrchestrator !== undefined) {
    updates.push({ key: 'ai.completionUseOrchestrator', value: String(config.completionUseOrchestrator) });
  }
  if (config.ocrUseOrchestrator !== undefined) {
    updates.push({ key: 'pipeline.ocrUseOrchestrator', value: String(config.ocrUseOrchestrator) });
  }
  if (config.rerankUseOrchestrator !== undefined) {
    updates.push({ key: 'rerank.useOrchestrator', value: String(config.rerankUseOrchestrator) });
  }

  // Draft settings
  if (config.draftPageSize !== undefined) {
    updates.push({ key: 'draft.pageSize', value: config.draftPageSize });
  }
  if (config.draftMarginTop !== undefined) {
    updates.push({ key: 'draft.marginTop', value: String(config.draftMarginTop) });
  }
  if (config.draftMarginBottom !== undefined) {
    updates.push({ key: 'draft.marginBottom', value: String(config.draftMarginBottom) });
  }
  if (config.draftMarginLeft !== undefined) {
    updates.push({ key: 'draft.marginLeft', value: String(config.draftMarginLeft) });
  }
  if (config.draftMarginRight !== undefined) {
    updates.push({ key: 'draft.marginRight', value: String(config.draftMarginRight) });
  }
  // Draft style defaults
  if (config.draftDefaultFont !== undefined) {
    updates.push({ key: 'draft.defaultFont', value: config.draftDefaultFont });
  }
  if (config.draftDefaultFontSize !== undefined) {
    updates.push({ key: 'draft.defaultFontSize', value: config.draftDefaultFontSize });
  }
  if (config.draftH1Size !== undefined) {
    updates.push({ key: 'draft.h1Size', value: config.draftH1Size });
  }
  if (config.draftH2Size !== undefined) {
    updates.push({ key: 'draft.h2Size', value: config.draftH2Size });
  }
  if (config.draftH3Size !== undefined) {
    updates.push({ key: 'draft.h3Size', value: config.draftH3Size });
  }
  if (config.draftH4Size !== undefined) {
    updates.push({ key: 'draft.h4Size', value: config.draftH4Size });
  }
  if (config.draftH5Size !== undefined) {
    updates.push({ key: 'draft.h5Size', value: config.draftH5Size });
  }
  if (config.draftLineSpacing !== undefined) {
    updates.push({ key: 'draft.lineSpacing', value: config.draftLineSpacing });
  }
  if (config.draftParagraphSpacing !== undefined) {
    updates.push({ key: 'draft.paragraphSpacing', value: config.draftParagraphSpacing });
  }

  // Execute all updates
  await Promise.all(
    updates.map(({ key, value }) => setConfigValue(key, value))
  );
}

/**
 * Get model download status for all models
 */
export async function getModelDownloadStatus(): Promise<ModelDownloadInfo[]> {
  const downloads = await prisma.modelDownload.findMany();
  
  return downloads.map(d => ({
    modelName: d.modelName,
    provider: d.provider,
    status: d.status as any,
    downloadProgress: d.downloadProgress,
    sizeBytes: d.sizeBytes || undefined,
    downloadedAt: d.downloadedAt || undefined,
    errorMessage: d.errorMessage || undefined,
  }));
}

/**
 * Update model download status
 */
export async function updateModelDownloadStatus(
  modelName: string,
  provider: string,
  status: 'not_downloaded' | 'downloading' | 'downloaded' | 'error',
  progress: number = 0,
  sizeBytes?: bigint,
  errorMessage?: string
): Promise<void> {
  await prisma.modelDownload.upsert({
    where: { modelName },
    update: {
      status,
      downloadProgress: progress,
      sizeBytes: sizeBytes !== undefined ? sizeBytes : null,
      errorMessage: errorMessage !== undefined ? errorMessage : null,
      downloadedAt: status === 'downloaded' ? new Date() : null,
      updatedAt: new Date(),
    },
    create: {
      modelName,
      provider,
      status,
      downloadProgress: progress,
      sizeBytes: sizeBytes !== undefined ? sizeBytes : null,
      errorMessage: errorMessage !== undefined ? errorMessage : null,
      downloadedAt: status === 'downloaded' ? new Date() : null,
    },
  });
}

/**
 * Get download status for a specific model
 */
export async function getModelDownload(modelName: string): Promise<ModelDownloadInfo | null> {
  const download = await prisma.modelDownload.findUnique({
    where: { modelName },
  });
  
  if (!download) {
    return null;
  }
  
  return {
    modelName: download.modelName,
    provider: download.provider,
    status: download.status as any,
    downloadProgress: download.downloadProgress,
    sizeBytes: download.sizeBytes || undefined,
    downloadedAt: download.downloadedAt || undefined,
    errorMessage: download.errorMessage || undefined,
  };
}
