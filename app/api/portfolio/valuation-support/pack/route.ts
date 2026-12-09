import { NextRequest, NextResponse } from 'next/server'
import { loadValuationSupport } from '@/lib/portfolio/valuation-support'
import { buildValuationPackForFund } from '@/lib/portfolio/valuation-support-pack'
import { valuationSupportContext, valuationSupportParams } from '@/lib/portfolio/valuation-support-http'

export const maxDuration = 300

// GET ?vehicle=&period_end=: the valuation support pack, a PDF plus the source documents, as a zip.
export async function GET(req: NextRequest) {
  const ctx = await valuationSupportContext()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const support = await loadValuationSupport(ctx, valuationSupportParams(req))
    const { body, fileName } = await buildValuationPackForFund(ctx.admin, ctx.fundId, support)
    return new NextResponse(new Uint8Array(body), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (e) {
    console.error('[valuation-support-pack]', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: e instanceof Error ? e.message : 'The pack could not be built.' }, { status: 400 })
  }
}
