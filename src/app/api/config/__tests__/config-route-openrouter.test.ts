/**
 * `POST /api/config` with `embeddingProvider: 'openrouter'`.
 *
 * Choosing OpenRouter must route every embedding there. The factory falls back
 * to local transformers when OpenRouter is off, so the route refuses that save
 * instead of letting the pipeline index into a different vector space. A valid
 * save writes `openrouter.embeddingModel` (the field the pipeline reads), and
 * GET reports the matching `embeddingStamp`.
 *
 * @jest-environment node
 */
import { NextRequest } from 'next/server';

let store: Map<string, string>;
const updateMany = jest.fn(async (_args: unknown) => ({ count: 0 }));

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    config: {
      findMany: jest.fn(async () => [...store].map(([key, value]) => ({ key, value }))),
      findUnique: jest.fn(async ({ where: { key } }: { where: { key: string } }) =>
        store.has(key) ? { key, value: store.get(key) } : null,
      ),
      upsert: jest.fn(async ({ where: { key }, update, create }: any) => {
        store.set(key, update?.value ?? create?.value);
        return { key, value: store.get(key) };
      }),
    },
    document: { updateMany: (args: unknown) => updateMany(args) },
  },
}));
jest.mock('@/lib/search/reranker', () => ({ invalidateRerankCache: jest.fn() }));
jest.mock('@/lib/logger', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/services/worker-init', () => ({ reinitializePipeline: jest.fn(async () => {}) }), {
  virtual: true,
});

import { GET, POST } from '../route';

const URL_ = 'http://127.0.0.1:3000/api/config';
const post = (body: unknown) =>
  POST(new NextRequest(new Request(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })));
const get = () => GET(new NextRequest(new Request(URL_)));

beforeEach(() => {
  updateMany.mockClear();
  store = new Map([
    ['embedding.provider', 'ollama'],
    ['embedding.model', 'qwen3-embedding:8b-fp16'],
    ['ollama.model', 'qwen3-embedding:8b-fp16'],
    ['openrouter.enabled', 'true'],
    ['openrouter.embeddingModel', 'qwen/qwen3-embedding-4b'],
  ]);
  delete process.env.MCP_AUTH_MODE;
  delete process.env.MCP_API_KEYS;
  delete process.env.MCP_API_KEY;
  delete process.env.MCP_AUTH_STRICT_LOOPBACK;
});

describe('POST /api/config — OpenRouter embedding provider', () => {
  it('saves the provider and syncs openrouter.embeddingModel', async () => {
    const res = await post({ embeddingProvider: 'openrouter', embeddingModel: 'qwen/qwen3-embedding-8b' });
    expect(res.status).toBe(200);
    expect(store.get('embedding.provider')).toBe('openrouter');
    expect(store.get('openrouter.embeddingModel')).toBe('qwen/qwen3-embedding-8b');

    const body = await (await get()).json();
    expect(body.embeddingStamp).toBe('openrouter/qwen/qwen3-embedding-8b');
    // Re-queue keeps documents already stamped with the new model.
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'INDEXED', embeddingModel: { not: 'openrouter/qwen/qwen3-embedding-8b' } },
      }),
    );
  });

  it('refuses when OpenRouter is turned off, and changes nothing', async () => {
    store.set('openrouter.enabled', 'false');
    const res = await post({ embeddingProvider: 'openrouter', embeddingModel: 'qwen/qwen3-embedding-8b' });
    expect(res.status).toBe(400);
    expect(store.get('embedding.provider')).toBe('ollama');
  });

  it('refuses a model outside the OpenRouter catalogue', async () => {
    const res = await post({ embeddingProvider: 'openrouter', embeddingModel: 'qwen3-embedding:8b-fp16' });
    expect(res.status).toBe(400);
    expect(store.get('embedding.provider')).toBe('ollama');
  });
});
