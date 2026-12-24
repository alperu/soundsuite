/**
 * Every handler under `src/app/api/search` returns or changes case data, so each
 * one needs `requireApiAccess` (docs/tasks/100). This test finds the route files
 * itself: a new search route with no check fails here.
 *
 * @jest-environment node
 */
import * as fs from 'fs';
import * as path from 'path';
import { NextRequest } from 'next/server';

const getSessionUser = jest.fn(async () => null as unknown as { username: string; role: string } | null);
jest.mock('@/lib/admin/auth', () => ({ getSessionUser: () => getSessionUser() }));

/** Any use of case data. A refused request must make none. */
const mockTouched = jest.fn();
jest.mock('@/lib/db/prisma', () => {
  const model = (name: string) => new Proxy({}, {
    get: (_t, method: string) => async () => {
      mockTouched(`${name}.${method}`);
      return method === 'findMany' ? [] : null;
    },
  });
  return {
    prisma: new Proxy({}, {
      get: (_t, name: string) =>
        (name === 'config' ? { findUnique: async () => null, findMany: async () => [] } : model(name)),
    }),
  };
});
jest.mock('@/lib/mcp/get-tool-registry', () => ({
  getToolRegistry: async () => ({
    execute: async (tool: string) => { mockTouched(tool); return { success: true, data: { results: [] } }; },
  }),
}));
jest.mock('@/lib/search/deep-search', () => ({ deepSearch: jest.fn(), extractPatternKeywords: jest.fn() }));
jest.mock('@/lib/search/chunk-provenance', () => ({ pickProvenance: jest.fn() }));
jest.mock('@/lib/ai/ai-provider', () => ({ streamAI: jest.fn(), completeAI: jest.fn() }));
jest.mock('@/lib/ai/stream-rlm', () => ({ streamRlm: jest.fn() }));
jest.mock('@/lib/chat/chat-ingest', () => ({ ingestChatAttachment: jest.fn() }));
jest.mock('@/lib/chat/chat-image-ingest', () => ({ ingestChatImage: jest.fn() }));
jest.mock('@/lib/chat/chat-vector-store', () => ({ getChatVectorStore: jest.fn() }));

import { resetMcpApiKeyCache } from '@/lib/mcp/execute-auth';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const ROOT = path.join(process.cwd(), 'src/app/api/search');

function routeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? routeFiles(p) : /^route\.tsx?$/.test(e.name) ? [p] : [];
  });
}

type Handler = (request: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const handlers: Array<[string, string, Handler]> = routeFiles(ROOT).flatMap((file) => {
  const route = require(file) as Record<string, Handler>;
  const url = `/api/search/${path.relative(ROOT, path.dirname(file))}`;
  return METHODS.filter((m) => route[m]).map((m): [string, string, Handler] => [m, url, route[m]]);
});

function call(
  [method, url, handler]: [string, string, Handler],
  init: { origin?: string; headers?: Record<string, string>; cookie?: string } = {},
) {
  const request = new NextRequest(new Request(`${init.origin ?? 'http://127.0.0.1:3000'}${url}`, {
    method,
    headers: init.headers,
    ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }),
  }));
  if (init.cookie) request.cookies.set('ss_admin_session', init.cookie);
  return { request, response: handler(request, { params: Promise.resolve({ id: 'synthetic' }) }) };
}

const REMOTE = { 'x-forwarded-for': '203.0.113.7' };

beforeEach(() => {
  resetMcpApiKeyCache();
  getSessionUser.mockReset();
  getSessionUser.mockResolvedValue(null);
  mockTouched.mockClear();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  for (const key of ['MCP_AUTH_MODE', 'MCP_API_KEYS', 'MCP_API_KEY', 'MCP_AUTH_STRICT_LOOPBACK', 'MCP_TRUST_PROXY']) {
    delete process.env[key];
  }
});
afterEach(() => jest.restoreAllMocks());

it('finds the search routes', () => {
  expect(routeFiles(ROOT).length).toBeGreaterThanOrEqual(16);
  expect(handlers.length).toBeGreaterThanOrEqual(18);
});

describe.each(handlers)('%s %s', (...route) => {
  it.each([
    ['a remote address', { headers: REMOTE }],
    ['a host that is not local', { origin: 'http://soundsuite.example:3000' }],
  ])('refuses %s with no key, and reads nothing', async (_name, init) => {
    const { request, response } = call(route, init);
    const res = await response;
    expect(res.status).toBe(401);
    // A string: the dashboard shows `error` as it is.
    expect(typeof (await res.json()).error).toBe('string');
    expect(mockTouched).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
  });

  it('lets the dashboard through on localhost', async () => {
    expect((await call(route).response).status).not.toBe(401);
  });

  it('lets a signed-in dashboard through at its normal address', async () => {
    getSessionUser.mockResolvedValue({ username: 'op', role: 'viewer' });
    const init = { origin: 'http://soundsuite.example:3000', headers: REMOTE, cookie: 'a'.repeat(64) };
    expect((await call(route, init).response).status).not.toBe(401);
  });

  it('lets a remote caller with a key through', async () => {
    process.env.MCP_API_KEYS = 'synthetic-key-aaaa';
    const init = { headers: { ...REMOTE, 'x-api-key': 'synthetic-key-aaaa' } };
    expect((await call(route, init).response).status).not.toBe(401);
  });
});
