'use client';

import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { deepSearchRunner } from '@/lib/search/deep-search-runner';
import { scopeToWhereClauses } from '@/lib/search/scope-filter';
import { classifyQueryComplexity } from '@/lib/search/query-router';
import { segmentChipsAndIntents } from '@/lib/search/chip-segments';
import { aiSearchRunner } from '@/lib/search/ai-search-runner';
import { useRouter } from 'next/navigation';
import { AI_PROVIDERS, AI_PROVIDER_KEYS, AIProviderKey, AIModelDef, DEFAULT_MODELS, catalogModelId, currentModelId, getModelCaps, clampEffort, type EffortLevel } from '@/lib/ai/models';
import { getPreference, setPreference } from '@/lib/indexed-db';
import { usePersistedState } from '@/hooks/use-persisted-state';
import { SearchableCombo } from './searchable-combo';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Module-scope plugin array — a fresh `[remarkGfm]` literal on every render
// defeats ReactMarkdown's internal memoization and forces a full re-parse.
const REMARK_PLUGINS = [remarkGfm];
import { CopyButton } from './copy-button';
import { MCPParamForm } from './mcp/mcp-param-form';
import { MCPResultRenderer } from './mcp/mcp-result-renderer';
import { MCPCategoryBadge } from './mcp/mcp-category-badge';
import { MCPHealthIndicator } from './mcp/mcp-health-indicator';
import { ResizableDivider } from './search/resizable-divider';
import { useResizableColumns } from '@/hooks/use-resizable-columns';
import { AIThinkingLog, type AIProgressEntry } from './search/ai-thinking-log';
import { ThoughtsPanel } from './search/thoughts-panel';
import { WorkflowsPanel } from './search/workflows-panel';
import { HistoryPanel } from './search/history-panel';
import { ChatAttachmentsStrip } from './chat-attachments';
import {
  HaystackFilterInput,
  type HaystackFilterInputHandle,
} from './search/haystack-filter-input';
import { SampleQueryPanel } from './search/sample-query-panel';
import { HaystackPreviewGrid } from './search/haystack-preview-grid';
import { ChunkPreviewGrid } from './search/chunk-preview-grid';
import { FilterLogicPanel, isLikelyMidTyping } from './search/filter-logic-panel';
import BooleanChipComposer from './search/boolean-chip-composer';
import { MustachePicker, detectMustacheActive } from './search/mustache-picker';
import { GenerateAxonPopover } from './search/generate-axon-popover';

// Known boolean-query field names (kept in sync with FIELD_RESOLVERS in
// src/lib/search/boolean-to-fts.ts; replicated here to avoid pulling the
// LanceDB server-only module into the client bundle).
const BOOLEAN_FIELD_NAMES = ['case', 'caseNumber', 'caseId', 'documentId', 'filingId', 'filingType', 'documentType', 'motionType'];

/** Persisted graph-scope selection (`search.scopeSet`). Case ids and filing
 *  ids stay separate so a whole-case selection keeps meaning "whole case" as
 *  new filings are indexed. */
interface ScopeSet {
  caseIds: string[];
  filingIds: string[];
  version: 1;
}
const EMPTY_SCOPE_SET: ScopeSet = { caseIds: [], filingIds: [], version: 1 };
import { parseBooleanQuery, type ParseResult } from '@/lib/search/boolean-query';
import { TokenNameSuggestions } from './search/token-name-suggestions';
import {
  ActiveTokenSuggestions,
  activeTokenAtCursor,
  type ActiveToken,
  type PickedSuggestion,
} from './search/active-token-suggestions';
import { TOKEN_KEYS } from '@/lib/search/haystack-query-builder';
import { ChipEditor, type ChipEditorHandle, cacheDisplayNameForUuid } from './search/chip-editor';
import type { SampleQuery } from '@/lib/search/sample-queries';
import {
  buildHaystackFilter,
  TOKEN_MAP,
  type FilterChip,
} from '@/lib/search/haystack-query-builder';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type SearchMode = 'ai' | 'direct' | 'analysis';
type DirectSubMode = 'semantic' | 'pattern';

interface Case { id: string; name: string }

interface SearchResult {
  text: string;
  document: string;
  page: number;
  score?: number;
  match?: string;
}

interface AISearchResult {
  answer: string;
  sources: Array<{
    text: string;
    document: string;
    page: number;
    score: number;
    citation?: string;
    citationShort?: string;
    filingType?: string;
    volumeNumber?: number;
    caseNumber?: string;
    filingSlug?: string;
    annotations?: string;
    /** 'draft' = unfiled working copy — rendered with an amber DRAFT badge. */
    recordStatus?: 'filed' | 'draft' | 'unknown';
    documentId?: string;
    blockType?: string;
    headingPath?: string;
    speakers?: string;
    tableMarkdown?: string;
  }>;
  model: string;
  provider: string;
  usage: { inputTokens: number; outputTokens: number };
}

// DeepSearchProgress now imported from '@/lib/search/deep-search' (added below
// alongside DeepSearchResult import) so the rlm-synthesis/rlm-subcall steps
// and rlm-* fields stay in sync with the orchestrator.
import type { DeepSearchProgress } from '@/lib/search/deep-search';
import { getChatSessionId, setChatSessionId } from '@/lib/search/chat-session';

interface AIConversationTurn {
  query: string;
  result: AISearchResult;
  searchTime: number | null;
  /** Epoch ms for live turns; small ordinals (1..n) for history-loaded turns.
   *  Only used to interleave single-shot and deep turns into one ordered
   *  conversation — absolute values don't matter, relative order does. */
  completedAt?: number;
}

interface DeepSearchTurn {
  query: string;
  result: DeepSearchResult;
  searchTime: number | null;
  completedAt?: number;
}

/** A named, saved combination of every search setting. Persisted server-side
 *  in SQLite via /api/search/presets (with a one-time migration from the old
 *  IndexedDB `search.presets` key); applying one mid-chat never resets the
 *  conversation. */
interface SearchPreset {
  id: string;
  name: string;
  version: 1;
  createdAt: string;
  updatedAt: string;
  settings: {
    provider: string;
    model: string;
    auto: boolean;
    deep: boolean;
    rlm: boolean;
    compare: boolean;
    thinking: boolean;
    multiPass: boolean;
    maxTokens: number;
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    /** Case scope is opt-in per preset — it's the one setting users usually
     *  want to keep independent of the model/mode combo. */
    includeCaseScope: boolean;
    caseId?: string;
    /** Required when compare is true — submit errors on an empty map. */
    compareSelections?: [string, string][];
  };
}

interface DeepSearchResult {
  report: string;
  sources: Array<{
    text: string;
    document: string;
    page: number;
    score: number;
    citation?: string;
    citationShort?: string;
    filingType?: string;
    volumeNumber?: number;
    caseNumber?: string;
    filingSlug?: string;
    annotations?: string;
    /** 'draft' = unfiled working copy — rendered with an amber DRAFT badge. */
    recordStatus?: 'filed' | 'draft' | 'unknown';
    documentId?: string;
    blockType?: string;
    headingPath?: string;
    speakers?: string;
    tableMarkdown?: string;
    matchedSubQueries: string[];
  }>;
  subQueries: string[];
  intent: string;
  searchStats: {
    totalRetrieved: number;
    uniqueAfterDedup: number;
    finalAfterRerank: number;
    subQueryCount: number;
  };
  model: string;
  provider: string;
  rlmAssisted?: boolean;
  rlmHost?: string;
  rlmExtraSourceCount?: number;
  /** Research trace: intermediate work, never the answer. Rendered as plain
   *  text in the Thoughts panel. Absent on pre-thoughts saved sessions. */
  thoughts?: string;
}

interface ToolInfo {
  name: string;
  displayName: string;
  description: string;
  category: string;
  version: string;
  enabled: boolean;
  ready: boolean;
  readyReasons: string[];
  totalExecutions: number;
  inputSchema: {
    type: string;
    properties: Record<string, any>;
    required: string[];
  };
}

interface EmbeddingInfo {
  embeddingProvider: string;
  embeddingModel: string;
  ollamaModel?: string;
}

interface SearchInterfaceProps {
  cases: Case[];
  configuredProviders: Record<string, boolean>;
  tools: ToolInfo[];
  documents: Array<{ id: string; fileName: string }>;
  embeddingInfo?: EmbeddingInfo;
  ollamaCompletionModel?: string;
  initialMode?: SearchMode;
  initialDeepMode?: boolean;
  initialCompareMode?: boolean;
  initialToolName?: string | null;
  toolSlugMap?: Record<string, string>;
  initialChatId?: string | null;
  hasExplicitPath?: boolean;
}

// ---------------------------------------------------------------------------
// Provider/model definitions — derived from the shared registry
// ---------------------------------------------------------------------------

const PROVIDERS = AI_PROVIDER_KEYS.map(key => ({
  key,
  name: AI_PROVIDERS[key].name,
  models: AI_PROVIDERS[key].models,
}));

const CATEGORY_ORDER = ['search', 'contradiction', 'argument', 'timeline', 'entity', 'review'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Saved compare choices, each with a model the server accepts today. */
function currentCompareSelections(saved: [string, string][]): Map<string, string> {
  return new Map(
    saved
      .filter(([p]) => p in AI_PROVIDERS)
      .map(([p, m]) => [p, p === 'ollama' ? m : catalogModelId(p as AIProviderKey, m)]),
  );
}

function getModels(
  providerKey: string,
  ollamaCompletionModel?: string,
  dynamicOllamaModels?: AIModelDef[] | null,
): AIModelDef[] {
  // For Ollama, prefer dynamic models fetched from the running instance
  if (providerKey === 'ollama' && dynamicOllamaModels && dynamicOllamaModels.length > 0) {
    return dynamicOllamaModels;
  }
  const base = PROVIDERS.find(p => p.key === providerKey)?.models ?? [];
  if (providerKey === 'ollama' && ollamaCompletionModel) {
    if (!base.some(m => m.id === ollamaCompletionModel)) {
      return [{ id: ollamaCompletionModel, label: `${ollamaCompletionModel} (configured)` }, ...base];
    }
  }
  return [...base];
}

function getModelLabel(providerKey: string, modelId: string) {
  const m = PROVIDERS.find(p => p.key === providerKey)?.models.find(m => m.id === modelId);
  return m?.label ?? modelId;
}

function getProviderName(providerKey: string) {
  return PROVIDERS.find(p => p.key === providerKey)?.name ?? providerKey;
}

/** Build a case-explorer URL for a source citation. Returns null if not enough data. */
function getExplorerUrl(source: { caseNumber?: string; filingType?: string; filingSlug?: string; page: number }): string | null {
  if (!source.caseNumber || !source.filingType || !source.filingSlug) return null;
  return `/case-explorer/${encodeURIComponent(source.caseNumber)}/${encodeURIComponent(source.filingType)}/${source.filingSlug}?pageNum=${source.page}`;
}

/** Meta View deep-link — structure inspector for the source's exact page. */
function getMetaViewUrl(source: { documentId?: string; page: number }): string | null {
  if (!source.documentId) return null;
  return `/vectors/metaview/doc-${source.documentId}/page-${source.page}`;
}

/** Render pipe-markdown as a real table (§6.3 item 11 — never raw HTML). */
function MarkdownTable({ markdown }: { markdown: string }) {
  const rows = markdown
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.startsWith('|'))
    .filter(l => !/^\|[\s:|-]+\|$/.test(l)) // drop the |---|---| separator
    .map(l => l.slice(1, l.endsWith('|') ? -1 : undefined).split('|').map(c => c.trim()));
  if (rows.length === 0) return null;
  const [head, ...body] = rows;
  return (
    <div className="overflow-x-auto my-1">
      <table className="text-[10px] border-collapse">
        <thead>
          <tr>{head.map((c, i) => <th key={i} className="border border-gray-200 bg-gray-50 px-1.5 py-0.5 text-left font-medium text-gray-600">{c}</th>)}</tr>
        </thead>
        <tbody>
          {body.map((r, ri) => (
            <tr key={ri}>{r.map((c, ci) => <td key={ci} className="border border-gray-100 px-1.5 py-0.5 text-gray-700">{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Structure chips + table rendering shared by BOTH result-card blocks —
 * heading breadcrumb, RR speakers, block-type tag, Meta View deep-link. */
function SourceStructure({ s }: {
  s: { documentId?: string; blockType?: string; headingPath?: string; speakers?: string; tableMarkdown?: string; page: number };
}) {
  const metaUrl = getMetaViewUrl(s);
  const speakers = s.speakers ? s.speakers.split('|').filter(Boolean) : [];
  if (!s.headingPath && speakers.length === 0 && !s.tableMarkdown && !metaUrl) return null;
  return (
    <>
      {(s.headingPath || speakers.length > 0 || metaUrl) && (
        <div className="flex flex-wrap items-center gap-1.5 mb-1 text-[10px]">
          {s.headingPath && (
            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 truncate max-w-[60%]" title={s.headingPath}>
              § {s.headingPath}
            </span>
          )}
          {speakers.map(sp => (
            <span key={sp} className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">{sp}</span>
          ))}
          {s.blockType === 'table' && (
            <span className="px-1.5 py-0.5 rounded bg-green-50 text-green-700">table</span>
          )}
          {metaUrl && (
            <a href={metaUrl} target="_blank" rel="noopener noreferrer"
              className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 hover:text-blue-700 hover:underline ml-auto">
              structure ↗
            </a>
          )}
        </div>
      )}
      {s.tableMarkdown && <MarkdownTable markdown={s.tableMarkdown} />}
    </>
  );
}

function formatEmbeddingLabel(info: EmbeddingInfo) {
  if (info.embeddingProvider === 'ollama' && info.ollamaModel) {
    return `Ollama / ${info.ollamaModel}`;
  }
  return `${info.embeddingProvider} / ${info.embeddingModel}`;
}

// ---------------------------------------------------------------------------
// Color accents for compare mode cards
// ---------------------------------------------------------------------------

const COMPARE_COLORS = [
  { border: 'border-t-blue-500', bg: 'bg-blue-50' },
  { border: 'border-t-purple-500', bg: 'bg-purple-50' },
  { border: 'border-t-amber-500', bg: 'bg-amber-50' },
  { border: 'border-t-red-500', bg: 'bg-red-50' },
];

// ---------------------------------------------------------------------------
// SelectedChipEditor — multi-line textarea for editing a single chip's Axon
// expression. Shown at the top of the filter area when a chip is clicked.
// ---------------------------------------------------------------------------

function SelectedChipEditor({
  initialExpression,
  onCommit,
  onDelete,
}: {
  initialExpression: string;
  onCommit: (next: string) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = React.useState(initialExpression);
  const taRef = React.useRef<HTMLTextAreaElement | null>(null);

  React.useEffect(() => {
    setDraft(initialExpression);
    requestAnimationFrame(() => taRef.current?.select());
  }, [initialExpression]);

  return (
    <div className="relative">
      <div className="absolute left-2 top-2 text-purple-400 text-xs font-mono select-none pointer-events-none">{'{{'}</div>
      <textarea
        ref={taRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (draft.trim()) onCommit(draft);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setDraft(initialExpression);
          }
        }}
        onBlur={() => { if (draft !== initialExpression) onCommit(draft); }}
        rows={4}
        className="w-full bg-white border-2 border-purple-300 rounded-lg pl-8 pr-8 py-2 text-xs font-mono text-purple-900 focus:outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/30 resize-y"
        placeholder="case==@uuid or judge==@uuid and motion"
        style={{ minHeight: '5rem' }}
      />
      <div className="absolute right-2 top-2 text-purple-400 text-xs font-mono select-none pointer-events-none">{'}}'}</div>
      <div className="flex items-center justify-between mt-1.5 text-[10px] text-gray-500">
        <span>
          <kbd className="px-1 py-0.5 border border-gray-300 rounded bg-white text-[9px]">⌘</kbd>+<kbd className="px-1 py-0.5 border border-gray-300 rounded bg-white text-[9px]">Enter</kbd> commit ·{' '}
          <kbd className="px-1 py-0.5 border border-gray-300 rounded bg-white text-[9px]">Esc</kbd> cancel
        </span>
        <button
          type="button"
          onClick={onDelete}
          className="text-red-500 hover:text-red-700 hover:underline"
        >
          Delete chip
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Component
// ---------------------------------------------------------------------------

export default function SearchInterface({
  cases,
  configuredProviders,
  tools,
  documents,
  embeddingInfo,
  ollamaCompletionModel,
  initialMode = 'ai',
  initialDeepMode = false,
  initialCompareMode = false,
  initialToolName = null,
  toolSlugMap = {},
  initialChatId = null,
  hasExplicitPath = false,
}: SearchInterfaceProps) {
  const router = useRouter();
  const { widths: columnWidths, startResize } = useResizableColumns();

  // Search mode — driven by URL when explicit path, otherwise persisted
  const [mode, setModeState] = useState<SearchMode>(initialMode);

  // Restore mode from IndexedDB only when no explicit URL path
  useEffect(() => {
    if (hasExplicitPath) return;
    getPreference<SearchMode>('search.mode').then(stored => {
      if (stored !== null) setModeState(stored);
    }).catch(() => {});
  }, [hasExplicitPath]);

  // Direct search state
  const [directMode, setDirectMode] = usePersistedState<DirectSubMode>('search.directMode', 'semantic');
  const [directQuery, setDirectQuery] = useState('');
  const [directCaseId, setDirectCaseId] = usePersistedState<string>('search.directCaseId', '');
  const [directResults, setDirectResults] = useState<SearchResult[]>([]);
  const [directLoading, setDirectLoading] = useState(false);
  const [directError, setDirectError] = useState<string | null>(null);
  const [selectedResult, setSelectedResult] = useState<number | null>(null);
  const [directSearchTime, setDirectSearchTime] = useState<number | null>(null);

  // AI search state
  const [aiQuery, setAiQuery] = useState('');
  // #55: the three "Advanced (boolean) / Chip composer / Use Haystack filters"
  // checkboxes are gone. Axon-flavored boolean is the ONLY mode now — the
  // backend parses every query through boolean-query.ts uniformly. The
  // following hoisted constants preserve the few render-branches that still
  // reference these flags; they're treated as always-on (booleanMode) or
  // always-off (chipComposer/haystackMode). The persisted localStorage keys
  // are cleared once on mount (see effect below).
  const booleanMode = true;
  const setBooleanMode = (_: boolean) => { /* no-op — canonical mode is locked on */ };
  const chipComposer = false;
  const [boolParseResult, setBoolParseResult] = useState<ParseResult | null>(null);
  // #55: boolean-mode hint banner removed (canonical mode is always on, so
  // the "turn on Advanced" prompt is dead). The persisted dismissal key is
  // cleared on mount by the migration effect below.
  const boolHintDismissed = true;
  const boolHintVisible = false;
  // Filter-logic left-rail collapsed state. Read from localStorage on mount to
  // stay SSR-safe (useEffect, not a useState initializer).
  const [filterLogicCollapsed, setFilterLogicCollapsed] = useState(false);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('filter-logic-panel-collapsed');
      if (raw === '1' || raw === 'true') setFilterLogicCollapsed(true);
    } catch {}
  }, []);

  // #55: one-time migration — wipe the persisted-mode keys left behind by
  // the three retired checkboxes so users don't see stale state. Safe to
  // run on every mount; localStorage.removeItem is a no-op when the key
  // is absent.
  useEffect(() => {
    try {
      const keys = [
        'search.booleanMode',
        'boolean-chip-composer',
        'search.haystackMode',
        'search.boolHintDismissed',
        'boolean-composer-source-view',
      ];
      for (const k of keys) window.localStorage.removeItem(k);
    } catch { /* SSR / private-mode — fine */ }
  }, []);
  const toggleFilterLogicCollapsed = useCallback(() => {
    setFilterLogicCollapsed(prev => {
      const next = !prev;
      try { window.localStorage.setItem('filter-logic-panel-collapsed', next ? '1' : '0'); } catch {}
      return next;
    });
  }, []);
  const [aiCaseId, setAiCaseId] = usePersistedState<string>('search.aiCaseId', '');
  // Graph scope (Haystack Block View). Kept separate from `search.aiCaseId`
  // so deactivating the scope restores the case dropdown with no migration.
  // While active it REPLACES caseId at every request-build site — the server
  // AND-joins the two and the search would return nothing.
  const [scopeSet, setScopeSet] = usePersistedState<ScopeSet>('search.scopeSet', EMPTY_SCOPE_SET);
  const [scopeSetActive, setScopeSetActive] = usePersistedState<boolean>('search.scopeSetActive', false);
  // Compiled once per scope change and spread into each request body. When
  // this is non-empty the caller MUST omit `caseId` — see `scopeRequestScope`.
  const scopeWhereClauses = useMemo(
    () => (scopeSetActive ? scopeToWhereClauses(scopeSet ?? EMPTY_SCOPE_SET) : []),
    [scopeSetActive, scopeSet],
  );
  /** Spread into a search request body: either the graph scope's whereClauses
   *  or the legacy single-case `caseId`, never both. */
  const scopeRequestScope = useMemo(
    () =>
      scopeWhereClauses.length > 0
        ? { whereClauses: scopeWhereClauses }
        : aiCaseId
        ? { caseId: aiCaseId }
        : {},
    [scopeWhereClauses, aiCaseId],
  );
  const [aiProvider, setAiProvider] = usePersistedState<string>('search.aiProvider', '');
  const [aiModel, setAiModel] = usePersistedState<string>('search.aiModel', '');
  const [aiResults, setAiResults] = useState<AISearchResult[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiStopping, setAiStopping] = useState(false);
  const aiAbortRef = useRef<AbortController | null>(null);
  const aiStoppedRef = useRef(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiSearchTime, setAiSearchTime] = useState<number | null>(null);
  const [compareMode, setCompareMode] = usePersistedState<boolean>('search.compareMode', hasExplicitPath ? initialCompareMode : false);
  const [deepSearchMode, setDeepSearchMode] = usePersistedState<boolean>('search.deepSearchMode', hasExplicitPath ? initialDeepMode : false);
  // Route the answer through ss-rlm (Recursive Language Model) instead of the
  // default completion model. Adds N recursive sub-calls so wall time jumps
  // from ~5s to 30s–3min; reserve for deep multi-document questions where
  // standard RAG silently under-recalls. Default off; persisted across reloads.
  const [useRlm, setUseRlm] = usePersistedState<boolean>('search.useRlm', false);
  // Adaptive-RAG router (docs/tasks/01). When ON, a cheap heuristic picks the
  // tier (single-shot / deep / rlm) per query; the manual Deep/RLM toggles are
  // honored only when Auto is OFF (default), so existing behavior is unchanged.
  const [searchAuto, setSearchAuto] = usePersistedState<boolean>('search.auto', false);
  const [routeNotice, setRouteNotice] = useState<string | null>(null);
  const [thinkingMode, setThinkingMode] = usePersistedState<boolean>('search.thinkingMode', true);
  const [maxTokens, setMaxTokens] = usePersistedState<number>('search.maxTokens', 2048);
  const [effort, setEffort] = usePersistedState<'low' | 'medium' | 'high' | 'xhigh' | 'max'>('search.effort', 'medium');
  const [multiPass, setMultiPass] = usePersistedState<boolean>('search.multiPass', false);
  // Search presets — named setting combos, listed in the right-panel Presets
  // tab. Server-persisted in SQLite via /api/search/presets so they survive
  // across browsers; the active selection stays per-browser in IndexedDB.
  const [presets, setPresets] = useState<SearchPreset[]>([]);
  const [activePresetId, setActivePresetId] = usePersistedState<string>('search.activePresetId', '');

  // Load presets from the server. One-time migration: presets saved by older
  // builds live in IndexedDB under 'search.presets' — if the server has none
  // and IndexedDB does, upload them, then leave the local copy as a fallback.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/search/presets');
        if (!res.ok) throw new Error(`presets fetch ${res.status}`);
        const data = await res.json();
        let serverPresets: SearchPreset[] = data.presets || [];
        if (serverPresets.length === 0) {
          const legacy = await getPreference<SearchPreset[]>('search.presets').catch(() => null);
          if (legacy && legacy.length > 0) {
            const up = await fetch('/api/search/presets', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ presets: legacy }),
            });
            if (up.ok) serverPresets = (await up.json()).presets || legacy;
            else serverPresets = legacy;
          }
        }
        if (!cancelled) setPresets(serverPresets);
      } catch {
        // Server unreachable — fall back to any IndexedDB copy so the
        // dropdown still works offline.
        const legacy = await getPreference<SearchPreset[]>('search.presets').catch(() => null);
        if (!cancelled && legacy) setPresets(legacy);
      }
    })();
    return () => { cancelled = true; };
  }, []);
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [presetIncludeCase, setPresetIncludeCase] = useState(false);
  // Composer baseline height. Doubled from the previous 72 → 192 so the
  // box has room for a paragraph-sized query by default. Operator can drag
  // the resize handle above the composer to make it taller (or shorter).
  const [inputHeight, setInputHeight] = usePersistedState<number>('search.inputHeight', 192);
  // Viewport-derived cap for the composer's max height. Computed AFTER mount to
  // avoid a hydration mismatch: `window.innerHeight` is unavailable during SSR,
  // so the first client render must reuse the same server-safe constant (600)
  // the server rendered, then update to the real viewport cap on mount and on
  // resize. (Previously this read `window` inline in the style prop → server
  // 600 vs client 800 hydration error.)
  const [viewportMaxH, setViewportMaxH] = useState(600);
  useEffect(() => {
    const update = () => setViewportMaxH(Math.min(window.innerHeight * 0.6, 800));
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  const [aiTurns, setAiTurns] = useState<AIConversationTurn[]>([]);
  const [deepTurns, setDeepTurns] = useState<DeepSearchTurn[]>([]);
  // Session id lives at MODULE scope (chat-session.ts) and is only mirrored
  // into state here. The Deep/Compare toggles remount this component via
  // router.push; minting a fresh id per mount orphaned the runners' turns
  // (their mirror guards match on session id) and blanked the conversation.
  const [currentSessionId, setCurrentSessionId] = useState<string>(() => getChatSessionId());
  const [deepProgress, setDeepProgress] = useState<DeepSearchProgress | null>(null);
  const [searchWarnings, setSearchWarnings] = useState<Array<{ source: string; host?: string; message: string; count?: number }>>([]);
  const [aiProgressLog, setAiProgressLog] = useState<AIProgressEntry[]>([]);
  const [thinkingExpanded, setThinkingExpanded] = useState(true);
  const [searchStartTime, setSearchStartTime] = useState(0);
  const [streamingAnswer, setStreamingAnswer] = useState<string | null>(null);
  /** Live research trace for the in-flight deep turn. Plain text — it can hold
   *  raw retrieved excerpts, so it is never run through react-markdown. */
  const [streamingThoughts, setStreamingThoughts] = useState<string | null>(null);
  const [streamTokenCount, setStreamTokenCount] = useState(0);
  const [compareSelections, setCompareSelections] = useState<Map<string, string>>(new Map());
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [attachmentsRefreshKey, setAttachmentsRefreshKey] = useState(0);
  const [uploadingCount, setUploadingCount] = useState(0);
  const dragDepthRef = useRef(0);

  // #55: Haystack-mode toggle removed. The canonical boolean parser handles
  // field-filter syntax uniformly now (see boolean-query.ts FIELD_ALIASES) and
  // the /api/search/unified pipeline picks up field filters whether or not the
  // input was authored through the structured-chip composer. The chip composer
  // (haystack-filter-input.tsx) is still rendered — it's a power-user input
  // that's now ALWAYS on; the previous "Use Haystack filters" checkbox is gone.
  // Filter mode toggle. When ON, `{{ key==value }}` blocks in the textarea
  // are extracted into a chip strip above the input on every keystroke.
  // When OFF (default), `{{ }}` is plain literal text. Toggle controls
  // ONLY the mustache parsing — it does NOT swap the composer to the
  // legacy haystack chip-input branch. Critical: keeping haystackMode at
  // `false` means the form ternary always renders the standard textarea
  // (the one with all the pills + chip strip + Filter button), so toggling
  // Filter on doesn't make the Filter button itself disappear.
  const [useHaystackFilters, setUseHaystackFilters] = usePersistedState<boolean>('search.useHaystackFilters', false);
  const haystackMode = false;
  const setHaystackMode = (_: boolean) => { /* legacy chip-composer permanently off; Filter pill drives mustache parsing instead */ };
  const [haystackChips, setHaystackChips] = useState<FilterChip[]>([]);
  const [haystackBusy, setHaystackBusy] = useState(false);
  const [haystackPreview, setHaystackPreview] = useState<{
    filter: string;
    haystackCount?: number;
    note?: string;
  } | null>(null);

  // Task #36: in-place combo-box state for the left rail. When the user types
  // `motionType:` / `judge:` / etc., `activeToken` turns non-null and the rail
  // swaps from SampleQueryPanel → ActiveTokenSuggestions. `pickerOptions` is
  // mirrored from the suggestions component so HaystackFilterInput's Enter
  // handler can commit the highlighted row.
  const [activeToken, setActiveToken] = useState<ActiveToken | null>(null);
  const [pickerOptions, setPickerOptions] = useState<PickedSuggestion[]>([]);
  const [pickerHighlight, setPickerHighlight] = useState(0);
  // Task #63: lifted multi-select state. Set is populated by Shift/Cmd-click
  // in ActiveTokenSuggestions; commitMultiSelection splices the chip batch.
  const [pickerSelectedValues, setPickerSelectedValues] = useState<Set<string>>(new Set());
  // Task #36: values already present in the current mustache expression, so
  // the picker can mark them with a "✓ in filter" badge.
  const [alreadyInExpression, setAlreadyInExpression] = useState<Set<string>>(new Set());

  // Mustache picker (restored) — tracks the caret position inside the
  // `{{ }}` composer so MustachePicker can detect the active block and
  // surface field-name / value suggestions.
  const [aiQueryCursor, setAiQueryCursor] = useState(0);
  const [aiQueryRect, setAiQueryRect] = useState<DOMRect | null>(null);
  const [mustachePickerOpen, setMustachePickerOpen] = useState(true);

  // Token-name suggestions (e.g. `fi` → `filedAfter` / `filedBefore`). Mirrors
  // the partial-name list from HaystackFilterInput so the left rail can render
  // TokenNameSuggestions when no active token is under the cursor but the
  // user has typed a partial token name. Keyboard nav still lives in the
  // input via its existing handleKeyDown branch; the ref lets a panel click
  // run completeToken with proper input focus + cursor sync.
  const [tokenSuggestions, setTokenSuggestions] = useState<string[]>([]);
  const [tokenSuggestionHighlight, setTokenSuggestionHighlight] = useState(0);
  const haystackInputRef = useRef<HaystackFilterInputHandle>(null);

  // Derive `activeToken` + `tokenSuggestions` from the mustache cursor in the
  // textarea. When the caret is inside an unclosed `{{ ... ` block:
  //   - if a `key<op>` has been typed → expose ActiveToken with ABSOLUTE
  //     textarea indices (so handlePickActiveToken can splice directly).
  //   - if only a partial field name → populate tokenSuggestions from
  //     TOKEN_KEYS prefix-match.
  // Outside any mustache, both clear.
  useEffect(() => {
    if (!useHaystackFilters) {
      setActiveToken(null);
      setTokenSuggestions((prev) => (prev.length > 0 ? [] : prev));
      setAlreadyInExpression(new Set());
      return;
    }
    const m = detectMustacheActive(aiQuery, aiQueryCursor);
    if (!m) {
      setActiveToken(null);
      setTokenSuggestions((prev) => (prev.length > 0 ? [] : prev));
      setAlreadyInExpression(new Set());
      return;
    }
    // Mustache content starts at openIndex + 2 (after `{{`); strip leading ws.
    const blockStart = m.openIndex + 2;
    const leadingWs = m.raw.length - m.raw.replace(/^\s+/, '').length;
    const trimmedStart = blockStart + leadingWs;
    const innerText = aiQuery.slice(trimmedStart, aiQueryCursor);
    const innerCursor = innerText.length;

    if (m.op !== null && m.fieldKey.length > 0) {
      // Phase B — feed into activeTokenAtCursor (relative). It expects to find
      // a `key op partial` pattern; build one and run.
      const tok = activeTokenAtCursor(innerText, innerCursor);
      if (tok) {
        const absToken: ActiveToken = {
          ...tok,
          startIndex: trimmedStart + tok.startIndex,
          endIndex: trimmedStart + tok.endIndex,
        };
        // Functional update reads the LIVE previous token (not a stale
        // closure) and bails when nothing changed — so the picker can't be
        // left closed by a guard comparing against an out-of-date activeToken.
        setActiveToken((prev) =>
          prev &&
          prev.prefix === absToken.prefix &&
          prev.partial === absToken.partial &&
          prev.op === absToken.op &&
          prev.startIndex === absToken.startIndex &&
          prev.endIndex === absToken.endIndex
            ? prev
            : absToken,
        );
        setTokenSuggestions((prev) => (prev.length > 0 ? [] : prev));
        // Phase B post-process: parse mustache content for atoms matching the
        // active token's prefix so the picker can mark already-picked rows.
        const prefix = absToken.path[0];
        const atomRe = new RegExp(`\\b${prefix}\\s*(?:==|!=)\\s*(@?[\\w-]+|"[^"]*")`, 'g');
        const found = new Set<string>();
        let am: RegExpExecArray | null;
        while ((am = atomRe.exec(m.raw)) !== null) {
          const v = am[1].replace(/^["']|["']$/g, '');
          if (v !== absToken.partial) found.add(v);
        }
        setAlreadyInExpression(found);
        return;
      }
    }

    // Phase A — token-name partial. Filter TOKEN_KEYS by case-insensitive
    // substring against `fieldPartial`.
    setActiveToken(null);
    setAlreadyInExpression(new Set());
    const q = m.fieldPartial.trim().toLowerCase();
    const filtered = TOKEN_KEYS.filter((k) => !q || k.toLowerCase().includes(q)).slice(0, 12);
    // Only update state if it actually changed (cheap deep equality on joined).
    const nextJoined = filtered.join('|');
    setTokenSuggestions((prev) => (prev.join('|') === nextJoined ? prev : filtered));
  }, [aiQuery, aiQueryCursor, useHaystackFilters]);  

  // ---------------------------------------------------------------------------
  // chip-focus listener — opens the SelectedChipEditor when a chip is clicked.

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail) { setSelectedChip(null); return; }
      setSelectedChip({ pos: detail.pos, expression: detail.expression });
    };
    document.addEventListener('chip-focus', handler as EventListener);
    return () => document.removeEventListener('chip-focus', handler as EventListener);
  }, []);

  // Rail click handler for a token-name row: splice the chosen field name
  // (with its canonical operator) inside the active `{{ }}` block.
  const handleRailPickTokenName = useCallback(
    (tok: string) => {
      const m = detectMustacheActive(aiQuery, aiQueryCursor);
      if (!m) return;
      const blockStart = m.openIndex + 2;
      const leadingWs = m.raw.length - m.raw.replace(/^\s+/, '').length;
      const trimmedStart = blockStart + leadingWs;
      const op = (TOKEN_MAP[tok]?.op ?? '==') as string;
      const replacement = `${tok}${op}`;
      const before = aiQuery.slice(0, trimmedStart);
      const after = aiQuery.slice(aiQueryCursor);
      const next = before + replacement + after;
      const nextCursor = before.length + replacement.length;
      setAiQuery(next);
      setAiQueryCursor(nextCursor);
      requestAnimationFrame(() => {
        const el = aiQueryRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [aiQuery, aiQueryCursor],
  );

  // Quote helper — wrap value in double quotes if it contains whitespace or
  // mustache-meta chars. Mirrors MustachePicker's auto-quote rule.
  const quoteIfNeeded = (v: string): string =>
    /[\s"{}]/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v;

  // Splice a value pick INSIDE the active `{{ ... }}` mustache block in the
  // textarea. `activeToken.startIndex/endIndex` are absolute textarea
  // positions (the effect below translates from mustache-relative to absolute
  // before storing). Replacement is `<prefix><op><quoted-value>`.
  const handlePickActiveToken = useCallback(
    (picked: PickedSuggestion) => {
      if (!activeToken) return;
      // ChipEditor path: insert a real FilterChipNode at the caret. The pick
      // typically arrived because the user typed `tag==` followed by a
      // partial — strip the typed `tag==<partial>` from the editor text and
      // insert the chip atom in its place.
      if (chipEditorRef.current) {
        // Splice the picked value INSIDE the open `{{ ... ` mustache as TEXT
        // — do NOT create a chip yet. The chip materializes only when the
        // user closes with `}}` (InputRule). This lets the user keep typing
        // `or X`, `and Y`, etc. before committing.
        const editor = chipEditorRef.current;
        const fullText = editor.getText();
        const replacement = `${activeToken.prefix}${activeToken.op}${quoteIfNeeded(picked.value)}`;
        const before = fullText.slice(0, activeToken.startIndex);
        const after = fullText.slice(activeToken.endIndex);
        // Populate the uuid→displayName cache BEFORE splicing so the first
        // render of the decoration already has the label resolved.
        if (picked.value.startsWith('@') && picked.label) {
          cacheDisplayNameForUuid(picked.value, picked.label);
        }
        editor.setContents(before + replacement + after, haystackChips);
        setActiveToken(null);
        setPickerHighlight(0);
        setPickerOptions([]);
        setPickerSelectedValues(new Set());
        return;
      }
      // Legacy textarea path.
      const replacement = `${activeToken.prefix}${activeToken.op}${quoteIfNeeded(picked.value)}`;
      const before = aiQuery.slice(0, activeToken.startIndex);
      const after = aiQuery.slice(activeToken.endIndex);
      const next = before + replacement + after;
      const nextCursor = before.length + replacement.length;
      setAiQuery(next);
      setAiQueryCursor(nextCursor);
      setActiveToken(null);
      setPickerHighlight(0);
      setPickerOptions([]);
      setPickerSelectedValues(new Set());
      requestAnimationFrame(() => {
        const el = aiQueryRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [activeToken, aiQuery, haystackChips],
  );

  // Task #63: batch commit — Shift/Cmd-clicked rows are committed together,
  // OR-joined and paren-wrapped: `( judgeRef==@v1 or judgeRef==@v2 )`. The
  // parens preserve precedence when this batch sits next to an existing AND
  // clause; without them `case==X and (a or b)` would otherwise parse as
  // `case==X and a or b` = `(case==X and a) or b`.
  // Commit the user's literal typed partial as a chip — bypasses the picker.
  // Used when Enter is pressed and the user has typed a value they want as-is
  // (e.g. `case==A` should chip-ify to value "A", not the first matching case).
  // Enter inside a `{{ ... ` mustache: just close the picker. The literal
  // typed value is already in the editor as text — the user is responsible
  // for typing `}}` when ready to commit the chip.
  const handleLiteralCommit = useCallback(() => {
    setActiveToken(null);
    setPickerHighlight(0);
    setPickerOptions([]);
    setPickerSelectedValues(new Set());
  }, []);

  const handlePickManyActiveToken = useCallback(
    (picked: PickedSuggestion[]) => {
      if (!activeToken || picked.length === 0) return;
      const op = activeToken.op;
      const key = activeToken.prefix;
      const inner = picked
        .map((p) => `${key}${op}${quoteIfNeeded(p.value)}`)
        .join(' or ');
      const expression = picked.length > 1 ? `(${inner})` : inner;
      // ChipEditor path: splice the OR-group as TEXT inside the open
      // mustache — no chip yet. The user types `}}` to commit.
      if (chipEditorRef.current) {
        const editor = chipEditorRef.current;
        const fullText = editor.getText();
        const before = fullText.slice(0, activeToken.startIndex);
        const after = fullText.slice(activeToken.endIndex);
        const replacement = picked.length > 1 ? `(${inner})` : inner;
        // Populate the uuid→displayName cache for every picked value BEFORE
        // splicing so the decoration is resolved on the first render.
        for (const p of picked) {
          if (p.value.startsWith('@') && p.label) {
            cacheDisplayNameForUuid(p.value, p.label);
          }
        }
        editor.setContents(before + replacement + after, haystackChips);
        setActiveToken(null);
        setPickerHighlight(0);
        setPickerOptions([]);
        setPickerSelectedValues(new Set());
        return;
      }
      // Legacy textarea path.
      const before = aiQuery.slice(0, activeToken.startIndex);
      const after = aiQuery.slice(activeToken.endIndex);
      const replacement = picked.length > 1 ? `( ${inner} )` : inner;
      const next = before + replacement + after;
      const nextCursor = before.length + replacement.length;
      setAiQuery(next);
      setAiQueryCursor(nextCursor);
      setActiveToken(null);
      setPickerHighlight(0);
      setPickerOptions([]);
      setPickerSelectedValues(new Set());
      requestAnimationFrame(() => {
        const el = aiQueryRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [activeToken, aiQuery, haystackChips],
  );

  const handleSelectedValuesChange = useCallback(
    (next: Set<string>, _anchor: string | null) => {
      setPickerSelectedValues(next);
    },
    [],
  );

  // Bridged commit used by haystack-filter-input's Enter handler. Picks the
  // current selection in display order from `pickerOptions` and forwards to
  // `handlePickManyActiveToken`.
  const handleCommitMultiSelection = useCallback(() => {
    if (pickerSelectedValues.size === 0) return;
    const orderedOpts: PickedSuggestion[] = [];
    for (const opt of pickerOptions) {
      if (pickerSelectedValues.has(opt.value)) orderedOpts.push(opt);
    }
    if (orderedOpts.length > 0) handlePickManyActiveToken(orderedOpts);
  }, [pickerSelectedValues, pickerOptions, handlePickManyActiveToken]);

  // Run the haystack-aware search (filter preview) when submitting in the
  // structured haystack composer. Sends the compiled filter + residual freetext
  // as a single query to /api/search/unified (the canonical retrieval pipeline).
  const runHaystackSearch = useCallback(async () => {
    const { filter, freetext } = buildHaystackFilter(haystackChips, aiQuery);
    if (!filter && !freetext) return;
    // The deprecated /api/search/haystack forwarder was deleted — call its
    // canonical replacement /api/search/unified directly (same {query} shape:
    // filter + freetext joined). Returns { chunks, total } or { error }.
    const query = [filter, freetext].filter(Boolean).join(' ').trim();
    setHaystackBusy(true);
    try {
      const res = await fetch('/api/search/unified', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          ...scopeRequestScope,
        }),
      });
      const data = await res.json();
      setHaystackPreview({
        filter,
        haystackCount: Array.isArray(data?.chunks) ? data.chunks.length : undefined,
        note: data?.error?.message,
      });
    } catch (err) {
      setHaystackPreview({
        filter,
        note: `error: ${(err as Error).message}`,
      });
    } finally {
      setHaystackBusy(false);
    }
  }, [haystackChips, aiQuery, aiCaseId]);

  // Click-to-apply from the sample-query panel.
  //
  // Once Task #5 lands (`POST /api/search/interpret`), this will round-trip the
  // English prompt through the interpreter to get back structured chips +
  // freetext residual. Until then, we fall back to populating the input
  // verbatim — semantic search runs over the prompt text and the user can hit
  // Enter to submit, or refine the chips manually.
  const handleSampleQuery = useCallback((q: SampleQuery) => {
    // TODO(task-5): when /api/search/interpret is live, POST {prompt} and use
    // the returned {chips, freetextResidual} to drive setHaystackChips +
    // setAiQuery; on 404 / non-200 keep the verbatim fallback below.
    setHaystackChips([]);
    setAiQuery(q.englishPrompt);
    aiQueryRef.current?.focus();
  }, []);

  // Click-to-insert a token prefix from the glossary. Appending `<token>:`
  // (with a leading space if non-empty) triggers HaystackFilterInput's
  // prefix-detector, which opens the matching picker on the next render.
  const handleSampleToken = useCallback((token: string) => {
    // Use the token's canonical operator from TOKEN_MAP (e.g. filedAfter → >=);
    // fall back to `==` for equality fields.
    const op = TOKEN_MAP[token]?.op ?? '==';
    setAiQuery((prev) => {
      const trimmed = prev.replace(/\s+$/, '');
      if (!trimmed) return `${token}${op}`;
      // Replace a dangling partial token (e.g. user typed "jud") with the
      // selected one. Otherwise append after a single space.
      const partial = trimmed.match(/(?:^|\s)(\w+)$/);
      if (partial) {
        return trimmed.replace(/(?:^|\s)(\w+)$/, (m) => (m.startsWith(' ') ? ` ${token}${op}` : `${token}${op}`));
      }
      return `${trimmed} ${token}${op}`;
    });
    aiQueryRef.current?.focus();
  }, []);

  // Mirror the singleton deep-search runner into local state. This is what
  // lets an in-flight deep search survive page navigation: the runner keeps
  // running outside the React tree, and when this component re-mounts we
  // hydrate UI from runner.getSnapshot() immediately, then track further
  // updates via the subscription.
  useEffect(() => {
    const sync = () => {
      const s = deepSearchRunner.getSnapshot();
      // If a regular AI run is in flight, let its mirror own the streaming
      // surface; otherwise mirror deep-runner state.
      const aiSnap = aiSearchRunner.getSnapshot();
      if (!aiSnap.loading) {
        setDeepProgress(s.progress);
        setStreamingAnswer(s.streamingAnswer);
        setStreamingThoughts(s.streamingThoughts);
        setStreamTokenCount(s.streamTokenCount);
        setSearchWarnings(s.warnings);
        setAiProgressLog(s.progressLog.map(p => ({
          type: 'progress',
          step: p.step,
          message: p.message,
          timestamp: p.timestamp,
        })) as AIProgressEntry[]);
      }
      // If the runner is still running, force aiLoading true so the spinner
      // and stop button reappear when the user navigates back mid-search.
      if (s.loading) setAiLoading(true);
      // Mirror completed turns scoped to this chat session.
      if (s.sessionId === currentSessionId) {
        const turns = s.turns
          .filter(t => t.sessionId === currentSessionId && t.result)
          .map((t, idx) => ({
            query: t.query,
            result: t.result!,
            searchTime: t.searchTime ?? Math.max(0, t.completedAt - s.startTime),
            // History-hydrated turns carry completedAt 0 — give them small
            // ordinals so the merged conversation keeps their order.
            completedAt: t.completedAt || idx + 1,
          }));
        if (turns.length > 0) setDeepTurns(turns);
      }
    };
    sync();
    return deepSearchRunner.subscribe(sync);
  }, [currentSessionId]);

  // Mirror the singleton regular-AI runner. Same pattern as deep-search above:
  // the runner outlives the component so an in-flight /api/search/ai stream
  // keeps producing tokens after the user navigates away from /search.
  useEffect(() => {
    const sync = () => {
      const s = aiSearchRunner.getSnapshot();
      // Only own the streaming surface when this runner is active or just
      // finished with a result for the current session. Avoid clobbering
      // deep-search visuals when the user is in deep mode.
      if (s.loading) {
        setAiLoading(true);
        setStreamingAnswer(s.streamingAnswer);
        setStreamTokenCount(s.streamTokenCount);
        setAiProgressLog(s.progressLog);
      } else if (s.streamingAnswer === null && s.progressLog.length === 0) {
        // Runner cleared its in-flight visuals on completion. If we still hold
        // a streaming buffer locally, clear it.
        // (Don't reset progressLog here — let local state hold the final log.)
      }
      // Mirror completed turns scoped to this chat session into local aiTurns.
      if (s.sessionId === currentSessionId) {
        const turns = s.turns
          .filter(t => t.sessionId === currentSessionId && t.result)
          .map((t, idx) => ({
            query: t.query,
            result: t.result!,
            searchTime: Math.max(0, t.completedAt - s.startTime),
            completedAt: t.completedAt || idx + 1,
          }));
        if (turns.length > 0) {
          // Merge: prefer the runner's turns if it has more than local state.
          setAiTurns(prev => (turns.length > prev.length ? turns : prev));
        }
      }
    };
    sync();
    return aiSearchRunner.subscribe(sync);
  }, [currentSessionId]);

  const uploadChatFiles = useCallback(async (files: File[]) => {
    const accepted = files.filter((f) => {
      const name = f.name.toLowerCase();
      const type = (f.type || '').toLowerCase();
      const okExt = name.endsWith('.pdf') || name.endsWith('.png') || name.endsWith('.jpg') || name.endsWith('.jpeg');
      const okMime = type === 'application/pdf' || type === 'image/png' || type === 'image/jpeg' || type === 'image/jpg';
      return okExt || okMime;
    });
    const skipped = files.length - accepted.length;
    if (skipped > 0) {
      console.warn(`[chat-attachments] Skipped ${skipped} unsupported file(s); only PDF/PNG/JPG allowed.`);
    }
    if (accepted.length === 0) return;
    setUploadingCount((n) => n + accepted.length);
    try {
      for (const file of accepted) {
        const fd = new FormData();
        fd.append('chatId', currentSessionId);
        fd.append('file', file);
        try {
          await fetch('/api/search/chat-attachments', { method: 'POST', body: fd });
        } catch {
          /* surfaced as ERROR row */
        }
      }
    } finally {
      setUploadingCount((n) => Math.max(0, n - accepted.length));
      setAttachmentsRefreshKey((k) => k + 1);
    }
  }, [currentSessionId]);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  }, []);
  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);
  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingFiles(false);
  }, []);
  const handleDrop = useCallback((e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = Array.from(e.dataTransfer.files);
    uploadChatFiles(files);
  }, [uploadChatFiles]);

  // Clipboard paste of images (Cmd+V): document-level listener, scoped to AI mode.
  // Uses a ref so we don't re-bind the listener on every uploadChatFiles identity change.
  const uploadChatFilesRef = useRef(uploadChatFiles);
  useEffect(() => { uploadChatFilesRef.current = uploadChatFiles; }, [uploadChatFiles]);
  useEffect(() => {
    if (mode !== 'ai') return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items || items.length === 0) return;
      const images: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) images.push(f);
        }
      }
      if (images.length === 0) return; // don't intercept plain text paste
      e.preventDefault();
      uploadChatFilesRef.current(images);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [mode]);
  // Stick-to-bottom: auto-scrolls only when the user is already near the bottom.
  // Reading older content scrolls them up → flag flips off → no autoscroll yank.
  // Default true so the first stream auto-follows.
  const stickToBottomRef = useRef(true);
  // Reveal a "Jump to latest" affordance when sticky is off and new content lands.
  const [hasNewContentBelow, setHasNewContentBelow] = useState(false);

  // Persist compareSelections as array of entries
  const compareInitialized = useRef(false);
  useEffect(() => {
    getPreference<[string, string][]>('search.compareSelections').then(stored => {
      if (stored !== null) setCompareSelections(currentCompareSelections(stored));
      compareInitialized.current = true;
    }).catch(() => { compareInitialized.current = true; });
  }, []);
  useEffect(() => {
    if (!compareInitialized.current) return;
    setPreference('search.compareSelections', Array.from(compareSelections.entries())).catch(() => {});
  }, [compareSelections]);

  // Analysis tools state — persisted via IndexedDB
  const [selectedToolName, setSelectedToolNameState] = usePersistedState<string | null>('search.selectedTool', initialToolName ?? null);
  const [toolResult, setToolResult] = useState<{ toolName: string; data: any; executionTimeMs: number; resultCount: number; error?: string } | null>(null);
  const [toolLoading, setToolLoading] = useState(false);
  const [collapsedCats, setCollapsedCatsState] = useState<Set<string>>(new Set());
  const [infoTab, setInfoTab] = usePersistedState<'settings' | 'workflows' | 'history' | 'bookmarks' | 'docs' | 'haystack'>('search.infoTab', 'settings');
  const [selectedWorkflowIds, setSelectedWorkflowIds] = usePersistedState<string[]>('search.selectedWorkflowIds', []);

  // Persist collapsed categories as array
  const collapsedInitialized = useRef(false);
  useEffect(() => {
    getPreference<string[]>('search.collapsedCategories').then(stored => {
      if (stored !== null) setCollapsedCatsState(new Set(stored));
      collapsedInitialized.current = true;
    }).catch(() => { collapsedInitialized.current = true; });
  }, []);
  useEffect(() => {
    if (!collapsedInitialized.current) return;
    setPreference('search.collapsedCategories', Array.from(collapsedCats)).catch(() => {});
  }, [collapsedCats]);

  // Debounced boolean-syntax check on the AI query — drives the inline
  // syntax indicator and (when Advanced is off) the one-time hint toast.
  useEffect(() => {
    const trimmed = aiQuery.trim();
    // Boolean operators (and/or/not, fields) are only honored inside `{{ }}`
    // chip syntax, so only validate — and surface the "use lowercase and/or/not"
    // error — when the query actually contains chips. Plain prose is free text
    // and must never trip the Axon validator.
    if (!trimmed || !/\{\{[\s\S]*?\}\}/.test(trimmed)) {
      setBoolParseResult(null);
      return;
    }
    const t = setTimeout(() => {
      const r = parseBooleanQuery(trimmed);
      setBoolParseResult(r);
      // #55: hint banner gone — booleanMode is always on now.
    }, 250);
    return () => clearTimeout(t);
  }, [aiQuery, booleanMode, boolHintDismissed]);

  // Summary counts for the "boolean parsed" pill
  const boolSummary = React.useMemo(() => {
    if (!boolParseResult || !boolParseResult.ok || !boolParseResult.hasOperators) return null;
    let terms = 0, ops = 0;
    const walk = (n: any) => {
      if (!n) return;
      if (n.op === 'TERM') { terms++; return; }
      if (n.op === 'NOT') { ops++; walk(n.child); return; }
      ops++;
      for (const c of n.children ?? []) walk(c);
    };
    walk(boolParseResult.ast);
    return { terms, ops };
  }, [boolParseResult]);

  // Dynamic Ollama models — fetched from the running Ollama instance
  const [ollamaModels, setOllamaModels] = useState<AIModelDef[] | null>(null);
  const [ollamaModelsLoading, setOllamaModelsLoading] = useState(false);
  const [ollamaDefaultModel, setOllamaDefaultModel] = useState<string | null>(ollamaCompletionModel ?? null);
  const ollamaFetchedRef = useRef(false);

  // Refs for Cmd+K
  const aiQueryRef = useRef<HTMLTextAreaElement>(null);
// TipTap editor handle — populated when Filter mode is on so the picker
// `handlePickActiveToken` can insert chip nodes directly.
const chipEditorRef = useRef<ChipEditorHandle | null>(null);
// Selected chip — set when the user clicks a chip pill; drives the
// SelectedChipEditor textarea shown above the main composer.
const [selectedChip, setSelectedChip] = useState<{ pos: number; expression: string } | null>(null);
// Hovered chip (Phase 5) — when set, HaystackPreviewGrid rescopes to that
// chip's filter only. null = combined-grid mode.
const [hoverChip, setHoverChip] = useState<{ expression: string; displayName: string | null } | null>(null);
  const directQueryRef = useRef<HTMLInputElement>(null);

  // URL-driven navigation helpers
  // Build AI sub-mode URL
  const getAiUrl = useCallback((deep: boolean, compare: boolean) => {
    if (deep) return '/search/ai/deep';
    if (compare) return '/search/ai/compare';
    return '/search/ai';
  }, []);

  const setMode = useCallback((m: SearchMode) => {
    setModeState(m);
    setPreference('search.mode', m).catch(() => {});
    if (m === 'ai') router.push(getAiUrl(deepSearchMode, compareMode), { scroll: false });
    else if (m === 'direct') router.push('/search/direct', { scroll: false });
    else if (m === 'analysis') router.push('/search/analysistools', { scroll: false });
  }, [router, deepSearchMode, compareMode, getAiUrl]);

  const setSelectedToolName = useCallback((name: string | null) => {
    setSelectedToolNameState(name);
    if (name && toolSlugMap[name]) {
      router.push(`/search/analysistools/${toolSlugMap[name]}`, { scroll: false });
    } else {
      router.push('/search/analysistools', { scroll: false });
    }
  }, [router, toolSlugMap]);

  // Derived
  const caseOptions = cases.map(c => c.name);
  const caseNameToId = new Map(cases.map(c => [c.name, c.id]));
  const caseIdToName = new Map(cases.map(c => [c.id, c.name]));
  const enabledTools = tools.filter(t => t.enabled);
  const selectedTool = enabledTools.find(t => t.name === selectedToolName) || null;

  // Group tools by category
  const groupedTools = new Map<string, ToolInfo[]>();
  for (const cat of CATEGORY_ORDER) {
    const catTools = enabledTools.filter(t => t.category === cat);
    if (catTools.length > 0) groupedTools.set(cat, catTools);
  }

  // ---------------------------------------------------------------------------
  // Cmd+K keyboard shortcut
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        if (mode === 'ai') aiQueryRef.current?.focus();
        else if (mode === 'direct') directQueryRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [mode]);

  // ---------------------------------------------------------------------------
  // Fetch Ollama models dynamically when Ollama is configured
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (ollamaFetchedRef.current) return;
    if (!configuredProviders.ollama) return;
    ollamaFetchedRef.current = true;
    setOllamaModelsLoading(true);

    fetch('/api/ollama/models')
      .then(r => r.json())
      .then(data => {
        const fetched: AIModelDef[] = (data.models && data.models.length > 0)
          ? data.models.map((m: any) => ({ id: m.id, label: m.label || m.id }))
          : [];
        if (fetched.length > 0) setOllamaModels(fetched);

        // Use the default completion model from the backend config
        const defaultModel = data.defaultModel || ollamaCompletionModel;
        if (defaultModel) setOllamaDefaultModel(defaultModel);

        // Reset persisted model if it's no longer available on the Ollama server
        if (aiProvider === 'ollama' && aiModel && fetched.length > 0) {
          const available = fetched.some(m => m.id === aiModel);
          if (!available && defaultModel) {
            setAiModel(defaultModel);
          }
        }
      })
      .catch(() => {
        // Fall back to hardcoded list
      })
      .finally(() => setOllamaModelsLoading(false));
  }, [configuredProviders.ollama]);

  // Auto-adjust settings to the selected model. Two jobs:
  // 1. A persisted model that fell out of the catalog would fail the server
  //    allow-list — move to its replacement, or to the provider's default.
  //    Ollama has its own availability check above.
  // 2. Clamp effort to what the model supports (e.g. persisted 'max' on a
  //    model that tops out at 'xhigh' → 'xhigh') so a stale persisted setting
  //    never produces an invalid request or a dead selector.
  useEffect(() => {
    if (aiProvider !== 'ollama') {
      const models = AI_PROVIDERS[aiProvider as AIProviderKey]?.models ?? [];
      if (models.length > 0 && aiModel && !models.some(m => m.id === aiModel)) {
        setAiModel(catalogModelId(aiProvider as AIProviderKey, aiModel));
        return; // effect re-runs with the corrected model
      }
    }
    const caps = getModelCaps(aiProvider as AIProviderKey, aiModel);
    if (caps.effort && !caps.effort.includes(effort as EffortLevel)) {
      setEffort(clampEffort(effort as EffortLevel, caps.effort));
    }
  }, [aiProvider, aiModel, effort, setAiModel, setEffort]);

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------

  const handleProviderChange = (key: string) => {
    setAiProvider(key);
    const models = getModels(key, ollamaDefaultModel ?? undefined, ollamaModels);
    // For Ollama, default to the backend-configured completion model
    if (key === 'ollama' && ollamaDefaultModel && models.some(m => m.id === ollamaDefaultModel)) {
      setAiModel(ollamaDefaultModel);
    } else {
      setAiModel(key === 'ollama' ? models[0]?.id ?? '' : DEFAULT_MODELS[key as AIProviderKey] ?? '');
    }
  };

  // Case scope is per-turn metadata now — changing it applies to the NEXT
  // question and no longer wipes the conversation. (persistSession relocates
  // the saved file to the new case directory and saveSession removes the
  // stale copy, so history shows no duplicates.)
  const handleCaseFilterChange = useCallback((newCaseId: string) => {
    if (newCaseId === aiCaseId) return;
    setAiCaseId(newCaseId);
  }, [aiCaseId, setAiCaseId]);

  const toggleCompareProvider = (key: string) => {
    setCompareSelections(prev => {
      const next = new Map(prev);
      if (next.has(key)) next.delete(key);
      else {
        const models = getModels(key, ollamaCompletionModel, ollamaModels);
        const defaultId = key !== 'ollama'
          ? DEFAULT_MODELS[key as AIProviderKey] ?? ''
          : ollamaDefaultModel && models.some(m => m.id === ollamaDefaultModel)
            ? ollamaDefaultModel
            : models[0]?.id ?? '';
        next.set(key, defaultId);
      }
      return next;
    });
  };

  const setCompareModel = (providerKey: string, modelId: string) => {
    setCompareSelections(prev => { const next = new Map(prev); next.set(providerKey, modelId); return next; });
  };

  // Direct search
  const handleDirectSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directQuery.trim()) { setDirectError('Please enter a search query'); return; }
    setDirectLoading(true);
    setDirectError(null);
    setDirectResults([]);
    setSelectedResult(null);
    setDirectSearchTime(null);
    const t0 = performance.now();
    try {
      const endpoint = directMode === 'semantic' ? '/api/search/semantic' : '/api/search/pattern';
      const params = new URLSearchParams({ query: directQuery.trim(), ...(directCaseId && { caseId: directCaseId }) });
      const res = await fetch(`${endpoint}?${params}`);
      const data = await res.json();
      if (!res.ok) {
        // The access check sends `error` as a string, the search sends an object.
        throw new Error(data.error?.message || (typeof data.error === 'string' && data.error) || 'Search failed');
      }
      setDirectResults(data.results || []);
      setDirectSearchTime(Math.round(performance.now() - t0));
    } catch (err) {
      setDirectError(err instanceof Error ? err.message : 'An error occurred');
    } finally {
      setDirectLoading(false);
    }
  };

  // AI search — delegates to module-scoped singleton runner so the request
  // survives page navigation. Local UI state is mirrored via the subscribe
  // effect below.
  const doAISearch = async (
    provider: string,
    model: string,
    query?: string,
    history?: Array<{ role: 'user' | 'assistant'; content: string }>,
  ): Promise<AISearchResult> => {
    const q = (query || aiQuery).trim();
    setSearchStartTime(prev => prev || Date.now());
    setThinkingExpanded(true);
    const result = await aiSearchRunner.start({
      query: q,
      provider,
      model,
      ...scopeRequestScope,
      sessionId: currentSessionId,
      thinking: thinkingMode,
      maxTokens,
      effort,
      useRlm,
      booleanMode,
      ...(history && history.length > 0 ? { history } : {}),
      ...(selectedWorkflowIds.length > 0 ? { workflowIds: selectedWorkflowIds } : {}),
    });
    // Auto-collapse thinking log after result arrives
    setTimeout(() => setThinkingExpanded(false), 300);
    if (!result) throw new Error('AI search completed without result');
    return result;
  };

  const doDeepSearch = async (
    provider: string,
    model: string,
    query?: string,
    history?: Array<{ role: 'user' | 'assistant'; content: string }>,
    rlmOverride?: boolean,
    multiPassOverride?: boolean,
  ): Promise<DeepSearchResult> => {
    const q = (query || aiQuery).trim();
    const result = await deepSearchRunner.start({
      query: q,
      provider,
      model,
      ...scopeRequestScope,
      sessionId: currentSessionId,
      thinking: thinkingMode,
      maxTokens,
      effort,
      multiPass: multiPassOverride ?? multiPass,
      useRlm: rlmOverride ?? useRlm,
      ...(history && history.length > 0 ? { history } : {}),
      ...(selectedWorkflowIds.length > 0 ? { workflowIds: selectedWorkflowIds } : {}),
    });
    if (!result) {
      // Runner sets lastError on abort/failure; surface it to the caller so
      // the existing catch path in handleAISearch fires.
      const err = deepSearchRunner.getSnapshot().lastError || 'Deep search failed';
      const e = new Error(err);
      if (/aborted|stopped/i.test(err)) (e as any).name = 'AbortError';
      throw e;
    }
    return result;
  };

  // Auto-scroll chat to bottom (force = always, even if user scrolled up)
  const scrollChatToBottom = useCallback((opts?: { force?: boolean; behavior?: ScrollBehavior }) => {
    const force = opts?.force ?? false;
    const behavior = opts?.behavior ?? 'smooth';
    setTimeout(() => {
      const el = chatScrollRef.current;
      if (!el) return;
      if (!force && !stickToBottomRef.current) return;
      el.scrollTo({ top: el.scrollHeight, behavior });
      stickToBottomRef.current = true;
      setHasNewContentBelow(false);
    }, 50);
  }, []);

  // Track whether the user is near the bottom; only auto-scroll when they are.
  const handleChatScroll = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const wasSticky = stickToBottomRef.current;
    stickToBottomRef.current = distFromBottom < 80;
    if (stickToBottomRef.current && !wasSticky) setHasNewContentBelow(false);
  }, []);

  // Auto-follow streaming output: when streamingAnswer or deep progress updates,
  // scroll if user is sticky; otherwise surface a "new content" pill.
  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    if (!aiLoading) return;
    if (stickToBottomRef.current) {
      // No timeout — chase the stream tightly. instant for snappy feel.
      el.scrollTo({ top: el.scrollHeight, behavior: 'instant' as ScrollBehavior });
    } else {
      setHasNewContentBelow(true);
    }
  }, [streamingAnswer, deepProgress, aiLoading]);

  // Persist chat session to server
  const persistSession = useCallback((
    sessionAiTurns: AIConversationTurn[],
    sessionDeepTurns: DeepSearchTurn[],
    sessionId: string,
  ) => {
    const mode = deepSearchMode ? 'deep' : compareMode ? 'compare' : 'ai';
    const turns: Array<{ role: 'user' | 'assistant'; content: string; mode?: string; provider?: string; model?: string; searchTime?: number | null; sources?: any[]; searchStats?: any; subQueries?: string[] }> = [];

    // Serialize BOTH turn arrays interleaved by completion order — a
    // conversation can mix single-shot and deep turns (and models) turn by
    // turn. Per-turn provider/model come from the RESULT (what actually
    // produced the turn), never from the currently selected toolbar state:
    // stamping selection-at-persist-time silently relabeled every earlier
    // turn whenever the user switched models mid-chat.
    const merged = [
      ...sessionAiTurns.map(t => ({ kind: 'ai' as const, t: t as AIConversationTurn | DeepSearchTurn })),
      ...sessionDeepTurns.map(t => ({ kind: 'deep' as const, t: t as AIConversationTurn | DeepSearchTurn })),
    ].sort((a, b) => (a.t.completedAt ?? 0) - (b.t.completedAt ?? 0));

    for (const item of merged) {
      const turnMode = item.kind === 'deep' ? 'deep' : mode === 'compare' ? 'compare' : 'ai';
      if (item.kind === 'deep') {
        const t = item.t as DeepSearchTurn;
        turns.push({ role: 'user', content: t.query, mode: 'deep' });
        turns.push({
          role: 'assistant',
          content: t.result.report,
          mode: 'deep',
          provider: t.result.provider || aiProvider,
          model: t.result.model || aiModel,
          searchTime: t.searchTime,
          sources: t.result.sources?.map(s => ({
            text: s.text,
            document: s.document,
            page: s.page,
            score: s.score,
            citation: s.citation,
            citationShort: s.citationShort,
            filingType: s.filingType,
            caseNumber: s.caseNumber,
            filingSlug: s.filingSlug,
            // ChunkProvenance — history replay must show the same structure
            // chips/links as the live result (task #13; this save path was a
            // projection the audit missed)
            documentId: s.documentId,
            blockType: s.blockType,
            headingPath: s.headingPath,
            speakers: s.speakers,
            tableMarkdown: s.tableMarkdown,
          })),
          searchStats: t.result.searchStats,
          subQueries: t.result.subQueries,
          thoughts: t.result.thoughts,
        } as any);
      } else {
        const t = item.t as AIConversationTurn;
        turns.push({ role: 'user', content: t.query, mode: turnMode });
        turns.push({
          role: 'assistant',
          content: t.result.answer,
          mode: turnMode,
          provider: t.result.provider || aiProvider,
          model: t.result.model || aiModel,
          searchTime: t.searchTime,
          sources: t.result.sources?.map((s: any) => ({
            text: s.text || s.content || '',
            document: s.document || s.fileName || '',
            page: s.page || s.pageNumber || 0,
            score: s.score,
            citation: s.citation,
            citationShort: s.citationShort,
            filingType: s.filingType,
            caseNumber: s.caseNumber,
            filingSlug: s.filingSlug,
            documentId: s.documentId,
            blockType: s.blockType,
            headingPath: s.headingPath,
            speakers: s.speakers,
            tableMarkdown: s.tableMarkdown,
          })),
        });
      }
    }

    if (turns.length === 0) return;

    const caseName = aiCaseId ? cases.find(c => c.id === aiCaseId)?.name : undefined;
    const caseNumber = caseName?.match(/\d{2}-\d{2}-\d{5}-\w+/)?.[0] || caseName;

    fetch('/api/chat/history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: sessionId,
        mode,
        provider: aiProvider,
        model: aiModel,
        caseNumber: caseNumber || undefined,
        caseId: aiCaseId || undefined,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        firstQuery: turns[0]?.content || '',
        turnCount: turns.length,
        turns,
      }),
    }).catch(() => {});
  }, [deepSearchMode, compareMode, aiCaseId, aiProvider, aiModel, cases]);

  // Delete a single turn from the active conversation and PERSIST the edit, so
  // the removed turn doesn't reappear on refresh. If no turns remain in the
  // active mode, remove the saved session entirely (persistSession no-ops on an
  // empty turn list and would otherwise leave the stale file on disk).
  const deleteTurn = useCallback((mode: 'ai' | 'deep', index: number) => {
    let nextAi = aiTurns;
    let nextDeep = deepTurns;
    if (mode === 'ai') {
      nextAi = aiTurns.filter((_, idx) => idx !== index);
      setAiTurns(nextAi);
    } else {
      nextDeep = deepTurns.filter((_, idx) => idx !== index);
      setDeepTurns(nextDeep);
    }
    const remaining = deepSearchMode ? nextDeep.length : nextAi.length;
    if (remaining > 0) {
      persistSession(nextAi, nextDeep, currentSessionId);
    } else {
      fetch(`/api/chat/history/${currentSessionId}`, { method: 'DELETE' }).catch(() => {});
    }
  }, [aiTurns, deepTurns, deepSearchMode, currentSessionId, persistSession]);

  const handleAISearch = async (e: React.FormEvent) => {
    e.preventDefault();

    // Build the submitted query from the ChipEditor's DOC, not the
    // chip-stripped `aiQuery` mirror. serializeDoc splits the editor into text
    // + chips as two separate streams, so once a `{{ ... }}` mustache
    // materializes into a FilterChipNode it disappears from `aiQuery` — and the
    // backend (segmentChipsAndIntents) only sees filters that are inline
    // `{{ raw }}` markers. Reading the composer string here keeps chips in the
    // query (in source order) regardless of materialization timing, and fixes
    // the "returns results once, then 0 matches" intermittency.
    const composer = (useHaystackFilters && chipEditorRef.current)
      ? chipEditorRef.current.getComposerString()
      : aiQuery;
    const currentQuery = composer.trim();
    if (!currentQuery) { setAiError('Please enter a question'); return; }

    // Adaptive-RAG routing (docs/tasks/01) — OPT-IN. In Auto mode a cheap,
    // zero-latency heuristic picks the tier; otherwise the manual Deep/RLM
    // toggles stay authoritative (default), so behavior is unchanged unless the
    // user turns Auto on. Compare mode is never auto-routed.
    let effectiveDeep = deepSearchMode;
    let effectiveRlm = useRlm;
    let effectiveMultiPass: boolean | undefined;
    if (searchAuto && !compareMode) {
      const decision = classifyQueryComplexity(currentQuery, segmentChipsAndIntents(currentQuery));
      // `deep-report` is the deep tier with multi-pass synthesis switched on.
      effectiveDeep = decision.route === 'deep' || decision.route === 'deep-report' || decision.route === 'rlm';
      effectiveRlm = decision.route === 'rlm';
      if (decision.route === 'deep-report') effectiveMultiPass = true;
      setRouteNotice(`Auto → ${decision.route}: ${decision.reason}`);
    } else {
      setRouteNotice(null);
    }

    // Snapshot the editor content so we can restore it verbatim on error.
    // getText() is the chip-stripped text; haystackChips carries the chips —
    // setContents(text, chips) round-trips them back exactly.
    const prevChipText = chipEditorRef.current?.getText() ?? aiQuery;
    const prevChips = haystackChips;

    // Determine if this is a new conversation or follow-up
    const isFollowUp = aiTurns.length > 0 || deepTurns.length > 0;

    aiAbortRef.current = new AbortController();
    aiStoppedRef.current = false;
    setAiStopping(false);
    setAiLoading(true);
    setAiError(null);
    setSearchWarnings([]);

    // User just submitted — they want to see what happens next. Force-snap to
    // bottom and arm the sticky flag so the upcoming stream auto-follows.
    stickToBottomRef.current = true;
    scrollChatToBottom({ force: true });
    setStreamTokenCount(0);
    setSearchStartTime(Date.now());

    // Reset per-search transient state on EVERY submission (including
    // follow-ups). Previously only the !isFollowUp branch cleared these, so
    // a follow-up's stream appended onto the previous turn's text — making it
    // look like the new answer was being added to the same box.
    setStreamingAnswer(null);
    setDeepProgress(null);
    setAiProgressLog([]);
    setSearchWarnings([]);

    if (!isFollowUp) {
      // New conversation — clear everything
      setAiResults([]);
      setAiTurns([]);
      setDeepTurns([]);
      setDeepProgress(null);
      setAiProgressLog([]);
      setSearchStartTime(Date.now());
      setThinkingExpanded(true);
      setStreamingAnswer(null);
      setAiSearchTime(null);
    }

    // Clear the mirror AND the editor doc so chips don't silently re-submit on
    // the next query. Restored from the snapshot above if the search errors.
    setAiQuery('');
    setHaystackChips([]);
    chipEditorRef.current?.setContents('', []);

    const t0 = performance.now();
    try {
      if (effectiveDeep && !compareMode) {
        if (!aiProvider) { setAiError('Select a provider'); setAiLoading(false); return; }
        if (!aiModel) { setAiError('Select a model'); setAiLoading(false); return; }

        // Build history from existing deep turns
        const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
        for (const turn of deepTurns) {
          history.push({ role: 'user', content: turn.query });
          history.push({ role: 'assistant', content: turn.result.report });
        }

        // Runner owns the in-flight + completed state for deep search. The
        // mirror effect copies runner.turns into local deepTurns, so we don't
        // append the turn here. The await resolves once the runner records
        // the completed turn. effectiveRlm reflects the Auto router (or the
        // manual RLM toggle when Auto is off).
        await doDeepSearch(aiProvider, aiModel, currentQuery, history.length > 0 ? history : undefined, effectiveRlm, effectiveMultiPass);
        setDeepProgress(null);
        scrollChatToBottom();
      } else if (compareMode) {
        const entries = Array.from(compareSelections.entries()).filter(([p]) => configuredProviders[p]);
        if (entries.length === 0) { setAiError('Select at least one configured provider'); setAiLoading(false); return; }
        const promises = entries.map(async ([p, m]) => {
          if (!m) return null;
          try { return await doAISearch(p, m, currentQuery); }
          catch { return { answer: `Error from ${getProviderName(p)}`, sources: [], model: m, provider: p, usage: { inputTokens: 0, outputTokens: 0 } } as AISearchResult; }
        });
        const results = (await Promise.all(promises)).filter(Boolean) as AISearchResult[];
        setAiTurns(prev => [...prev, ...results.map(r => ({ query: currentQuery, result: r, searchTime: Math.round(performance.now() - t0) }))]);
        setAiResults(results);
        scrollChatToBottom();
      } else {
        if (!aiProvider) { setAiError('Select a provider'); setAiLoading(false); return; }
        if (!aiModel) { setAiError('Select a model'); setAiLoading(false); return; }

        // Build history from existing turns
        const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
        for (const turn of aiTurns) {
          history.push({ role: 'user', content: turn.query });
          history.push({ role: 'assistant', content: turn.result.answer });
        }

        const result = await doAISearch(aiProvider, aiModel, currentQuery, history.length > 0 ? history : undefined);
        setAiTurns(prev => [...prev, { query: currentQuery, result, searchTime: Math.round(performance.now() - t0) }]);
        scrollChatToBottom();
      }
      setAiSearchTime(Math.round(performance.now() - t0));

      // Persist session immediately using the complete data we already have
      // (Don't rely on React state which may not be flushed yet)
      setTimeout(() => {
        if (aiStoppedRef.current) return; // user stopped — skip persist
        setAiTurns(latestAi => {
          setDeepTurns(latestDeep => {
            persistSession(latestAi, latestDeep, currentSessionId);
            return latestDeep;
          });
          return latestAi;
        });
      }, 500);
    } catch (err) {
      const aborted = aiStoppedRef.current
        || (err instanceof DOMException && err.name === 'AbortError')
        || (err instanceof Error && /aborted/i.test(err.message));
      if (aborted) {
        setAiError('Search stopped');
      } else {
        setAiError(err instanceof Error ? err.message : 'An error occurred');
      }
      // Restore query (text + chips) on error so the user can retry. Round-trip
      // through setContents so materialized chips reappear in the editor too.
      if (!aiStoppedRef.current) {
        setAiQuery(prevChipText);
        setHaystackChips(prevChips);
        chipEditorRef.current?.setContents(prevChipText, prevChips);
      }
      setDeepProgress(null);
      setStreamingAnswer(null);
    } finally {
      aiAbortRef.current = null;
      setAiLoading(false);
      setAiStopping(false);
    }
  };

  const handleStopAI = useCallback(() => {
    aiStoppedRef.current = true;
    if (aiAbortRef.current) aiAbortRef.current.abort();
    // Both runners live outside this component (so they can survive page
    // navigation), so abort them explicitly too.
    deepSearchRunner.abort();
    aiSearchRunner.abort();
    setAiStopping(true);
    setAiError('Search stopped');
    setDeepProgress(null);
    setStreamingAnswer(null);
    setAiProgressLog([]);
    // aiLoading stays true; the running async function will transition it
    // via the catch + finally path in handleAISearch. This avoids button
    // swap during the click and avoids stale buffered events repopulating
    // progress state after Stop.
  }, []);

  // Start new chat — clear conversation
  const handleNewChat = useCallback(() => {
    setAiTurns([]);
    setDeepTurns([]);
    setAiResults([]);
    setAiError(null);
    setAiSearchTime(null);
    setDeepProgress(null);
    setAiProgressLog([]);
    setStreamingAnswer(null);
    setAiQuery('');
    const nextSession = `session-${Date.now()}`;
    setChatSessionId(nextSession);
    setCurrentSessionId(nextSession);
    deepSearchRunner.reset(nextSession);
    aiSearchRunner.reset(nextSession);
    aiQueryRef.current?.focus();
    // Drop the /search/history/<id> URL (if any) so a reload doesn't reopen the
    // old chat over this fresh one.
    if (initialChatId) router.push('/search/ai', { scroll: false });
  }, [initialChatId, router]);

  // ---------------------------------------------------------------------------
  // Presets — save/apply/delete named setting combos
  // ---------------------------------------------------------------------------

  const saveCurrentAsPreset = useCallback(() => {
    const name = presetNameDraft.trim();
    if (!name) return;
    const now = new Date().toISOString();
    const preset: SearchPreset = {
      id: `preset-${Date.now()}`,
      name,
      version: 1,
      createdAt: now,
      updatedAt: now,
      settings: {
        provider: aiProvider,
        model: aiModel,
        auto: searchAuto,
        deep: deepSearchMode,
        rlm: useRlm,
        compare: compareMode,
        thinking: thinkingMode,
        multiPass,
        maxTokens,
        effort: effort as SearchPreset['settings']['effort'],
        includeCaseScope: presetIncludeCase,
        ...(presetIncludeCase && aiCaseId ? { caseId: aiCaseId } : {}),
        ...(compareMode ? { compareSelections: Array.from(compareSelections.entries()) } : {}),
      },
    };
    setPresets([...presets, preset]);
    setActivePresetId(preset.id);
    setPresetNameDraft('');
    setPresetIncludeCase(false);
    fetch('/api/search/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset }),
    }).catch(() => {});
  }, [presetNameDraft, presetIncludeCase, presets, setPresets, setActivePresetId, aiProvider, aiModel, searchAuto, deepSearchMode, useRlm, compareMode, thinkingMode, multiPass, maxTokens, effort, aiCaseId, compareSelections]);

  const applyPreset = useCallback((p: SearchPreset) => {
    const s = p.settings;
    // NEVER route through handleProviderChange — it overwrites the model with
    // the provider's first entry, silently discarding the preset's model.
    const model = currentModelId(s.provider, s.model);
    setAiProvider(s.provider);
    setAiModel(model);
    setSearchAuto(s.auto);
    setUseRlm(s.rlm);
    setThinkingMode(s.thinking);
    setMultiPass(s.multiPass);
    setMaxTokens(s.maxTokens);
    const caps = getModelCaps(s.provider as AIProviderKey, model);
    setEffort(caps.effort && !caps.effort.includes(s.effort) ? clampEffort(s.effort, caps.effort) : s.effort);
    if (s.compare && s.compareSelections) {
      setCompareSelections(currentCompareSelections(s.compareSelections));
    }
    // Deep/Compare navigate like the toggles do — the conversation survives
    // the remount (module-scoped session id + runner rehydration).
    if (s.deep !== deepSearchMode || s.compare !== compareMode) {
      setDeepSearchMode(s.deep);
      setCompareMode(s.compare);
      router.push(getAiUrl(s.deep, s.compare), { scroll: false });
    }
    // Case scope only when the preset explicitly carries it (opt-in). Scope is
    // non-destructive now — it applies to the next question.
    if (s.includeCaseScope && s.caseId !== undefined && s.caseId !== aiCaseId) {
      handleCaseFilterChange(s.caseId);
    }
    setActivePresetId(p.id);
  }, [deepSearchMode, compareMode, aiCaseId, setAiProvider, setAiModel, setSearchAuto, setUseRlm, setThinkingMode, setMultiPass, setMaxTokens, setEffort, setDeepSearchMode, setCompareMode, setActivePresetId, router, getAiUrl, handleCaseFilterChange]);

  const deletePreset = useCallback((id: string) => {
    setPresets(presets.filter(p => p.id !== id));
    if (activePresetId === id) setActivePresetId('');
    fetch(`/api/search/presets/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  }, [presets, activePresetId, setPresets, setActivePresetId]);

  // Active preset + dirty flag for the toolbar dropdown: "dirty" = live
  // settings have diverged from the selected preset since it was applied.
  const activePreset = presets.find(p => p.id === activePresetId) || null;
  const activePresetDirty = !!activePreset && (() => {
    const s = activePreset.settings;
    const model = currentModelId(s.provider, s.model);
    // The same clamp as applyPreset, or a clamped effort always reads as a change
    const allowed = getModelCaps(s.provider as AIProviderKey, model).effort;
    const presetEffort = allowed ? clampEffort(s.effort, allowed) : s.effort;
    return s.provider !== aiProvider || model !== aiModel || s.auto !== searchAuto
      || s.deep !== deepSearchMode || s.rlm !== useRlm || s.compare !== compareMode
      || s.thinking !== thinkingMode || s.multiPass !== multiPass
      || s.maxTokens !== maxTokens || presetEffort !== effort;
  })();

  // Monotonic token so a slow in-flight load can't clobber a newer one when the
  // user clicks through several history items quickly (the "messes up the data
  // on load" race).
  const loadSessionToken = useRef(0);

  // Load a saved session from history
  const loadSession = useCallback(async (sessionId: string) => {
    const token = ++loadSessionToken.current;
    try {
      const res = await fetch(`/api/chat/history/${sessionId}`);
      if (loadSessionToken.current !== token) return; // superseded by a newer load
      if (!res.ok) return;
      const { session } = await res.json();
      if (loadSessionToken.current !== token) return; // superseded after await
      if (!session) return;

      // Fully reset transient chat state before hydrating so nothing bleeds in
      // from the previously open chat (streaming answer, progress log, draft
      // query, errors, timings). setAiTurns/setDeepTurns are reset again below.
      setAiResults([]);
      setAiError(null);
      setAiSearchTime(null);
      setDeepProgress(null);
      setAiProgressLog([]);
      setStreamingAnswer(null);
      setStreamingThoughts(null);
      setAiQuery('');

      // Set mode
      if (session.mode === 'deep') {
        setDeepSearchMode(true);
        setCompareMode(false);
      } else if (session.mode === 'compare') {
        setCompareMode(true);
        setDeepSearchMode(false);
      } else {
        setDeepSearchMode(false);
        setCompareMode(false);
      }

      // Set provider/model
      if (session.provider) setAiProvider(session.provider);
      if (session.model) setAiModel(session.model);
      if (session.caseId) setAiCaseId(session.caseId);

      // Hydrate turns
      setChatSessionId(session.id);
      setCurrentSessionId(session.id);
      setAiTurns([]);
      setDeepTurns([]);
      setAiResults([]);
      setAiError(null);

      // Reconstruct turns from pairs, routing each PAIR by its per-turn mode
      // — a saved conversation can interleave single-shot and deep turns.
      // Files written before per-turn metadata existed fall back to the
      // session-level mode/provider/model. `ordinal` preserves the on-disk
      // order when the merged conversation view re-sorts by completedAt.
      const newDeepTurns: DeepSearchTurn[] = [];
      const newAiTurns: AIConversationTurn[] = [];
      let ordinal = 0;
      for (let i = 0; i < session.turns.length - 1; i += 2) {
        const userTurn = session.turns[i];
        const assistantTurn = session.turns[i + 1];
        if (userTurn?.role !== 'user' || assistantTurn?.role !== 'assistant') continue;
        ordinal += 1;
        const turnModel = assistantTurn.model || session.model;
        const turnProvider = assistantTurn.provider || session.provider;
        const turnMode = assistantTurn.mode || session.mode;
        if (turnMode === 'deep') {
          newDeepTurns.push({
            query: userTurn.content,
            result: {
              report: assistantTurn.content,
              sources: assistantTurn.sources || [],
              subQueries: assistantTurn.subQueries || [],
              intent: '',
              searchStats: assistantTurn.searchStats || { totalRetrieved: 0, uniqueAfterDedup: 0, finalAfterRerank: 0, subQueryCount: 0 },
              model: turnModel,
              provider: turnProvider,
              // Absent on sessions saved before the thoughts trace existed.
              ...(assistantTurn.thoughts ? { thoughts: assistantTurn.thoughts } : {}),
            },
            searchTime: assistantTurn.searchTime ?? null,
            completedAt: ordinal,
          });
        } else {
          newAiTurns.push({
            query: userTurn.content,
            result: {
              answer: assistantTurn.content,
              // Sources are on disk — restore them (replays previously
              // dropped citations for regular-AI turns).
              sources: (assistantTurn.sources || []).map((s: any) => ({
                text: s.text || '',
                document: s.document || '',
                page: s.page || 0,
                score: 0,
                citation: s.citation,
                citationShort: s.citationShort,
              })),
              model: turnModel,
              provider: turnProvider,
              usage: { inputTokens: 0, outputTokens: 0 },
            },
            searchTime: assistantTurn.searchTime ?? null,
            completedAt: ordinal,
          });
        }
      }
      setDeepTurns(newDeepTurns);
      setAiTurns(newAiTurns);
      // Seed BOTH singleton runners with the loaded history so follow-up
      // searches APPEND to these turns instead of replacing them (and
      // overwriting the saved file with a single turn pair), and so a
      // Deep/Compare remount rehydrates the conversation from the runner
      // snapshots. Synchronous tail of loadSession — the cancellation guards
      // above already ensure a superseded load never reaches this point.
      deepSearchRunner.hydrate(session.id, newDeepTurns.map(t => ({
        query: t.query,
        sessionId: session.id,
        result: t.result,
        // Global ordinal, not 0 — keeps the interleaved order stable when the
        // mirror effect later rebuilds component state from this snapshot.
        completedAt: t.completedAt ?? 0,
        searchTime: t.searchTime ?? undefined,
      })));
      aiSearchRunner.hydrate(session.id, newAiTurns.map(t => ({
        query: t.query,
        sessionId: session.id,
        result: t.result,
        completedAt: t.completedAt ?? 0,
      })));

      scrollChatToBottom();
    } catch (err) {
      console.error('Failed to load session:', err);
    }
  }, [scrollChatToBottom, setAiProvider, setAiModel, setAiCaseId, setDeepSearchMode, setCompareMode]);

  // Drive loading off the URL: /search/history/<chatId> (initial visit, reload,
  // shared link, or in-app navigation from the history list) hydrates that chat.
  // Keyed on initialChatId so each navigation re-runs; the early-return avoids
  // re-fetching the chat that's already open.
  useEffect(() => {
    if (!initialChatId) return;
    if (initialChatId === currentSessionId) return;
    loadSession(initialChatId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialChatId]);

  // Analysis tool execution
  const handleToolExecute = useCallback(async (params: Record<string, any>) => {
    if (!selectedTool) return;
    if (!aiProvider || !aiModel) {
      setToolResult({ toolName: selectedTool.name, data: null, executionTimeMs: 0, resultCount: 0, error: 'Select a provider and model before running analysis tools.' });
      return;
    }
    setToolLoading(true);
    const start = performance.now();
    try {
      const execBody: Record<string, any> = {
        tool: selectedTool.name,
        params,
        provider: aiProvider,
        model: aiModel,
        // The dashboard is the operator's own surface: the `routed` profile
        // keeps its provider picker honoured. A missing profile would be
        // treated as `local` (fail-closed) and refuse cloud providers.
        profile: 'routed',
      };
      console.log('[AnalysisTool] Executing', selectedTool.name, 'with provider:', aiProvider, 'model:', aiModel);
      const res = await fetch('/api/mcp/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(execBody),
      });
      const ms = performance.now() - start;
      const data = await res.json();
      if (!res.ok) {
        setToolResult({ toolName: selectedTool.name, data: null, executionTimeMs: ms, resultCount: 0, error: data.error?.message || 'Execution failed' });
      } else {
        // Tools return results under different keys
        const RESULT_KEYS = ['results', 'contradictions', 'evolution', 'events', 'obligations', 'entities', 'citations'];
        const resultsArr = RESULT_KEYS.map(k => data[k]).find(v => Array.isArray(v));
        setToolResult({ toolName: selectedTool.name, data, executionTimeMs: ms, resultCount: resultsArr ? resultsArr.length : 0 });
      }
    } catch (err: any) {
      setToolResult({ toolName: selectedTool.name, data: null, executionTimeMs: performance.now() - start, resultCount: 0, error: err.message });
    } finally {
      setToolLoading(false);
    }
  }, [selectedTool, aiProvider, aiModel]);

  const toggleCategory = (cat: string) => {
    setCollapsedCatsState(prev => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat); else next.add(cat);
      return next;
    });
  };

  const compareEntries = Array.from(compareSelections.entries()).filter(([p]) => configuredProviders[p]);

  // Check if conversation has any turns
  const hasConversation = aiTurns.length > 0 || deepTurns.length > 0 || (compareMode && aiResults.length > 0);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="flex h-full">
      {/* ================================================================= */}
      {/* LEFT SIDEBAR — Search Mode */}
      {/* ================================================================= */}
      <aside className="flex-shrink-0 border-r border-gray-200 bg-gray-50/80 flex flex-col" style={{ width: columnWidths.left }}>
        <div className="p-3 border-b border-gray-200">
          <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Tools</h2>
        </div>
        <nav className="p-2 space-y-1">
          <button
            onClick={() => setMode('ai')}
            className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium transition-colors ${
              mode === 'ai' ? 'bg-blue-50 text-blue-700' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
            }`}
          >
            <svg className={`w-4 h-4 shrink-0 ${mode === 'ai' ? 'text-blue-600' : 'text-gray-400'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.455 2.456L21.75 6l-1.036.259a3.375 3.375 0 00-2.455 2.456z" />
            </svg>
            AI Search
          </button>
          <button
            onClick={() => setMode('direct')}
            className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium transition-colors ${
              mode === 'direct' ? 'bg-blue-50 text-blue-700' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
            }`}
          >
            <svg className={`w-4 h-4 shrink-0 ${mode === 'direct' ? 'text-blue-600' : 'text-gray-400'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
            </svg>
            Direct Search
          </button>
          <button
            onClick={() => setMode('analysis')}
            className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium transition-colors ${
              mode === 'analysis' ? 'bg-blue-50 text-blue-700' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
            }`}
          >
            <svg className={`w-4 h-4 shrink-0 ${mode === 'analysis' ? 'text-blue-600' : 'text-gray-400'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 3.104v5.714a2.25 2.25 0 01-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 014.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0112 15a9.065 9.065 0 00-6.23.693L5 14.5m14.8.8l1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0112 21c-2.773 0-5.491-.235-8.135-.687-1.718-.293-2.3-2.379-1.067-3.61L5 14.5" />
            </svg>
            Analysis Tools
          </button>
        </nav>
      </aside>

      <ResizableDivider side="left" onResizeStart={startResize} />

      {/* ================================================================= */}
      {/* FILTER LOGIC COLUMN — appears in AI mode when Advanced (boolean) is on */}
      {/* ================================================================= */}
      {mode === 'ai' && booleanMode && (
        <FilterLogicPanel
          collapsed={filterLogicCollapsed}
          onToggleCollapsed={toggleFilterLogicCollapsed}
          onInsertExample={(text) => {
            setAiQuery(prev => (prev && !prev.endsWith(' ') ? prev + ' ' : prev) + text);
            aiQueryRef.current?.focus();
          }}
        />
      )}

      {/* ================================================================= */}
      {/* ANALYSIS TOOLS COLUMN — appears when analysis mode is active */}
      {/* ================================================================= */}
      {mode === 'analysis' && (
        <aside className="w-56 flex-shrink-0 border-r border-gray-200 bg-white flex flex-col overflow-y-auto">
          <div className="p-3 border-b border-gray-200">
            <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Analysis Tools</h3>
            <p className="text-[10px] text-gray-400 mt-0.5">{enabledTools.length} available</p>
          </div>
          {enabledTools.length === 0 ? (
            <div className="p-4 text-center">
              <p className="text-xs text-gray-400">No tools enabled</p>
            </div>
          ) : (
            <nav className="p-2 space-y-0.5">
              {enabledTools.map(tool => {
                const isActive = tool.name === selectedToolName;
                const status = !tool.enabled ? 'disabled' : tool.ready ? 'ready' : 'not_ready';
                return (
                  <button key={tool.name}
                    onClick={() => { setSelectedToolName(tool.name); setToolResult(null); }}
                    className={`w-full text-left px-2.5 py-2 rounded-md text-sm transition-colors ${
                      isActive
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-gray-700 hover:bg-gray-50 hover:text-gray-900'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <MCPHealthIndicator status={status} />
                      <span className="font-medium text-xs leading-tight">{tool.displayName}</span>
                    </div>
                  </button>
                );
              })}
            </nav>
          )}
        </aside>
      )}

      {/* ================================================================= */}
      {/* CENTER — Top Bar + Main Content */}
      {/* ================================================================= */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <div className="flex-shrink-0 bg-white border-b border-gray-200 px-6 py-3">
          <div className="flex items-center gap-4">
            {/* Left side — mode-specific controls */}
            {mode === 'ai' && !compareMode && (
              <button
                type="button"
                onClick={() => setInfoTab('settings')}
                className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-gray-200 bg-gray-50 hover:bg-gray-100 transition-colors text-sm text-gray-700 max-w-[420px]"
                title="Search settings moved to the right panel — click to open"
              >
                <svg className="w-3.5 h-3.5 text-gray-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.343 3.94c.09-.542.56-.94 1.11-.94h1.093c.55 0 1.02.398 1.11.94l.149.894c.07.424.384.764.78.93.398.164.855.142 1.205-.108l.737-.527a1.125 1.125 0 011.45.12l.773.774c.39.389.44 1.002.12 1.45l-.527.737c-.25.35-.272.806-.107 1.204.165.397.505.71.93.78l.893.15c.543.09.94.56.94 1.109v1.094c0 .55-.397 1.02-.94 1.11l-.893.149c-.425.07-.765.383-.93.78-.165.398-.143.854.107 1.204l.527.738c.32.447.269 1.06-.12 1.45l-.774.773a1.125 1.125 0 01-1.449.12l-.738-.527c-.35-.25-.806-.272-1.203-.107-.397.165-.71.505-.781.929l-.149.894c-.09.542-.56.94-1.11.94h-1.094c-.55 0-1.019-.398-1.11-.94l-.148-.894c-.071-.424-.384-.764-.781-.93-.398-.164-.854-.142-1.204.108l-.738.527c-.447.32-1.06.269-1.45-.12l-.773-.774a1.125 1.125 0 01-.12-1.45l.527-.737c.25-.35.273-.806.108-1.204-.165-.397-.505-.71-.93-.78l-.894-.15c-.542-.09-.94-.56-.94-1.109v-1.094c0-.55.398-1.02.94-1.11l.894-.149c.424-.07.765-.383.93-.78.165-.398.142-.854-.108-1.204l-.526-.738a1.125 1.125 0 01.12-1.45l.773-.773a1.125 1.125 0 011.45-.12l.737.527c.35.25.807.272 1.204.107.397-.165.71-.505.78-.929l.15-.894z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                <span className="truncate font-medium">
                  {getModels(aiProvider, ollamaCompletionModel, ollamaModels).find(m => m.id === aiModel)?.label || aiModel || 'Choose model'}
                </span>
                <span className="text-gray-300">·</span>
                <span className="truncate text-gray-500">
                  {cases.find(c => c.id === aiCaseId)?.name || 'All Cases'}
                </span>
                {(deepSearchMode || useRlm || searchAuto || multiPass) && (
                  <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-medium">
                    {[searchAuto && 'Auto', deepSearchMode && 'Deep', useRlm && 'RLM', multiPass && 'Multi-Pass'].filter(Boolean).join(' · ')}
                  </span>
                )}
              </button>
            )}
            {mode === 'ai' && compareMode && (
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium text-indigo-600">Compare Mode</span>
                <div className="w-px h-6 bg-gray-200" />
                <select
                  value={aiCaseId}
                  onChange={e => handleCaseFilterChange(e.target.value)}
                  className="px-3 py-1.5 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-white max-w-[300px]"
                >
                  <option value="">All Cases</option>
                  {cases.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            )}
            {mode === 'direct' && (
              <div className="flex items-center gap-3">
                <div className="flex gap-1">
                  {(['semantic', 'pattern'] as const).map(m => (
                    <button key={m} type="button" onClick={() => setDirectMode(m)}
                      className={`px-3 py-1.5 rounded-md font-medium text-sm transition-colors ${
                        directMode === m ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                      }`}
                    >
                      {m === 'semantic' ? 'Semantic' : 'Pattern'}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-gray-500">
                  {directMode === 'semantic' ? 'Natural language search using AI embeddings' : 'Regex pattern matching for exact searches'}
                </p>
              </div>
            )}
            {mode === 'analysis' && (
              <div className="flex items-center gap-3">
                <select value={aiProvider} onChange={e => handleProviderChange(e.target.value)}
                  className="px-3 py-1.5 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-white"
                >
                  <option value="">Provider...</option>
                  {PROVIDERS.map(p => (
                    <option key={p.key} value={p.key} disabled={!configuredProviders[p.key]}>
                      {p.name}{!configuredProviders[p.key] ? ' (no key)' : ''}
                    </option>
                  ))}
                </select>
                <select value={aiModel} onChange={e => setAiModel(e.target.value)} disabled={!aiProvider}
                  className="px-3 py-1.5 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-white disabled:bg-gray-50"
                >
                  {!aiProvider && <option value="">Model...</option>}
                  {aiProvider === 'ollama' && ollamaModelsLoading && <option value="">Loading...</option>}
                  {getModels(aiProvider, ollamaCompletionModel, ollamaModels).map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
                {selectedTool && (
                  <>
                    <div className="w-px h-6 bg-gray-200" />
                    <MCPHealthIndicator status={selectedTool.ready ? 'ready' : 'not_ready'} />
                    <h3 className="text-base font-semibold text-gray-900">{selectedTool.displayName}</h3>
                    <MCPCategoryBadge category={selectedTool.category} />
                  </>
                )}
                {!selectedTool && (
                  <>
                    <div className="w-px h-6 bg-gray-200" />
                    <span className="text-sm text-gray-400">Select a tool from the sidebar</span>
                  </>
                )}
              </div>
            )}

            {/* Right side — preset + new chat + toggles + embedding badge */}
            <div className="ml-auto flex items-center gap-3">
              {mode === 'ai' && !compareMode && (
                <select
                  value={activePreset && !activePresetDirty ? activePreset.id : ''}
                  onChange={(e) => {
                    const p = presets.find(x => x.id === e.target.value);
                    if (p) applyPreset(p);
                  }}
                  className="px-2.5 py-1.5 border border-gray-200 rounded-md text-sm bg-gray-50 hover:bg-gray-100 text-gray-700 font-medium focus:ring-2 focus:ring-blue-500 focus:border-transparent max-w-[220px] truncate"
                  title="Apply a saved search preset. Create presets in the Settings tab (right panel)."
                >
                  <option value="" disabled={presets.length > 0}>
                    {activePreset && activePresetDirty
                      ? `${activePreset.name} (modified)`
                      : presets.length === 0 ? 'No presets yet' : 'Custom'}
                  </option>
                  {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              )}
              {mode === 'ai' && !compareMode && scopeSetActive && ((scopeSet?.caseIds.length ?? 0) > 0 || (scopeSet?.filingIds.length ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={() => router.push('/scope')}
                  className="shrink-0 text-[10px] px-2 py-1 rounded-full bg-indigo-100 text-indigo-700 font-medium hover:bg-indigo-200 transition-colors"
                  title={`Graph scope active (${scopeSet.filingIds.length} filings, ${scopeSet.caseIds.length} cases) — overrides preset/case scope. Click to edit.`}
                >
                  Graph scope
                </button>
              )}
              {mode === 'ai' && (
                <div className="flex items-center gap-4">
                  {/* Settings controls moved to the right-panel Settings tab
                      (first tab, left of Workflows). The toolbar keeps only
                      New Chat + the summary chip on the left. */}
                  {hasConversation && (
                    <button type="button" onClick={handleNewChat}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-gray-600 hover:bg-gray-100 transition-colors"
                      title="Start new conversation"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                      </svg>
                      New Chat
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Main Content */}
        <main
          className={`flex-1 bg-gray-50 ${mode === 'analysis' ? 'flex overflow-hidden' : ''} ${mode === 'ai' ? `relative flex ${useHaystackFilters ? 'flex-row' : 'flex-col'} overflow-hidden` : ''} ${mode === 'direct' ? 'overflow-auto' : ''}`}
          onDragEnter={mode === 'ai' ? handleDragEnter : undefined}
          onDragOver={mode === 'ai' ? handleDragOver : undefined}
          onDragLeave={mode === 'ai' ? handleDragLeave : undefined}
          onDrop={mode === 'ai' ? handleDrop : undefined}
        >

          {/* ---- AI Search Mode — Chat Layout ---- */}
          {/* When haystackMode is on, the outer container is flex-row and the
              sample-query rail renders to the left of the chat column. When
              off, the outer is flex-col (legacy single-column) and no rail.
              The chat column itself is always flex-col with the scrollable
              conversation + fixed input. */}
          {mode === 'ai' && useHaystackFilters && (
            <div className="flex flex-col min-w-0 gap-2 w-80 flex-shrink-0 border-r border-gray-200 bg-white overflow-y-auto p-2">
              {activeToken ? (
                <ActiveTokenSuggestions
                  active={activeToken}
                  scope={haystackChips.flatMap((c) => {
                    // Field chips: map key → tag and forward as-is.
                    if ((c as { kind?: string }).kind === undefined || (c as { kind?: string }).kind === 'field') {
                      const fc = c as { key: string; value: string; op?: '=='|'!='|'>='|'<='|'>'|'<' };
                      const def = (TOKEN_MAP as Record<string, { tag: string }>)[fc.key];
                      return [{ tag: def?.tag ?? fc.key, op: fc.op ?? '==', value: fc.value }];
                    }
                    // Expression chips: parse the raw expression and extract
                    // any top-level `tag==@uuid` atoms so the picker can
                    // cascade on them (e.g. case==@A inside a chip should
                    // still scope a downstream filingRef picker).
                    if ((c as { kind?: string }).kind === 'expression') {
                      const ec = c as { raw: string };
                      const atoms: Array<{ tag: string; op: string; value: string }> = [];
                      const re = /\b([A-Za-z_][\w]*)\s*(==|!=|>=|<=|>|<)\s*(@[\w-]+|"[^"]*"|[\w-]+)/g;
                      let m: RegExpExecArray | null;
                      while ((m = re.exec(ec.raw)) !== null) {
                        atoms.push({ tag: m[1], op: m[2], value: m[3].replace(/^["']|["']$/g, '') });
                      }
                      return atoms;
                    }
                    return [];
                  })}
                  highlight={pickerHighlight}
                  onPick={handlePickActiveToken}
                  onPickMany={handlePickManyActiveToken}
                  onOptionsChange={setPickerOptions}
                  onHighlightReset={() => setPickerHighlight(0)}
                  selectedValues={pickerSelectedValues}
                  onSelectedValuesChange={handleSelectedValuesChange}
                  alreadyInExpression={alreadyInExpression}
                />
              ) : (
                <SampleQueryPanel
                  onSelectQuery={handleSampleQuery}
                  onSelectToken={handleSampleToken}
                />
              )}
              {tokenSuggestions.length > 0 && (
                <TokenNameSuggestions
                  suggestions={tokenSuggestions}
                  highlight={tokenSuggestionHighlight}
                  onPick={handleRailPickTokenName}
                />
              )}
            </div>
          )}
          {mode === 'ai' && (
            <div className={useHaystackFilters ? 'flex-1 flex flex-col overflow-hidden min-w-0' : 'contents'}>
              {isDraggingFiles && (
                <div className="absolute inset-0 z-30 pointer-events-none flex items-center justify-center bg-blue-500/10 border-4 border-dashed border-blue-400 rounded-lg">
                  <div className="bg-white px-6 py-4 rounded-lg shadow-lg border border-blue-200">
                    <div className="text-blue-700 font-medium">Drop PDFs or images to add to this chat</div>
                    <div className="text-xs text-blue-500 mt-1">PDF, PNG, JPG · indexed into this chat&apos;s search</div>
                  </div>
                </div>
              )}
              {uploadingCount > 0 && (
                <div className="absolute top-2 right-2 z-20 bg-blue-600 text-white text-xs px-2 py-1 rounded shadow">
                  Uploading {uploadingCount} file{uploadingCount === 1 ? '' : 's'}…
                </div>
              )}
              {/* Compare provider selection — shown above conversation when in compare mode */}
              {compareMode && (
                <div className="flex-shrink-0 bg-white border-b border-gray-200 px-6 py-3">
                  <label className="block text-xs font-medium text-gray-500 mb-2">Select Providers &amp; Models to Compare</label>
                  <div className="flex flex-wrap gap-2">
                    {PROVIDERS.map(p => {
                      const configured = configuredProviders[p.key];
                      const selected = compareSelections.has(p.key);
                      const selectedModelId = compareSelections.get(p.key) ?? '';
                      const models = getModels(p.key, ollamaCompletionModel, ollamaModels);
                      return (
                        <div key={p.key} className={`inline-flex items-center gap-2 border rounded-lg px-3 py-1.5 transition-colors ${
                          !configured ? 'bg-gray-50 border-gray-200 opacity-50' :
                          selected ? 'border-blue-300 bg-blue-50' : 'border-gray-200'
                        }`}>
                          <input type="checkbox" checked={selected} disabled={!configured}
                            onChange={() => toggleCompareProvider(p.key)}
                            className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 disabled:opacity-50" />
                          <span className="text-sm font-medium text-gray-700">{p.name}</span>
                          {!configured && <span className="text-[10px] text-gray-400">No key</span>}
                          {configured && selected && (
                            <select value={selectedModelId} onChange={e => setCompareModel(p.key, e.target.value)}
                              className="px-2 py-0.5 border border-gray-300 rounded text-xs bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                            >
                              {models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                            </select>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Scrollable conversation area */}
              <div ref={chatScrollRef} onScroll={handleChatScroll} className="flex-1 overflow-y-auto px-6 py-6 relative">
                <div className={`${(filterLogicCollapsed || !booleanMode) ? 'max-w-5xl' : 'max-w-3xl'} mx-auto space-y-4`}>
                  {/* Empty state — shown when no conversation */}
                  {!hasConversation && !aiLoading && !aiError && (
                    <div className="flex flex-col items-center justify-center h-full min-h-[300px] text-center">
                      <svg className="w-16 h-16 text-gray-200 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={0.75}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.455 2.456L21.75 6l-1.036.259a3.375 3.375 0 00-2.455 2.456z" />
                      </svg>
                      <h3 className="text-lg font-medium text-gray-400 mb-1">Ask Your Legal Documents</h3>
                      <p className="text-sm text-gray-400">
                        {deepSearchMode ? 'Deep Search analyzes your question with multiple sub-queries for comprehensive answers.' :
                         compareMode ? 'Compare answers from multiple AI providers side by side.' :
                         'Ask a question and get AI-powered answers grounded in your case materials.'}
                      </p>
                      <kbd className="mt-4 inline-flex items-center gap-1 px-2.5 py-1 rounded border border-gray-200 bg-gray-50 text-xs text-gray-400 font-mono">
                        <span className="text-[10px]">&#8984;</span>K
                      </kbd>
                    </div>
                  )}

                  {/* Conversation turns — ONE ordered list interleaving
                      single-shot and deep turns by completion time. Toggling
                      Deep changes what the NEXT turn does, not which history
                      is visible (the old per-mode branches made a mode switch
                      look like a wiped chat). Compare keeps its block below. */}
                  {!compareMode && [
                    ...aiTurns.map((turn, i) => ({ kind: 'ai' as const, turn, i })),
                    ...deepTurns.map((turn, i) => ({ kind: 'deep' as const, turn, i })),
                  ]
                    .sort((a, b) => (a.turn.completedAt ?? 0) - (b.turn.completedAt ?? 0))
                    .map((item) => (
                    <div key={`${item.kind}-${item.i}`} className="space-y-3">
                      {/* User bubble */}
                      <div className="flex items-start gap-2 group/turn">
                        <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center shrink-0 mt-0.5">
                          <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                          </svg>
                        </div>
                        <div className="bg-gray-100 rounded-lg px-4 py-2.5 max-w-[80%]">
                          <p className="text-sm text-gray-800">{item.turn.query}</p>
                        </div>
                        <button
                          onClick={() => deleteTurn(item.kind, item.i)}
                          className="opacity-0 group-hover/turn:opacity-100 transition-opacity p-1 rounded hover:bg-red-100 shrink-0 mt-0.5"
                          title="Delete this turn"
                        >
                          <svg className="w-3.5 h-3.5 text-red-400 hover:text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                          </svg>
                        </button>
                      </div>
                      {/* Response card by turn kind */}
                      {item.kind === 'ai'
                        ? <AIResultCard result={item.turn.result} searchTime={item.turn.searchTime} />
                        : <DeepSearchResultCard result={item.turn.result} searchTime={item.turn.searchTime} />}
                    </div>
                  ))}

                  {/* Compare mode results */}
                  {compareMode && aiResults.length > 0 && (
                    <>
                      {/* User bubble for the query */}
                      {aiTurns.length > 0 && (
                        <div className="flex items-start gap-2">
                          <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center shrink-0 mt-0.5">
                            <svg className="w-3.5 h-3.5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                            </svg>
                          </div>
                          <div className="bg-gray-100 rounded-lg px-4 py-2.5 max-w-[80%]">
                            <p className="text-sm text-gray-800">{aiTurns[0]?.query}</p>
                          </div>
                        </div>
                      )}
                      {/* Comparison banner */}
                      <div className="bg-indigo-50 border border-indigo-200 rounded-lg px-4 py-3">
                        <p className="text-xs font-medium text-indigo-600 mb-2">Comparing</p>
                        <div className="flex flex-wrap gap-2">
                          {aiResults.map((r, i) => (
                            <span key={i} className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-medium bg-white border border-indigo-200 text-indigo-800 shadow-sm">
                              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: ['#3b82f6', '#8b5cf6', '#f59e0b', '#ef4444'][i % 4] }} />
                              {getProviderName(r.provider)}: {getModelLabel(r.provider, r.model)}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className={`grid gap-4 ${aiResults.length === 1 ? 'grid-cols-1' : aiResults.length === 2 ? 'grid-cols-2' : 'grid-cols-1 md:grid-cols-2'}`}>
                        {aiResults.map((result, i) => <AIResultCard key={i} result={result} compact colorIndex={i} />)}
                      </div>
                    </>
                  )}

                  {/* Deep Search Progress — sticky so it stays visible while
                      the streaming answer card grows below it. Without sticky,
                      stick-to-bottom pins the user to the answer tail and the
                      progress card scrolls off-screen, hiding stage info. */}
                  {aiLoading && !aiStopping && deepSearchMode && deepProgress && (
                    <div className="sticky top-0 z-10 -mx-6 px-6 py-1 bg-gray-50/95 backdrop-blur-sm">
                      <DeepSearchProgressCard progress={deepProgress} startTime={searchStartTime || Date.now()} tokenCount={streamTokenCount} />
                    </div>
                  )}
                  {!aiStopping && routeNotice && (
                    <div className="bg-purple-50 border border-purple-200 rounded-lg px-3 py-1.5">
                      <p className="text-[11px] text-purple-800"><span className="font-medium">Routing:</span> {routeNotice}</p>
                    </div>
                  )}
                  {!aiStopping && searchWarnings.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 space-y-1">
                      <p className="text-xs font-medium text-amber-900">Warnings</p>
                      {searchWarnings.map((w, i) => (
                        <p key={i} className="text-xs text-amber-800 flex items-start gap-2">
                          {w.count && w.count > 1 && (
                            <span className="inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-amber-200 text-amber-900 text-[10px] font-semibold shrink-0">
                              ×{w.count}
                            </span>
                          )}
                          <span>
                            <span className="font-medium">{w.source}{w.host ? ` (${w.host})` : ''}:</span> {w.message}
                          </span>
                        </p>
                      ))}
                    </div>
                  )}

                  {/* Thinking log for regular AI search */}
                  {!deepSearchMode && !aiStopping && (aiLoading || aiProgressLog.length > 0) && (
                    <AIThinkingLog
                      entries={aiProgressLog}
                      expanded={thinkingExpanded}
                      onToggle={() => setThinkingExpanded(e => !e)}
                      startTime={searchStartTime}
                      loading={aiLoading}
                    />
                  )}

                  {/* Live research trace — opens while the run is thinking and
                      collapses once report tokens start arriving. */}
                  {streamingThoughts && aiLoading && !aiStopping && deepSearchMode && (
                    <ThoughtsPanel
                      text={streamingThoughts}
                      streaming
                      answerStarted={!!streamingAnswer}
                    />
                  )}

                  {/* Streaming answer (shows while tokens arrive, before final result) */}
                  {streamingAnswer !== null && aiLoading && !aiStopping && (
                    <div className={`bg-white rounded-lg shadow-sm border p-4 ${deepSearchMode ? 'border-indigo-200' : 'border-purple-200'}`}>
                      {deepSearchMode && (
                        <p className="text-xs font-medium text-indigo-700 mb-2">Streaming research report…</p>
                      )}
                      <div className="prose prose-sm max-w-none text-gray-800">
                        <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{streamingAnswer}</ReactMarkdown>
                      </div>
                      <span className={`inline-block w-1.5 h-4 animate-pulse ml-0.5 rounded-sm ${deepSearchMode ? 'bg-indigo-400' : 'bg-purple-400'}`} />
                    </div>
                  )}

                  {/* AI Error */}
                  {aiError && (
                    <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                      <p className="text-red-800 text-sm">{aiError}</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Jump-to-latest pill — appears when user is scrolled up while new content arrives below */}
              {hasNewContentBelow && aiLoading && (
                <button
                  type="button"
                  onClick={() => scrollChatToBottom({ force: true })}
                  className="absolute left-1/2 -translate-x-1/2 bottom-[calc(var(--input-h,80px)+12px)] z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-indigo-600 text-white text-xs font-medium shadow-lg hover:bg-indigo-700 transition-colors"
                  style={{ bottom: `calc(${inputHeight}px + 24px)` }}
                  title="Jump to latest"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 13.5L12 21m0 0l-7.5-7.5M12 21V3" />
                  </svg>
                  New content
                </button>
              )}

              {/* Per-chat attachments strip — appears above the input */}
              <ChatAttachmentsStrip chatId={currentSessionId} refreshKey={attachmentsRefreshKey} />

              {/* Fixed bottom input with drag-resizable top edge */}
              <div className="flex-shrink-0 bg-white">
                {/* Drag handle — matches sidebar ResizableDivider pattern */}
                <div
                  className="h-1 cursor-ns-resize hover:bg-blue-400 active:bg-blue-500 transition-colors border-t border-gray-200"
                  onMouseDown={e => {
                    e.preventDefault();
                    const startY = e.clientY;
                    const startH = inputHeight;
                    document.body.style.cursor = 'ns-resize';
                    document.body.style.userSelect = 'none';
                    const onMove = (ev: MouseEvent) => {
                      const delta = startY - ev.clientY;
                      setInputHeight(Math.max(48, Math.min(window.innerHeight * 0.5, startH + delta)));
                    };
                    const onUp = () => {
                      document.removeEventListener('mousemove', onMove);
                      document.removeEventListener('mouseup', onUp);
                      document.body.style.cursor = '';
                      document.body.style.userSelect = '';
                    };
                    document.addEventListener('mousemove', onMove);
                    document.addEventListener('mouseup', onUp);
                  }}
                  title="Drag to resize input area"
                />
                <div className="px-6 py-4">
                {/* Composer container — when the Filter Logic left-rail
                    panel is collapsed (or absent because booleanMode=off),
                    widen the max-width so the textarea flows alongside the
                    collapsed 32px rail instead of staying centered in a
                    skinny 768px column. Operator request 2026-05-27:
                    "When i minimize Filter Logic can you place the text
                    along side it". */}
                <div className={(filterLogicCollapsed || !booleanMode) ? 'max-w-5xl mx-auto' : 'max-w-3xl mx-auto'}>
                  <form onSubmit={e => {
                    // Always run the actual AI / Deep / Compare search. Filter
                    // chips are folded into the query inline as `{{ raw }}`
                    // (ChipEditor.getComposerString → handleAISearch), so the
                    // backend's segmentChipsAndIntents turns them into structured
                    // filters. The previous short-circuit routed EVERY submit
                    // (including Deep Search) to runHaystackSearch() whenever a
                    // chip was present — but that only runs a slow record-count
                    // PREVIEW and never reached deep search, so deep search was
                    // unreachable with any filter chip applied.
                    handleAISearch(e);
                  }} className="block">
                    {haystackMode ? (
                      // Option A composer for haystack/filter mode — one
                      // rounded card holds the chip filter input + bottom
                      // action bar (mode pills left, submit right).
                      <div className="relative w-full rounded-2xl border border-gray-300 bg-white shadow-sm focus-within:ring-2 focus-within:ring-purple-500 focus-within:border-transparent transition-shadow">
                        <div className="px-3 pt-3 pb-14">
                          <HaystackFilterInput
                            ref={haystackInputRef}
                            chips={haystackChips}
                            onChipsChange={setHaystackChips}
                            freetext={aiQuery}
                            onFreetextChange={setAiQuery}
                            onSubmit={() => {
                              if (haystackChips.length > 0) {
                                void runHaystackSearch();
                              } else if (aiQuery.trim() && !aiLoading) {
                                handleAISearch(new Event('submit') as unknown as React.FormEvent);
                              }
                            }}
                            placeholder={hasConversation ? 'Ask a follow-up… (try judge== hearingDate>=)' : 'Filter or ask… (try judge== hearingDate>= motionType==)'}
                            disabled={aiLoading || haystackBusy}
                            className="w-full"
                            style={{ minHeight: inputHeight }}
                            onActiveTokenChange={setActiveToken}
                            pickerOptions={pickerOptions}
                            pickerHighlight={pickerHighlight}
                            onPickerHighlightChange={setPickerHighlight}
                            onTokenSuggestionsChange={setTokenSuggestions}
                            onTokenHighlightChange={setTokenSuggestionHighlight}
                            pendingMultiSelectionCount={pickerSelectedValues.size}
                            onCommitMultiSelection={handleCommitMultiSelection}
                          />
                        </div>
                        {/* Action bar — mode pills left, submit right */}
                        <div className="absolute bottom-2.5 left-3 flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const newDeep = !deepSearchMode;
                              setDeepSearchMode(newDeep);
                              if (newDeep && compareMode) setCompareMode(false);
                            }}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${deepSearchMode ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                            title="Deep Search — multi-query decomposition for complex research"
                          >Deep</button>
                          <button
                            type="button"
                            onClick={() => setUseRlm(!useRlm)}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${useRlm ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                            title="Route synthesis through ss-rlm (Recursive Language Model)"
                          >RLM</button>
                          <button
                            type="button"
                            onClick={() => {
                              const newCompare = !compareMode;
                              setCompareMode(newCompare);
                              if (newCompare) setDeepSearchMode(false);
                            }}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${compareMode ? 'bg-amber-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                            title="Compare answers across providers/models"
                          >Compare</button>
                        </div>
                        <div className="absolute bottom-2.5 right-2.5">
                          {aiLoading ? (
                            <button
                              type="button"
                              onClick={handleStopAI}
                              disabled={aiStopping}
                              className="px-3.5 py-2 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700 disabled:bg-red-400 disabled:cursor-wait transition-colors whitespace-nowrap inline-flex items-center gap-1.5 shadow"
                            >
                              <span className="inline-block w-2.5 h-2.5 bg-white rounded-sm" />
                              {aiStopping ? 'Stopping…' : 'Stop'}
                            </button>
                          ) : (
                            <button
                              type="submit"
                              disabled={!aiQuery.trim() && haystackChips.length === 0}
                              className="px-3.5 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-700 disabled:bg-gray-200 disabled:text-gray-400 disabled:cursor-not-allowed transition-colors whitespace-nowrap inline-flex items-center gap-1.5 shadow"
                              title={compareMode ? 'Compare' : deepSearchMode ? 'Deep Search' : 'Ask AI'}
                            >
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
                              </svg>
                              {compareMode ? 'Compare' : deepSearchMode ? 'Deep Search' : 'Ask AI'}
                            </button>
                          )}
                        </div>
                      </div>
                    ) : booleanMode && chipComposer ? (
                      <div className="flex items-end gap-3">
                        <div className="flex-1">
                          <BooleanChipComposer
                            value={aiQuery}
                            onChange={setAiQuery}
                            onSubmit={() => {
                              if (aiQuery.trim() && !aiLoading) {
                                handleAISearch(new Event('submit') as unknown as React.FormEvent);
                              }
                            }}
                            fieldNames={BOOLEAN_FIELD_NAMES}
                            placeholder={hasConversation ? 'Ask a follow-up…' : 'Build a boolean query (and / or / not / phrases / fields)…'}
                          />
                        </div>
                        {aiLoading ? (
                          <button type="button" onClick={handleStopAI} disabled={aiStopping}
                            className="px-5 py-2.5 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700 disabled:bg-red-400 disabled:cursor-wait transition-colors whitespace-nowrap inline-flex items-center gap-2">
                            <span className="inline-block w-2.5 h-2.5 bg-white rounded-sm" />
                            {aiStopping ? 'Stopping…' : 'Stop'}
                          </button>
                        ) : (
                          <button type="submit" disabled={!aiQuery.trim()}
                            className="px-5 py-2.5 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-700 disabled:bg-gray-300 disabled:cursor-not-allowed transition-colors whitespace-nowrap">
                            {compareMode ? 'Compare' : deepSearchMode ? 'Deep Search' : 'Ask AI'}
                          </button>
                        )}
                      </div>
                    ) : (
                      // ── Option A composer: textarea + inline action chips +
                      // submit button all share one rounded card. Auto-grows
                      // up to max-h, wraps long lines (overflow-wrap: anywhere),
                      // submit anchored bottom-right inside the box.
                      <div className="relative w-full rounded-2xl border border-gray-300 bg-white shadow-sm focus-within:ring-2 focus-within:ring-purple-500 focus-within:border-transparent transition-shadow">
                        {/* Haystack chip strip — when Filter mode is ON,
                            always visible (even with zero chips) so the
                            user has a fixed home for filter syntax.
                            Chips here are extracted from CLOSED
                            `{{ key==value }}` blocks in the textarea
                            (see onChange handler below). Each chip is
                            deletable via its × button.

                            Additionally, an UNCLOSED `{{ ... ` is shown
                            as a dashed-border "pending chip" with the
                            in-progress content updating live as the user
                            types — so it's visually obvious you're inside
                            a filter rather than typing freetext. When the
                            user types `}}`, the onChange handler extracts
                            the chip; the pending preview disappears. */}
                        {/* Selected-chip editor — replaces the old chipsOnly
                            strip. Click any chip pill to open its Axon
                            expression in this multi-line textarea. */}
                        {useHaystackFilters && (
                          <div className="px-4 pt-3 pb-2 border-b border-gray-100">
                            <div className="flex items-center justify-between mb-1.5">
                              <label className="text-[10px] uppercase tracking-wider text-gray-500 font-medium">
                                {selectedChip ? 'Editing filter' : 'Filter editor'}
                              </label>
                              {selectedChip && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedChip(null)}
                                  className="text-[10px] text-gray-400 hover:text-gray-700"
                                >
                                  done
                                </button>
                              )}
                            </div>
                            {selectedChip ? (
                              <SelectedChipEditor
                                key={selectedChip.pos}
                                initialExpression={selectedChip.expression}
                                onCommit={(next) => {
                                  const editor = chipEditorRef.current;
                                  if (!editor) return;
                                  editor.patchChipAt(selectedChip.pos, next.trim());
                                  setSelectedChip({ pos: selectedChip.pos, expression: next.trim() });
                                }}
                                onDelete={() => {
                                  const editor = chipEditorRef.current;
                                  if (!editor) return;
                                  editor.deleteChipAt(selectedChip.pos);
                                  setSelectedChip(null);
                                }}
                              />
                            ) : (
                              <div className="text-[11px] text-gray-400 py-3 italic">
                                Click any chip below to edit its Axon expression here, or type{' '}
                                <code className="px-1 py-0.5 bg-gray-100 rounded text-purple-700 font-mono text-[10px]">{'{{'}</code>{' '}
                                in the composer to start a new one.
                              </div>
                            )}
                          </div>
                        )}
                        {/* ChipEditor — TipTap-based composer with inline
                            FilterChipNode atoms. Replaces the chip-strip +
                            textarea pair when Filter mode is ON. */}
                        {useHaystackFilters && (
                          <ChipEditor
                            ref={chipEditorRef}
                            initialText={aiQuery}
                            initialChips={haystackChips}
                            placeholder={hasConversation ? 'Ask a follow-up…' : 'Ask a question about your legal documents…'}
                            minHeight={inputHeight}
                            maxHeight={Math.max(inputHeight + 200, viewportMaxH)}
                            onChange={(text, chips) => {
                              setAiQuery(text);
                              setHaystackChips(chips);
                            }}
                            onCursorChange={(_text, cursor) => setAiQueryCursor(cursor)}
                            onSubmit={() => {
                              if (aiQuery.trim() && !aiLoading) {
                                handleAISearch({ preventDefault() {} } as React.FormEvent);
                              }
                            }}
                            pickerActive={
                              (activeToken !== null && pickerOptions.length > 0) ||
                              tokenSuggestions.length > 0
                            }
                            onPickerKey={(key) => {
                              const valueOpts = pickerOptions.length;
                              const tokenOpts = tokenSuggestions.length;
                              const valuePickerActive = activeToken !== null && valueOpts > 0;
                              const tokenPickerActive = tokenOpts > 0 && !valuePickerActive;
                              const hasMultiSelection = pickerSelectedValues.size > 0;
                              if (key === 'Space' && valuePickerActive) {
                                const picked = pickerOptions[pickerHighlight];
                                if (!picked) return;
                                if (alreadyInExpression.has(picked.value)) {
                                  // Already in expression → REMOVE it from the mustache text.
                                  if (chipEditorRef.current && activeToken) {
                                    const editor = chipEditorRef.current;
                                    const fullText = editor.getText();
                                    const pfx = activeToken.path[0];
                                    const atomEsc = picked.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                                    const removeRe = new RegExp(
                                      `(?:\\s+(?:or|and)\\s+|\\s+)?\\b${pfx}\\s*(?:==|!=)\\s*"?${atomEsc}"?`,
                                      'g'
                                    );
                                    const next = fullText.replace(removeRe, () => '');
                                    editor.setContents(next, haystackChips);
                                  }
                                  return;
                                }
                                // Not yet present → toggle into pickerSelectedValues (existing behavior).
                                const next = new Set(pickerSelectedValues);
                                if (next.has(picked.value)) next.delete(picked.value);
                                else next.add(picked.value);
                                setPickerSelectedValues(next);
                                return;
                              }
                              if (key === 'ArrowDown') {
                                if (valuePickerActive) setPickerHighlight(i => (i + 1) % valueOpts);
                                else if (tokenPickerActive) setTokenSuggestionHighlight(i => (i + 1) % tokenOpts);
                              } else if (key === 'ArrowUp') {
                                if (valuePickerActive) setPickerHighlight(i => (i - 1 + valueOpts) % valueOpts);
                                else if (tokenPickerActive) setTokenSuggestionHighlight(i => (i - 1 + tokenOpts) % tokenOpts);
                              } else if (key === 'Tab') {
                                // Tab → commit picker highlight (the suggestion).
                                if (valuePickerActive) {
                                  const picked = pickerOptions[pickerHighlight];
                                  if (picked) handlePickActiveToken(picked);
                                } else if (tokenPickerActive) {
                                  const picked = tokenSuggestions[tokenSuggestionHighlight];
                                  if (picked) handleRailPickTokenName(picked);
                                }
                              } else if (key === 'Enter') {
                                // Enter behavior:
                                //  - With a multi-selection → commit OR-group
                                //  - Otherwise → commit LITERAL typed value
                                //  - Picker highlight is committed via Tab
                                if (valuePickerActive && hasMultiSelection) {
                                  handleCommitMultiSelection();
                                } else if (valuePickerActive) {
                                  handleLiteralCommit();
                                } else if (tokenPickerActive) {
                                  // No literal token-name commit makes sense
                                  // (token names are a fixed catalogue); fall
                                  // back to highlight commit so Enter still
                                  // closes the rail prefix-mode quickly.
                                  const picked = tokenSuggestions[tokenSuggestionHighlight];
                                  if (picked) handleRailPickTokenName(picked);
                                }
                              } else if (key === 'Escape') {
                                setPickerOptions([]);
                                setTokenSuggestions([]);
                                setActiveToken(null);
                              }
                            }}
                            onHoverChip={setHoverChip}
                          />
                        )}
                        {false && (() => {
                          const lastOpen = aiQuery.lastIndexOf('{{');
                          const hasUnclosed = lastOpen !== -1 && !aiQuery.slice(lastOpen + 2).includes('}}');
                          const pendingRaw = hasUnclosed ? aiQuery.slice(lastOpen + 2) : '';
                          const pendingPreview = pendingRaw.trim() || '​';
                          if (haystackChips.length === 0 && !hasUnclosed) {
                            // Strip is empty — render a faint hint so users
                            // know what to type.
                            return (
                              <div className="px-4 pt-3 pb-2 text-[11px] text-gray-400 border-b border-gray-100">
                                Filter mode on. Type <code className="px-1 py-0.5 bg-gray-100 rounded text-gray-600 font-mono text-[10px]">{'{{ key==value }}'}</code> to add a chip — natural-language text outside <code className="px-1 py-0.5 bg-gray-100 rounded text-gray-600 font-mono text-[10px]">{'{{ }}'}</code> goes to the question.
                              </div>
                            );
                          }
                          return (
                            <div className="px-4 pt-3 pb-2 flex flex-wrap gap-1.5 items-center border-b border-gray-100">
                              {haystackChips.map((chip, i) => {
                                const label = ((): string => {
                                  if ('key' in chip) return `${chip.key}${chip.op || '=='}${chip.value}`;
                                  if (chip.kind === 'term') return `"${chip.value}"`;
                                  if (chip.kind === 'and') return 'and';
                                  if (chip.kind === 'or') return 'or';
                                  if (chip.kind === 'not') return 'not';
                                  if (chip.kind === 'lparen') return '(';
                                  if (chip.kind === 'rparen') return ')';
                                  return '?';
                                })();
                                return (
                                  <span key={i} className="inline-flex items-center gap-1 px-2 py-0.5 bg-purple-100 text-purple-700 rounded text-xs font-mono">
                                    {label}
                                    <button
                                      type="button"
                                      onClick={() => setHaystackChips(prev => prev.filter((_, j) => j !== i))}
                                      className="opacity-50 hover:opacity-100 hover:text-red-600 -mr-0.5"
                                      title="Remove filter"
                                    >×</button>
                                  </span>
                                );
                              })}
                              {hasUnclosed && (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 bg-purple-50 border border-dashed border-purple-400 text-purple-600 rounded text-xs font-mono animate-pulse"
                                  title={'In-progress filter — close with }} to finalize'}
                                >
                                  <span className="text-purple-400">{'{{'}</span>
                                  <span className="font-medium">{pendingPreview}</span>
                                  <span className="text-purple-300">…</span>
                                </span>
                              )}
                            </div>
                          );
                        })()}
                        {!useHaystackFilters && <textarea
                          id="ai-query"
                          ref={(el) => {
                            (aiQueryRef as React.MutableRefObject<HTMLTextAreaElement | null>).current = el;
                            if (el) {
                              const rect = el.getBoundingClientRect();
                              if (
                                !aiQueryRect ||
                                aiQueryRect.top !== rect.top ||
                                aiQueryRect.left !== rect.left ||
                                aiQueryRect.bottom !== rect.bottom ||
                                aiQueryRect.width !== rect.width
                              ) {
                                setAiQueryRect(rect);
                              }
                            }
                          }}
                          value={aiQuery}
                          onSelect={e => {
                            setAiQueryCursor((e.currentTarget as HTMLTextAreaElement).selectionStart ?? 0);
                          }}
                          onClick={e => {
                            setAiQueryCursor((e.currentTarget as HTMLTextAreaElement).selectionStart ?? 0);
                          }}
                          onKeyUp={e => {
                            setAiQueryCursor((e.currentTarget as HTMLTextAreaElement).selectionStart ?? 0);
                          }}
                          onFocus={e => {
                            setAiQueryCursor((e.currentTarget as HTMLTextAreaElement).selectionStart ?? 0);
                            setMustachePickerOpen(true);
                          }}
                          onChange={e => {
                            // Re-open picker on every edit (Esc-dismiss is per-state)
                            setMustachePickerOpen(true);
                            setAiQueryCursor(e.currentTarget.selectionStart ?? 0);
                            let next = e.target.value;
                            // Mustache extraction: when Filter mode is ON
                            // and the text contains a CLOSED {{ ... }}
                            // block, extract the contents as filter chips,
                            // strip the mustache from the textarea text,
                            // and keep the cursor at a sensible position.
                            // When the toggle is OFF, `{{ }}` is plain text.
                            if (useHaystackFilters && /\{\{[^{}]*\}\}/.test(next)) {
                              const extractedChips: typeof haystackChips = [];
                              next = next.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_match, raw) => {
                                const content = String(raw).trim();
                                if (!content) return '';
                                // key OP value — where OP is ==, !=, >=, <=, >, <
                                const m = /^([^=!<>]+?)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(content);
                                if (m) {
                                  extractedChips.push({
                                    kind: 'field',
                                    key: m[1].trim(),
                                    op: m[2] as '==' | '!=' | '>=' | '<=' | '>' | '<',
                                    value: m[3].trim().replace(/^["']|["']$/g, ''),
                                  });
                                } else {
                                  extractedChips.push({ kind: 'term', value: content });
                                }
                                return '';
                              }).replace(/  +/g, ' ').trim();
                              if (extractedChips.length > 0) {
                                setHaystackChips(prev => [...prev, ...extractedChips]);
                              }
                            }
                            setAiQuery(next);
                            // Auto-grow within [inputHeight, max]. Reset
                            // first so shrinking works when user deletes
                            // text — but never below the operator-set
                            // baseline from the drag handle.
                            const el = e.currentTarget;
                            el.style.height = 'auto';
                            const max = Math.max(inputHeight + 200, Math.min(window.innerHeight * 0.6, 800));
                            el.style.height = Math.max(inputHeight, Math.min(el.scrollHeight, max)) + 'px';
                          }}
                          onKeyDown={e => {
                            // Keyboard bindings:
                            //   Shift+Enter → submit (Deep Search / Ask AI / Compare)
                            //   Enter (picker active) → commit highlighted suggestion
                            //   Enter (no picker) → newline (default textarea behavior)
                            //   ↑ / ↓ (picker active) → move highlight
                            //   Tab (picker active) → commit highlight
                            //   Esc (picker active) → close picker
                            const valueOpts = pickerOptions.length;
                            const tokenOpts = tokenSuggestions.length;
                            const valuePickerActive = useHaystackFilters && activeToken !== null && valueOpts > 0;
                            const tokenPickerActive = useHaystackFilters && tokenOpts > 0 && !valuePickerActive;
                            const pickerActive = valuePickerActive || tokenPickerActive;

                            // Shift+Enter always submits regardless of picker
                            if (e.key === 'Enter' && e.shiftKey) {
                              e.preventDefault();
                              if (aiQuery.trim() && !aiLoading) {
                                handleAISearch(e as unknown as React.FormEvent);
                              }
                              return;
                            }

                            if (pickerActive) {
                              if (e.key === ' ' && e.shiftKey && valuePickerActive && pickerOptions[pickerHighlight]) {
                                e.preventDefault();
                                const picked = pickerOptions[pickerHighlight];
                                if (alreadyInExpression.has(picked.value)) {
                                  // Already in expression → REMOVE it from the mustache text.
                                  if (chipEditorRef.current && activeToken) {
                                    const editor = chipEditorRef.current;
                                    const fullText = editor.getText();
                                    const pfx = activeToken.path[0];
                                    const atomEsc = picked.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                                    const removeRe = new RegExp(
                                      `(?:\\s+(?:or|and)\\s+|\\s+)?\\b${pfx}\\s*(?:==|!=)\\s*"?${atomEsc}"?`,
                                      'g'
                                    );
                                    const next = fullText.replace(removeRe, () => '');
                                    editor.setContents(next, haystackChips);
                                  }
                                  return;
                                }
                                const next = new Set(pickerSelectedValues);
                                if (next.has(picked.value)) next.delete(picked.value);
                                else next.add(picked.value);
                                setPickerSelectedValues(next);
                                return;
                              }
                              if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                if (valuePickerActive) {
                                  setPickerHighlight(i => (i + 1) % valueOpts);
                                } else {
                                  setTokenSuggestionHighlight(i => (i + 1) % tokenOpts);
                                }
                                return;
                              }
                              if (e.key === 'ArrowUp') {
                                e.preventDefault();
                                if (valuePickerActive) {
                                  setPickerHighlight(i => (i - 1 + valueOpts) % valueOpts);
                                } else {
                                  setTokenSuggestionHighlight(i => (i - 1 + tokenOpts) % tokenOpts);
                                }
                                return;
                              }
                              if (e.key === 'Tab') {
                                e.preventDefault();
                                if (valuePickerActive) {
                                  const picked = pickerOptions[pickerHighlight];
                                  if (picked) handlePickActiveToken(picked);
                                } else {
                                  const picked = tokenSuggestions[tokenSuggestionHighlight];
                                  if (picked) handleRailPickTokenName(picked);
                                }
                                return;
                              }
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                if (valuePickerActive && pickerSelectedValues.size > 0) {
                                  handleCommitMultiSelection();
                                } else if (valuePickerActive) {
                                  handleLiteralCommit();
                                } else {
                                  const picked = tokenSuggestions[tokenSuggestionHighlight];
                                  if (picked) handleRailPickTokenName(picked);
                                }
                                return;
                              }
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                setPickerOptions([]);
                                setTokenSuggestions([]);
                                setActiveToken(null);
                                return;
                              }
                            }
                            // Plain Enter (no picker) → let the textarea
                            // insert a newline. Use Shift+Enter to submit.
                          }}
                          placeholder={hasConversation ? 'Ask a follow-up...' : 'Ask a question about your legal documents...'}
                          rows={3}
                          className="block w-full resize-none bg-transparent px-5 pt-4 pb-14 text-sm text-gray-900 placeholder-gray-400 focus:outline-none rounded-2xl"
                          style={{
                            // Long lines must wrap inside the textarea — not
                            // get a horizontal scrollbar.
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            overflowX: 'hidden',
                            overflowY: 'auto',
                            // Baseline height comes from `inputHeight` (set
                            // by the drag handle above the composer). Auto-
                            // grow can extend up to ~60% of the viewport
                            // before vertical scrolling kicks in.
                            minHeight: inputHeight,
                            maxHeight: Math.max(inputHeight + 200, viewportMaxH),
                          }}
                        />}
                        {/* MustachePicker disabled — replaced by the left-side full-height rail
                            (ActiveTokenSuggestions / SampleQueryPanel / TokenNameSuggestions) gated
                            by `useHaystackFilters`. The picker component is kept around as dead
                            code in src/components/search/mustache-picker.tsx. */}
                        {false && useHaystackFilters && mustachePickerOpen && (
                          <MustachePicker
                            value={aiQuery}
                            cursorPos={aiQueryCursor}
                            anchorRect={aiQueryRect}
                            onInsert={(nextValue, nextCursor) => {
                              setAiQuery(nextValue);
                              setAiQueryCursor(nextCursor);
                              // Restore caret + focus after React re-renders
                              requestAnimationFrame(() => {
                                const el = aiQueryRef.current;
                                if (el) {
                                  el.focus();
                                  el.setSelectionRange(nextCursor, nextCursor);
                                }
                              });
                            }}
                            onClose={() => {
                              setMustachePickerOpen(false);
                              // Re-focus the textarea so Esc doesn't strand focus
                              requestAnimationFrame(() => aiQueryRef.current?.focus());
                            }}
                          />
                        )}
                        {/* Submit / stop action — anchored bottom-right inside the box */}
                        <div className="absolute bottom-2.5 right-2.5 flex items-center gap-2">
                          {aiLoading ? (
                            <button
                              type="button"
                              onClick={handleStopAI}
                              disabled={aiStopping}
                              className="px-3.5 py-2 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700 disabled:bg-red-400 disabled:cursor-wait transition-colors whitespace-nowrap inline-flex items-center gap-1.5 shadow"
                            >
                              <span className="inline-block w-2.5 h-2.5 bg-white rounded-sm" />
                              {aiStopping ? 'Stopping…' : 'Stop'}
                            </button>
                          ) : (
                            <button
                              type="submit"
                              disabled={!aiQuery.trim()}
                              className="px-3.5 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-700 disabled:bg-gray-200 disabled:text-gray-400 disabled:cursor-not-allowed transition-colors whitespace-nowrap inline-flex items-center gap-1.5 shadow"
                              title={compareMode ? 'Compare' : deepSearchMode ? 'Deep Search' : 'Ask AI'}
                            >
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
                              </svg>
                              {compareMode ? 'Compare' : deepSearchMode ? 'Deep Search' : 'Ask AI'}
                            </button>
                          )}
                        </div>
                        {/* Inline mode chips — bottom-left, mirror existing
                            top-toolbar state. Click to toggle; keeps muscle
                            memory of chat-app composers (Claude / ChatGPT). */}
                        <div className="absolute bottom-2.5 left-3 flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const newDeep = !deepSearchMode;
                              setDeepSearchMode(newDeep);
                              if (newDeep && compareMode) setCompareMode(false);
                            }}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${deepSearchMode ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                            title="Deep Search — multi-query decomposition for complex research"
                          >
                            Deep
                          </button>
                          <button
                            type="button"
                            onClick={() => setUseRlm(!useRlm)}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${useRlm ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                            title="Route synthesis through ss-rlm (Recursive Language Model)"
                          >
                            RLM
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const newCompare = !compareMode;
                              setCompareMode(newCompare);
                              if (newCompare) setDeepSearchMode(false);
                            }}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${compareMode ? 'bg-amber-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                            title="Compare answers across providers/models"
                          >
                            Compare
                          </button>
                          <button
                            type="button"
                            onClick={() => setUseHaystackFilters(!useHaystackFilters)}
                            className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${useHaystackFilters ? 'bg-purple-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`}
                            title="Enable {{ key==value }} filter syntax — wrapped content becomes a chip above the input. When off, {{ }} is plain text."
                          >
                            Filter
                          </button>
                          {/* Generate-from-English — composer-mounted entry
                              point for the axon generator. Only useful when
                              Filter mode is on (output must materialise as
                              chips, otherwise it lands as raw `{{ }}` text). */}
                          {useHaystackFilters && (
                            <GenerateAxonPopover
                              onInsert={(axon) => {
                                // Splice as a closed mustache so the same
                                // extraction regex used in the textarea
                                // onChange handler can turn it into chips
                                // here, synchronously — without waiting for
                                // a user keystroke to trigger onChange.
                                const wrapped = `{{ ${axon} }}`;
                                const extractedChips: typeof haystackChips = [];
                                wrapped.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_m, raw) => {
                                  const content = String(raw).trim();
                                  if (!content) return '';
                                  const fm = /^([^=!<>]+?)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(content);
                                  if (fm) {
                                    extractedChips.push({
                                      kind: 'field',
                                      key: fm[1].trim(),
                                      op: fm[2] as '==' | '!=' | '>=' | '<=' | '>' | '<',
                                      value: fm[3].trim().replace(/^["']|["']$/g, ''),
                                    });
                                  } else {
                                    extractedChips.push({ kind: 'term', value: content });
                                  }
                                  return '';
                                });
                                if (extractedChips.length > 0) {
                                  setHaystackChips((prev) => [...prev, ...extractedChips]);
                                }
                                // Refocus the composer so the user can
                                // continue typing immediately.
                                requestAnimationFrame(() => aiQueryRef.current?.focus());
                              }}
                            />
                          )}
                        </div>
                      </div>
                    )}
                  </form>
                  {/* Boolean (advanced) query syntax — toggle, live syntax check, examples */}
                  <div className="mt-1.5">
                    {boolParseResult && !boolParseResult.ok && booleanMode && aiQuery.trim() && (
                      isLikelyMidTyping(aiQuery, boolParseResult.position) ? (
                        <div className="mb-1">
                          <span className="inline-block text-[10px] font-mono px-2 py-0.5 border border-gray-200 bg-gray-50 text-gray-500 rounded">
                            incomplete…
                          </span>
                        </div>
                      ) : (
                        <div className="text-[10px] font-mono text-red-700 bg-red-50 border border-red-200 px-2 py-1 rounded mb-1">
                          <span className="font-sans font-medium">Syntax:</span> {boolParseResult.error} <span className="text-red-500">(col {boolParseResult.position + 1})</span>
                        </div>
                      )
                    )}
                    {/* #55: boolean-hint banner removed (canonical mode always on). */}
                    {booleanMode && (
                      <div className="flex items-center gap-2 flex-wrap text-[10px] text-gray-500 mb-1">
                        <span className="font-medium text-gray-600">Examples:</span>
                        {[
                          'motion and compel',
                          '"23-CV-1234"',
                          'appeal or petition',
                          '-dismissed',
                        ].map(ex => (
                          <button
                            key={ex}
                            type="button"
                            onClick={() => {
                              const el = aiQueryRef.current;
                              if (el && typeof (el as any).setRangeText === 'function') {
                                const insert = (el.value && !el.value.endsWith(' ') ? ' ' : '') + ex;
                                (el as any).setRangeText(insert, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, 'end');
                                setAiQuery(el.value);
                                el.focus();
                              } else {
                                setAiQuery(prev => (prev && !prev.endsWith(' ') ? prev + ' ' : prev) + ex);
                              }
                            }}
                            className="px-1.5 py-0.5 font-mono bg-purple-50 border border-purple-200 text-purple-700 rounded hover:bg-purple-100"
                          >{ex}</button>
                        ))}
                        {boolSummary && boolParseResult?.ok && (
                          <span className="ml-auto inline-flex items-center gap-1 px-1.5 py-0.5 bg-green-50 border border-green-200 text-green-700 rounded">
                            <span className="w-1 h-1 rounded-full bg-green-500" />
                            boolean parsed: {boolSummary.terms} term{boolSummary.terms === 1 ? '' : 's'} / {boolSummary.ops} operator{boolSummary.ops === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-center gap-3 mt-1.5 flex-wrap">
                    {/* #55: three checkboxes (Advanced boolean / Chip composer /
                        Use Haystack filters) removed — canonical Axon-boolean
                        is the only mode. The filter-chip pill below still
                        renders when the user has composed structured chips. */}
                    {haystackMode && haystackChips.length > 0 && (
                      <span
                        className="text-[10px] font-mono text-purple-700 bg-purple-50 border border-purple-200 px-1.5 py-0.5 rounded max-w-md truncate"
                        title={buildHaystackFilter(haystackChips, aiQuery).filter}
                      >
                        {buildHaystackFilter(haystackChips, aiQuery).filter || '(empty)'}
                      </span>
                    )}
                    {haystackPreview && (
                      <span className="text-[10px] text-gray-500">
                        {haystackPreview.haystackCount !== undefined
                          ? `${haystackPreview.haystackCount} record${haystackPreview.haystackCount === 1 ? '' : 's'}`
                          : ''}
                        {haystackPreview.note ? ` · ${haystackPreview.note}` : ''}
                      </span>
                    )}
                    <p className="text-[10px] text-gray-400">
                      {'Shift+Enter to send · Tab picks rail suggestion · Shift+Space toggles multi-select · `}}` materializes a chip · ↑↓ to navigate'}
                    </p>
                    {embeddingInfo && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-gray-400" title={`Embedding: ${formatEmbeddingLabel(embeddingInfo)}`}>
                        <span className="w-1 h-1 rounded-full bg-green-500" />
                        Embedding: {formatEmbeddingLabel(embeddingInfo)}
                      </span>
                    )}
                  </div>
                </div>
                </div>
              </div>
            </div>
          )}

          {/* ---- Direct Search Mode ---- */}
          {mode === 'direct' && (
          <div className="p-6 space-y-6 w-full">
                <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
                  <form onSubmit={handleDirectSearch} className="space-y-4">
                    {/* Query */}
                    <div>
                      <label htmlFor="direct-query" className="block text-sm font-medium text-gray-700 mb-2">
                        {directMode === 'semantic' ? 'Search Query' : 'Regex Pattern'}
                      </label>
                      <input id="direct-query" ref={directQueryRef} type="text" value={directQuery} onChange={e => setDirectQuery(e.target.value)}
                        placeholder={directMode === 'semantic' ? 'e.g., "What evidence was presented?"' : 'e.g., "\\d{4}-\\d{2}-\\d{2}" for dates'}
                        className="w-full px-4 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      />
                    </div>

                    {/* Case Filter */}
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Filter by Case</label>
                      <SearchableCombo
                        value={caseIdToName.get(directCaseId) || ''}
                        onChange={name => setDirectCaseId(caseNameToId.get(name) || '')}
                        options={['All Cases', ...caseOptions]}
                        placeholder="All Cases"
                      />
                    </div>

                    <button type="submit" disabled={directLoading}
                      className="w-full bg-blue-600 text-white py-2 px-4 rounded-md font-medium hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors"
                    >
                      {directLoading ? 'Searching...' : 'Search'}
                    </button>
                  </form>
                </div>

                {/* Direct Error */}
                {directError && (
                  <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                    <p className="text-red-800 text-sm">{directError}</p>
                  </div>
                )}

                {/* Direct Results */}
                {directResults.length > 0 && (
                  <div className="bg-white rounded-lg shadow-sm border border-gray-200">
                    <div className="p-4 border-b border-gray-200 flex items-center justify-between">
                      <h2 className="text-lg font-semibold text-gray-900">
                        Results ({directResults.length})
                        {directSearchTime !== null && (
                          <span className="ml-2 text-sm font-normal text-gray-400">in {directSearchTime}ms</span>
                        )}
                      </h2>
                    </div>
                    <div className="divide-y divide-gray-200">
                      {directResults.map((result, index) => (
                        <div key={index} onClick={() => setSelectedResult(selectedResult === index ? null : index)}
                          className={`p-4 cursor-pointer transition-colors ${selectedResult === index ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
                        >
                          <div className="flex items-start justify-between mb-2">
                            <div className="flex-1">
                              <h3 className="font-medium text-gray-900 text-sm">{result.document}</h3>
                              <p className="text-xs text-gray-500 mt-1">
                                Page {result.page}
                                {result.score !== undefined && <span className="ml-2">Similarity: {(result.score * 100).toFixed(1)}%</span>}
                              </p>
                            </div>
                            <CopyButton text={result.text} />
                          </div>
                          <div className={`text-sm text-gray-700 mt-2 ${selectedResult === index ? '' : 'line-clamp-2'}`}>
                            {result.match ? (
                              <span>Match: <span className="bg-yellow-200 px-1 rounded">{result.match}</span></span>
                            ) : (
                              <span>{result.text}</span>
                            )}
                          </div>
                          {selectedResult === index && (
                            <div className="mt-3 p-3 bg-gray-50 rounded border border-gray-200">
                              <p className="text-xs font-medium text-gray-700 mb-2">Full Context:</p>
                              <p className="text-sm text-gray-800 whitespace-pre-wrap">{result.text}</p>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* No Direct Results */}
                {!directLoading && !directError && directResults.length === 0 && directQuery && (
                  <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-8 text-center">
                    <p className="text-gray-500">No results found</p>
                    <p className="text-sm text-gray-400 mt-2">Try adjusting your query or changing the search mode</p>
                  </div>
                )}

                {/* Empty state */}
                {!directLoading && !directError && directResults.length === 0 && !directQuery && (
                  <EmptyState mode="direct" />
                )}
          </div>
          )}

          {/* ---- Analysis Tools Mode ---- */}
          {mode === 'analysis' && (
            selectedTool ? (
              <div className="flex-1 overflow-auto p-6">
                <div className="max-w-4xl mx-auto space-y-4">
                  <div className="flex items-center justify-between">
                    <p className="text-sm text-gray-500">{selectedTool.description}</p>
                    <a
                      href={`/workflow?template=${selectedTool.name.replace(/_/g, '-')}`}
                      className="text-xs text-blue-600 hover:text-blue-800 font-medium whitespace-nowrap ml-4 flex items-center gap-1"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                      </svg>
                      Create Workflow
                    </a>
                  </div>

                  {/* Parameter form */}
                  <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
                    <MCPParamForm
                      inputSchema={selectedTool.inputSchema}
                      cases={cases}
                      documents={documents}
                      onExecute={handleToolExecute}
                      loading={toolLoading}
                    />
                  </div>

                  {/* Tool result */}
                  {toolResult && (
                    <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6">
                      {toolResult.error ? (
                        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
                          <p className="text-sm font-medium text-red-800">Error</p>
                          <p className="text-sm text-red-700 mt-1">{toolResult.error}</p>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center justify-between mb-4">
                            <span className="text-sm text-gray-500">
                              {toolResult.resultCount} result{toolResult.resultCount !== 1 ? 's' : ''} in {Math.round(toolResult.executionTimeMs)}ms
                            </span>
                            <CopyButton text={JSON.stringify(toolResult.data, null, 2)} />
                          </div>
                          <MCPResultRenderer
                            toolName={toolResult.toolName}
                            data={toolResult.data}
                            executionTimeMs={toolResult.executionTimeMs}
                            resultCount={toolResult.resultCount}
                          />
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex-1 overflow-auto flex items-center justify-center">
                <div className="text-center py-16">
                  <svg className="w-16 h-16 text-gray-200 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={0.75}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 3.104v5.714a2.25 2.25 0 01-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 014.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0112 15a9.065 9.065 0 00-6.23.693L5 14.5m14.8.8l1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0112 21c-2.773 0-5.491-.235-8.135-.687-1.718-.293-2.3-2.379-1.067-3.61L5 14.5" />
                  </svg>
                  <h3 className="text-lg font-medium text-gray-400 mb-1">Select a Tool</h3>
                  <p className="text-sm text-gray-400">Choose an analysis tool from the sidebar to get started</p>
                </div>
              </div>
            )
          )}
        </main>
      </div>

      <ResizableDivider side="right" onResizeStart={startResize} />

      {/* ================================================================= */}
      {/* RIGHT SIDEBAR — Docs & Bookmarks (always visible) */}
      {/* ================================================================= */}
      <aside className="flex-shrink-0 border-l border-gray-200 bg-white flex flex-col overflow-hidden" style={{ width: columnWidths.right }}>
        {/* Tabs */}
        <div className="flex border-b border-gray-200">
          {(['settings', 'workflows', 'history', 'bookmarks', 'docs', 'haystack'] as const).map(tab => (
            <button
              key={tab}
              onClick={() => setInfoTab(tab)}
              className={`flex-1 px-1.5 py-2.5 text-[11px] font-medium transition-colors ${
                infoTab === tab
                  ? 'text-blue-700 border-b-2 border-blue-600 bg-blue-50/50'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-gray-50'
              }`}
            >
              {tab === 'settings' ? 'Settings' : tab === 'workflows' ? 'Workflows' : tab === 'history' ? 'History' : tab === 'bookmarks' ? 'Presets' : tab === 'docs' ? 'Docs' : 'Haystack'}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="flex-1 overflow-y-auto">
          {infoTab === 'settings' && (
            <div className="p-3 space-y-4">
              <div>
                <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">Provider</label>
                <select value={aiProvider} onChange={e => handleProviderChange(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-sm bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  <option value="">Provider...</option>
                  {PROVIDERS.map(p => (
                    <option key={p.key} value={p.key} disabled={!configuredProviders[p.key]}>
                      {p.name}{!configuredProviders[p.key] ? ' (no key)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">Model</label>
                <select value={aiModel} onChange={e => setAiModel(e.target.value)} disabled={!aiProvider}
                  className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-sm bg-white disabled:bg-gray-50 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  {!aiProvider && <option value="">Model...</option>}
                  {aiProvider === 'ollama' && ollamaModelsLoading && <option value="">Loading...</option>}
                  {getModels(aiProvider, ollamaCompletionModel, ollamaModels).map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Case Scope</label>
                  <button
                    type="button"
                    onClick={() => router.push('/scope')}
                    title="Open the Haystack Block View — select scope granularly on the entity graph"
                    className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-indigo-600 hover:bg-indigo-50 transition-colors"
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5.25 6.375a1.125 1.125 0 112.25 0 1.125 1.125 0 01-2.25 0zM16.5 6.375a1.125 1.125 0 112.25 0 1.125 1.125 0 01-2.25 0zM10.875 17.625a1.125 1.125 0 112.25 0 1.125 1.125 0 01-2.25 0zM6.375 7.5v3.75a2.25 2.25 0 002.25 2.25h6.75a2.25 2.25 0 002.25-2.25V7.5M12 13.5v3" />
                    </svg>
                    Block View
                  </button>
                </div>
                {scopeSetActive && ((scopeSet?.caseIds.length ?? 0) > 0 || (scopeSet?.filingIds.length ?? 0) > 0) ? (
                  <div className="w-full px-2.5 py-1.5 border border-indigo-200 bg-indigo-50 rounded-md text-sm flex items-center gap-2">
                    <span className="flex-1 text-indigo-700 text-xs font-medium truncate">
                      Scoped by graph: {scopeSet.filingIds.length} filing{scopeSet.filingIds.length === 1 ? '' : 's'}, {scopeSet.caseIds.length} case{scopeSet.caseIds.length === 1 ? '' : 's'}
                    </span>
                    <button type="button" onClick={() => router.push('/scope')}
                      className="text-[10px] font-medium text-indigo-600 hover:underline shrink-0">Edit</button>
                    <button type="button" onClick={() => setScopeSetActive(false)}
                      className="text-[10px] font-medium text-gray-500 hover:text-red-600 shrink-0" title="Deactivate graph scope — the case picker below takes over again">Clear</button>
                  </div>
                ) : (
                  <select value={aiCaseId} onChange={e => handleCaseFilterChange(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-sm bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  >
                    <option value="">All Cases</option>
                    {cases.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
                <p className="text-[10px] text-gray-400 mt-1">
                  {scopeSetActive ? 'Graph scope overrides the case picker and presets while active.' : 'Applies to your next question — the conversation continues.'}
                </p>
              </div>
              <div className="space-y-2.5">
                <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Search Modes</label>
                <div className="flex items-center justify-between" title="Adaptive routing (Auto): the system picks single-shot / deep / RLM per query from a cheap heuristic. When off, the manual Deep/RLM toggles apply.">
                  <span className="text-xs font-medium text-gray-600">Auto</span>
                  <button type="button" onClick={() => setSearchAuto(!searchAuto)}
                    className={`relative inline-flex h-5 w-9 rounded-full transition-colors ${searchAuto ? 'bg-purple-600' : 'bg-gray-200'}`}
                  >
                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${searchAuto ? 'translate-x-4 ml-0.5' : 'translate-x-0.5'}`} />
                  </button>
                </div>
                <div className={`flex items-center justify-between ${searchAuto ? 'opacity-40' : ''}`} title={searchAuto ? 'Auto routing is on — manual Deep is ignored until Auto is off.' : 'Deep Search: multi-sub-query research pass.'}>
                  <span className="text-xs font-medium text-gray-600">Deep</span>
                  <button type="button" onClick={() => {
                    const newDeep = !deepSearchMode;
                    setDeepSearchMode(newDeep);
                    if (newDeep) setCompareMode(false);
                    router.push(getAiUrl(newDeep, false), { scroll: false });
                  }}
                    className={`relative inline-flex h-5 w-9 rounded-full transition-colors ${deepSearchMode ? 'bg-indigo-600' : 'bg-gray-200'}`}
                  >
                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${deepSearchMode ? 'translate-x-4 ml-0.5' : 'translate-x-0.5'}`} />
                  </button>
                </div>
                <div className={`flex items-center justify-between ${searchAuto ? 'opacity-40' : ''}`} title={searchAuto ? 'Auto routing is on — manual RLM is ignored until Auto is off.' : 'Route the answer through ss-rlm (Recursive Language Model). Higher latency (30s–3min), much higher recall for deep multi-document questions.'}>
                  <span className="text-xs font-medium text-gray-600">RLM</span>
                  <button type="button" onClick={() => setUseRlm(!useRlm)}
                    className={`relative inline-flex h-5 w-9 rounded-full transition-colors ${useRlm ? 'bg-emerald-600' : 'bg-gray-200'}`}
                  >
                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${useRlm ? 'translate-x-4 ml-0.5' : 'translate-x-0.5'}`} />
                  </button>
                </div>
                <div className="flex items-center justify-between" title="Compare answers from multiple AI providers side by side.">
                  <span className="text-xs font-medium text-gray-600">Compare</span>
                  <button type="button" onClick={() => {
                    const newCompare = !compareMode;
                    setCompareMode(newCompare);
                    if (newCompare) setDeepSearchMode(false);
                    router.push(getAiUrl(false, newCompare), { scroll: false });
                  }}
                    className={`relative inline-flex h-5 w-9 rounded-full transition-colors ${compareMode ? 'bg-blue-600' : 'bg-gray-200'}`}
                  >
                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${compareMode ? 'translate-x-4 ml-0.5' : 'translate-x-0.5'}`} />
                  </button>
                </div>
                <div className="flex items-center justify-between" title="Show the model's reasoning stream while it thinks.">
                  <span className="text-xs font-medium text-gray-600">Thinking</span>
                  <button type="button" onClick={() => setThinkingMode(!thinkingMode)}
                    className={`relative inline-flex h-5 w-9 rounded-full transition-colors ${thinkingMode ? 'bg-purple-600' : 'bg-gray-200'}`}
                  >
                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${thinkingMode ? 'translate-x-4 ml-0.5' : 'translate-x-0.5'}`} />
                  </button>
                </div>
                <div className="flex items-center justify-between" title="Multi-Pass: outline first, then stream each findings subsection as its own LLM call. Avoids mid-report truncation and improves quality on long answers.">
                  <span className="text-xs font-medium text-gray-600">Multi-Pass</span>
                  <button type="button" onClick={() => setMultiPass(!multiPass)}
                    className={`relative inline-flex h-5 w-9 rounded-full transition-colors ${multiPass ? 'bg-emerald-600' : 'bg-gray-200'}`}
                  >
                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${multiPass ? 'translate-x-4 ml-0.5' : 'translate-x-0.5'}`} />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">Tokens</label>
                  <select
                    value={maxTokens}
                    onChange={(e) => setMaxTokens(Number(e.target.value))}
                    className="w-full text-xs border border-gray-200 rounded px-1.5 py-1 bg-white text-gray-700 focus:outline-none focus:ring-1 focus:ring-blue-400"
                  >
                    <option value={512}>512</option>
                    <option value={1024}>1k</option>
                    <option value={2048}>2k</option>
                    <option value={4096}>4k</option>
                    <option value={8192}>8k</option>
                    <option value={16384}>16k</option>
                    <option value={32768}>32k</option>
                  </select>
                </div>
                {(() => {
                  const effortLevels = getModelCaps(aiProvider as AIProviderKey, aiModel).effort;
                  if (!effortLevels || (aiProvider === 'anthropic' && !thinkingMode)) return null;
                  return (
                    <div title="Reasoning effort. Lower = more visible response, higher = deeper reasoning.">
                      <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">Effort</label>
                      <select
                        value={effort}
                        onChange={(e) => setEffort(e.target.value as EffortLevel)}
                        className="w-full text-xs border border-gray-200 rounded px-1.5 py-1 bg-white text-gray-700 focus:outline-none focus:ring-1 focus:ring-purple-400"
                      >
                        {effortLevels.map((lvl) => (
                          <option key={lvl} value={lvl}>{lvl === 'xhigh' ? 'xHigh' : lvl.charAt(0).toUpperCase() + lvl.slice(1)}</option>
                        ))}
                      </select>
                    </div>
                  );
                })()}
              </div>
              {/* Save the current settings as a named preset. The preset
                  DROPDOWN (apply) lives in the top-left toolbar; the list is
                  in the Presets tab. */}
              <div className="border-t border-gray-100 pt-3 space-y-2">
                <label className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider">Save as Preset</label>
                <input
                  type="text"
                  value={presetNameDraft}
                  onChange={(e) => setPresetNameDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') saveCurrentAsPreset(); }}
                  placeholder="Preset name…"
                  className="w-full px-2.5 py-1.5 border border-gray-300 rounded-md text-sm bg-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <label className="flex items-center gap-1.5 text-[11px] text-gray-500 cursor-pointer" title="Off by default — most presets are model/mode combos independent of which case you're in.">
                  <input
                    type="checkbox"
                    checked={presetIncludeCase}
                    onChange={(e) => setPresetIncludeCase(e.target.checked)}
                    className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  />
                  Include case scope ({aiCaseId ? cases.find(c => c.id === aiCaseId)?.name || 'selected case' : 'All Cases'})
                </label>
                <button
                  type="button"
                  onClick={saveCurrentAsPreset}
                  disabled={!presetNameDraft.trim()}
                  className="w-full px-2.5 py-1.5 rounded-md text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:bg-gray-200 disabled:text-gray-400 transition-colors"
                >
                  Save current settings as preset
                </button>
              </div>
            </div>
          )}
          {infoTab === 'workflows' && (
            <WorkflowsPanel
              caseId={aiCaseId}
              selectedWorkflowIds={selectedWorkflowIds}
              onSelectionChange={setSelectedWorkflowIds}
            />
          )}
          {infoTab === 'history' && (
            <HistoryPanel
              currentSessionId={currentSessionId}
              onLoadSession={(id) => router.push(`/search/history/${id}`, { scroll: false })}
            />
          )}
          {infoTab === 'bookmarks' && (
            presets.length === 0 ? (
              <div className="p-4 text-center py-12">
                <svg className="w-10 h-10 text-gray-200 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0111.186 0z" />
                </svg>
                <p className="text-sm text-gray-400 font-medium">No presets yet</p>
                <p className="text-xs text-gray-400 mt-1">Save the current settings from the Settings tab</p>
              </div>
            ) : (
              <div className="p-2 space-y-1.5">
                {presets.map(p => {
                  const s = p.settings;
                  const modelLabel = getModels(s.provider, ollamaCompletionModel, ollamaModels).find(m => m.id === s.model)?.label || s.model;
                  const badges = [s.auto && 'Auto', s.deep && 'Deep', s.rlm && 'RLM', s.compare && 'Compare', s.multiPass && 'Multi-Pass'].filter(Boolean) as string[];
                  const isActive = activePresetId === p.id;
                  return (
                    <div
                      key={p.id}
                      onClick={() => applyPreset(p)}
                      className={`group/preset px-2.5 py-2 rounded-md border cursor-pointer transition-colors ${
                        isActive ? 'border-blue-300 bg-blue-50' : 'border-gray-200 hover:bg-gray-50'
                      }`}
                      title="Click to apply — the conversation continues"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-gray-800 truncate">{p.name}</span>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); deletePreset(p.id); }}
                          className={`${isActive ? 'opacity-100' : 'opacity-0 group-hover/preset:opacity-100'} transition-opacity p-0.5 rounded hover:bg-red-100 shrink-0`}
                          title="Delete preset"
                        >
                          <svg className="w-3.5 h-3.5 text-red-400 hover:text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                        <span className="text-[10px] text-gray-500 font-mono truncate max-w-[140px]">{modelLabel}</span>
                        {badges.map(b => (
                          <span key={b} className="text-[9px] px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-medium">{b}</span>
                        ))}
                        {s.includeCaseScope && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium" title="Applying this preset also changes the case scope">
                            {cases.find(c => c.id === s.caseId)?.name || 'All Cases'}
                          </span>
                        )}
                      </div>
                      {isActive && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (window.confirm(`Delete preset "${p.name}"?`)) deletePreset(p.id);
                          }}
                          className="mt-2 w-full text-[11px] font-medium text-red-600 border border-red-200 rounded-md px-2 py-1 hover:bg-red-50 transition-colors"
                        >
                          Delete preset
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          )}
          {infoTab === 'docs' && (
            mode === 'analysis' && selectedTool
              ? <ToolDocsPanel tool={selectedTool} />
              : <SearchDocsPanel mode={mode} embeddingInfo={embeddingInfo} directMode={directMode} />
          )}
          {infoTab === 'haystack' && (() => {
            // Chunk-level preview: shows actual matching documents/chunks
            // from the SAME pipeline the real search uses (/api/search/unified).
            // Replaces the old HaystackPreviewGrid which queried Hayson entity
            // tables and choked on chip filters that crossed columns.
            if (hoverChip) {
              const soloFilter = hoverChip.expression;
              return (
                <div>
                  <div className="px-3 py-1.5 text-[11px] text-purple-700 bg-purple-50 border-b border-purple-200">
                    Preview scoped to hovered chip · <span className="font-mono">{soloFilter}</span>
                  </div>
                  <ChunkPreviewGrid filter={soloFilter} />
                </div>
              );
            }
            const compiled = buildHaystackFilter(haystackChips, aiQuery);
            return (
              <ChunkPreviewGrid
                filter={compiled.filter}
                freetext={compiled.freetext}
              />
            );
          })()}
        </div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tool Docs Panel
// ---------------------------------------------------------------------------

function ToolDocsPanel({ tool }: { tool: ToolInfo }) {
  const params = tool.inputSchema?.properties || {};
  const required = tool.inputSchema?.required || [];

  return (
    <div className="p-4 space-y-4">
      {/* Description */}
      <div>
        <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">About</h4>
        <p className="text-sm text-gray-700 leading-relaxed">{tool.description}</p>
      </div>

      {/* Metadata */}
      <div className="flex flex-wrap gap-2">
        <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-600">
          v{tool.version}
        </span>
        <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-600">
          {tool.category}
        </span>
        {tool.totalExecutions > 0 && (
          <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-600">
            {tool.totalExecutions} runs
          </span>
        )}
      </div>

      {/* Parameters */}
      {Object.keys(params).length > 0 && (
        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Parameters</h4>
          <div className="space-y-3">
            {Object.entries(params).map(([name, schema]: [string, any]) => {
              const isRequired = required.includes(name);
              return (
                <div key={name} className="bg-gray-50 rounded-md p-2.5">
                  <div className="flex items-center gap-1.5 mb-0.5">
                    <code className="text-xs font-mono font-semibold text-gray-800">{name}</code>
                    <span className="text-[10px] text-gray-400">{schema.type || 'string'}</span>
                    {isRequired && (
                      <span className="text-[10px] font-medium text-red-500">required</span>
                    )}
                  </div>
                  {schema.description && (
                    <p className="text-[11px] text-gray-600 leading-relaxed">{schema.description}</p>
                  )}
                  {schema.enum && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {schema.enum.map((v: string) => (
                        <code key={v} className="text-[10px] bg-white border border-gray-200 rounded px-1.5 py-0.5 text-gray-600">{v}</code>
                      ))}
                    </div>
                  )}
                  {schema.default !== undefined && (
                    <p className="text-[10px] text-gray-400 mt-1">Default: <code className="bg-white border border-gray-200 rounded px-1 py-0.5">{String(schema.default)}</code></p>
                  )}
                  {schema.examples && (
                    <div className="mt-1.5">
                      <p className="text-[10px] text-gray-400 mb-0.5">Examples:</p>
                      {schema.examples.map((ex: string, i: number) => (
                        <code key={i} className="block text-[10px] bg-white border border-gray-200 rounded px-1.5 py-0.5 text-gray-600 mt-0.5">{ex}</code>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Ready status */}
      {!tool.ready && tool.readyReasons.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-md p-2.5">
          <p className="text-xs font-medium text-amber-800 mb-1">Not Ready</p>
          {tool.readyReasons.map((r, i) => (
            <p key={i} className="text-[11px] text-amber-700">{r}</p>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Search Docs Panel — contextual help for AI / Direct / Analysis (no tool)
// ---------------------------------------------------------------------------

function SearchDocsPanel({ mode, embeddingInfo, directMode }: { mode: SearchMode; embeddingInfo?: EmbeddingInfo; directMode?: DirectSubMode }) {
  if (mode === 'ai') {
    return (
      <div className="p-4 space-y-4">
        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">How AI Search Works</h4>
          <p className="text-[11px] text-gray-600 leading-relaxed">
            AI Search uses Retrieval-Augmented Generation (RAG). It finds the most relevant passages
            in your documents using vector similarity, then sends them as context to the selected AI
            model to generate an answer grounded in your actual case materials.
          </p>
        </div>

        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Boolean query syntax</h4>
          <p className="text-[11px] text-gray-600 leading-relaxed">
            See <strong>Filter Logic</strong> panel on the left for full reference.
          </p>
        </div>

        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Chip scoping (multi-search)</h4>
          <p className="text-[11px] text-gray-600 leading-relaxed">
            Filter chips ({'{{ … }}'}) don&apos;t just colour the prompt — each chip
            <strong> scopes its own sub-search</strong>. The phrase you type next to a chip is the
            semantic intent for that slice; the chip itself becomes a hard
            Lance filter on the chunks retrieved for that intent. Results
            from every slice are merged before synthesis.
          </p>
          <p className="text-[11px] text-gray-600 leading-relaxed mt-2">
            Pattern matters: chips bind to the text <em>following</em> them. Text
            before the first chip becomes a framing slice with a soft boost
            over your chip refs (no hard filter). &quot;Questions lead where the
            data is.&quot;
          </p>

          <p className="text-[10px] text-gray-400 font-medium mt-3 mb-1">Sample</p>
          <pre className="text-[10px] bg-gray-50 border border-gray-200 rounded p-2 text-gray-700 whitespace-pre-wrap leading-relaxed">{
`{{ filingRef==@<vol2-uuid> }}  In this document we have Rowe's changing statement
{{ (case==@A or case==@B or case==@C or case==@D) }}  how trust evolved over time`
          }</pre>

          <p className="text-[10px] text-gray-500 mt-2 leading-relaxed">
            Produces <strong>two</strong> scoped sub-searches:
          </p>
          <ul className="mt-1 space-y-1">
            <li className="text-[10px] text-gray-600 flex gap-1.5 leading-relaxed">
              <span className="text-gray-400 shrink-0">1.</span>
              <span><em>&quot;Rowe&apos;s changing statement&quot;</em> retrieved
              only from the named filing (Lance: <code className="font-mono text-[9px] bg-gray-100 px-0.5 rounded">filing_id = &apos;…&apos;</code>).</span>
            </li>
            <li className="text-[10px] text-gray-600 flex gap-1.5 leading-relaxed">
              <span className="text-gray-400 shrink-0">2.</span>
              <span><em>&quot;how trust evolved&quot;</em> retrieved only from
              the four named cases (Lance: <code className="font-mono text-[9px] bg-gray-100 px-0.5 rounded">case_id IN (&apos;A&apos;,&apos;B&apos;,&apos;C&apos;,&apos;D&apos;)</code>).</span>
            </li>
          </ul>

          <p className="text-[10px] text-gray-500 mt-2 leading-relaxed">
            Scoping applies to every retrieval channel — vector+FTS hybrid,
            the regex backstop, and RLM&apos;s follow-up tool calls — so
            evidence stays inside your stated scope on every pass.
          </p>
        </div>

        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Tool Chain</h4>
          <p className="text-[11px] text-gray-500 mb-2 leading-relaxed">
            Each step runs on a sidecar role. Assign on{' '}
            <a href="/admin/roleassign" className="text-blue-600 hover:underline">/admin/roleassign</a>; monitor on{' '}
            <a href="/admin/gpu" className="text-blue-600 hover:underline">/admin/gpu</a>.
          </p>
          {[
            { step: '1', title: 'Embed the query', role: 'ss-embedding', detail: 'Qwen3-Embedding-0.6B via Ollama. ~6 GB VRAM. Turns your text into a vector for LanceDB lookup.' },
            { step: '2', title: 'Vector + keyword search', role: 'LanceDB + Postgres FTS', detail: 'Hybrid mode blends vector cosine + keyword BM25. No GPU. Returns top-N chunks with citation metadata.' },
            { step: '3', title: 'Rerank candidates', role: 'ss-reranker', detail: 'Qwen3-Reranker-8B cross-encoder via vLLM on Linux/Windows+NVIDIA. Re-scores each (query, chunk) pair.' },
            { step: '4a', title: 'Answer (standard)', role: 'ss-completion or cloud API', detail: 'Single-shot LLM call with reranked chunks. ~5 s. Used when the RLM toggle is off.' },
            { step: '4b', title: 'Answer (RLM toggle on)', role: 'ss-rlm', detail: 'RLM-Qwen3-8B via vLLM. Higher recall on multi-document questions. Phase B adds Pyodide for true recursive sub-calls.' },
            { step: '5', title: 'Citation extraction', role: 'master process', detail: 'Parses [N] markers in the answer, maps each to its source chunk + page, and surfaces clickable citations.' },
          ].map(s => (
            <div key={s.step} className="border-l-2 border-gray-200 pl-2 pb-2 mb-2 last:mb-0 last:pb-0">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[9px] font-mono text-gray-400">{s.step}</span>
                <span className="text-[11px] font-semibold text-gray-800">{s.title}</span>
              </div>
              <div className="text-[9px] font-mono text-gray-500 mt-0.5">{s.role}</div>
              <div className="text-[11px] text-gray-600 mt-0.5 leading-relaxed">{s.detail}</div>
            </div>
          ))}
          <div className="border border-amber-200 bg-amber-50 rounded p-2 mt-2 text-[10px] text-amber-800 leading-relaxed">
            <span className="font-semibold">Cold start:</span> if a role isn&apos;t loaded the orchestrator queues your request and starts the container on demand (~5–60 s for Ollama, longer for vLLM&apos;s first model download).
          </div>
        </div>

        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Tips</h4>
          <ul className="space-y-1.5">
            <li className="text-[11px] text-gray-600 flex gap-1.5">
              <span className="text-gray-400 shrink-0">&#x2022;</span>
              Ask specific questions for more precise answers
            </li>
            <li className="text-[11px] text-gray-600 flex gap-1.5">
              <span className="text-gray-400 shrink-0">&#x2022;</span>
              Filter by case to narrow the search scope
            </li>
            <li className="text-[11px] text-gray-600 flex gap-1.5">
              <span className="text-gray-400 shrink-0">&#x2022;</span>
              Use Compare Mode to see how different models answer the same question
            </li>
            <li className="text-[11px] text-gray-600 flex gap-1.5">
              <span className="text-gray-400 shrink-0">&#x2022;</span>
              Check the Sources section to verify the AI&apos;s answer against original documents
            </li>
          </ul>
        </div>

        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Compare Mode</h4>
          <p className="text-[11px] text-gray-600 leading-relaxed">
            Enable Compare Mode to send the same question to multiple AI providers simultaneously.
            Useful for cross-referencing answers and finding the most accurate response.
          </p>
        </div>

        {embeddingInfo && (
          <div className="bg-gray-50 rounded-md p-2.5">
            <p className="text-[10px] text-gray-400 mb-0.5">Embedding Provider</p>
            <p className="text-xs text-gray-700 font-medium">{formatEmbeddingLabel(embeddingInfo)}</p>
          </div>
        )}
      </div>
    );
  }

  if (mode === 'direct') {
    return (
      <div className="p-4 space-y-4">
        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Semantic Search</h4>
          <p className="text-[11px] text-gray-600 leading-relaxed">
            Uses AI embeddings to find passages that are similar in meaning to your query,
            even when the exact words differ. Best for natural language questions.
          </p>
        </div>

        <div>
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Pattern Search</h4>
          <p className="text-[11px] text-gray-600 leading-relaxed">
            Uses regex patterns for exact text matching across all indexed documents.
          </p>
          <div className="mt-2 space-y-1">
            <p className="text-[10px] text-gray-400 font-medium">Common Patterns</p>
            <div className="space-y-1">
              <code className="block text-[10px] bg-gray-50 border border-gray-200 rounded px-1.5 py-0.5 text-gray-600">
                \d{'{4}'}-\d{'{2}'}-\d{'{2}'} &mdash; dates
              </code>
              <code className="block text-[10px] bg-gray-50 border border-gray-200 rounded px-1.5 py-0.5 text-gray-600">
                \$[\d,]+\.?\d* &mdash; dollar amounts
              </code>
              <code className="block text-[10px] bg-gray-50 border border-gray-200 rounded px-1.5 py-0.5 text-gray-600">
                Exhibit\s+[A-Z0-9]+ &mdash; exhibit references
              </code>
            </div>
          </div>
        </div>

        {embeddingInfo && (
          <div className="bg-gray-50 rounded-md p-2.5">
            <p className="text-[10px] text-gray-400 mb-0.5">Embedding Provider</p>
            <p className="text-xs text-gray-700 font-medium">{formatEmbeddingLabel(embeddingInfo)}</p>
          </div>
        )}
      </div>
    );
  }

  // analysis mode with no tool selected
  return (
    <div className="p-4 space-y-4">
      <div>
        <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Analysis Tools</h4>
        <p className="text-[11px] text-gray-600 leading-relaxed">
          Select a tool from the sidebar to analyze your legal documents with specialized AI-powered capabilities.
        </p>
      </div>

      <div>
        <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">Categories</h4>
        <ul className="space-y-1.5">
          <li className="text-[11px] text-gray-600 flex gap-1.5">
            <span className="text-blue-400 shrink-0 font-bold">S</span>
            Search &mdash; advanced document search and retrieval
          </li>
          <li className="text-[11px] text-gray-600 flex gap-1.5">
            <span className="text-red-400 shrink-0 font-bold">C</span>
            Contradiction &mdash; detect conflicting statements
          </li>
          <li className="text-[11px] text-gray-600 flex gap-1.5">
            <span className="text-purple-400 shrink-0 font-bold">A</span>
            Argument &mdash; map legal arguments and reasoning
          </li>
          <li className="text-[11px] text-gray-600 flex gap-1.5">
            <span className="text-green-400 shrink-0 font-bold">T</span>
            Timeline &mdash; extract and order events chronologically
          </li>
          <li className="text-[11px] text-gray-600 flex gap-1.5">
            <span className="text-amber-400 shrink-0 font-bold">E</span>
            Entity &mdash; identify people, organizations, and relationships
          </li>
          <li className="text-[11px] text-gray-600 flex gap-1.5">
            <span className="text-gray-400 shrink-0 font-bold">R</span>
            Review &mdash; document review and summarization
          </li>
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Empty State
// ---------------------------------------------------------------------------

function EmptyState({ mode }: { mode: 'ai' | 'direct' }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <svg className="w-16 h-16 text-gray-200 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={0.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
      </svg>
      <h3 className="text-lg font-medium text-gray-400 mb-1">Search Your Documents</h3>
      <p className="text-sm text-gray-400">
        {mode === 'ai' ? 'Ask a question and get AI-powered answers from your legal documents.' : 'Search for keywords, phrases, or patterns across all indexed documents.'}
      </p>
      <kbd className="mt-4 inline-flex items-center gap-1 px-2.5 py-1 rounded border border-gray-200 bg-gray-50 text-xs text-gray-400 font-mono">
        <span className="text-[10px]">&#8984;</span>K
      </kbd>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AI Result Card
// ---------------------------------------------------------------------------

const AIResultCard = React.memo(function AIResultCard({ result, compact = false, colorIndex, searchTime }: { result: AISearchResult; compact?: boolean; colorIndex?: number; searchTime?: number | null }) {
  const [showSources, setShowSources] = useState(false);
  const [showWorkflowSave, setShowWorkflowSave] = useState(false);
  const [workflows, setWorkflows] = useState<Array<{ id: string; title: string }>>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState('');
  const [savingToWorkflow, setSavingToWorkflow] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const color = colorIndex !== undefined ? COMPARE_COLORS[colorIndex % COMPARE_COLORS.length] : null;

  const handleSaveToWorkflow = async () => {
    if (!selectedWorkflowId || result.sources.length === 0) return;
    setSavingToWorkflow(true);
    try {
      const citations = result.sources.map(s => ({
        text: s.text,
        citation: s.citation || `${s.document}, p.${s.page}`,
        citationShort: s.citationShort || `p.${s.page}`,
        page: s.page,
        document: s.document,
        filingType: s.filingType,
      }));
      const res = await fetch(`/api/workflows/${selectedWorkflowId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ citations }),
      });
      if (res.ok) {
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 2000);
      }
    } catch { /* ignore */ }
    finally { setSavingToWorkflow(false); }
  };

  return (
    <div className={`bg-white rounded-lg shadow-sm border border-gray-200 ${color ? `border-t-4 ${color.border}` : ''}`}>
      <div className={`flex items-center justify-between px-4 py-3 border-b border-gray-200 ${color ? color.bg : 'bg-gray-50'}`}>
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-gray-900">{getProviderName(result.provider)}</span>
          <span className="text-xs bg-white/60 px-1.5 py-0.5 rounded text-gray-600 font-mono">{getModelLabel(result.provider, result.model)}</span>
        </div>
        <div className="flex items-center gap-3 text-xs text-gray-400">
          <span>{result.usage.inputTokens + result.usage.outputTokens} tokens</span>
          {searchTime !== null && searchTime !== undefined && <span>in {searchTime}ms</span>}
          <CopyButton text={result.answer} />
        </div>
      </div>
      <div className={`px-4 py-4 ${compact ? 'max-h-80 overflow-y-auto' : ''}`}>
        <div className="prose prose-sm max-w-none text-gray-800">
            <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{result.answer}</ReactMarkdown>
          </div>
      </div>
      {result.sources.length > 0 && (
        <div className="border-t border-gray-200">
          <button onClick={() => setShowSources(!showSources)}
            className="w-full flex items-center justify-between px-4 py-2 text-sm text-gray-600 hover:bg-gray-50"
          >
            <span>Sources ({result.sources.length})</span>
            <svg className={`w-4 h-4 transition-transform ${showSources ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          {showSources && (
            <div className="px-4 pb-3 space-y-2">
              {result.sources.map((s, i) => {
                const explorerUrl = getExplorerUrl(s);
                return (
                <div key={i} className="text-xs border border-gray-100 rounded p-2">
                  <div className="flex items-center gap-2 mb-1">
                    {explorerUrl ? (
                      <a href={explorerUrl} target="_blank" rel="noopener noreferrer"
                        className="font-medium text-blue-700 hover:text-blue-900 hover:underline"
                      >
                        {s.citationShort || s.citation || `[${i + 1}] ${s.document}`}
                      </a>
                    ) : (
                      <span className="font-medium text-blue-700">
                        {s.citationShort || s.citation || `[${i + 1}] ${s.document}`}
                      </span>
                    )}
                    {!s.citation && <span className="text-gray-400">p.{s.page}</span>}
                    {s.filingType && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">{s.filingType}</span>
                    )}
                    {s.recordStatus === 'draft' && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-medium" title="Detected as a draft — no court file stamp found; not confirmed as part of the record">DRAFT · filing not confirmed</span>
                    )}
                    <span className="text-gray-400 ml-auto">{(s.score * 100).toFixed(0)}%</span>
                  </div>
                  <p className="text-[10px] text-gray-400 mb-1">{s.document}</p>
                  <SourceStructure s={s} />
                  {s.annotations && (() => {
                    try {
                      const anns = JSON.parse(s.annotations) as Array<{ type: string; author?: string; comment?: string; coveredText?: string }>;
                      if (anns.length === 0) return null;
                      return (
                        <div className="flex flex-wrap gap-1 mb-1">
                          {anns.map((ann: any, j: number) => (
                            <span
                              key={j}
                              className={`inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded ${
                                ann.type === 'strikeout' ? 'bg-red-50 text-red-700 line-through' :
                                ann.type === 'highlight' ? 'bg-yellow-50 text-yellow-800' :
                                ann.type === 'underline' ? 'bg-blue-50 text-blue-700 underline' :
                                ann.type === 'comment' ? 'bg-purple-50 text-purple-700' :
                                'bg-gray-50 text-gray-600'
                              }`}
                              title={[ann.author && `By: ${ann.author}`, ann.comment, ann.coveredText && `Text: "${ann.coveredText.slice(0, 100)}"`].filter(Boolean).join('\n')}
                            >
                              {ann.type === 'strikeout' ? 'Struck through' : ann.type === 'highlight' ? 'Highlighted' : ann.type === 'underline' ? 'Underlined' : ann.type === 'comment' ? 'Comment' : ann.type}
                              {ann.author && ` by ${ann.author}`}
                            </span>
                          ))}
                        </div>
                      );
                    } catch { return null; }
                  })()}
                  <p className="text-gray-500 line-clamp-2">{s.text}</p>
                </div>
                );
              })}

              {/* Save to Workflow */}
              <div className="pt-2 border-t border-gray-100">
                {!showWorkflowSave ? (
                  <button
                    onClick={() => {
                      setShowWorkflowSave(true);
                      // Fetch workflows for the first source's case (if available)
                      fetch('/api/cases')
                        .then(r => r.json())
                        .then(data => {
                          const cases = data.cases || [];
                          if (cases.length > 0) {
                            // Fetch workflows for all cases
                            Promise.all(
                              cases.map((c: any) =>
                                fetch(`/api/workflows?caseId=${c.id}`)
                                  .then(r => r.json())
                                  .then(d => (d.workflows || []).map((w: any) => ({ ...w, caseName: c.name })))
                              )
                            ).then(allWorkflows => {
                              setWorkflows(allWorkflows.flat());
                            });
                          }
                        })
                        .catch(() => {});
                    }}
                    className="text-xs text-purple-600 hover:text-purple-800 font-medium flex items-center gap-1"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                    </svg>
                    Save Citations to Workflow
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedWorkflowId}
                      onChange={e => setSelectedWorkflowId(e.target.value)}
                      className="flex-1 px-2 py-1 border border-gray-300 rounded text-xs bg-white"
                    >
                      <option value="">Select workflow...</option>
                      {workflows.map((w: any) => (
                        <option key={w.id} value={w.id}>{w.title}{w.caseName ? ` (${w.caseName})` : ''}</option>
                      ))}
                    </select>
                    <button
                      onClick={handleSaveToWorkflow}
                      disabled={!selectedWorkflowId || savingToWorkflow}
                      className="px-2 py-1 bg-purple-600 text-white rounded text-xs font-medium hover:bg-purple-700 disabled:bg-gray-300"
                    >
                      {savingToWorkflow ? '...' : saveSuccess ? 'Saved!' : 'Save'}
                    </button>
                    <button
                      onClick={() => setShowWorkflowSave(false)}
                      className="px-1.5 py-1 text-gray-400 hover:text-gray-600 text-xs"
                    >
                      &times;
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Deep Search Progress Card
// ---------------------------------------------------------------------------

const STEP_LABELS: Record<string, string> = {
  decomposing: 'Decomposing Query',
  searching: 'Searching Sub-Queries',
  pattern_searching: 'Pattern Search (Exact Matches)',
  merging: 'Deduplicating & Reranking',
  reranking: 'Reranking Results',
  generating: 'Generating Report',
  'rlm-synthesis': 'RLM Synthesis',
  'rlm-subcall': 'RLM Recursive Sub-Call',
  done: 'Complete',
};

const STEP_ORDER = ['decomposing', 'searching', 'pattern_searching', 'merging', 'generating', 'done'] as const;

function DeepSearchProgressCard({ progress, startTime, tokenCount }: { progress: DeepSearchProgress; startTime: number; tokenCount: number }) {
  // RLM synthesis/sub-call rounds are part of the synthesis phase from the
  // user's perspective — collapse onto 'generating' so the top progress bar
  // doesn't visually regress to "nothing happening" mid-recursion.
  const stepForOrder = (progress.step === 'rlm-synthesis' || progress.step === 'rlm-subcall')
    ? 'generating'
    : progress.step;
  const currentIdx = STEP_ORDER.indexOf(stepForOrder as typeof STEP_ORDER[number]);
  const [elapsed, setElapsed] = useState(0);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - startTime) / 1000)), 250);
    return () => clearInterval(id);
  }, [startTime]);
  const fmt = (s: number) => s < 60 ? `${s}s` : `${Math.floor(s/60)}m ${s%60}s`;

  return (
    <div className="bg-white rounded-lg shadow-sm border border-indigo-200 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded(e => !e)}
        className="w-full px-3 py-2 bg-indigo-50 hover:bg-indigo-100 border-b border-indigo-200 flex items-center gap-2 text-left transition-colors"
        aria-expanded={expanded}
      >
        <svg className="w-3.5 h-3.5 text-indigo-600 animate-spin shrink-0" fill="none" viewBox="0 0 24 24">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
        </svg>
        <span className="text-xs font-medium text-indigo-700 shrink-0">{STEP_LABELS[progress.step] || progress.step}</span>
        <span className="text-xs text-gray-600 truncate flex-1 min-w-0">{progress.message}</span>
        <span className="flex items-center gap-2 text-[11px] text-indigo-600 font-mono tabular-nums shrink-0">
          <span title="Elapsed time">⏱ {fmt(elapsed)}</span>
          {tokenCount > 0 && <span title="Tokens received">{tokenCount.toLocaleString()}t</span>}
          {progress.subQueries && progress.subQueries.length > 0 && (
            <span title="Sub-queries">{progress.subQueries.length}q</span>
          )}
        </span>
        <svg
          className={`w-3.5 h-3.5 text-indigo-600 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
          fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {expanded && (
      <div className="px-4 py-4 space-y-3">
        {/* Step indicators */}
        <div className="flex items-center gap-1">
          {STEP_ORDER.filter(s => s !== 'done').map((step, i) => {
            const isDone = i < currentIdx;
            const isCurrent = step === progress.step;
            return (
              <div key={step} className="flex items-center gap-1 flex-1">
                <div className={`h-1.5 flex-1 rounded-full transition-colors ${
                  isDone ? 'bg-indigo-500' : isCurrent ? 'bg-indigo-300 animate-pulse' : 'bg-gray-200'
                }`} />
              </div>
            );
          })}
        </div>

        {/* Current step label + message */}
        <div>
          <p className="text-sm font-medium text-gray-900">{STEP_LABELS[progress.step] || progress.step}</p>
          <p className="text-xs text-gray-500 mt-0.5">{progress.message}</p>
          {(progress.step === 'rlm-synthesis' || progress.step === 'rlm-subcall') && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-medium">ss-rlm</span>
              {progress.rlmHost && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-mono">{progress.rlmHost}</span>
              )}
              {progress.rlmRound !== undefined && (
                <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700">round {progress.rlmRound}</span>
              )}
              {progress.rlmChunkCount !== undefined && (
                <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700">{progress.rlmChunkCount} excerpts</span>
              )}
              {progress.rlmSubQuery && (
                <span className="text-gray-600 italic truncate max-w-full">"{progress.rlmSubQuery}"</span>
              )}
            </div>
          )}
        </div>

        {/* Sub-queries (shown once decomposition is done) */}
        {progress.subQueries && progress.subQueries.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-gray-500">Sub-queries:</p>
            {progress.subQueries.map((sq, i) => (
              <div key={i} className="flex items-center gap-2 text-xs">
                <span className="w-4 h-4 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-[10px] font-medium shrink-0">{i + 1}</span>
                <span className="text-gray-600">{sq}</span>
              </div>
            ))}
          </div>
        )}

        {/* Partial stats */}
        {progress.searchStats && (
          <div className="flex gap-4 text-[11px] text-gray-400">
            {progress.searchStats.totalRetrieved != null && <span>{progress.searchStats.totalRetrieved} chunks retrieved</span>}
            {progress.searchStats.uniqueAfterDedup != null && <span>{progress.searchStats.uniqueAfterDedup} unique</span>}
            {progress.searchStats.finalAfterRerank != null && <span>{progress.searchStats.finalAfterRerank} after rerank</span>}
          </div>
        )}
      </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Deep Search Result Card
// ---------------------------------------------------------------------------

const DeepSearchResultCard = React.memo(function DeepSearchResultCard({ result, searchTime }: { result: DeepSearchResult; searchTime: number | null }) {
  const [showSubQueries, setShowSubQueries] = useState(false);
  const [showSources, setShowSources] = useState(false);

  return (
    <div className="space-y-4">
      {/* Stats bar */}
      <div className="bg-indigo-50 border border-indigo-200 rounded-lg px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <svg className="w-4 h-4 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
            </svg>
            <span className="text-sm font-medium text-indigo-700">Deep Search</span>
          </div>
          <div className="flex items-center gap-4 text-xs text-indigo-600">
            <span>{result.searchStats.subQueryCount} sub-queries</span>
            <span>{result.searchStats.totalRetrieved} chunks retrieved</span>
            <span>{result.searchStats.uniqueAfterDedup} unique</span>
            <span>{result.searchStats.finalAfterRerank} after rerank</span>
            {searchTime !== null && <span>{searchTime}ms</span>}
          </div>
        </div>
      </div>

      {/* Sub-queries collapsible */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200">
        <button onClick={() => setShowSubQueries(!showSubQueries)}
          className="w-full flex items-center justify-between px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50"
        >
          <span className="font-medium">Sub-Queries ({result.subQueries.length})</span>
          <svg className={`w-4 h-4 transition-transform ${showSubQueries ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>
        {showSubQueries && (
          <div className="px-4 pb-3 space-y-1.5">
            <p className="text-xs text-gray-400 mb-2">Intent: {result.intent}</p>
            {result.subQueries.map((sq, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-xs font-medium shrink-0">{i + 1}</span>
                <span className="text-gray-700">{sq}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Research trace, above the answer. Older sessions have none. */}
      {result.thoughts && <ThoughtsPanel text={result.thoughts} />}

      {/* Report */}
      <div className="bg-white rounded-lg shadow-sm border border-gray-200">
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 bg-gray-50">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-gray-900">Research Report</span>
            {result.provider === 'rlm' ? (
              <span
                className="text-xs px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-medium border border-emerald-200"
                title={`Answered by ss-rlm (${result.model}) with recursive query_case_knowledge tool calls`}
              >
                ss-rlm · {result.model.replace('mit-oasys/', '')}
              </span>
            ) : (
              <>
                {result.rlmAssisted && (
                  <span
                    className="text-xs px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-medium border border-emerald-200"
                    title={`ss-rlm gathered ${result.rlmExtraSourceCount ?? 0} additional sources${result.rlmHost ? ` via ${result.rlmHost}` : ''} before handing off to ${getProviderName(result.provider)} for synthesis`}
                  >
                    ss-rlm{typeof result.rlmExtraSourceCount === 'number' ? ` +${result.rlmExtraSourceCount}` : ''}
                  </span>
                )}
                <span className="text-xs bg-white/60 px-1.5 py-0.5 rounded text-gray-600 font-mono">{getProviderName(result.provider)}: {result.model}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => {
                const blob = new Blob([result.report], { type: 'text/plain;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const w = window.open(url, '_blank');
                if (w) setTimeout(() => URL.revokeObjectURL(url), 60000);
              }}
              className="p-1.5 rounded hover:bg-gray-200 transition-colors"
              title="Open full report in new tab"
            >
              <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
              </svg>
            </button>
            <CopyButton text={result.report} />
          </div>
        </div>
        <div className="px-6 py-5">
          <div className="prose prose-sm max-w-none text-gray-800">
            <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{result.report}</ReactMarkdown>
          </div>
        </div>
      </div>

      {/* Sources collapsible */}
      {result.sources.length > 0 && (
        <div className="bg-white rounded-lg shadow-sm border border-gray-200">
          <button onClick={() => setShowSources(!showSources)}
            className="w-full flex items-center justify-between px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50"
          >
            <span className="font-medium">Sources ({result.sources.length})</span>
            <svg className={`w-4 h-4 transition-transform ${showSources ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          {showSources && (
            <div className="px-4 pb-3 space-y-2">
              {result.sources.map((s, i) => {
                const explorerUrl = getExplorerUrl(s);
                return (
                <div key={i} className="text-xs border border-gray-100 rounded p-2">
                  <div className="flex items-center gap-2 mb-1">
                    {explorerUrl ? (
                      <a href={explorerUrl} target="_blank" rel="noopener noreferrer"
                        className="font-medium text-blue-700 hover:text-blue-900 hover:underline"
                      >
                        {s.citationShort || s.citation || `[${i + 1}] ${s.document}`}
                      </a>
                    ) : (
                      <span className="font-medium text-blue-700">
                        {s.citationShort || s.citation || `[${i + 1}] ${s.document}`}
                      </span>
                    )}
                    {!s.citation && <span className="text-gray-400">p.{s.page}</span>}
                    {s.filingType && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">{s.filingType}</span>
                    )}
                    {s.recordStatus === 'draft' && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-medium" title="Detected as a draft — no court file stamp found; not confirmed as part of the record">DRAFT · filing not confirmed</span>
                    )}
                    <span className="text-gray-400 ml-auto">{(s.score * 100).toFixed(0)}%</span>
                  </div>
                  <p className="text-[10px] text-gray-400 mb-1">{s.document}</p>
                  <SourceStructure s={s} />
                  {s.annotations && (() => {
                    try {
                      const anns = JSON.parse(s.annotations) as Array<{ type: string; author?: string; comment?: string; coveredText?: string }>;
                      if (anns.length === 0) return null;
                      return (
                        <div className="flex flex-wrap gap-1 mb-1">
                          {anns.map((ann: any, j: number) => (
                            <span
                              key={j}
                              className={`inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded ${
                                ann.type === 'strikeout' ? 'bg-red-50 text-red-700 line-through' :
                                ann.type === 'highlight' ? 'bg-yellow-50 text-yellow-800' :
                                ann.type === 'underline' ? 'bg-blue-50 text-blue-700 underline' :
                                ann.type === 'comment' ? 'bg-purple-50 text-purple-700' :
                                'bg-gray-50 text-gray-600'
                              }`}
                              title={[ann.author && `By: ${ann.author}`, ann.comment, ann.coveredText && `Text: "${ann.coveredText.slice(0, 100)}"`].filter(Boolean).join('\n')}
                            >
                              {ann.type === 'strikeout' ? 'Struck through' : ann.type === 'highlight' ? 'Highlighted' : ann.type === 'underline' ? 'Underlined' : ann.type === 'comment' ? 'Comment' : ann.type}
                              {ann.author && ` by ${ann.author}`}
                            </span>
                          ))}
                        </div>
                      );
                    } catch { return null; }
                  })()}
                  <p className="text-gray-500 line-clamp-2">{s.text}</p>
                  {s.matchedSubQueries && s.matchedSubQueries.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {s.matchedSubQueries.map((sq, j) => (
                        <span key={j} className="text-[9px] px-1.5 py-0.5 rounded-full bg-indigo-50 text-indigo-600">{sq.length > 40 ? sq.slice(0, 40) + '...' : sq}</span>
                      ))}
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

