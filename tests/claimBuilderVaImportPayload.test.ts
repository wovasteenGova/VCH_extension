import { describe, expect, it } from 'vitest'
import { buildClaimBuilderVaImportPayload } from '../shared/claimBuilderVaImport'

describe('ClaimBuilder ratings payload', () => {
  it('sends the static flag VA.gov reported, and leaves it out when VA.gov did not report one', () => {
    const payload = buildClaimBuilderVaImportPayload({
      combinedRating: 70,
      combinedEffectiveDate: '2025-03-01',
      rows: [
        { id: '1', name: 'Tinnitus', rating: 10, diagnosticCode: '6260', effectiveDate: '2024-05-01', static: true },
        { id: '2', name: 'Lumbosacral strain', rating: 40, static: false },
        { id: '3', name: 'Migraine', rating: 30 }
      ]
    })

    expect(payload.conditions[0]).toEqual({
      name: 'Tinnitus',
      rating: 10,
      diagnosticCode: '6260',
      effectiveDate: '2024-05-01',
      static: true
    })
    expect(payload.conditions[1]?.static).toBe(false)
    expect(payload.conditions[2]).not.toHaveProperty('static')
  })
})
