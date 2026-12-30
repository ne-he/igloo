import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { ringRadii, unpackHeights, buildSnowGeometry, R_NEAR } from '../src/scenes/igloo/snowGeometry.js'
import { farGroundHeight } from '../src/scenes/igloo/valley.js'

const buf = readFileSync(new URL('../public/assets/geometries/snowfield.bin', import.meta.url))
const rings = buf.readUInt16LE(4)
const segs = buf.readUInt16LE(6)
const raw = gunzipSync(buf.subarray(12, 12 + buf.readUInt32LE(8)))
const heights = unpackHeights(new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2), rings, segs)

describe('hamparan salju', () => {
  it('cincin di kode sama dengan cincin di file (python dan js menghitung sendiri-sendiri)', () => {
    expect(buf.toString('latin1', 0, 4)).toBe('SNW1')
    const r = ringRadii()
    expect(r.length).toBe(rings)
    expect(r[r.length - 1]).toBe(R_NEAR)
    for (let i = 1; i < r.length; i++) expect(r[i]).toBeGreaterThan(r[i - 1])
  })
  it('kaki igloo tetap di dataran -0.5, koridor kamera rendah', () => {
    const r = ringRadii()
    const at = (rad, ang) => heights[r.findIndex((v) => v >= rad) * segs + (((Math.round((ang / 360) * segs) % segs) + segs) % segs)]
    for (let a = 0; a < 360; a += 15) expect(at(2.5, a)).toBeCloseTo(-0.5, 1)
    // arah kamera (-0.68, 0.73) = sudut 133 derajat di bidang xz. Kamera istirahat r 19.7 di tinggi 2.65
    for (let rad = 8; rad < 60; rad += 1) expect(at(rad, 133)).toBeLessThan(0.6)
  })
  it('satu mesh tertutup sampai cakrawala, semua segitiga menghadap ke atas, tanpa lompatan di sambungan jauh', () => {
    const g = buildSnowGeometry({ rings, segs, heights }, farGroundHeight)
    const p = g.attributes.position
    const nrm = g.attributes.normal
    for (let i = 0; i < nrm.count; i += 7) expect(nrm.getY(i)).toBeGreaterThan(0)
    let far = 0
    for (let i = 0; i < p.count; i++) far = Math.max(far, Math.hypot(p.getX(i), p.getZ(i)))
    expect(far).toBeGreaterThan(779)
    // cincin terakhir dari file dan cincin jauh pertama: beda tinggi wajar untuk jarak 4.3 m
    for (let j = 0; j < segs; j++) {
      const a = p.getY((rings - 1) * segs + j)
      const b = p.getY(rings * segs + j)
      expect(Math.abs(a - b)).toBeLessThan(2.5)
    }
    expect(g.index.count / 3).toBeLessThan(125000)
  })
  it('data rusak ditolak', () => {
    expect(() => unpackHeights(new Int16Array(10), 3, 4)).toThrow(/rusak/)
  })
})
