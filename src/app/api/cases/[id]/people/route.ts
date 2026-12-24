/** GET /api/cases/[id]/people: the ids of the people that this case names. Read only. */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { peopleOfCase } from '@/lib/personas/links'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  try {
    return NextResponse.json({ personIds: await peopleOfCase(prisma, id) })
  } catch (e) {
    return NextResponse.json({ error: 'case_people_failed', message: (e as Error).message }, { status: 500 })
  }
}
