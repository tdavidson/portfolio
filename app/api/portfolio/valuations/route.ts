import { NextRequest, NextResponse } from 'next/server'
import { writeAccess } from '@/lib/access/scope'
import { listValuationChoices, setValuationMethod } from '@/lib/portfolio/valuations'
import { valuationSupportContext } from '@/lib/portfolio/valuation-support-http'

// GET ?vehicle=&period_end=YYYY-MM-DD (a quarter end): each company still held, per entity, with
// how it is carried this quarter (held at the last round or valued) and where a valuation stands.
export async function GET(req: NextRequest) {
  const ctx = await valuationSupportContext()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sp = req.nextUrl.searchParams
  try {
    const holdings = await listValuationChoices(ctx, { vehicle: sp.get('vehicle'), periodEnd: sp.get('period_end') ?? '' })
    return NextResponse.json({ holdings })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Valuation choices could not be loaded.' }, { status: 400 })
  }
}

// POST { company, vehicle, period_end, method }: choose how one holding is carried at a quarter end.
// Posts nothing; the mark from a valuation is staged separately and approved by a person.
export async function POST(req: NextRequest) {
  const ctx = await valuationSupportContext()
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Send company, vehicle, period_end and method.' }, { status: 400 })
  try {
    const result = await setValuationMethod({ ...ctx, access: writeAccess(ctx.access) }, body)
    return NextResponse.json(result)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'The choice could not be saved.' }, { status: 400 })
  }
}
