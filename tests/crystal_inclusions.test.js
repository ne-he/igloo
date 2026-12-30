import { describe, it, expect } from 'vitest'
import { sheetGeometry, bubbleData } from '../src/scenes/crystals/Inclusions.js'

const half = [0.7, 1.2, 0.5]

describe('retakan dan gelembung dalam es', () => {
  it('semua vertex retakan tetap di dalam kulit kristal', () => {
    for (const seed of [1, 2, 3]) {
      const p = sheetGeometry(half, seed).getAttribute('position').array
      for (let i = 0; i < p.length; i++) {
        expect(Number.isFinite(p[i])).toBe(true)
        expect(Math.abs(p[i])).toBeLessThanOrEqual(half[i % 3] * 0.8 + 1e-6)
      }
    }
  })

  it('index retakan menunjuk vertex yang ada dan jumlahnya ringan', () => {
    const g = sheetGeometry(half, 1)
    const n = g.getAttribute('position').count
    expect(Math.max(...g.getIndex().array)).toBeLessThan(n)
    expect(g.getIndex().count / 3).toBeLessThan(1500)
  })

  it('gelembung ada di dalam kotak batas dengan ukuran wajar', () => {
    const d = bubbleData(half, 2)
    for (let i = 0; i < d.length; i += 4) {
      for (let a = 0; a < 3; a++) expect(Math.abs(d[i + a])).toBeLessThan(half[a])
      expect(d[i + 3]).toBeGreaterThan(0)
      expect(d[i + 3]).toBeLessThan(0.03)
    }
  })

  it('benih sama memberi hasil sama, benih beda memberi hasil beda', () => {
    expect(Array.from(bubbleData(half, 1))).toEqual(Array.from(bubbleData(half, 1)))
    expect(Array.from(bubbleData(half, 1))).not.toEqual(Array.from(bubbleData(half, 3)))
  })
})
