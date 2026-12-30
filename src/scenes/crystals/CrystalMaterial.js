import { MeshPhysicalMaterial, Color, Vector2, Vector3, Vector4, DataTexture, RGBAFormat, UnsignedByteType, LinearFilter, ClampToEdgeWrapping, NoColorSpace } from 'three'

// Material es (blueprint 5.3, skill ref 02 bagian 6.1). MeshPhysicalMaterial dengan transmission = 0
// (jadi three TIDAK menjalankan transmission pass bawaannya), lalu chunk transmisi diganti lewat
// onBeforeCompile dengan refraksi sendiri: 3 sampel x 3 IOR per kanal (pelangi), tebal dan arah normal
// di-jitter blue noise, roughness memilih level mip RT (buram frosty). Sumber RT diatur CrystalsScene:
// pass A = tekstur datar 4x4, pass B = _transmissionRT hasil pass A.
// M5b: mouse frost (skill ref 02 bagian 6.3) dibaca dari tMouseFrost di ruang uv1:
//   frost (r) menurunkan roughness dan kekuatan normal map (jendela jernih),
//   rim (g, tepi yang sedang tumbuh) menyala uColorFrost + pola segitiga.
// Tuning keterbacaan (Okt 2026), supaya es tidak larut ke latar pucat:
//   pass A menulis kedalaman dinding belakang / objek dalam ke alpha RT. Pass B membaca alpha itu,
//   dapat tebal es asli per piksel, lalu menyerap cahaya ala Beer-Lambert (merah paling cepat habis,
//   jadi bagian tebal condong biru tua). Dinding miring digelapkan (pantul total), di pass A ini
//   membuat facet bagian dalam terbaca. Clearcoat tipis memberi kilap tajam di tiap facet.
// Ajakan klik (Okt 2026): uIceGlow per kristal (0..1, hover / tombol / ajakan) menambah kilau rim fresnel
//   + angkat terang tipis di pass B saja, bentuk dan warnanya dari ICE_LOOK (glowColor, glowRim, glowGain, glowLift).

/** Tekstur 4x4 warna datar untuk pass A. Ukuran sampler 4 -> lod maksimal kecil, nyaris tanpa blur. */
export function makeFlatTexture(hex = '#A6ABB7') {
  const tex = new DataTexture(new Uint8Array(4 * 4 * 4), 4, 4, RGBAFormat, UnsignedByteType)
  tex.colorSpace = NoColorSpace // byte sudah linear
  tex.minFilter = tex.magFilter = LinearFilter
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping
  setFlatColor(tex, hex)
  return tex
}

/** Ganti warna tekstur datar (dipakai tuning live). */
export function setFlatColor(tex, hex) {
  const c = new Color(hex) // ColorManagement: hex sRGB -> linear
  const data = tex.image.data
  for (let i = 0; i < 16; i++) {
    data[i * 4] = Math.round(c.r * 255)
    data[i * 4 + 1] = Math.round(c.g * 255)
    data[i * 4 + 2] = Math.round(c.b * 255)
    data[i * 4 + 3] = 255
  }
  tex.needsUpdate = true
}

/** Tekstur frost kosong 1x1 (dipakai sebelum sim pertama jalan). */
let emptyFrost = null
export function emptyFrostTexture() {
  if (!emptyFrost) {
    emptyFrost = new DataTexture(new Uint8Array(4), 1, 1, RGBAFormat, UnsignedByteType)
    emptyFrost.needsUpdate = true
  }
  return emptyFrost
}

/**
 * Uniform refraksi bersama untuk semua kristal (satu objek {value}, ditukar per pass oleh scene).
 * uIceTint, uIceMilk, uIceJitter, uIceLodBias = tuning tampilan M5b (pucat seperti susu, grain lebih halus).
 */
export function makeIceUniforms({ flat, blueNoise, triangles, resolution }) {
  return {
    tTransmission: { value: flat },
    uTransmissionSize: { value: new Vector2(4, 4) },
    uTransmissionUv: { value: new Vector2(1, 1) }, // porsi RT pass A yang terisi (skala render saat transisi)
    uThickness: { value: 2 },
    uChromaticAberration: { value: 0.1 },
    tBlue: { value: blueNoise },
    uBlueOffset: { value: new Vector2() },
    uIceTint: { value: new Color(1, 1, 1) },
    uIceMilkColor: { value: new Color('#e0e8ef') },
    uIceMilk: { value: 0 },
    uIceJitter: { value: 1 },
    uIceLodBias: { value: 0 },
    uIceSpread: { value: 2 }, // sebaran tebal antar sampel (asli igloo 2): makin besar objek dalam makin luber
    tTriangles: { value: triangles },
    uColorFrost: { value: new Color('#83a1c5') },
    uFrostTri: { value: 0.5 },
    uFrostRim: { value: new Vector2(0.05, 0.2) }, // ambang rim (lo, hi): rim lemah di dalam blob tidak ikut menyala
    uFrostTriScale: { value: 9 },
    uResolution: resolution,
    // 1 = pass A (dinding belakang, tulis kedalaman ke alpha), 0 = pass B. Ditukar CrystalsScene._setPass.
    // nilai awal saja, ditimpa ICE_LOOK lewat CrystalsScene._applyLook
    uIceBack: { value: 0 },
    uIceAbsorb: { value: new Vector3(0.5, 0.3, 0.16) }, // koefisien serap per kanal per unit tebal
    uIceDensity: { value: 1.6 },
    uIceDeepColor: { value: new Color('#2e3a4e') }, // warna yang didekati bagian paling tebal
    uIceThickMax: { value: 2.5 },
    uIceEdge: { value: 0.7 }, // gelap di dinding depan yang miring (pantul total di dalam)
    uIceBackShade: { value: 0.6 }, // gelap di dinding belakang yang miring (pass A)
    uIceGlowColor: { value: new Color('#dfeaff') },
    uIceGlowShape: { value: new Vector3(3, 0.75, 0.05) }, // (pangkat rim, kuat rim, angkat rata)
  }
}

// skala kedalaman pandang -> alpha RT pass A (0..1). 8 unit cukup untuk kamera z 5 dan zoom detail z 1.5,
// presisi 8 bit fallback (tanpa RT float) = 0.03 unit.
export const ICE_DEPTH_SCALE = 0.125

const ICE_PARS = /* glsl */ `
#define ICE_DEPTH_SCALE ${ICE_DEPTH_SCALE.toFixed(4)}
uniform sampler2D tTransmission;
uniform vec2 uTransmissionSize;
uniform vec2 uTransmissionUv;
uniform float uThickness;
uniform float uChromaticAberration;
uniform sampler2D tBlue;
uniform vec2 uBlueOffset;
uniform vec3 uIceTint;
uniform vec3 uIceMilkColor;
uniform float uIceMilk;
uniform float uIceJitter;
uniform float uIceLodBias;
uniform float uIceSpread;
uniform float uIceCalm;
uniform sampler2D tMouseFrost;
uniform sampler2D tTriangles;
uniform vec3 uColorFrost;
uniform float uFrostTri;
uniform vec2 uFrostRim;
uniform float uFrostTriScale;
uniform vec2 uResolution;
uniform float uIceBack;
uniform vec3 uIceAbsorb;
uniform float uIceDensity;
uniform vec3 uIceDeepColor;
uniform float uIceThickMax;
uniform float uIceEdge;
uniform float uIceBackShade;
uniform float uIceGlow;
uniform vec3 uIceGlowColor;
uniform vec3 uIceGlowShape;
uniform mat4 modelMatrix;
uniform mat4 projectionMatrix;
varying vec3 vIceWorld;
varying vec2 vFrostUv;

// sinar dibiaskan masuk es, dijalankan sejauh tebal (ruang lokal x skala model), titik keluar
// diproyeksikan ke layar = koordinat sampel RT
vec2 iceProject(vec3 n, vec3 v, float thickness, float ior) {
  vec3 ray = normalize(refract(-v, n, 1.0 / ior));
  vec3 modelScale = vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
  vec3 exitPos = vIceWorld + ray * thickness * modelScale;
  vec4 ndc = projectionMatrix * viewMatrix * vec4(exitPos, 1.0);
  return clamp(ndc.xy / ndc.w * 0.5 + 0.5, 0.0, 1.0) * uTransmissionUv;
}
`

// frost dibaca sekali di awal main, sebelum roughness dan normal map
const FROST_READ = /* glsl */ `
  vec2 iceFrostRG = texture2D(tMouseFrost, vFrostUv).rg;
  float iceFrost = clamp(iceFrostRG.r, 0.0, 1.0);
  float iceRim = clamp(iceFrostRG.g, 0.0, 1.0);
  iceRim *= smoothstep(uFrostRim.x, uFrostRim.y + 1e-4, iceRim);
#include <roughnessmap_fragment>
  roughnessFactor *= 1.0 - iceFrost;
`

// salinan normal_fragment_maps (tangent space) dengan normalScale dikali (1 - frost)
const FROST_NORMAL = /* glsl */ `
#if defined( USE_NORMALMAP_TANGENTSPACE )
  vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
  mapN.xy *= normalScale * (1.0 - iceFrost);
  normal = normalize(tbn * mapN);
#else
#include <normal_fragment_maps>
#endif
`

// rim menyala + kisi segitiga di tepi yang tumbuh, segitiga samar di dalam jendela frost
const FROST_EMISSIVE = /* glsl */ `
#include <emissivemap_fragment>
  {
    float triScale = uFrostTriScale * min(1.0, uResolution.y / 1300.0);
    float iceTri = texture2D(tTriangles, vNormalMapUv * triScale).r;
    totalEmissiveRadiance += iceRim * uColorFrost + iceTri * iceRim * 10.0 * uFrostTri
      + iceTri * iceFrost * iceFrost * uFrostTri * uColorFrost;
  }
  // kilau hover / ajakan: rim fresnel dari normal geometri (tanpa normal map, tepi bersih) + angkat rata.
  // Hanya pass B, kalau ikut pass A kilau ini terbias dua kali.
  if (uIceBack < 0.5 && uIceGlow > 0.001) {
    float iceNdv = abs(dot(nonPerturbedNormal, normalize(vViewPosition)));
    float iceGlowRim = pow(1.0 - iceNdv, uIceGlowShape.x);
    totalEmissiveRadiance += uIceGlow * uIceGlowColor * (uIceGlowShape.y * iceGlowRim + uIceGlowShape.z);
  }
`

// Varian keping (30 Des 2026, Shatter.js): tiap keping digeser dan diputar di vertex shader. uCrack = celah retak
// pertama yang tipis, uOpen = terbuka penuh. Kelopak: sisi dalam keping terangkat ke arah kamera, lalu tersibak keluar.
const SHATTER_PARS = /* glsl */ `
attribute vec3 _centr;
attribute vec3 _rand;
attribute float _cut;
uniform float uOpen;
uniform float uCrack;
varying float vCut;
vec3 shRot(vec3 a, float t, vec3 p) {
  return p * cos(t) + cross(a, p) * sin(t) + a * dot(a, p) * (1.0 - cos(t));
}
vec3 shDir, shTang, shAxis;
float shT, shPetal, shSpin;
void shatterSetup() {
  float rl = length(_centr.xy);
  float a = atan(_centr.y, _centr.x) + (_rand.x - 0.5) * 0.5;
  shDir = vec3(cos(a), sin(a), 0.0);
  shTang = vec3(-shDir.y, shDir.x, 0.0);
  shAxis = normalize(_rand * 2.0 - 1.0 + 1e-3);
  // retakan merambat dari tengah: keping luar menyusul
  shT = clamp(uOpen * 1.35 - 0.35 * min(rl / 1.2, 1.0), 0.0, 1.0);
  shPetal = shT * (0.25 + 0.8 * _rand.y) + uCrack * 0.02 * _rand.y;
  shSpin = shT * (_rand.z - 0.5) * 2.2;
}
vec3 shatterTurn(vec3 v) { return shRot(shTang, shPetal, shRot(shAxis, shSpin, v)); }
`

const ICE_FRAGMENT = /* glsl */ `
{
  vec3 iceV = normalize(cameraPosition - vIceWorld);
  vec3 iceN = inverseTransformDirection(normal, viewMatrix);
  vec2 iceUv = gl_FragCoord.xy / 128.0 + uBlueOffset;
  vec3 iceBn = texture2D(tBlue, iceUv).rgb;
  vec3 iceBn2 = texture2D(tBlue, iceUv + vec2(0.371, 0.613)).rgb;
  float iceRough = material.roughness;
  // normal di-jitter roughness^2 * 2 * blue noise (frosty) + frost * 0.025
  iceN = normalize(iceN + uIceJitter * iceRough * iceRough * 2.0 * normalize(iceBn2 * 2.0 - 1.0) + iceFrost * 0.025);
  float iceLod = log2(uTransmissionSize.x) * iceRough * clamp(2.0 * material.ior - 2.0, 0.0, 1.0) + uIceLodBias * iceRough;
  // arah bias pass B ditarik ke arah kamera: facet tetap terbaca lewat kilap dan serapan, isi es tidak terpecah
  vec3 iceNr = uIceBack > 0.5 ? iceN : normalize(mix(iceN, iceV, uIceCalm));
  vec3 iceAcc = vec3(0.0);
  for (int i = 0; i < ICE_SAMPLES; i++) {
    float fi = float(i);
    float kt = (fi + iceBn.g) / float(ICE_SAMPLES);
    float kg = (fi + iceBn.r) / float(ICE_SAMPLES);
    float kb = (fi + iceBn.b) / float(ICE_SAMPLES);
    float th = uThickness + uIceSpread * pow(iceRough, 0.33) * kt;
    iceAcc.r += textureLod(tTransmission, iceProject(iceNr, iceV, th, material.ior), iceLod).r;
    iceAcc.g += textureLod(tTransmission, iceProject(iceNr, iceV, th, material.ior * (1.0 + uChromaticAberration * kg)), iceLod).g;
    iceAcc.b += textureLod(tTransmission, iceProject(iceNr, iceV, th, material.ior * (1.0 + 2.0 * uChromaticAberration * kb)), iceLod).b;
  }
  vec3 iceTransmitted = clamp(iceAcc / float(ICE_SAMPLES), 0.0, 1.0);
  // es buram menghamburkan cahaya: makin kasar makin condong ke warna susu (frost = jendela jernih)
  iceTransmitted = mix(iceTransmitted, uIceMilkColor, uIceMilk * smoothstep(0.05, 0.45, iceRough));
  // facet miring (normal geometri, tanpa normal map) memantulkan total sinar dari dalam, jadi lebih gelap
  float iceGraze = 1.0 - abs(dot(nonPerturbedNormal, geometryViewDir));
  if (uIceBack > 0.5) {
    // pass A: dinding belakang miring gelap -> struktur facet di dalam kristal terbaca lewat dinding depan
    iceTransmitted *= 1.0 - uIceBackShade * smoothstep(0.35, 0.95, iceGraze);
  } else {
    // pass B: tebal es = kedalaman dinding belakang / objek dalam (alpha pass A) - kedalaman dinding depan.
    // Serapan Beer-Lambert per kanal, cahaya yang hilang diganti warna es dalam (biru tua keabuan).
    float iceBackZ = textureLod(tTransmission, gl_FragCoord.xy / uTransmissionSize, 0.0).a / ICE_DEPTH_SCALE;
    float iceThick = clamp(iceBackZ - vViewPosition.z, 0.0, uIceThickMax);
#ifdef ICE_SHATTER
    iceThick = mix(iceThick, min(iceThick, 0.2), uOpen); // keping lepas = lempeng tipis, bukan bongkah
#endif
    vec3 iceT = exp(-uIceAbsorb * uIceDensity * iceThick);
    iceTransmitted = iceTransmitted * iceT + uIceDeepColor * (1.0 - iceT);
    iceTransmitted *= 1.0 - uIceEdge * iceGraze * iceGraze * iceGraze;
#ifdef ICE_SHATTER
    // ruang di belakangnya gelap: es baru terbaca sebagai es kalau badannya menangkap cahaya dari atas
    iceTransmitted = mix(iceTransmitted, vec3(0.40, 0.49, 0.62) * (0.45 + 0.55 * iceN.y + 0.5 * iceGraze), uOpen * 0.42);
#endif
  }
  // atenuasi dimatikan (= 1). Diffuse diganti penuh oleh cahaya terbias, spekular env tetap di atasnya.
  vec3 iceF = EnvironmentBRDF(iceN, iceV, material.specularColor, material.specularF90, material.roughness);
  totalDiffuse = (1.0 - iceF) * uIceTint * iceTransmitted;
}
`

// pass A: alpha RT = kedalaman pandang dinding belakang (material opaque, jadi alpha ditulis apa adanya)
const ICE_DEPTH_OUT = /* glsl */ `
#include <dithering_fragment>
  if (uIceBack > 0.5) gl_FragColor.a = clamp(vViewPosition.z * ICE_DEPTH_SCALE, 0.0, 1.0);
`

/**
 * Objek dalam (MeshBasicMaterial) juga menulis kedalamannya ke alpha RT pass A, jadi tebal es di depan
 * objek dalam dihitung sampai permukaan objek itu (objek tidak ikut tenggelam di warna es dalam).
 * sweep (30 Des 2026): uniform { value: Vector4 } = posisi garis cahaya di x lokal, lebar, kuat, kemiringan. Cahaya
 * yang sama dengan logo partikel di ruang kontak: menyusuri objek dari kiri ke kanan, terlihat lewat es.
 */
export function patchInnerDepth(material, sweep = { value: new Vector4(-9, 0.05, 0, 0.22) }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSweep = sweep
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vIceDepth;\nvarying vec2 vSweepXY;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n  vIceDepth = -mvPosition.z;\n  vSweepXY = position.xy;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vIceDepth;\nvarying vec2 vSweepXY;\nuniform vec4 uSweep;`)
      .replace('#include <opaque_fragment>', `
  float swD = vSweepXY.x + uSweep.w * vSweepXY.y - uSweep.x;
  outgoingLight += uSweep.z * (exp(-swD * swD / (uSweep.y * uSweep.y)) + (swD < 0.0 ? 0.35 * exp(swD / 0.2) : 0.0)) * vec3(0.72, 0.88, 1.0);
#include <opaque_fragment>`)
      .replace('#include <dithering_fragment>',
        `#include <dithering_fragment>\n  gl_FragColor.a = clamp(vIceDepth * ${ICE_DEPTH_SCALE.toFixed(4)}, 0.0, 1.0);`)
  }
  material.customProgramCacheKey = () => 'ice-inner-depth'
  return material
}

export class CrystalMaterial extends MeshPhysicalMaterial {
  constructor({ normalMap, roughnessMap, envMap, ice, frost, samples = 3, calm = 0, shatter = false }) {
    super({
      color: new Color('#e0e8ef'),
      metalness: 0,
      roughness: 0.65, // dikali roughnessMap.g oleh three
      roughnessMap,
      normalMap,
      // UV glTF (flipY false) + tangent turunan layar: kanal hijau dibalik, sama seperti GLTFLoader
      normalScale: new Vector2(1, -1),
      envMap,
      envMapIntensity: 0.91,
      transmission: 0,
      // lapisan basah tipis di permukaan es: pantulan env tajam mengikuti facet geometri (tanpa normal map)
      clearcoat: 0.6,
      clearcoatRoughness: 0.06,
    })
    // setter reflectivity mengubah ior, jadi ior 1.18 di-set sesudahnya (ior yang dipakai refraksi)
    this.reflectivity = 0.3
    this.ior = 1.18
    this.envMapRotation.set(0, Math.PI, 0)
    this.isCrystalMaterial = true
    this.ice = ice
    // uniform per kristal: tekstur hasil sim frost kristal ini, kilau hover / ajakan (0..1), ketenangan bias (0..1)
    this.frost = { tMouseFrost: { value: frost || emptyFrostTexture() }, uIceGlow: { value: 0 }, uIceCalm: { value: calm } }
    this.samples = samples
    this.defines = { ...this.defines, ICE_SAMPLES: samples }
    this.shatter = shatter ? { uOpen: { value: 0 }, uCrack: { value: 0 }, uCrackGlow: { value: 0 } } : null
    if (shatter) this.defines.ICE_SHATTER = 1
  }

  onBeforeCompile(shader) {
    Object.assign(shader.uniforms, this.ice, this.frost)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vIceWorld;\nvarying vec2 vFrostUv;\n#ifndef USE_UV1\nattribute vec2 uv1;\n#endif')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\n  vIceWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vFrostUv = uv1;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <transmission_pars_fragment>', ICE_PARS)
      .replace('#include <roughnessmap_fragment>', FROST_READ)
      .replace('#include <normal_fragment_maps>', FROST_NORMAL)
      .replace('#include <emissivemap_fragment>', FROST_EMISSIVE)
      .replace('#include <transmission_fragment>', ICE_FRAGMENT)
      .replace('#include <dithering_fragment>', ICE_DEPTH_OUT)
    if (!this.shatter) return
    Object.assign(shader.uniforms, this.shatter)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SHATTER_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
  shatterSetup();
  vCut = _cut;
  objectNormal = shatterTurn(objectNormal);`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
  transformed = _centr + shatterTurn(transformed - _centr)
    // cukup lebar untuk kamera saja, dan kedalamannya bertingkat: keping dilewati satu per satu
    + shDir * (uCrack * 0.010 * (0.5 + _rand.x) + shT * (0.26 + 0.42 * _rand.x))
    + vec3(0.0, 0.0, shT * mix(-0.55, 0.70, _rand.y));`)
    shader.fragmentShader = shader.fragmentShader
      .replace('uniform float uIceGlow;', 'uniform float uIceGlow;\nuniform float uOpen;\nuniform float uCrackGlow;\nvarying float vCut;')
      // muka patahan baru: halus tanpa peta normal, cahaya dari celah menyala di sepanjang patahan
      .replace('roughnessFactor *= 1.0 - iceFrost;', 'roughnessFactor *= 1.0 - iceFrost;\n  roughnessFactor = mix(roughnessFactor, 0.22, vCut);')
      .replace('mapN.xy *= normalScale * (1.0 - iceFrost);', 'mapN.xy *= normalScale * (1.0 - iceFrost) * (1.0 - step(0.5, vCut));')
      .replace('#include <lights_physical_fragment>', `totalEmissiveRadiance += vCut * uIceGlowColor * (uCrackGlow * 0.35 + 0.03 * uOpen);
#include <lights_physical_fragment>`)
  }

  customProgramCacheKey() {
    return `ice-refraction-frost-${this.samples}${this.shatter ? '-shatter' : ''}`
  }
}
