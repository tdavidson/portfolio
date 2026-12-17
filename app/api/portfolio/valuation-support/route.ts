import { NextRequest, NextResponse } from 'next/server'
import { loadValuationSupport } from '@/lib/portfolio/valuation-support'
import { valuationSupportContext, valuationSupportParams } from '@/lib/portfolio/valuation-support-http'

// GET ?vehicle=&period_end=YYYY-MM-DD: what stands behind each holding's mark at the period end.
export async function GET(req: NextRequest) {
  const ctx = await valuationSupportContext()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const data = await loadValuationSupport(ctx, valuationSupportParams(req))
    // Storage paths stay on the server.
    const rows = data.rows.map(r => ({
      ...r,
      roundDocuments: r.roundDocuments.map(({ storagePath: _s, ...d }) => d),
      periodDocuments: r.periodDocuments.map(({ storagePath: _s, ...d }) => d),
      valuations: r.valuations.map(v => ({ ...v, workbook: v.workbook ? { ...v.workbook, storagePath: null } : null })),
    }))
    return NextResponse.json({ ...data, rows })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Valuation support could not be loaded.' }, { status: 400 })
  }
}
