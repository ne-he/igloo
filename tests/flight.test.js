import { describe, it, expect } from 'vitest'
import { FLIGHT, flightState } from '../src/scenes/detail/flight.js'

const steps = Array.from({ length: 401 }, (_, i) => i / 400)
const RATIOS = [1.55, 0.98, 1.1]

describe('penerbangan masuk ke kristal', () => {
  it('p = 0 sama dengan kristal diam, p = 1 sama dengan detail diam', () => {
    const a = flightState(0)
    expect(a.dist).toBe(FLIGHT.start)
    for (const k of ['crack', 'open', 'glow', 'inside', 'dp', 'dp2', 'settle']) expect(a[k]).toBe(0)
    const b = flightState(1)
    expect(b.detailZ).toBeCloseTo(FLIGHT.near, 6)
    expect(b.dp).toBe(1)
    expect(b.dp2).toBe(1)
    expect(b.settle).toBe(1)
    expect(b.warp).toBeCloseTo(0, 6)
    expect(b.glow).toBe(0)
  })

  it('objek detail berimpit dengan objek dalam es sampai isinya mulai terlihat', () => {
    for (const r of RATIOS) {
      const s = flightState(0.1, r)
      expect(s.detailZ).toBeCloseTo(r * s.dist, 6)
    }
  })

  it('kamera sudah di dalam sebelum scene kristal berhenti dirender, dan keping sudah terbuka penuh', () => {
    const s = flightState(FLIGHT.pass)
    expect(s.dp).toBe(1)
    expect(s.dist).toBeCloseTo(0, 6)
    expect(s.open).toBe(1)
    expect(flightState(FLIGHT.pass - 0.001).dp).toBeLessThan(1)
  })

  it('sesudah ancang-ancang kedua kamera hanya maju, tanpa lompatan', () => {
    for (const r of RATIOS) {
      let prev = flightState(0, r)
      for (const p of steps.slice(1)) {
        const s = flightState(p, r)
        expect(Math.abs(s.dist - prev.dist)).toBeLessThan(0.05)
        expect(Math.abs(s.detailZ - prev.detailZ)).toBeLessThan(0.08)
        if (p > 0.3) expect(s.detailZ).toBeLessThanOrEqual(prev.detailZ + 1e-9)
        if (p > 0.2) expect(s.dist).toBeLessThanOrEqual(prev.dist + 1e-9)
        prev = s
      }
    }
  })
})
