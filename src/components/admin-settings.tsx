'use client';

/**
 * Admin Settings Component
 * 
 * Provides UI for configuring embedding providers, models, and API keys.
 * Includes model download management for transformers.js models.
 * 
 * Requirements: 18.1, 18.3, 18.4, 18.5, 18.9, 18.10, 18.11, 18.12, 18.13, 18.14, 18.15, 18.16
 */

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { PublicConfig, ModelDownloadInfo } from '@/lib/db/config';
import { OPENROUTER_EMBEDDING_MODELS } from '@/lib/openrouter/models';

interface AdminSettingsProps {
  initialConfig: PublicConfig;
  initialModelDownloads: ModelDownloadInfo[];
}

// Available models for each provider
const PROVIDER_MODELS: Record<string, Array<{ name: string; label: string; size: number }>> = {
  transformers: [
    { name: 'Xenova/all-MiniLM-L6-v2', label: 'all-MiniLM-L6-v2 (384 dims, ~90MB)', size: 90 * 1024 * 1024 },
    { name: 'Xenova/all-mpnet-base-v2', label: 'all-mpnet-base-v2 (768 dims, ~420MB)', size: 420 * 1024 * 1024 },
  ],
  openai: [
    { name: 'text-embedding-3-small', label: 'text-embedding-3-small (1536 dims)', size: 0 },
    { name: 'text-embedding-3-large', label: 'text-embedding-3-large (3072 dims)', size: 0 },
    { name: 'text-embedding-ada-002', label: 'text-embedding-ada-002 (1536 dims)', size: 0 },
  ],
  claude: [
    { name: 'claude-3-opus-20240229', label: 'Claude 3 Opus', size: 0 },
    { name: 'claude-3-sonnet-20240229', label: 'Claude 3 Sonnet', size: 0 },
    { name: 'claude-3-haiku-20240307', label: 'Claude 3 Haiku', size: 0 },
  ],
  ollama: [
    { name: 'qwen3-embedding:0.6b', label: 'Qwen3 Embedding 0.6B — Q8_0 (1024 dims, 32K context) — Best for Legal', size: 639 * 1024 * 1024 },
    { name: 'qwen3-embedding:0.6b-fp16', label: 'Qwen3 Embedding 0.6B — fp16 (1024 dims, highest precision)', size: 1200 * 1024 * 1024 },
    { name: 'qwen3-embedding:4b', label: 'Qwen3 Embedding 4B — Q4_K_M (2560 dims, 32K context) — Highest Quality', size: 2500 * 1024 * 1024 },
    { name: 'qwen3-embedding:4b-q8_0', label: 'Qwen3 Embedding 4B — Q8_0 (2560 dims, nearer full precision)', size: 4300 * 1024 * 1024 },
    { name: 'qwen3-embedding:4b-fp16', label: 'Qwen3 Embedding 4B — fp16 (2560 dims, matches hosted providers)', size: 8000 * 1024 * 1024 },
    { name: 'qwen3-embedding:8b', label: 'Qwen3 Embedding 8B (4096 dims, 32K context) — #1 MTEB (MLEB: 85.0, ~5GB)', size: 5000 * 1024 * 1024 },
    { name: 'qwen3-embedding:8b-fp16', label: 'Qwen3 Embedding 8B — fp16 (4096 dims, matches hosted providers)', size: 16000 * 1024 * 1024 },
    { name: 'nomic-embed-text', label: 'nomic-embed-text (768 dims, 8K context)', size: 274 * 1024 * 1024 },
    { name: 'snowflake-arctic-embed2', label: 'snowflake-arctic-embed2 (1024 dims, 8K context)', size: 1200 * 1024 * 1024 },
    { name: 'bge-m3', label: 'bge-m3 (1024 dims, 8K context, multilingual)', size: 1200 * 1024 * 1024 },
    { name: 'all-minilm', label: 'all-minilm (384 dims, lightweight)', size: 46 * 1024 * 1024 },
  ],
  // Hosted. Saving this provider also writes `openRouterEmbeddingModel`, the
  // field the pipeline reads for OpenRouter.
  openrouter: OPENROUTER_EMBEDDING_MODELS.map((m) => ({
    name: m.id,
    label: `${m.label} (${m.dims} dims, $${m.pricePerMTokens}/M tokens)`,
    size: 0,
  })),
};

type EmbeddingProviderId = 'transformers' | 'openai' | 'claude' | 'ollama' | 'openrouter';

// Code-aware embedding models for the ss-code-embedding role. Separate from
// the text embedding models above — used for agent/code search. Ollama only.
const CODE_EMBEDDING_MODELS: Array<{
  name: string;
  label: string;
  size: number;
  dims: number;
  /** One-line description shown once the model is selected. */
  about: string;
}> = [
  { name: 'hf.co/jinaai/jina-code-embeddings-1.5b-GGUF:Q8_0', label: 'Jina Code Embeddings 1.5B — Q8_0 (1536 dims, code-aware)', size: 1650 * 1024 * 1024, dims: 1536, about: 'Code-aware embeddings (Qwen2.5-Coder-1.5B base, last-token pooling)' },
  { name: 'hf.co/jinaai/jina-code-embeddings-1.5b-GGUF:F16', label: 'Jina Code Embeddings 1.5B — F16 (1536 dims, highest precision)', size: 3090 * 1024 * 1024, dims: 1536, about: 'Code-aware embeddings (Qwen2.5-Coder-1.5B base, last-token pooling, F16 weights)' },
  { name: 'hf.co/jinaai/jina-code-embeddings-0.5b-GGUF:Q8_0', label: 'Jina Code Embeddings 0.5B — Q8_0 (896 dims, lighter)', size: 600 * 1024 * 1024, dims: 896, about: 'Code-aware embeddings (Qwen2.5-Coder-0.5B base, last-token pooling)' },
  { name: 'qwen3-embedding:0.6b', label: 'Qwen3 Embedding 0.6B (0.6B params, 1024 dims, 32K context)', size: 639 * 1024 * 1024, dims: 1024, about: 'General-purpose Qwen3 embedding, 0.6B parameters, 1024 dims' },
  { name: 'qwen3-embedding:4b', label: 'Qwen3 Embedding 4B — Q4_K_M (4B params, 2560 dims, 32K context)', size: 2500 * 1024 * 1024, dims: 2560, about: 'General-purpose Qwen3 embedding, 4B parameters, 2560 dims. 4-bit weights: fastest and smallest, but its vectors do NOT match a full-precision server of the same model (measured cosine 0.976 against OpenRouter/DeepInfra), so the two cannot share one index.' },
  { name: 'qwen3-embedding:4b-q8_0', label: 'Qwen3 Embedding 4B — Q8_0 (2560 dims, closer to full precision)', size: 4300 * 1024 * 1024, dims: 2560, about: '8-bit weights. Middle ground: nearer a full-precision server than Q4_K_M, still smaller and faster than fp16. Verify the cosine against your hosted provider before relying on them sharing an index.' },
  { name: 'qwen3-embedding:4b-fp16', label: 'Qwen3 Embedding 4B — fp16 (2560 dims, matches hosted providers)', size: 8000 * 1024 * 1024, dims: 2560, about: 'Full 16-bit weights — the same arithmetic hosted providers run, so its vectors can share an index with OpenRouter/DeepInfra. Costs ~8GB VRAM and is SLOWER than Q4_K_M (embedding is prefill-bound, so 4x the weight bytes means fewer texts/sec). Same 2560 dims, but switching precision still invalidates every existing vector — plan a full re-index.' },
  { name: 'qwen3-embedding:8b', label: 'Qwen3 Embedding 8B (8B params, 4096 dims, 32K context)', size: 5000 * 1024 * 1024, dims: 4096, about: 'General-purpose Qwen3 embedding, 8B parameters, 4096 dims' },
];

export default function AdminSettings({ initialConfig, initialModelDownloads }: AdminSettingsProps) {
  const [config, setConfig] = useState<PublicConfig & { openaiApiKey?: string; claudeApiKey?: string }>(initialConfig);
  const [modelDownloads, setModelDownloads] = useState<ModelDownloadInfo[]>(initialModelDownloads);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showModelChangeWarning, setShowModelChangeWarning] = useState(false);
  const [originalModel, setOriginalModel] = useState(initialConfig.embeddingModel);

  // Get available models for current provider
  const availableModels = PROVIDER_MODELS[config.embeddingProvider] || [];

  // Check if API key is required
  const requiresApiKey = config.embeddingProvider === 'openai' || config.embeddingProvider === 'claude';
  // Masked summary of the stored credential — `{ configured, last4? }`, keyed
  // by provider exactly like /api/admin/ai-keys. The value itself never
  // reaches the client.
  const storedKey =
    config.apiKeys?.[config.embeddingProvider === 'openai' ? 'openai' : 'anthropic'] ??
    { configured: false };
  const requiresOllamaHost = config.embeddingProvider === 'ollama';

  // Handle provider change
  const handleProviderChange = (provider: EmbeddingProviderId) => {
    const newModels = PROVIDER_MODELS[provider];
    // OpenRouter: start from the model the OpenRouter page already chose.
    const keepOpenRouterModel =
      provider === 'openrouter' && newModels.some((m) => m.name === config.openRouterEmbeddingModel);
    const defaultModel = keepOpenRouterModel
      ? (config.openRouterEmbeddingModel as string)
      : newModels[0]?.name || '';
    
    setConfig({
      ...config,
      embeddingProvider: provider,
      embeddingModel: defaultModel,
      // Keep ollamaModel in sync when switching to ollama
      ...(provider === 'ollama' ? { ollamaModel: defaultModel } : {}),
    });
    
    // Show warning if changing from original model
    if (defaultModel !== originalModel) {
      setShowModelChangeWarning(true);
    }
  };

  // Handle model change
  const handleModelChange = (model: string) => {
    setConfig({
      ...config,
      embeddingModel: model,
      // Keep ollamaModel in sync when provider is ollama
      ...(config.embeddingProvider === 'ollama' ? { ollamaModel: model } : {}),
    });
    
    // Show warning if changing from original model
    if (model !== originalModel) {
      setShowModelChangeWarning(true);
    } else {
      setShowModelChangeWarning(false);
    }
  };

  // Handle save
  const handleSave = async () => {
    setSaving(true);
    setSaveMessage(null);

    try {
      const response = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to save configuration');
      }

      setSaveMessage({ type: 'success', text: 'Configuration saved successfully!' });
      setOriginalModel(config.embeddingModel);
      setShowModelChangeWarning(false);
    } catch (error: any) {
      setSaveMessage({ type: 'error', text: error.message });
    } finally {
      setSaving(false);
    }
  };

  // Handle model download
  const handleDownloadModel = async (modelName: string) => {
    try {
      const response = await fetch('/api/models/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelName }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to start download');
      }

      // Start polling for progress
      pollDownloadProgress(modelName);
    } catch (error: any) {
      setSaveMessage({ type: 'error', text: error.message });
    }
  };

  // Handle model deletion
  const handleDeleteModel = async (modelName: string) => {
    if (!confirm(`Are you sure you want to delete ${modelName}? This will free up disk space.`)) {
      return;
    }

    try {
      const response = await fetch('/api/models/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelName }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to delete model');
      }

      // Refresh model downloads
      const statusResponse = await fetch('/api/models/status');
      const downloads = await statusResponse.json();
      setModelDownloads(downloads);

      setSaveMessage({ type: 'success', text: 'Model deleted successfully!' });
    } catch (error: any) {
      setSaveMessage({ type: 'error', text: error.message });
    }
  };

  // Poll for download progress
  const pollDownloadProgress = (modelName: string) => {
    const interval = setInterval(async () => {
      try {
        const response = await fetch('/api/models/status');
        const downloads = await response.json();
        setModelDownloads(downloads);

        // Check if download is complete or failed
        const download = downloads.find((d: ModelDownloadInfo) => d.modelName === modelName);
        if (download && (download.status === 'downloaded' || download.status === 'error')) {
          clearInterval(interval);
          
          if (download.status === 'downloaded') {
            setSaveMessage({ type: 'success', text: `Model ${modelName} downloaded successfully!` });
          } else {
            setSaveMessage({ type: 'error', text: `Failed to download ${modelName}: ${download.errorMessage}` });
          }
        }
      } catch (error) {
        clearInterval(interval);
      }
    }, 1000);
  };

  // Get download info for a model
  const getModelDownloadInfo = (modelName: string): ModelDownloadInfo | undefined => {
    return modelDownloads.find(d => d.modelName === modelName);
  };

  // Format bytes to human-readable size
  const formatBytes = (bytes: number | bigint): string => {
    const num = typeof bytes === 'bigint' ? Number(bytes) : bytes;
    if (num === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(num) / Math.log(k));
    return Math.round(num / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
  };

  return (
    <div className="space-y-8">
      {/* Save Message */}
      {saveMessage && (
        <div
          className={`p-4 rounded-md ${
            saveMessage.type === 'success'
              ? 'bg-green-50 text-green-800 border border-green-200'
              : 'bg-red-50 text-red-800 border border-red-200'
          }`}
        >
          {saveMessage.text}
        </div>
      )}

      {/* Model Change Warning */}
      {showModelChangeWarning && (
        <div className="p-4 rounded-md bg-yellow-50 text-yellow-800 border border-yellow-200">
          <div className="flex">
            <div className="flex-shrink-0">
              <svg className="h-5 w-5 text-yellow-400" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
            </div>
            <div className="ml-3">
              <h3 className="text-sm font-medium">Model Change Warning</h3>
              <p className="mt-1 text-sm">
                Changing the embedding model will require reprocessing all existing documents for consistency.
                Documents indexed with the old model may not be searchable until reprocessed.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Embedding Provider Selection */}
      <div className="bg-white shadow rounded-lg p-6">
        <h2 className="text-xl font-semibold text-gray-900 mb-4">Embedding Provider</h2>
        <p className="text-sm text-gray-600 mb-4">
          Choose how embeddings are generated for semantic search.
        </p>

        <div className="space-y-3">
          <label className="flex items-start p-4 border rounded-lg cursor-pointer hover:bg-gray-50">
            <input
              type="radio"
              name="provider"
              value="transformers"
              checked={config.embeddingProvider === 'transformers'}
              onChange={() => handleProviderChange('transformers')}
              className="mt-1 h-4 w-4 text-blue-600"
            />
            <div className="ml-3">
              <div className="font-medium text-gray-900">Transformers.js (Local)</div>
              <div className="text-sm text-gray-600">
                Run embeddings locally on your machine. No API key required. Privacy-preserving.
              </div>
            </div>
          </label>

          <label className="flex items-start p-4 border rounded-lg cursor-pointer hover:bg-gray-50">
            <input
              type="radio"
              name="provider"
              value="openai"
              checked={config.embeddingProvider === 'openai'}
              onChange={() => handleProviderChange('openai')}
              className="mt-1 h-4 w-4 text-blue-600"
            />
            <div className="ml-3">
              <div className="font-medium text-gray-900">OpenAI</div>
              <div className="text-sm text-gray-600">
                High-quality cloud-based embeddings. Requires API key and internet connection.
              </div>
            </div>
          </label>

          {/* Not offered: Anthropic has no embeddings. Shown only when an old
              setting still names it, so the user can see why and change it. */}
          {config.embeddingProvider === 'claude' && (
            <label className="flex items-start p-4 border rounded-lg cursor-pointer hover:bg-gray-50">
              <input
                type="radio"
                name="provider"
                value="claude"
                checked={config.embeddingProvider === 'claude'}
                onChange={() => handleProviderChange('claude')}
                className="mt-1 h-4 w-4 text-blue-600"
              />
              <div className="ml-3">
                <div className="font-medium text-gray-900">Claude (Anthropic)</div>
                <div className="text-sm text-gray-600">
                  Claude has no embeddings, so this choice cannot index documents. Choose another provider.
                </div>
              </div>
            </label>
          )}

          <label className="flex items-start p-4 border rounded-lg cursor-pointer hover:bg-gray-50">
            <input
              type="radio"
              name="provider"
              value="ollama"
              checked={config.embeddingProvider === 'ollama'}
              onChange={() => handleProviderChange('ollama')}
              className="mt-1 h-4 w-4 text-blue-600"
            />
            <div className="ml-3">
              <div className="font-medium text-gray-900">Ollama (GPU-Accelerated)</div>
              <div className="text-sm text-gray-600">
                Connect to a remote or local Ollama server for GPU-accelerated embeddings. No API key required.
              </div>
            </div>
          </label>

          <label className="flex items-start p-4 border rounded-lg cursor-pointer hover:bg-gray-50">
            <input
              type="radio"
              name="provider"
              value="openrouter"
              checked={config.embeddingProvider === 'openrouter'}
              onChange={() => handleProviderChange('openrouter')}
              className="mt-1 h-4 w-4 text-blue-600"
            />
            <div className="ml-3">
              <div className="font-medium text-gray-900">OpenRouter (Cloud)</div>
              <div className="text-sm text-gray-600">
                Every embedding goes to OpenRouter, for indexing and for search. No Ollama or sidecar needed.
                Uses the key and settings on the OpenRouter page.
              </div>
            </div>
          </label>
        </div>
      </div>

      {/* Model Selection */}
      <div className="bg-white shadow rounded-lg p-6">
        <h2 className="text-xl font-semibold text-gray-900 mb-4">Model Selection</h2>
        <p className="text-sm text-gray-600 mb-4">
          Choose the specific model to use for {config.embeddingProvider} embeddings.
        </p>

        <h3 className="text-base font-semibold text-gray-900 mb-2">Text embedding</h3>
        <select
          value={config.embeddingModel}
          onChange={(e) => handleModelChange(e.target.value)}
          className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          {availableModels.map((model) => (
            <option key={model.name} value={model.name}>
              {model.label}
            </option>
          ))}
        </select>

        {config.embeddingProvider === 'openrouter' && !config.openRouterEnabled && (
          <div className="mt-4 p-3 bg-yellow-50 border border-yellow-300 rounded text-sm text-yellow-800">
            OpenRouter is off. Turn it on and set its key on the{' '}
            <Link href="/admin/openrouter" className="underline">OpenRouter page</Link> first. Save will refuse until then.
          </div>
        )}

        {/* Ollama Model Install Instructions */}
        {config.embeddingProvider === 'ollama' && (
          <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-lg">
            <div className="flex gap-2 mb-2">
              <svg className="h-5 w-5 text-blue-500 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <div>
                <h4 className="text-sm font-semibold text-blue-800">Model must be installed on your Ollama server</h4>
                <p className="text-xs text-blue-700 mt-1">
                  Run this command on the machine running Ollama to install the selected embedding model:
                </p>
                <pre className="mt-2 px-3 py-2 bg-gray-900 text-green-400 text-sm rounded font-mono select-all">
                  ollama pull {config.embeddingModel}
                </pre>
                <p className="text-xs text-blue-600 mt-2">
                  {/* Match on the FAMILY, not the exact tag. The same weights
                      ship at several precisions (:4b, :4b-q8_0, :4b-fp16) and
                      an exact-equality check sent every suffixed tag into the
                      0.6B branch — describing an 8GB 2560-dim model as "1024
                      dims, ~639MB". */}
                  {config.embeddingModel.startsWith('qwen3-embedding')
                    ? config.embeddingModel.includes(':8b')
                      ? 'Top of MTEB (MLEB: 85.0). 4096 dims, 32K context. fp16 doubles the download and the RAM.'
                      : config.embeddingModel.includes(':4b')
                        ? 'Highest quality for legal docs (MLEB: 82.6). 2560 dims, 32K context. Q4_K_M ~2.5GB / Q8_0 ~4.3GB / fp16 ~8GB — higher precision is slower to run, and only fp16 shares a vector space with hosted providers.'
                        : 'Best value for legal docs (MLEB: 76.4). 1024 dims, 32K context. Q8_0 ~639MB, fp16 ~1.2GB. No hosted provider serves the 0.6B, so precision here is about quality, not cloud compatibility.'
                    : config.embeddingModel === 'nomic-embed-text'
                      ? 'Good general-purpose model. 768 dims, 8K context. ~274MB. Outperformed by Qwen3 on legal benchmarks.'
                      : `Selected model size: ~${formatBytes(availableModels.find(m => m.name === config.embeddingModel)?.size || 0)}.`}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Code Embedding — separate role (ss-code-embedding), Ollama only.
            Does not affect the Text embedding model above. */}
        {config.embeddingProvider === 'ollama' && (
          <div className="mt-8 pt-6 border-t border-gray-200">
            <h3 className="text-base font-semibold text-gray-900 mb-2">Code Embedding</h3>
            <p className="text-sm text-gray-600 mb-3">
              Optional code-aware embedding model for searching with agents over
              source/code-like content. Runs as the separate{' '}
              <code className="text-xs">ss-code-embedding</code> role — independent
              of the text embedding model above.
            </p>

            <select
              value={config.codeOllamaModel || ''}
              onChange={(e) => setConfig({ ...config, codeOllamaModel: e.target.value })}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">Not set — role uses its built-in default</option>
              {CODE_EMBEDDING_MODELS.map((model) => (
                <option key={model.name} value={model.name}>
                  {model.label}
                </option>
              ))}
            </select>

            {config.codeOllamaModel && (() => {
              const selected = CODE_EMBEDDING_MODELS.find(m => m.name === config.codeOllamaModel);
              const fromHf = config.codeOllamaModel.startsWith('hf.co/');
              return (
                <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-lg">
                  <div className="flex gap-2 mb-2">
                    <svg className="h-5 w-5 text-blue-500 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <div>
                      <h4 className="text-sm font-semibold text-blue-800">
                        {fromHf ? 'Code model is pulled from Hugging Face' : 'Code model is pulled from the Ollama registry'}
                      </h4>
                      <p className="text-xs text-blue-700 mt-1">
                        {fromHf ? (
                          <>This is an <code>hf.co/…</code> reference, so the sidecar pulls it
                          automatically when the role is enabled.</>
                        ) : (
                          <>The sidecar pulls it automatically when the role is enabled.</>
                        )}{' '}
                        To pre-pull it manually on the machine running Ollama:
                      </p>
                      <pre className="mt-2 px-3 py-2 bg-gray-900 text-green-400 text-sm rounded font-mono select-all whitespace-pre-wrap">
                        ollama pull {config.codeOllamaModel}
                      </pre>
                      <p className="text-xs text-blue-600 mt-2">
                        {selected
                          ? <>{selected.about}; {selected.dims} dims; ~{formatBytes(selected.size)}.</>
                          : <>Custom model.</>}{' '}
                        Then assign the <code>ss-code-embedding</code> role to a sidecar on
                        the <strong>Role Assignments</strong> page to serve it.
                      </p>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* Transformers.js Model Management */}
        {config.embeddingProvider === 'transformers' && (
          <div className="mt-6 space-y-4">
            <h3 className="text-lg font-medium text-gray-900">Model Downloads</h3>
            
            {availableModels.map((model) => {
              const downloadInfo = getModelDownloadInfo(model.name);
              const isDownloaded = downloadInfo?.status === 'downloaded';
              const isDownloading = downloadInfo?.status === 'downloading';
              const hasError = downloadInfo?.status === 'error';

              return (
                <div key={model.name} className="border rounded-lg p-4">
                  <div className="flex items-center justify-between mb-2">
                    <div>
                      <div className="font-medium text-gray-900">{model.name}</div>
                      <div className="text-sm text-gray-600">
                        {isDownloaded && downloadInfo.sizeBytes
                          ? `Downloaded: ${formatBytes(downloadInfo.sizeBytes)}`
                          : `Estimated size: ${formatBytes(model.size)}`}
                      </div>
                    </div>
                    
                    <div className="flex items-center space-x-2">
                      {isDownloaded ? (
                        <>
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                            Downloaded
                          </span>
                          <button
                            onClick={() => handleDeleteModel(model.name)}
                            className="px-3 py-1 text-sm text-red-600 hover:text-red-800 hover:bg-red-50 rounded"
                          >
                            Delete
                          </button>
                        </>
                      ) : isDownloading ? (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                          Downloading...
                        </span>
                      ) : hasError ? (
                        <>
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800">
                            Error
                          </span>
                          <button
                            onClick={() => handleDownloadModel(model.name)}
                            className="px-3 py-1 text-sm text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded"
                          >
                            Retry
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => handleDownloadModel(model.name)}
                          className="px-3 py-1 text-sm text-blue-600 hover:text-blue-800 hover:bg-blue-50 rounded"
                        >
                          Download
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Progress Bar */}
                  {isDownloading && downloadInfo && (
                    <div className="mt-2">
                      <div className="flex items-center justify-between text-xs text-gray-600 mb-1">
                        <span>Progress</span>
                        <span>{Math.round(downloadInfo.downloadProgress)}%</span>
                      </div>
                      <div className="w-full bg-gray-200 rounded-full h-2">
                        <div
                          className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                          style={{ width: `${downloadInfo.downloadProgress}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Error Message */}
                  {hasError && downloadInfo?.errorMessage && (
                    <div className="mt-2 text-sm text-red-600">
                      {downloadInfo.errorMessage}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* API Key Configuration */}
      {requiresApiKey && (
        <div className="bg-white shadow rounded-lg p-6">
          <h2 className="text-xl font-semibold text-gray-900 mb-4">API Key</h2>
          <p className="text-sm text-gray-600 mb-4">
            Enter your {config.embeddingProvider === 'openai' ? 'OpenAI' : 'Anthropic'} API key.
          </p>

          {/* Write-only. The server never sends the stored key back (v6 §4), so
              the field starts empty and shows a masked hint when one is set.
              Leaving it empty on save keeps the stored key. */}
          <input
            type="password"
            value={
              config.embeddingProvider === 'openai'
                ? config.openaiApiKey ?? ''
                : config.claudeApiKey ?? ''
            }
            onChange={(e) => {
              if (config.embeddingProvider === 'openai') {
                setConfig({ ...config, openaiApiKey: e.target.value });
              } else {
                setConfig({ ...config, claudeApiKey: e.target.value });
              }
            }}
            placeholder={
              storedKey.configured
                ? `Saved key ending ••••${storedKey.last4 ?? ''} — leave blank to keep it`
                : `Enter ${config.embeddingProvider === 'openai' ? 'OpenAI' : 'Anthropic'} API key`
            }
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
          />

          <p className="mt-2 text-xs text-gray-500">
            {storedKey.configured
              ? 'A key is stored. It is never sent back to the browser — type a new one to replace it, or leave this blank to keep it.'
              : 'Your API key is stored securely and never shared.'}
          </p>
        </div>
      )}

      {/* Ollama Host Configuration */}
      {requiresOllamaHost && (
        <>
          {/* Use Orchestrator Toggle */}
          <div className="bg-white shadow rounded-lg p-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xl font-semibold text-gray-900">Endpoint Mode</h2>
                <p className="text-sm text-gray-600 mt-1">Use Orchestrator — endpoint auto-assigned by GPU fleet router based on sidecar availability and load.</p>
              </div>
              <button
                onClick={() => setConfig({ ...config, embeddingUseOrchestrator: !config.embeddingUseOrchestrator })}
                className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 ${
                  config.embeddingUseOrchestrator ? 'bg-blue-600' : 'bg-gray-200'
                }`}
              >
                <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                  config.embeddingUseOrchestrator ? 'translate-x-5' : 'translate-x-0'
                }`} />
              </button>
            </div>
            {config.embeddingUseOrchestrator && (
              <div className="mt-4 flex items-center gap-2 px-3 py-2 bg-green-50 border border-green-200 rounded-md">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                  Managed by Orchestrator
                </span>
                <span className="text-xs text-green-700">Embedding endpoint is auto-resolved via GPU fleet router.</span>
              </div>
            )}
          </div>

          {!config.embeddingUseOrchestrator && (
            <OllamaHostConfig
              host={config.ollamaHost || ''}
              onHostChange={(host) => setConfig({ ...config, ollamaHost: host })}
              embeddingModel={config.embeddingModel}
            />
          )}
        </>
      )}

      {/* Save Button */}
      <div className="flex justify-end">
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-6 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed"
        >
          {saving ? 'Saving...' : 'Save Configuration'}
        </button>
      </div>
    </div>
  );
}

/* ──────────────── Ollama Host Config with Test Button ──────────────── */

function OllamaHostConfig({ host, onHostChange, embeddingModel }: { host: string; onHostChange: (host: string) => void; embeddingModel?: string }) {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ valid: boolean; error?: string; message?: string; dimensions?: number } | null>(null);

  const handleTest = async () => {
    if (!host) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/admin/ai-keys/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'ollama', apiKey: host, embeddingModel }),
      });
      setTestResult(await res.json());
    } catch {
      setTestResult({ valid: false, error: 'Request failed' });
    }
    setTesting(false);
  };

  return (
    <div className="bg-white shadow rounded-lg p-6">
      <h2 className="text-xl font-semibold text-gray-900 mb-4">Ollama Server</h2>
      <p className="text-sm text-gray-600 mb-4">
        Enter the URL of your Ollama server. Test will verify the embedding model is installed and working.
      </p>

      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Ollama Host URL</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={host}
              onChange={(e) => { onHostChange(e.target.value); setTestResult(null); }}
              placeholder="http://10.10.20.5:11434"
              className="flex-1 px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <button
              onClick={handleTest}
              disabled={!host || testing}
              className="px-4 py-2 border border-gray-300 text-gray-700 text-sm rounded-md hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
            >
              {testing ? 'Testing...' : 'Test Embedding'}
            </button>
          </div>
          <p className="mt-1 text-xs text-gray-500">
            No API key needed. Example: <code className="px-1 py-0.5 bg-gray-100 rounded text-gray-700">http://192.168.1.100:11434</code>
          </p>
        </div>

        {testResult && (
          <div className={`text-sm px-3 py-2 rounded ${
            testResult.valid ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'
          }`}>
            {testResult.valid
              ? (testResult.message || `Embedding test successful — ${embeddingModel} is working`)
              : `Test failed: ${testResult.error || 'Unknown error'}`}
          </div>
        )}
      </div>
    </div>
  );
}
