import { describe, it, expect } from 'vitest'
import { transitionLoad, TRANSITION_SCALE_DROP } from '../src/engine/transitionLoad.js'

describe('beban transisi', () => {
  it('nol saat scene diam, penuh di tengah transisi', () => {
    for (const t of [0, 1, -0.2, 1.3, NaN]) expect(transitionLoad(t)).toBe(0)
    expect(transitionLoad(0.5)).toBe(1)
  })
  it('naik turun halus dan simetris, tanpa lompatan', () => {
    let prev = 0
    for (let i = 0; i <= 200; i++) {
      const v = transitionLoad(i / 200)
      expect(Math.abs(v - prev)).toBeLessThan(0.08)
      expect(v).toBeCloseTo(transitionLoad(1 - i / 200), 6)
      prev = v
    }
  })
  it('skala terkecil masih di atas 0.7', () => {
    expect(1 - TRANSITION_SCALE_DROP).toBeGreaterThan(0.7)
  })
})
