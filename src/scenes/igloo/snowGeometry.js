import { BufferGeometry, BufferAttribute } from 'three'

// Mesh hamparan salju (28 Des 2026): satu grid polar dari kaki igloo sampai cakrawala, menggantikan 13 potongan
// tanah + tanah jauh yang dulu ditumpuk. Posisi x dan z dihitung di sini, tinggi r < 64 dari snowfield.bin
// (tools/blender/build_snowmesh.py, fungsi yang sama dengan bake), sisanya farHeight() milik valley.js.

export const R_NEAR = 64
const R_FAR = 780
const FAR_RINGS = 38
const BLEND_FROM = 48 // tinggi file dibaurkan ke tinggi tanah jauh di r 48..64
const UNIT = 1 / 4096

/** Jari-jari cincin dekat, sama persis dengan ring_radii() di build_snowmesh.py. */
export function ringRadii() {
  const r = []
  for (let i = 0; i < 6; i++) r.push(0.35 + 0.44 * i)
  while (r[r.length - 1] < 14) r.push(r[r.length - 1] + 0.145)
  while (r[r.length - 1] < R_NEAR) r.push(r[r.length - 1] * 1.034)
  r[r.length - 1] = R_NEAR
  return r
}

/** Bongkar isi snowfield.bin (selisih antar segmen) ke tinggi meter [cincin * segmen]. Murni, dites di node. */
export function unpackHeights(delta, rings, segs) {
  if (delta.length !== rings * segs) throw new Error(`snowfield rusak: ${delta.length} tinggi, harusnya ${rings * segs}`)
  const out = new Float32Array(rings * segs)
  let first = 0
  for (let i = 0; i < rings; i++) {
    first += delta[i * segs]
    let v = first
    out[i * segs] = v * UNIT
    for (let j = 1; j < segs; j++) {
      v += delta[i * segs + j]
      out[i * segs + j] = v * UNIT
    }
  }
  return out
}

export async function loadHeights(url = '/assets/geometries/snowfield.bin') {
  const buf = await fetch(url).then((r) => {
    if (!r.ok) throw new Error(`snowfield: HTTP ${r.status}`)
    return r.arrayBuffer()
  })
  const head = new DataView(buf, 0, 12)
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4))
  if (magic !== 'SNW1') throw new Error(`snowfield: header salah (${magic})`)
  const rings = head.getUint16(4, true)
  const segs = head.getUint16(6, true)
  const stream = new Blob([new Uint8Array(buf, 12, head.getUint32(8, true))]).stream().pipeThrough(new DecompressionStream('gzip'))
  const raw = new Int16Array(await new Response(stream).arrayBuffer())
  return { rings, segs, heights: unpackHeights(raw, rings, segs) }
}

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Satu geometri tanpa jahitan: titik tengah, cincin dekat, cincin jauh logaritmik sampai r 780. */
export function buildSnowGeometry({ rings, segs, heights }, farHeight) {
  const radii = ringRadii()
  if (radii.length !== rings) throw new Error(`snowfield: ${rings} cincin, kode menghitung ${radii.length}`)
  for (let i = 1; i <= FAR_RINGS; i++) radii.push(R_NEAR * Math.pow(R_FAR / R_NEAR, i / FAR_RINGS))
  const n = radii.length * segs + 1
  const pos = new Float32Array(n * 3)
  let c = 0
  for (let i = 0; i < radii.length; i++) {
    const r = radii[i]
    const k = smooth(BLEND_FROM, R_NEAR, r)
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * Math.PI * 2
      const o = (i * segs + j) * 3
      const x = (pos[o] = Math.cos(a) * r)
      const z = (pos[o + 2] = Math.sin(a) * r)
      const near = i < rings ? heights[i * segs + j] : 0
      pos[o + 1] = k <= 0 ? near : near + (farHeight(x, z) - near) * k
      if (i === 0) c += near / segs
    }
  }
  pos[(n - 1) * 3 + 1] = c
  const index = new Uint32Array(segs * 3 + (radii.length - 1) * segs * 6)
  let q = 0
  for (let j = 0; j < segs; j++) {
    index[q++] = n - 1
    index[q++] = (j + 1) % segs
    index[q++] = j
  }
  for (let i = 0; i < radii.length - 1; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j
      const b = i * segs + ((j + 1) % segs)
      // urutan menghadap ke atas (+y)
      index[q++] = a
      index[q++] = b
      index[q++] = a + segs
      index[q++] = a + segs
      index[q++] = b
      index[q++] = b + segs
    }
  }
  const geo = new BufferGeometry()
  geo.setAttribute('position', new BufferAttribute(pos, 3))
  geo.setIndex(new BufferAttribute(index, 1))
  geo.computeVertexNormals()
  return geo
}
