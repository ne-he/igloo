import { describe, it, expect } from 'vitest'
import { FRONT, SPIN, spinRate, startAngle, angleAfter, arrival } from '../src/scenes/entry/spin.js'

describe('ritme putar bentuk partikel', () => {
  it('lebih pelan di depan, lebih cepat di belakang, tidak pernah berhenti', () => {
    expect(spinRate(FRONT)).toBeCloseTo(SPIN.speed * (1 - SPIN.dwell))
    expect(spinRate(FRONT + Math.PI)).toBeCloseTo(SPIN.speed * (1 + SPIN.dwell))
    for (let a = 0; a < 7; a += 0.1) expect(spinRate(a)).toBeGreaterThan(0.3)
  })
  it('sudut awal sampai di depan tepat waktu, datang dari pov kanan', () => {
    for (const s of [SPIN.frontDelay, SPIN.arriveDelay]) {
      const a = startAngle(s)
      expect(a).toBeGreaterThan(FRONT)
      expect(a - FRONT).toBeLessThan(Math.PI / 2) // belum sampai tegak lurus
      expect(angleAfter(a, s)).toBeCloseTo(FRONT, 2)
    }
  })
  it('sisi depan (kurang dari 60 derajat) terlihat lebih dari sepertiga putaran', () => {
    let front = 0
    let total = 0
    let r = FRONT + Math.PI
    while (r > FRONT - Math.PI) {
      if (Math.cos(r - FRONT) > 0.5) front++
      total++
      r -= spinRate(r) / 120
    }
    expect(front / total).toBeGreaterThan(0.42)
  })
  it('menunggu selama kamera belum sampai di ruang, dari dua arah', () => {
    expect(arrival(0.76)).toBe(1)
    expect(arrival(0.6)).toBe(0)
    expect(arrival(0.95)).toBe(0)
  })
})
