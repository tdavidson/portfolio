import { describe, expect, it } from 'vitest'
import { parsePerDocResponse, TRUNCATED_ISSUE } from './stages/ingest'
import { buildIngestDocContent, MAX_CLAIMS_PER_DOCUMENT } from './prompts/ingest'

const claim = (n: number) =>
  `{"id":"claim_d_${n}","field":"metric_${n}","value":"${n * 100} USD","context":"Table ${n}","verification_status":"unverified","criticality":"high","checklist_item_id":null}`

const header = `{"document_id":"model-id","detected_type":"Pitch Deck","type_confidence":"high","summary":"Acme deck \\"Q3\\" update.","claims":[`

describe('parsePerDocResponse', () => {
  it('parses a complete answer and forces the expected document id', () => {
    const doc = parsePerDocResponse(`${header}${claim(1)},${claim(2)}],"issues":[]}`, 'doc-1')
    expect(doc.document_id).toBe('doc-1')
    expect(doc.detected_type).toBe('pitch_deck')
    expect(doc.claims).toHaveLength(2)
    expect(doc.issues ?? []).not.toContain(TRUNCATED_ISSUE)
  })

  it('keeps the header and finished claims when the answer was cut off mid-claim', () => {
    const cut = `${header}${claim(1)},${claim(2)},${claim(3).slice(0, 40)}`
    const doc = parsePerDocResponse(cut, 'doc-1', true)
    expect(doc.document_id).toBe('doc-1')
    expect(doc.detected_type).toBe('pitch_deck')
    expect(doc.type_confidence).toBe('high')
    expect(doc.summary).toBe('Acme deck "Q3" update.')
    expect(doc.claims.map(c => c.field)).toEqual(['metric_1', 'metric_2'])
    expect(doc.issues).toEqual([TRUNCATED_ISSUE])
  })

  it('handles a fenced answer cut off inside the claims array', () => {
    const doc = parsePerDocResponse('```json\n' + `${header}${claim(1)},`, 'doc-1', true)
    expect(doc.claims).toHaveLength(1)
  })

  it('flags a complete answer that still hit the limit', () => {
    const doc = parsePerDocResponse(`${header}${claim(1)}]}`, 'doc-1', true)
    expect(doc.issues).toContain(TRUNCATED_ISSUE)
  })

  it('still fails when nothing usable came back', () => {
    expect(() => parsePerDocResponse('{"document_id":"x","summ', 'doc-1', true)).toThrow(/Unbalanced JSON/)
  })
})

describe('ingest prompt', () => {
  it('caps the number of claims, with and without a checklist', () => {
    const file = { document_id: 'doc-1', file_name: 'deck.pdf', text: 'hello', errors: [] } as any
    for (const checklist of [[], [{ id: 'item-1', title: 'Revenue', category: 'Financials' }]] as any[]) {
      const blocks = buildIngestDocContent({ dealName: 'Acme', file, manifest: [], checklist })
      const text = blocks.map((b: any) => b.text ?? '').join('\n')
      expect(text).toContain(`at most ${MAX_CLAIMS_PER_DOCUMENT} claims`)
    }
  })
})
