/**
 * Normal halus per vertex. Vertex kembar di sambungan UV digabung dulu (kunci posisi), kalau tidak tiap sambungan
 * jadi garis tajam. Bobot luas segitiga dari cross product. grid = ketelitian kunci (langkah per unit).
 */
export function smoothNormals(p, index, grid = 2e3) {
  const at = new Map()
  const slot = new Uint32Array(p.length / 3)
  for (let i = 0; i < slot.length; i++) {
    const k = `${Math.round(p[i * 3] * grid)},${Math.round(p[i * 3 + 1] * grid)},${Math.round(p[i * 3 + 2] * grid)}`
    if (!at.has(k)) at.set(k, at.size)
    slot[i] = at.get(k)
  }
  const sum = new Float32Array(at.size * 3)
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] * 3, index[t + 1] * 3, index[t + 2] * 3]
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) sum[slot[v / 3] * 3 + k] += n[k]
  }
  const out = new Float32Array(p.length)
  for (let i = 0; i < slot.length; i++) {
    const o = slot[i] * 3
    const l = Math.hypot(sum[o], sum[o + 1], sum[o + 2]) || 1
    for (let k = 0; k < 3; k++) out[i * 3 + k] = sum[o + k] / l
  }
  return out
}
