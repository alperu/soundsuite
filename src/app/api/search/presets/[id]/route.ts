import { NextRequest, NextResponse } from 'next/server';
import { requireApiAccess } from '@/lib/api/route-guard';
import { prisma } from '@/lib/db/prisma';

export const dynamic = 'force-dynamic';

/** DELETE /api/search/presets/[id] — remove a saved preset. */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await requireApiAccess(request, { label: 'search/presets/[id]', allowAdminSession: true });
  if (denied) return denied;

  try {
    const { id } = await params;
    await prisma.searchPreset.delete({ where: { id } }).catch(() => null);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'failed' }, { status: 500 });
  }
}
