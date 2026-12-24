/**
 * The caption and the signature block of a document.
 *
 * @jest-environment node
 */
jest.mock('@/lib/db/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => '/tmp/no-such-index' }))
const rows = Array.from({ length: 900 }, (_, i) => ({
  chunkId: `c${i}`, text: `text ${i}`, metadata: { pageNumber: i + 1, chunkIndex: i },
}))
jest.mock('@/lib/vector/vector-store', () => ({
  VectorStore: jest.fn(() => ({
    initialize: async () => undefined,
    // The real search gives nothing for a filter with no query.
    search: async (q: any) => (q.vector || q.ftsQuery || q.hybridQuery ? rows : []),
    findByDocument: async (_id: string, limit = 60) => rows.slice(0, limit).reverse(),
  })),
}))

import { fetchSignatureAndCaptionChunks } from '../extract'

it('gives the first 3 and the last 5 chunks', async () => {
  const chunks = await fetchSignatureAndCaptionChunks('d1')
  expect(chunks.map((c) => c.chunkId)).toEqual(['c0', 'c1', 'c2', 'c895', 'c896', 'c897', 'c898', 'c899'])
})
