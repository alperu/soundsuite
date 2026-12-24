/** GET /api/personas/[id]/links: how many records a merge of this person would change. */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { countPersonLinks } from '@/lib/personas/links'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    return NextResponse.json(await countPersonLinks(prisma, [id]))
  } catch (e) {
    return NextResponse.json({ error: 'count_failed', message: (e as Error).message }, { status: 500 })
  }
}
