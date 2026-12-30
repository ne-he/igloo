import {
  BatchedMesh, BufferGeometry, BufferAttribute, ShaderMaterial, DataTexture, RGBAFormat, FloatType,
  NearestFilter, Matrix4, Quaternion, Euler, Vector3, Vector4, Group,
} from 'three'
import '../../glsl/chunks.js'
import { ICE_DETAIL } from '../../glsl/iceDetail.js'
import { loadGeometry, loadTexture } from '../../engine/Assets.js'
import { fit, smoothstep, lerp, lerpFPS, clamp } from '../../engine/math.js'
import { smoothNormals } from '../../engine/smoothNormals.js'
import { createOutline, createCage } from './IglooLines.js'
import { Plexus, createDigitsTexture } from './Plexus.js'
import { IntroDigits } from './IntroDigits.js'

// Igloo bata (M3). Aset: tools/blender/build_igloo.py (70 bata, atribut _batchid/_centr/_rand/_emission,
// dua bake di UV yang sama: rakit dan meledak). Runtime meniru cara igloo.inc (blueprint 5.1, skill ref 01 2.2,
// ref 02 4.1): satu BatchedMesh, satu geometri per bata, CPU menggeser tiap bata keluar sepanjang centroid,
// displacement + pantulan tanah per bata ditulis ke DataTexture yang dibaca shader.

export const BLUE = new Vector3(0.5, 0.7, 1.0)
// arah matahari bake (tools/blender/build_igloo.py: elevasi 30, azimut 8 derajat) di koordinat three
export const SUN = new Vector3(0.857, 0.5, -0.12).normalize()
// Hover fakta (BrickFacts.js): bata yang di-hover melayang sedikit lebih jauh dari tetangganya.
// push = tambahan displacement radial (ikut menyalakan emisi biru di shader), rise = naik dalam unit dunia,
// bob = ayunan naik turun pelan, lerp = faktor per frame 60 fps (dua tahap, jadi masuk dan keluarnya halus).
export const HOVER_LIFT = { push: 0.07, rise: 0.14, bob: 0.025, lerp: 0.09 }
// Kilau petunjuk fakta (BrickFacts.js + facts.js Glimmer): bata menyala biru dari dalam lewat jalur emisi yang sama
// dengan emisi saat bata bergeser. push = dorongan radial kecil (celah bata terbuka, sisi dalam yang terang terlihat),
// inner = penguat emisi muka dalam (_emission kuadrat), face = rona biru tipis di muka luar supaya terbaca dari depan,
// cool = muka bata digeser ke dingin (merah dan hijau diturunkan) supaya terbaca biru, bukan sekadar lebih terang.
export const GLIMMER_GLOW = { push: 0.035, inner: 2.5, face: 0.3, cool: 1.2 }
const sineIn = (t) => 1 - Math.cos((t * Math.PI) / 2)

/**
 * Pecah geometri igloo per _batchid. Tiap bata di-recenter ke centroid-nya (matrix bata = posisi centroid).
 * Atribut _batchid/_centr/_rand dibuang dari geometri bata (disimpan di objek JS), _emission + uv dipertahankan.
 */
export function splitBricks(geo) {
  const pos = geo.attributes.position
  const uv = geo.attributes.uv
  const ids = geo.attributes._batchid
  const centr = geo.attributes._centr
  const rand = geo.attributes._rand
  const emis = geo.attributes._emission
  const index = geo.index ? geo.index.array : Array.from({ length: pos.count }, (_, i) => i)
  const vCount = pos.count

  const brickOf = new Int32Array(vCount)
  const local = new Int32Array(vCount)
  const bricks = []
  for (let v = 0; v < vCount; v++) {
    const id = Math.round(ids.getX(v))
    brickOf[v] = id
    if (!bricks[id]) {
      bricks[id] = {
        index: id,
        centroid: new Vector3(centr.getX(v), centr.getY(v), centr.getZ(v)),
        rand: new Vector3(rand.getX(v), rand.getY(v), rand.getZ(v)),
        verts: [],
        tris: [],
      }
    }
    local[v] = bricks[id].verts.length
    bricks[id].verts.push(v)
  }
  for (let i = 0; i < index.length; i += 3) {
    const b = bricks[brickOf[index[i]]]
    b.tris.push(local[index[i]], local[index[i + 1]], local[index[i + 2]])
  }
  for (const b of bricks) {
    const n = b.verts.length
    const p = new Float32Array(n * 3)
    const t = new Float32Array(n * 2)
    const e = new Float32Array(n)
    b.verts.forEach((v, k) => {
      p[k * 3] = pos.getX(v) - b.centroid.x
      p[k * 3 + 1] = pos.getY(v) - b.centroid.y
      p[k * 3 + 2] = pos.getZ(v) - b.centroid.z
      t[k * 2] = uv.getX(v)
      t[k * 2 + 1] = uv.getY(v)
      e[k] = emis.getX(v)
    })
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(p, 3))
    g.setAttribute('uv', new BufferAttribute(t, 2))
    g.setAttribute('_emission', new BufferAttribute(e, 1))
    g.setAttribute('normal', new BufferAttribute(smoothNormals(p, b.tris), 3))
    g.setIndex(new BufferAttribute(n > 65535 ? new Uint32Array(b.tris) : new Uint16Array(b.tris), 1))
    g.computeBoundingBox()
    g.computeBoundingSphere()
    b.geometry = g
    b.radius = g.boundingSphere.radius
    delete b.verts
    delete b.tris
  }
  return bricks
}

const VERT = /* glsl */ `
  #include <igloo_globals>
  #include <batching_pars_vertex>
  uniform sampler2D tOptions;
  attribute float _emission;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vEmission;
  varying vec3 vOpt;
  varying vec3 vLocal;
  varying vec3 vNormalL;
  flat varying vec3 vSunL; // matahari dan arah atas di ruang bata: relief ikut benar saat bata miring
  flat varying vec3 vUpL;
  flat varying vec3 vSeed;
  varying vec3 vViewL;
  uniform vec3 uSun;
  void main() {
    #include <batching_vertex>
    vec4 world = modelMatrix * batchingMatrix * vec4(position, 1.0);
    int id = int(batchId + 0.5);
    int size = textureSize(tOptions, 0).x;
    vOpt = texelFetch(tOptions, ivec2(id % size, id / size), 0).xyz;
    // UV glTF (v dari atas) dibaca tekstur flipY default three
    vUv = vec2(uv.x, 1.0 - uv.y);
    vWorld = world.xyz;
    vEmission = _emission;
    vLocal = position;
    vNormalL = normal;
    mat3 turn = mat3(batchingMatrix);
    vSunL = uSun * turn; // = transpose(turn) * uSun
    vUpL = vec3(0.0, 1.0, 0.0) * turn;
    vViewL = (cameraPosition - world.xyz) * turn;
    vSeed = fract(sin(vec3(12.9898, 78.233, 37.719) * float(id + 1)) * 43758.5453);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const FRAG = /* glsl */ `
  #include <igloo_globals>
  uniform sampler2D tMap;
  uniform sampler2D tMapExploded;
  uniform sampler2D tTriangles;
  uniform float uIntroMaterialize;
  uniform float uExposure;
  uniform vec3 uBlue;
  uniform vec3 uGlimmer;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vEmission;
  varying vec3 vOpt;
  uniform float uSnowLift;
  uniform vec4 uRelief; // x kuat relief besar, y relief halus, z cekungan, w retakan
  uniform vec4 uFrost; // x salju menempel di sisi atas, y es jernih, z kilap es, w beda nada antar bata
  varying vec3 vLocal;
  varying vec3 vNormalL;
  flat varying vec3 vSunL;
  flat varying vec3 vUpL;
  flat varying vec3 vSeed;
  varying vec3 vViewL;
  ${ICE_DETAIL}
  uniform vec4 uSnow; // x butiran, y kilau, z rim tembus, w 1 = matikan bayangan dingin (audit visual Nov 2026)
  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  void main() {
    float disp = vOpt.x;
    // dua lightmap: rakit (muka kontak gelap) dan meledak (tiap sisi kena cahaya), dicampur oleh displacement
    vec3 c = mix(texture2D(tMap, vUv).rgb, texture2D(tMapExploded, vUv).rgb + 0.05, clamp(5.0 * disp, 0.0, 1.0));
    // bake mengikuti eksposur lembah (rata-rata muka luar ~0.49 sRGB), LUT scene menghancurkan bayangan,
    // jadi bata dinaikkan di sini (linear) supaya sisi yang menghadap kamera tetap abu terang seperti ref 03
    c *= uExposure;

    // permukaan (30 Des 2026): bake 2048 untuk 70 bata terlalu kasar dari dekat, jadi relief ubin dipasang di atasnya
    // sebagai rasio cahaya. Dua skala: goresan pahat + kerak es, lalu butiran.
    vec3 nL = normalize(vNormalL);
    vec3 tw3 = iceWeights(nL);
    vec3 pL = vLocal + vSeed * 7.0; // tiap bata memakai potongan ubin yang lain
    vec4 r1 = iceRelief(pL, tw3, 0.33);
    vec4 r2 = iceRelief(pL, tw3, 0.82);
    vec3 vein = iceVeins(pL, tw3, 0.36);
    // salju menumpuk di sisi atas dan di cekungan, menutup goresan di bawahnya
    float top = dot(nL, vUpL);
    float cap = smoothstep(0.35, 0.80, top + (vein.b - 0.5) * 0.9) * uFrost.x;
    float icy = vein.g * (1.0 - cap) * uFrost.y * smoothstep(0.15, 0.75, vSeed.x + 0.2);
    float hold = 1.0 - 0.75 * cap;
    vec3 nB = iceBend(nL, (r1.xyz * uRelief.x + r2.xyz * uRelief.y * (1.0 - 0.6 * icy)) * hold);
    float lit = iceSun(nB, vSunL, vUpL, 0.42) / iceSun(nL, vSunL, vUpL, 0.42);
    float cav = ((r1.w - 0.5) + 0.6 * (r2.w - 0.5)) * hold;
    vec3 stone = c * clamp(lit, 0.45, 1.75) * (1.0 + cav * uRelief.z);
    stone *= 1.0 + (vSeed.y - 0.5) * uFrost.w;
    // es jernih: lebih gelap dan biru, retakannya terlihat di dalam
    stone = mix(stone, stone * vec3(0.66, 0.80, 0.98), icy);
    stone += vein.r * uRelief.w * (0.35 + 0.65 * icy) * (1.0 - cap) * vec3(0.20, 0.25, 0.31);
    stone = mix(stone, max(stone, c * 1.12) + 0.05, cap * 0.8);
    c = stone;

    // balok salju padat (audit visual Nov 2026): bayangan dingin kebiruan, butiran halus, kilau kristal es kecil,
    // pinggir tembus cahaya biru. Normal dari turunan layar (geometri bata tidak membawa normal).
    vec3 V = normalize(cameraPosition - vWorld);
    vec3 N = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (dot(N, V) < 0.0) N = -N;
    // angkat ke nada salju: grade/LUT igloo menekan perkalian eksposur (diukur: 1.15 -> 2.0 cuma +9 dari 255),
    // jadi bata dicampur ke warna salju dengan tetap membawa bentuk lightmap (bayangan kontak tetap ada)
    c = mix(c, vec3(0.80, 0.84, 0.92) * (0.55 + 0.6 * c), uSnowLift);
    float lum = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(c * vec3(0.86, 0.92, 1.06), c, mix(smoothstep(0.25, 0.75, lum), 1.0, uSnow.w));
    c *= 1.0 + (hash13(floor(vWorld * 140.0)) - 0.5) * uSnow.x;
    vec3 cell = floor(vWorld * 55.0);
    float h = hash13(cell);
    float tw = pow(max(sin(uTime * 2.3 + h * 40.0 + dot(V, vec3(17.0, 11.0, 23.0))), 0.0), 8.0);
    c += step(0.993, h) * tw * uSnow.y * vec3(0.9, 0.96, 1.0);
    float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.0);
    // kilap basah cuma di bercak es, arahnya mengikuti relief
    vec3 hL = normalize(vSunL + normalize(vViewL));
    c += icy * uFrost.z * pow(max(dot(nB, hL), 0.0), 26.0) * vec3(0.85, 0.94, 1.0);
    c += rim * uSnow.z * vec3(0.72, 0.86, 1.0);

    // intro: dibangun dari atas ke bawah, pita scan biru berpola segitiga, di bawah pita belum ada (discard)
    if (uIntroMaterialize < 1.0) {
      float front = mix(3.95 + 1.5, -0.4 - 1.5, uIntroMaterialize);
      float e = 1.0 - smoothstep(front - 0.75, front + 0.75, vWorld.y);
      if (e > 0.995) discard;
      float tri = texture2D(tTriangles, vUv * 5.0).r;
      c += (e + clamp(e * tri * 13.0, 0.0, 1.0)) * uBlue;
    }

    // emisi biru dari dalam: muncul saat bata bergeser, plus sapuan idle (fase sama dengan glow tanah)
    float e2 = vEmission * vEmission;
    float e8 = e2 * e2;
    e8 *= e8;
    float far = smoothstep(0.0, 2.0, 0.5 * vWorld.x - 0.5 * vWorld.z);
    float sweep = sin(vWorld.x - uTime + 3.2) * 0.5 + 0.5;
    c += (e2 * clamp(disp, 0.0, 1.0) + e8 * 0.5 * sweep) * uBlue * (1.0 + far);
    // kilau petunjuk fakta (vOpt.z 0..1): muka dalam menyala kuat, muka luar dapat rona biru tipis
    c *= 1.0 - vOpt.z * uGlimmer.z * vec3(0.35, 0.15, 0.0);
    c += vOpt.z * (e2 * uGlimmer.x + uGlimmer.y) * uBlue;
    // SSS palsu: sisi matahari (+x) dan bagian atas sedikit lebih terang
    c += (0.1 * vWorld.x + 0.4) * 0.3 * min(vWorld.y + 0.5, 1.0) * 0.5;
    c = clamp(c, 0.0, 1.0);
    // pantulan glow tanah (mouse) ke kaki bata
    c += (1.0 - smoothstep(-1.5, 1.0, vWorld.y)) * vOpt.y * vec3(0.8, 0.9, 1.0) * 0.25;
    gl_FragColor = vec4(c, 1.0);
  }
`

const _m = new Matrix4()
const _q = new Quaternion()
const _e = new Euler()
const _p = new Vector3()
const _one = new Vector3(1, 1, 1)

/** BatchedMesh 70 bata + simulasi CPU per frame. */
export class Bricks {
  constructor(globals, bricks, { tMap, tMapExploded, tTriangles, tIceDetail, tIceVeins }) {
    this.bricks = bricks
    const size = Math.ceil(Math.sqrt(bricks.length))
    this.options = new DataTexture(new Float32Array(size * size * 4), size, size, RGBAFormat, FloatType)
    this.options.magFilter = this.options.minFilter = NearestFilter
    this.options.needsUpdate = true
    this.breath = { value: 1 } // modulator napas, 0 -> 1 saat intro (blueprint 6.5 detik 2.0)
    this.hovered = -1 // indeks bata yang sedang di-hover (diisi BrickFacts), -1 = tidak ada
    this.glimmer = { index: -1, amount: 0 } // kilau petunjuk fakta (diisi BrickFacts): bata + kekuatan 0..1

    this.material = new ShaderMaterial({
      uniforms: {
        ...globals,
        tMap: { value: tMap },
        tMapExploded: { value: tMapExploded },
        tTriangles: { value: tTriangles },
        tOptions: { value: this.options },
        uIntroMaterialize: { value: 1 },
        uExposure: { value: 1.4 }, // grade igloo v2 (M2) 1.15, dinaikkan Nov 2026: bata terbaca salju, bukan beton
        uSnowLift: { value: 0.45 }, // diukur Nov 2026: bata 89 -> sekitar 130 dari 255, setara tanah (133)
        uSnow: { value: new Vector4(0.06, 0.55, 0.16, 0.0) },
        tIceDetail: { value: tIceDetail },
        tIceVeins: { value: tIceVeins },
        uSun: { value: SUN },
        uRelief: { value: new Vector4(2.6, 1.1, 1.5, 0.8) },
        uFrost: { value: new Vector4(1.0, 0.8, 0.35, 0.10) },
        uBlue: { value: BLUE },
        uGlimmer: { value: new Vector3(GLIMMER_GLOW.inner, GLIMMER_GLOW.face, GLIMMER_GLOW.cool) },
      },
      vertexShader: VERT,
      fragmentShader: FRAG,
    })

    let vCount = 0
    let iCount = 0
    for (const b of bricks) {
      vCount += b.geometry.attributes.position.count
      iCount += b.geometry.index.count
    }
    const mesh = new BatchedMesh(bricks.length, vCount, iCount, this.material)
    // r165: renderer membandingkan object.colorTexture (bukan _colorsTexture), tanpa ini program dicek ulang tiap frame
    mesh.colorTexture = null
    mesh.frustumCulled = false
    mesh.name = 'igloo'
    for (const b of bricks) {
      b.id = mesh.addGeometry(b.geometry)
      b.d1 = b.d2 = b.b1 = b.b2 = 0
      b.h1 = b.h2 = 0 // angkat hover, dua tahap lerp
      b.hold = null // dorongan yang ditahan selama di-hover
      b.disp = 0
      b.position = b.centroid.clone()
      // posisi tanpa angkat hover + rotasi, dipakai raycast BrickFacts (bata yang naik tidak lari dari kursor)
      b.basePosition = b.centroid.clone()
      b.quaternion = new Quaternion()
      b.anchor = b.centroid.clone()
      _m.makeTranslation(b.centroid)
      mesh.setMatrixAt(b.id, _m)
    }
    this.mesh = mesh
    this._lastTime = null
  }

  /** Lompat langsung ke target (dipanggil saat scene muncul lagi atau dari handle debug). */
  snap() {
    this._snap = true
  }

  update({ time, ratio }, progress, mouse) {
    if (this._lastTime === null || Math.abs(time - this._lastTime) > 0.5) this._snap = true
    this._lastTime = time
    const snap = this._snap
    this._snap = false
    const T = time
    const rest = fit(progress, 0, 0.495, 0, 1) // pengaruh mouse naik sampai titik istirahat
    const scroll = sineIn(fit(progress, 0, 0.4, 1, 0)) // ledakan saat scroll ke atas
    const data = this.options.image.data
    for (const b of this.bricks) {
      const c = b.centroid
      const r = b.rand
      const breathe = 0.4 * (Math.sin(-2 * T + c.x) * 0.5 + 0.5) * (Math.cos(-T) * 0.5 + 0.5) * lerp(0.5, 2, r.z) * 0.5 * this.breath.value
      const wobble = Math.sin(T + r.x * 6.2832)
      const near = fit(smoothstep(1, 3, c.distanceTo(mouse)), 0, 1, 0.5 + 0.3 * wobble, 0)
      let target = Math.max(breathe, near * rest) * smoothstep(0.45, 0.7, c.y)
      const bounce = near * rest
      const hover = b.index === this.hovered ? 1 : 0
      // bata yang di-hover menahan dorongan mouse di nilai saat hover mulai (tidak ikut wobble), jadi ia
      // melayang di tempat di bawah kursor. Lepas hover = kembali ke dinamika normal lewat lerp yang sama.
      if (hover) {
        if (b.hold === null) b.hold = b.d2
        target = b.hold
      } else {
        b.hold = null
      }
      if (snap) {
        b.d1 = b.d2 = target
        b.b1 = b.b2 = bounce
        b.h1 = b.h2 = hover
      } else {
        b.d1 = lerpFPS(b.d1, target, 0.06, ratio)
        b.d2 = lerpFPS(b.d2, b.d1, 0.06, ratio)
        b.b1 = lerpFPS(b.b1, bounce, 0.05, ratio)
        b.b2 = lerpFPS(b.b2, b.b1, 0.05, ratio)
        b.h1 = lerpFPS(b.h1, hover, HOVER_LIFT.lerp, ratio)
        b.h2 = lerpFPS(b.h2, b.h1, HOVER_LIFT.lerp, ratio)
      }
      const sd = scroll * (0.3 + 0.2 * clamp(c.y, 0, 4)) * lerp(0.5, 1.5, r.y)
      const d0 = b.d2 + sd
      const h = b.h2
      const g = b.index === this.glimmer.index ? this.glimmer.amount : 0
      const d = d0 + HOVER_LIFT.push * h + GLIMMER_GLOW.push * g
      b.disp = d
      b.basePosition.copy(c).multiplyScalar(1 + d0)
      b.position.copy(c).multiplyScalar(1 + d)
      if (h > 1e-4) b.position.y += h * (HOVER_LIFT.rise + HOVER_LIFT.bob * Math.sin(2 * T + r.x * 6.2832))
      // jangkar plexus: sedikit keluar dari permukaan bata
      b.anchor.copy(c).normalize().multiplyScalar(0.2).add(b.position)
      // rotasi tidak ikut angkat hover: bata naik lurus, tidak berputar lebih
      const k = d0 * 0.8
      _e.set((r.x - 0.5) * k, (r.y - 0.5) * k, (r.z - 0.5) * k)
      _q.setFromEuler(_e)
      b.quaternion.copy(_q)
      _m.compose(b.position, _q, _one)
      this.mesh.setMatrixAt(b.id, _m)
      data[b.id * 4] = d
      data[b.id * 4 + 1] = b.b2
      data[b.id * 4 + 2] = g
    }
    this.options.needsUpdate = true
  }
}

/**
 * Semua bagian igloo dalam satu grup: bata, outline, cage, plexus, angka intro.
 * IglooScene cukup: `this.igloo = await IglooHero.create(globals, mouse)` lalu `this.igloo.update(frame, progress, camera)`.
 */
export class IglooHero extends Group {
  static async create(globals, mouse) {
    const [geo, tMap, tMapExploded, tTriangles, tIceDetail, tIceVeins, digits] = await Promise.all([
      loadGeometry('igloo'),
      loadTexture('igloo_color.webp', 'srgb'),
      loadTexture('igloo_exploded_color.webp', 'srgb'),
      loadTexture('triangles_tiling.png', 'srgb-repeat'),
      loadTexture('ice_detail.webp', 'data-repeat'),
      loadTexture('ice_veins.webp', 'data-repeat'),
      createDigitsTexture(),
    ])
    return new IglooHero(globals, mouse, geo, { tMap, tMapExploded, tTriangles, tIceDetail, tIceVeins }, digits)
  }

  constructor(globals, mouse, geo, textures, digits) {
    super()
    this.name = 'iglooHero'
    this.mouse = mouse
    this.bricks = new Bricks(globals, splitBricks(geo), textures)
    this.outline = createOutline(globals, geo)
    this.cage = createCage(globals)
    this.plexus = new Plexus(globals, digits.plexus)
    this.introDigits = new IntroDigits(globals, this.cage.userData.nodes, digits.intro)
    this.add(this.bricks.mesh, this.outline, this.cage, this.plexus, this.introDigits)
  }

  update(frame, progress, camera) {
    this.bricks.update(frame, progress, this.mouse)
    // outline muncul lagi saat scroll di atas titik istirahat (progress < 0.35)
    this.outline.material.uniforms.uScrollAlpha.value = 2 * sineIn(fit(progress, 0, 0.35, 1, 0))
    this.plexus.update(frame, this.bricks.bricks, this.mouse, camera, this.bricks.mesh.visible)
  }

  /** Uniform + flag yang dipakai timeline intro (blueprint 6.5). Semua default = kondisi setelah intro. */
  introControls() {
    const o = this.outline.material.uniforms
    const c = this.cage.material.uniforms
    const d = this.introDigits.material.uniforms
    return {
      igloo: this.bricks.mesh, // .visible (intro: tersembunyi sampai detik 1.1)
      iglooMaterialize: this.bricks.material.uniforms.uIntroMaterialize, // 0 -> 1, 2.25 s igloo_ease_1
      breath: this.bricks.breath, // 0 -> 1, 2 s linear di detik 2.0
      outlineMaterialize: o.uIntroMaterialize, // 0 -> 1, 2.5 s power3.inOut di detik 0
      outlineAlpha: o.uAlpha, // set 1 di awal, 1 -> 0 3 s inOut4 di detik 2.0
      cage: this.cage, // .visible, tampil detik 0 sampai 5.1
      cageProgress: c.uProgress, // shockwave 0 -> 1, 4 s sine.inOut
      cageAlpha: c.uAlpha, // 0 -> 0.4 (0.1 s), lalu 0.4 -> 0 3 s di detik 2.1
      digits: this.introDigits, // .visible, tampil detik 0.5 sampai 3.75
      digitsProgress: d.uProgress, // 0 -> 1, 4 s sine.out di detik 0.5
      digitsAlpha: d.uAlpha, // 1 -> 0, 2 s di detik 1.75
    }
  }
}

/** Helper untuk orkestrator timeline intro: kontrol intro dari IglooScene (atau IglooHero langsung). */
export function getIglooIntroControls(sceneOrHero) {
  const hero = sceneOrHero.isIglooHero ? sceneOrHero : sceneOrHero.igloo
  return hero.introControls()
}

IglooHero.prototype.isIglooHero = true
