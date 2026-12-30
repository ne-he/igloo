import {
  Group, Mesh, ShaderMaterial, PlaneGeometry, CylinderGeometry, BufferGeometry, BufferAttribute, Float32BufferAttribute,
  AdditiveBlending, CustomBlending, AddEquation, OneFactor, OneMinusSrcAlphaFactor, DoubleSide, Vector3, Vector4,
} from 'three'
import { ROOM_GRADIENT, WIND_SMOKE, ENTRY_MATH, roomUniforms } from './glsl.js'
import { ICE_DETAIL } from '../../glsl/iceDetail.js'
import { smoothNormals } from '../../engine/smoothNormals.js'
import { RING_Y, FORCEFIELD_Y } from './timeline.js'

// Portal (30 Des 2026, dibangun ulang): cincin balok batu es + pusaran cahaya di lubangnya + corong di belakangnya.
// Dulu cahayanya cakram dan pita yang melayang 0.1 sampai 0.15 di depan batu dan batunya tidak pernah kena sinar,
// jadi terbaca dua benda terpisah. Aturan sekarang:
//   1. jatuhnya cahaya ke batu dihitung Cycles (ring_*_light.webp R, tools/blender/build_entry.py)
//   2. pusaran duduk di tengah tebal batu dan tepinya masuk ke bawah batu, jadi bibir cahaya = bibir batu
//   3. denyutnya satu rumus (PORTAL_PULSE) untuk batu, pusaran, dan corong: yang terang di satu tempat, terang di semua
// Urutan varian selang-seling b, a, b. Semua shader ditulis sendiri.
const VARIANT = ['ring_b', 'ring_a', 'ring_b']
const PI = Math.PI
const HOLE_R = 0.27 // jari-jari lubang batu (R_IN di build_entry.py)
const TUCK = 0.03 // tepi pusaran masuk sejauh ini ke bawah batu
const SPILL = 2.1 // cakramnya diteruskan sejauh ini x jari-jari: tertutup batu, jadi cuma kelihatan di celah dan sebagai halo
const SPREAD = 0.11 // rata-rata balok terdorong keluar saat kamera menembus (lihat vertex cincin)

// denyut cahaya portal menurut sudut di sekeliling poros (koordinat dunia), dua gumpalan terang yang beredar
const PORTAL_PULSE = /* glsl */ `
  float portalPulse(vec2 xz, float seed) {
    float a = atan(xz.y, xz.x);
    float w = 0.5 + 0.5 * sin(a - uTime * 0.9 + seed);
    float v = 0.5 + 0.5 * sin(a * 2.0 + uTime * 0.55 + seed * 2.0 + 0.8 * sin(uTime * 0.4));
    float f = 0.5 + 0.5 * sin(a * 5.0 - uTime * 2.3 + 2.0 * sin(a * 3.0 + uTime));
    return 0.62 + 0.42 * w * w + 0.22 * v + 0.10 * f;
  }
`

const RING_VERT = /* glsl */ `
  #include <igloo_globals>
  ${ENTRY_MATH}
  attribute vec3 _centr;
  attribute vec3 _rand;
  uniform float uNear;
  uniform float uExplode;
  uniform vec3 uSun;
  varying vec2 vUv;
  varying float vDepth;
  varying vec3 vWorld;
  varying vec3 vRest;
  varying vec3 vNormalL;
  varying vec3 vViewL;
  flat varying vec3 vSunL;
  flat varying vec3 vSeed;
  void main() {
    vUv = uv;
    vRest = position;
    vNormalL = normal;
    vSeed = _rand;
    vec3 c = _centr;
    // tiap balok berputar di sumbu acak: makin jauh dari kamera makin longgar, merapat jadi cincin saat didekati
    vec4 cView = modelViewMatrix * vec4(c, 1.0);
    float far = smoothstep(1.5, 12.0, -cView.z);
    vec3 axis = normalize(_rand * 2.0 - 1.0 + 1e-3);
    float wob = sin(uTime * (0.6 + _rand.y) + _rand.x * 6.2832);
    mat3 turn = rotAxis(axis, (0.45 * far + 0.05 * wob * uNear) * (_rand.z * 2.0 - 0.7));
    // saat kamera menembus, balok tersibak keluar hampir serempak: lubangnya membesar tapi tetap bulat
    vec3 radial = normalize(vec3(c.xy, 0.0) + 1e-4);
    vec3 tang = vec3(-radial.y, radial.x, 0.0);
    turn = rotAxis(tang, uNear * 0.42 * (_rand.x - 0.5)) * turn;
    vec3 cc = c + radial * uNear * mix(${(SPREAD - 0.02).toFixed(3)}, ${(SPREAD + 0.03).toFixed(3)}, _rand.z) * uExplode;
    cc.z += wob * 0.02 * uNear;
    // seluruh cincin ikut berputar di bidangnya
    mat3 spin = rotAxis(vec3(0.0, 0.0, 1.0), uNear * 0.3 * 3.14159 * (0.5 + (_rand.y - 0.5) * 0.12));
    turn = spin * turn;
    vec3 p = spin * cc + turn * (position - c);
    vec4 world = modelMatrix * vec4(p, 1.0);
    vWorld = world.xyz;
    mat3 toWorld = mat3(modelMatrix) * turn;
    vSunL = uSun * toWorld;
    vViewL = (cameraPosition - world.xyz) * toWorld;
    vec4 mv = viewMatrix * world;
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`

const RING_FRAG = /* glsl */ `
  #include <igloo_globals>
  ${ROOM_GRADIENT}
  ${PORTAL_PULSE}
  ${ICE_DETAIL}
  uniform sampler2D tMap;
  uniform sampler2D tLight; // R = akar cahaya portal yang jatuh ke batu (Cycles), G = garis ukir
  uniform float uNear;
  uniform float uExposure;
  uniform float uLight;
  uniform float uSeed;
  uniform vec4 uStone; // x relief besar, y relief halus, z cekungan, w retakan
  uniform vec3 uGlow; // x cahaya di batu, y inti putih, z garis ukir
  varying vec2 vUv;
  varying float vDepth;
  varying vec3 vWorld;
  varying vec3 vRest;
  varying vec3 vNormalL;
  varying vec3 vViewL;
  flat varying vec3 vSunL;
  flat varying vec3 vSeed;
  void main() {
    vec3 base = texture2D(tMap, vUv).rgb * uExposure;
    base *= vec3(0.90, 0.97, 1.08);
    // permukaan sama dengan bata igloo (iceDetail.js), skalanya mengikuti balok yang lebih kecil
    vec3 nL = normalize(vNormalL);
    vec3 w = iceWeights(nL);
    vec3 pL = vRest + vSeed * 7.0;
    vec4 r1 = iceRelief(pL, w, 1.05);
    vec4 r2 = iceRelief(pL, w, 2.5);
    vec3 vein = iceVeins(pL, w, 1.2);
    float icy = vein.g * smoothstep(0.2, 0.8, vSeed.x + 0.15);
    vec3 nB = iceBend(nL, r1.xyz * uStone.x + r2.xyz * uStone.y * (1.0 - 0.6 * icy));
    vec3 up = vec3(0.0, 0.0, 1.0);
    float lit = iceSun(nB, vSunL, up, 0.42) / iceSun(nL, vSunL, up, 0.42);
    float cav = (r1.w - 0.5) + 0.6 * (r2.w - 0.5);
    vec3 stone = base * clamp(lit, 0.45, 1.7) * (1.0 + cav * uStone.z) * (0.94 + 0.12 * vSeed.y);
    stone = mix(stone, stone * vec3(0.68, 0.82, 0.98), icy * 0.8);
    stone += vein.r * uStone.w * (0.35 + 0.65 * icy) * vec3(0.18, 0.23, 0.30);

    // cahaya portal: jatuhnya dari bake, relief batu menangkapnya dari arah lubang (sinar rendah, goresan terbaca)
    vec2 li = texture2D(tLight, vUv).rg;
    float irr = li.r * li.r;
    vec3 toHole = normalize(vec3(-normalize(vRest.xy + 1e-5), sign(vRest.z - 0.05) * 0.30));
    float rel = clamp((dot(nB, toHole) + 0.45) / max(dot(nL, toHole) + 0.45, 0.25), 0.25, 2.2) * (1.0 + cav * uStone.z);
    float power = uLight * portalPulse(vWorld.xz, uSeed) * mix(0.4, 1.0, smoothstep(0.35, 1.7, vDepth));
    vec3 tint = mix(vec3(0.26, 0.52, 1.0), vec3(0.68, 0.86, 1.0), smoothstep(0.10, 0.95, irr));
    vec3 col = stone + irr * rel * power * uGlow.x * tint * (0.35 + stone);
    col += irr * irr * power * uGlow.y * vec3(0.80, 0.92, 1.0);
    // es jernih meneruskan cahaya ke dalam: bercaknya ikut menyala biru di dekat lubang
    col += icy * sqrt(irr) * power * 0.16 * vec3(0.40, 0.66, 1.0);
    // garis ukir terisi cahaya, terangnya beredar bersama denyut
    col = mix(col, vec3(0.62, 0.82, 1.0) * power * uGlow.z, li.g * clamp(0.45 + uLight * 0.6, 0.0, 1.0));

    vec3 h = normalize(vSunL + normalize(vViewL));
    col += (0.25 + 0.75 * icy) * 0.16 * pow(max(dot(nB, h), 0.0), 24.0) * vec3(0.9, 0.96, 1.0);
    float fr = pow(1.0 - clamp(dot(nL, normalize(vViewL)), 0.0, 1.0), 3.0);
    col += fr * 0.10 * vec3(0.7, 0.85, 1.0);
    // cincin jauh larut ke gradient ruang (kabut tanpa scene.fog)
    col = mix(col, roomGradient(gl_FragCoord.xy / uResolution), smoothstep(2.5, 10.0, vDepth) * 0.82);
    gl_FragColor = vec4(col, 1.0);
  }
`

/** Bake Blender diekspor dengan UV glTF (origin kiri atas): tekstur tidak boleh di-flip. */
export function flipForGltf(tex) {
  if (tex.flipY) {
    tex.flipY = false
    tex.needsUpdate = true
  }
  return tex
}

export function createRings(globals, { geos, maps, lights, detail, veins }) {
  const group = new Group()
  group.name = 'rings'
  for (const g of Object.values(geos)) {
    if (g.attributes.normal) continue
    const p = g.attributes.position
    // salin ke float biasa: atribut Draco bisa ber-stride atau ternormalisasi
    const flat = new Float32Array(p.count * 3)
    for (let i = 0; i < p.count; i++) flat.set([p.getX(i), p.getY(i), p.getZ(i)], i * 3)
    const index = g.index ? g.index.array : Array.from({ length: p.count }, (_, i) => i)
    g.setAttribute('normal', new BufferAttribute(smoothNormals(flat, index, 2e4), 3))
  }
  const rings = RING_Y.map((y, i) => {
    const v = VARIANT[i]
    const mat = new ShaderMaterial({
      uniforms: {
        ...globals, ...roomUniforms(),
        tMap: { value: maps[v] }, tLight: { value: lights[v] }, tIceDetail: { value: detail }, tIceVeins: { value: veins },
        uSun: { value: new Vector3(0.558, 0.788, -0.26).normalize() }, // matahari bake (52, 25 derajat) di koordinat three
        uNear: { value: 0 }, uExplode: { value: 1.0 }, uExposure: { value: 0.92 }, uLight: { value: 0.5 },
        uSeed: { value: i * 2.1 },
        uStone: { value: new Vector4(2.0, 0.7, 0.75, 0.7) },
        uGlow: { value: new Vector3(1.7, 0.50, 2.0) },
      },
      vertexShader: RING_VERT,
      fragmentShader: RING_FRAG,
    })
    const mesh = new Mesh(geos[v], mat)
    mesh.name = `ring${i + 1}`
    mesh.position.y = y
    mesh.rotation.x = -PI / 2
    mesh.frustumCulled = false // vertex shader menggeser keping keluar dari bounding sphere asli
    mesh.renderOrder = 1
    group.add(mesh)
    return mesh
  })
  return { group, rings }
}

// Serat cahaya yang berpusar: lr = log jarak ke poros (pusaran) atau kedalaman (corong). Pengali sudut bilangan bulat
// supaya menyambung, textureLod supaya tidak ada garis mip di sudut +-PI.
const SWIRL = /* glsl */ `
  uniform sampler2D tWind;
  vec2 swirl(float a, float lr, float seed) {
    float u = a / 6.2831853;
    // x = sepanjang spiral (renggang), y = melintang (rapat): seratnya memanjang ikut putaran, bukan guratan acak
    float n1 = textureLod(tWind, vec2(u - uTime * 0.030 + seed, lr * 0.55 + u + uTime * 0.045), 1.0).r;
    float n2 = textureLod(tWind, vec2(u * 2.0 - uTime * 0.055 - seed, lr * 0.95 + u + uTime * 0.080), 1.0).r;
    float n3 = textureLod(tWind, vec2(u * 2.0 - uTime * 0.090, lr * 1.90 + u * 3.0 + uTime * 0.120 + seed), 1.0).r;
    float mist = n1 * n2 * 2.2;
    // serat: punggung noise, tipis dan memanjang mengikuti putaran
    float ridge = 1.0 - abs(2.0 * mix(n1, n3, 0.45) - 1.0);
    return vec2(mist, pow(clamp(ridge, 0.0, 1.0), 7.0));
  }
`

/**
 * Pusaran di lubang cincin: cakram yang tepinya masuk ke bawah batu. Paling terang di bibir batu, seratnya terseret
 * ke dalam, tengahnya ruang yang lebih gelap (terbaca dalam) dan terbuka saat kamera mendekat.
 * Blending premultiplied: rgb = cahaya, alpha = seberapa jauh latar digelapkan.
 */
export function createForcefields(globals, { wind }) {
  const geo = new PlaneGeometry(2 * SPILL, 2 * SPILL).rotateX(-PI / 2)
  return FORCEFIELD_Y.map((y, i) => {
    const mat = new ShaderMaterial({
      uniforms: {
        ...globals, tWind: { value: wind },
        uShow: { value: 0 }, uHole: { value: 0.15 }, uNear: { value: 0 }, uSeed: { value: i * 2.1 }, uLight: { value: 0.5 },
      },
      vertexShader: /* glsl */ `
        uniform float uNear;
        varying vec2 vP;
        varying vec3 vWorld;
        varying float vDist;
        void main() {
          vP = position.xz;
          vec4 world = modelMatrix * vec4(position * (${(HOLE_R + TUCK).toFixed(3)} + ${SPREAD.toFixed(3)} * uNear), 1.0);
          vWorld = world.xyz;
          vec4 mv = viewMatrix * world;
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        #include <igloo_globals>
        ${PORTAL_PULSE}
        ${SWIRL}
        uniform float uShow;
        uniform float uHole;
        uniform float uSeed;
        uniform float uLight;
        varying vec2 vP;
        varying vec3 vWorld;
        varying float vDist;
        void main() {
          float r = length(vP);
          if (r > SPILL || uShow <= 0.0) discard;
          float a = atan(vWorld.z, vWorld.x);
          float inside = smoothstep(1.02, 0.96, r);
          float gap = 1.0 - min(r, 1.0);
          vec2 sw = swirl(a, log(max(r, 0.03)) * 1.5, uSeed * 0.17);
          float pulse = portalPulse(vWorld.xz, uSeed);
          float rim = exp(-gap * 7.5);
          float hot = exp(-gap * 24.0);
          float body = (sw.x * 0.40 + sw.y * 0.62) * (0.22 + 0.78 * r * r);
          float open = smoothstep(uHole - 0.12, uHole + 0.38, r);
          // tepat di depan mata bibirnya memenuhi layar: diredam supaya tidak jadi kilatan putih
          float close = mix(0.30, 1.0, smoothstep(0.35, 1.7, vDist));
          float light = (rim * 0.62 * (0.55 + 0.45 * sw.x) + hot * 0.75) * close + body * open;
          // di luar bibir: cahaya yang lolos lewat celah lalu memudar jadi halo di sekeliling cincin
          float out1 = max(r - 1.0, 0.0);
          float spill = (0.95 * exp(-out1 * 3.6) + 0.10 * exp(-out1 * 1.4)) * smoothstep(SPILL, SPILL * 0.6, r) * close;
          light = mix(spill, light, inside) * pulse * uLight;
          vec3 col = light * mix(vec3(0.36, 0.62, 1.0), vec3(0.88, 0.95, 1.0), clamp(light * 0.8, 0.0, 1.0));
          // ruang di balik portal: biru dalam, paling pekat di antara bibir dan tengah
          float deep = 0.62 * smoothstep(1.0, 0.72, r) * mix(0.4, 1.0, open);
          col += vec3(0.100, 0.150, 0.250) * deep;
          gl_FragColor = vec4(col, deep) * uShow;
        }
      `,
      transparent: true,
      defines: { SPILL: SPILL.toFixed(2) },
      depthWrite: false,
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      side: DoubleSide,
    })
    const mesh = new Mesh(geo, mat)
    mesh.name = `forcefield${i + 1}`
    mesh.position.y = y
    mesh.frustumCulled = false
    mesh.renderOrder = 6
    return mesh
  })
}

/** Corong: dinding cahaya dari bibir batu ke bawah (menjauhi kamera), seratnya sama dengan pusaran. Memberi kedalaman. */
export function createFunnels(globals, { wind }) {
  const H = 1.5
  const geo = new CylinderGeometry(1, 0.62, H, 96, 12, true).translate(0, -H / 2, 0)
  return FORCEFIELD_Y.map((y, i) => {
    const mat = new ShaderMaterial({
      uniforms: { ...globals, tWind: { value: wind }, uShow: { value: 0 }, uNear: { value: 0 }, uSeed: { value: i * 2.1 }, uLight: { value: 0.5 } },
      vertexShader: /* glsl */ `
        uniform float uNear;
        varying float vDown;
        varying vec3 vWorld;
        varying float vDist;
        void main() {
          vDown = -position.y / ${H.toFixed(2)};
          vec3 p = position;
          p.xz *= ${(HOLE_R + 0.01).toFixed(3)} + ${SPREAD.toFixed(3)} * uNear * (1.0 - vDown);
          vec4 world = modelMatrix * vec4(p, 1.0);
          vWorld = world.xyz;
          vec4 mv = viewMatrix * world;
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        #include <igloo_globals>
        ${PORTAL_PULSE}
        ${SWIRL}
        uniform float uShow;
        uniform float uSeed;
        uniform float uLight;
        varying float vDown;
        varying vec3 vWorld;
        varying float vDist;
        void main() {
          float a = atan(vWorld.z, vWorld.x);
          vec2 sw = swirl(a, -vDown * 2.6, uSeed * 0.17 + 0.3);
          float fade = exp(-vDown * 3.4) * smoothstep(1.0, 0.7, vDown) * smoothstep(0.05, 0.5, vDist);
          float light = (sw.x * 0.30 + sw.y * 0.85) * fade * portalPulse(vWorld.xz, uSeed) * uLight * uShow;
          gl_FragColor = vec4(light * mix(vec3(0.40, 0.64, 1.0), vec3(0.88, 0.95, 1.0), clamp(light, 0.0, 1.0)), 1.0);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      side: DoubleSide,
    })
    const mesh = new Mesh(geo, mat)
    mesh.name = `funnel${i + 1}`
    mesh.position.y = y
    mesh.frustumCulled = false
    mesh.renderOrder = 5
    return mesh
  })
}

/** Dua pita melengkung di sekitar cincin (geometri dibangun di sini, tidak ada file). */
function ribbonGeometry() {
  const pos = []
  const uv = []
  const index = []
  const SEG = 48
  const ACROSS = 4
  let base = 0
  for (const [a0, flip] of [[0.4, 1], [0.4 + PI, -1]]) {
    for (let i = 0; i <= SEG; i++) {
      const s = i / SEG
      const ang = a0 + s * 2.3
      const R = 0.75 + 0.6 * s
      const h = (-0.25 + 0.9 * Math.pow(s, 1.4)) * flip * 0.8
      const radial = new Vector3(Math.cos(ang), 0, Math.sin(ang))
      // arah lebar pita: campuran vertikal dan radial supaya terpilin pelan sepanjang busur
      const across = new Vector3(0, 1, 0).multiplyScalar(Math.cos(s * 2.0)).addScaledVector(radial, Math.sin(s * 2.0) * 0.8).normalize()
      const width = 0.18 + 0.22 * Math.sin(s * PI)
      for (let j = 0; j <= ACROSS; j++) {
        const t = j / ACROSS - 0.5
        const p = radial.clone().multiplyScalar(R).add(new Vector3(0, h, 0)).addScaledVector(across, t * width)
        pos.push(p.x, p.y, p.z)
        uv.push(s, j / ACROSS)
      }
    }
    for (let i = 0; i < SEG; i++) {
      for (let j = 0; j < ACROSS; j++) {
        const a = base + i * (ACROSS + 1) + j
        const b = a + ACROSS + 1
        index.push(a, b, a + 1, b, b + 1, a + 1)
      }
    }
    base += (SEG + 1) * (ACROSS + 1)
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  g.setIndex(index)
  return g
}

/** Asap trail: alpha = min(1, (v * 2.75)^3), pudar terhadap kedalaman 0.5..2..15, warna (0.85, 0.9, 1). */
export function createSmokeTrails(globals, { wind }) {
  const geo = ribbonGeometry()
  return RING_Y.map((y, i) => {
    const mat = new ShaderMaterial({
      uniforms: { ...globals, tWind: { value: wind }, uShow: { value: 1 }, uSeed: { value: i * 0.29 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying float vDepth;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDepth = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        #include <igloo_globals>
        ${WIND_SMOKE}
        uniform float uShow;
        uniform float uSeed;
        varying vec2 vUv;
        varying float vDepth;
        void main() {
          float v = windSmoke(vUv * vec2(2.0, 0.6) + uSeed, vec2(-0.06, 0.02), uTime) * 0.5;
          float a = min(1.0, pow(v * 2.75, 3.0));
          a *= smoothstep(0.0, 0.25, vUv.x) * smoothstep(1.0, 0.6, vUv.x) * sin(vUv.y * 3.14159);
          a *= smoothstep(0.5, 2.0, vDepth) * (1.0 - smoothstep(6.0, 15.0, vDepth));
          gl_FragColor = vec4(vec3(0.85, 0.9, 1.0), a * 0.55 * uShow);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    })
    const mesh = new Mesh(geo, mat)
    mesh.name = `smoketrail${i + 1}`
    mesh.position.y = y
    mesh.renderOrder = 7
    return mesh
  })
}
