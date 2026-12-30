import {
  BufferGeometry, BufferAttribute, Group, Mesh, Points, ShaderMaterial, DoubleSide, CustomBlending, AddEquation,
  OneFactor, OneMinusSrcColorFactor, ZeroFactor, Color, Vector3,
} from 'three'
import '../../glsl/chunks.js'

// Isi es (28 Des 2026): lembar retakan dalam dan gelembung udara. Digambar HANYA di pass A (sama seperti objek
// dalam), jadi terlihat lewat pembiasan dinding depan dan ikut warna es dalam, tanpa render scene tambahan.
// Alpha RT pass A = kedalaman dinding (dibaca pass B untuk tebal es), jadi blending di sini tidak menyentuh alpha.
//   retakan : bidang bengkok bertepi berbulu. Nyaris tak terlihat, lalu menyala putih saat sudutnya pas memantulkan
//             matahari ke kamera, persis bidang patah di es asli waktu bongkahnya diputar.
//   gelembung: titik bulat dengan pinggir terang, sebagian berbaris naik seperti udara yang terperangkap saat membeku.

const SHEETS = 9
const SHEET_DIV = 7
const BUBBLES = 150
const SUN = new Vector3(0.62, 0.5, 0.6).normalize()

function rng(seed) {
  let s = (seed * 9301 + 49297) % 233280 || 1
  return () => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
}

const SCREEN_KEEP_ALPHA = {
  transparent: true,
  depthWrite: false,
  blending: CustomBlending,
  blendEquation: AddEquation,
  blendSrc: OneFactor,
  blendDst: OneMinusSrcColorFactor,
  blendSrcAlpha: ZeroFactor,
  blendDstAlpha: OneFactor,
}

/** Satu geometri berisi semua lembar retakan. half = setengah kotak batas kristal (x, y, z). Murni, dites di node. */
export function sheetGeometry(half, seed) {
  const R = rng(seed)
  const n = SHEET_DIV + 1
  const pos = new Float32Array(SHEETS * n * n * 3)
  const uv = new Float32Array(SHEETS * n * n * 3) // z = biji acak lembar
  const idx = []
  const u = new Vector3()
  const v = new Vector3()
  const w = new Vector3()
  let o = 0
  for (let k = 0; k < SHEETS; k++) {
    // sumbu acak, condong berdiri: bidang patah es mengikuti tegangan dari atas ke bawah
    w.set(R() * 2 - 1, (R() * 2 - 1) * 0.45, R() * 2 - 1).normalize()
    u.set(-w.z, 0, w.x).normalize()
    v.crossVectors(w, u)
    const c = [0, 1, 2].map((a) => (R() * 2 - 1) * half[a] * 0.52)
    const size = (0.34 + 0.46 * R()) * Math.min(half[0], half[1])
    const bend = (R() - 0.5) * 0.5
    const twist = (R() - 0.5) * 0.6
    const base = o
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const a = (j / SHEET_DIV) * 2 - 1
        const b = (i / SHEET_DIV) * 2 - 1
        const h = bend * (a * a + 0.5 * b * b) + twist * a * b
        const p = [0, 1, 2].map((q) => c[q] + (u.getComponent(q) * a + v.getComponent(q) * b + w.getComponent(q) * h) * size)
        // tidak pernah keluar kulit kristal
        for (let q = 0; q < 3; q++) pos[o * 3 + q] = Math.min(half[q] * 0.8, Math.max(-half[q] * 0.8, p[q]))
        uv.set([a, b, k * 7.31 + seed], o * 3)
        if (i < SHEET_DIV && j < SHEET_DIV) {
          const q = base + i * n + j
          idx.push(q, q + 1, q + n, q + n, q + 1, q + n + 1)
        }
        o++
      }
    }
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setAttribute('aUv', new BufferAttribute(uv, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/** Posisi + ukuran gelembung (xyz, ukuran). Dua pertiga berbaris di beberapa kolom naik, sisanya tersebar. */
export function bubbleData(half, seed) {
  const R = rng(seed + 50)
  const out = new Float32Array(BUBBLES * 4)
  const cols = Array.from({ length: 5 }, () => [(R() * 2 - 1) * 0.6, (R() * 2 - 1) * 0.6, R() * 2 - 1, 0.35 + 0.5 * R()])
  for (let i = 0; i < BUBBLES; i++) {
    let x = (R() * 2 - 1) * 0.68
    let y = (R() * 2 - 1) * 0.72
    let z = (R() * 2 - 1) * 0.68
    if (i % 3) {
      const c = cols[i % cols.length]
      y = Math.min(0.72, Math.max(-0.72, c[2] * 0.4 + (R() * 2 - 1) * c[3]))
      x = c[0] + (R() - 0.5) * 0.09 + Math.sin(y * 5 + c[1] * 9) * 0.03
      z = c[1] + (R() - 0.5) * 0.09
    }
    const s = 0.006 + 0.020 * R() ** 3
    out.set([x * half[0], y * half[1], z * half[2], s], i * 4)
  }
  return out
}

export function createInclusions(globals, half, seed) {
  const group = new Group()
  group.name = `inclusions${seed}`
  const uniforms = { ...globals, uSun: { value: SUN }, uCrack: { value: new Color(0.95, 0.98, 1.0) }, uStrength: { value: 1 } }

  const sheets = new Mesh(sheetGeometry(half, seed), new ShaderMaterial({
    ...SCREEN_KEEP_ALPHA,
    side: DoubleSide,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec3 aUv;
      varying vec3 vUvS;
      varying vec3 vN;
      varying vec3 vW;
      void main() {
        vUvS = aUv;
        vN = mat3(modelMatrix) * normal;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }
    `,
    fragmentShader: /* glsl */ `
      #include <igloo_noise>
      uniform vec3 uSun;
      uniform vec3 uCrack;
      uniform float uStrength;
      varying vec3 vUvS;
      varying vec3 vN;
      varying vec3 vW;
      void main() {
        vec2 p = vUvS.xy;
        float s = vUvS.z;
        // tepi berbulu: jari-jari lembar diganggu noise menurut sudut
        float a = atan(p.y, p.x);
        float edge = 0.55 + 0.40 * vnoise(vec2(a * 1.4 + s, s * 3.1)) + 0.14 * vnoise(vec2(a * 7.0, s * 5.7));
        float r = length(p) / edge;
        float body = 1.0 - smoothstep(0.55, 1.0, r);
        if (body <= 0.0) discard;
        // serat patahan: garis memancar dari titik mula + riak melingkar (hackle dan wallner di bidang patah asli)
        float fib = vnoise(vec2(a * 9.0 + s, r * 2.0 + s)) * 0.6 + vnoise(vec2(a * 23.0, r * 3.0 - s)) * 0.4;
        float rip = 0.5 + 0.5 * sin(r * 26.0 + vnoise(p * 3.0 + s) * 5.0);
        float veil = body * (0.25 + 0.75 * smoothstep(0.35, 0.75, fib)) * (0.8 + 0.2 * rip);
        float rim = smoothstep(0.62, 0.92, r) * (1.0 - smoothstep(0.92, 1.0, r)); // bibir retakan lebih putih
        vec3 n = normalize(vN);
        vec3 v = normalize(cameraPosition - vW);
        float flash = pow(abs(dot(n, normalize(v + uSun))), 14.0);
        float graze = 1.0 - abs(dot(n, v));
        float k = veil * (0.05 + 0.85 * flash + 0.12 * graze) + rim * (0.10 + 0.45 * flash + 0.25 * graze * graze);
        gl_FragColor = vec4(uCrack * k * uStrength, 0.0);
      }
    `,
  }))
  sheets.name = 'cracks'
  sheets.renderOrder = 11

  const data = bubbleData(half, seed)
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(new Float32Array(BUBBLES * 3), 3))
  g.setAttribute('aBubble', new BufferAttribute(data, 4))
  const bubbles = new Points(g, new ShaderMaterial({
    ...SCREEN_KEEP_ALPHA,
    uniforms,
    vertexShader: /* glsl */ `
      #include <igloo_globals>
      attribute vec4 aBubble;
      varying float vFade;
      void main() {
        vec4 mv = modelViewMatrix * vec4(aBubble.xyz, 1.0);
        gl_Position = projectionMatrix * mv;
        float px = aBubble.w * projectionMatrix[1][1] * uResolution.y / max(0.1, -mv.z);
        // di bawah 2 piksel ukurannya ditahan dan cahayanya yang dikecilkan, supaya tidak berkedip
        gl_PointSize = max(px, 2.0);
        vFade = min(1.0, px * px / 4.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uStrength;
      varying float vFade;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;
        // bola udara di es: pinggir terang (pantul total), tengah bening, satu titik kilap ke arah cahaya
        float ring = smoothstep(0.45, 0.86, r) * (1.0 - smoothstep(0.9, 1.0, r));
        float spec = 1.0 - smoothstep(0.0, 0.34, length(p - vec2(0.38, -0.40)));
        gl_FragColor = vec4(vec3(0.92, 0.97, 1.0) * (ring * 0.42 + spec * 0.85 + 0.05) * vFade * uStrength, 0.0);
      }
    `,
  }))
  bubbles.name = 'bubbles'
  bubbles.renderOrder = 11
  sheets.frustumCulled = bubbles.frustumCulled = false
  group.add(sheets, bubbles)
  group.uniforms = uniforms
  return group
}
