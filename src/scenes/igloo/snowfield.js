import { Mesh, ShaderMaterial, Color, Vector2, Vector3 } from 'three'
import '../../glsl/chunks.js'
import { loadTexture } from '../../engine/Assets.js'
import { skyUniforms } from './look.js'
import {
  farGroundHeight, introUniforms, loadIntroTextures, VALLEY_INTRO_GLSL, WIND_GLSL, DRIFT_GLSL, HAZE_GLSL, LOW_FOG_GLSL,
} from './valley.js'
import { loadHeights, buildSnowGeometry } from './snowGeometry.js'

// Hamparan salju lembah (28 Des 2026): satu mesh dan satu material dari kaki igloo sampai cakrawala. Menggantikan
// tanah + 11 terrain + 2 patch + tanah jauh yang ditumpuk (tepinya terpotong keras saat intro dan kamera mundur).
// Semua warna dihitung dari posisi dunia, jadi tidak ada jahitan di mana pun:
//   r < 4.6   bake kontak dengan igloo (AO di kaki bata), tools/blender/build_snowfield.py
//   < 16 m    bake dalam 64 px/m
//   < 60 m    bake luar 16 px/m
//   sisanya   lambert palsu dengan matahari yang sama
// Butiran salju (kerak pecah, gumpalan kecil) = tekstur kemiringan berulang di dua skala yang disinari ulang oleh
// matahari di shader, jadi latar depan tetap tajam walau bake cuma 64 px/m. Mip-nya meratakan sendiri di kejauhan.

// Bisa di-tune live: __igloo.engine.scenes[0].getObjectByName('snowfield').material.uniforms
export const SNOW_LOOK = { gain: [1.56, 1.61, 1.69], detail: 0.36, cavity: 0.16, glint: 0.9, lift: 0.2 }

export async function createSnowfield(globals, mouse) {
  const [heights, tInner, tOuter, tContact, tGlow, tDetail, tWind, [tTri, tMosaic]] = await Promise.all([
    loadHeights(),
    loadTexture('snow_inner.webp', 'srgb'), loadTexture('snow_outer.webp', 'srgb'),
    loadTexture('snow_contact.webp', 'srgb'), loadTexture('snow_glow.webp', 'srgb'),
    loadTexture('snow_detail.webp', 'linear-repeat'),
    loadTexture('wind_noise.png', 'srgb-repeat'), loadIntroTextures(),
  ])
  const mat = new ShaderMaterial({
    transparent: true, // hanya untuk intro (dunia muncul dari tengah), sesudahnya alpha 1
    uniforms: {
      ...globals, ...skyUniforms(), ...introUniforms(tTri, tMosaic),
      tInner: { value: tInner }, tOuter: { value: tOuter }, tContact: { value: tContact }, tGlow: { value: tGlow },
      tDetail: { value: tDetail }, tWind: { value: tWind },
      uShadow: { value: new Color('#6b6f76') }, uLit: { value: new Color('#a8aab2') },
      uGain: { value: new Vector3(...SNOW_LOOK.gain) }, // per kanal: bake matahari hangat ditarik ke biru dingin
      uDetail: { value: new Vector2(SNOW_LOOK.detail, SNOW_LOOK.cavity) },
      uGlint: { value: SNOW_LOOK.glint }, uLift: { value: SNOW_LOOK.lift },
      uMousePos: { value: mouse }, uAlpha: { value: 1 },
    },
    vertexShader: /* glsl */ `
      uniform vec3 uMousePos;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec3 vMouseGlow;
      void main() {
        vWorld = position; // mesh tanpa transform
        vNormal = normal;
        // cahaya biru di salju dekat titik mouse, makin kuat kalau titik mouse makin tinggi
        float near = 1.0 - clamp(distance(uMousePos, vWorld * vec3(1.0, 0.0, 1.0)), 0.0, 5.0) / 5.0;
        // rumus asli smoothstep(-0.5, 2.0, y); dilonggarkan karena bake kita lebih gelap
        vMouseGlow = near * vec3(0.5, 0.7, 1.0) * smoothstep(-1.5, 1.5, uMousePos.y);
        vMouseGlow *= (1.0 - clamp(length(vWorld), 0.0, 9.0) / 9.0) * 2.0;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      #include <igloo_globals>
      #include <igloo_skygradient>
      uniform sampler2D tInner;
      uniform sampler2D tOuter;
      uniform sampler2D tContact;
      uniform sampler2D tGlow;
      uniform sampler2D tDetail;
      uniform sampler2D tWind;
      uniform vec3 uShadow;
      uniform vec3 uLit;
      uniform vec3 uGain;
      uniform vec2 uDetail; // x kekuatan sinar di butiran, y gelap di celah
      uniform float uGlint;
      uniform float uLift; // cahaya yang merambat di dalam salju: lekukan membiru, tidak pernah hitam seperti batu
      uniform float uAlpha;
      varying vec3 vWorld;
      varying vec3 vNormal;
      varying vec3 vMouseGlow;
      ${VALLEY_INTRO_GLSL}
      ${WIND_GLSL}
      ${DRIFT_GLSL}
      ${HAZE_GLSL}
      ${LOW_FOG_GLSL}
      const vec3 SUN = vec3(0.882, 0.454, -0.124); // arah KE matahari, sama dengan bake (elevasi 27, azimut 8)
      // turunan eksplisit supaya boleh dibaca di dalam cabang (piksel di luar daerah bake tidak membayar fetch-nya)
      vec3 bakeAt(sampler2D t, vec2 p, vec2 dx, vec2 dy, float s) {
        vec2 f = vec2(s, -s);
        return textureGrad(t, p * f + 0.5, dx * f, dy * f).rgb;
      }
      float hash21(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      void main() {
        vec2 p = vWorld.xz;
        vec2 dx = dFdx(p);
        vec2 dy = dFdy(p);
        float r = length(p);
        float m = max(abs(p.x), abs(p.y));

        // ---- cahaya besar dari bake ----
        vec3 n = normalize(vNormal);
        vec3 c = mix(uShadow, uLit, clamp(dot(n, SUN), 0.0, 1.0));
        if (m < 60.0) c = mix(bakeAt(tOuter, p, dx, dy, 1.0 / 128.0), c, smoothstep(44.0, 60.0, m));
        if (m < 15.8) c = mix(bakeAt(tInner, p, dx, dy, 1.0 / 32.0), c, smoothstep(13.0, 15.8, m));
        // bayangan panjang igloo di bake kontak terlalu gelap untuk ref 03, jadi bake itu hanya dekat kaki igloo
        if (r < 4.6) c = mix(bakeAt(tContact, p, dx, dy, 1.0 / 12.0), c, smoothstep(3.2, 4.6, r));
        c *= uGain;

        // ---- butiran salju: kemiringan mikro disinari matahari yang sama ----
        vec3 d1 = texture2D(tDetail, p * 0.25).rgb;
        vec2 q2 = mat2(0.8, 0.6, -0.6, 0.8) * p; // diputar + skala lain supaya ulangan 4 m tidak kelihatan
        vec3 d2 = texture2D(tDetail, q2 * 0.071 + 0.37).rgb;
        vec2 slope = (d1.xy * 2.0 - 1.0) + ((d2.xy * 2.0 - 1.0) * mat2(0.8, 0.6, -0.6, 0.8)) * 0.9;
        float lit = smoothstep(0.10, 0.34, c.g); // di bayangan cuma cahaya langit, butiran jauh lebih datar
        float calm = 0.45 + 0.55 * smoothstep(2.6, 6.0, r); // dataran di kaki igloo lebih padat
        float shade = -dot(slope, SUN.xz) / SUN.y * uDetail.x * calm * mix(0.35, 1.0, lit);
        // naik turun yang simetris di mata: terang dibatasi supaya punggung salju tidak jadi bintik putih
        c *= shade > 0.0 ? 1.0 + shade * 0.75 / (1.0 + shade * 0.6) : 1.0 / (1.0 - shade * 0.85);
        c *= 1.0 + uDetail.y * calm * (d1.b * 0.6 + d2.b * 0.4 - 0.55);
        // kilau kristal es: titik jarang yang menyala bergantian saat kamera bergeser, hilang begitu lebih kecil dari piksel
        float px = max(length(dx), length(dy));
        if (px < 0.03) {
          vec2 cell = p * 34.0;
          float h = hash21(floor(cell));
          vec2 o = fract(cell) - 0.5 - (vec2(fract(h * 91.7), fract(h * 47.3)) - 0.5) * 0.6;
          float tw = sin(h * 911.0 + dot(cameraPosition.xz, vec2(2.7, 1.9)) + uTime * (0.4 + h));
          float g = step(0.955, h) * smoothstep(0.86, 1.0, tw) * (1.0 - smoothstep(0.05, 0.16 + px * 8.0, length(o)));
          c += g * lit * uGlint * (1.0 - smoothstep(0.012, 0.03, px));
        }

        c += uLift * vec3(0.80, 0.93, 1.22) * exp(-4.5 * c.g);

        // ---- cahaya igloo dan mouse ----
        if (m < 15.0) c += bakeAt(tGlow, p, dx, dy, 1.0 / 32.0) * (sin(p.x - uTime + 3.2) * 0.5 + 0.5) * c.r;
        c += vMouseGlow * c.r * 2.5; // asli x1, di grade kita x1 nyaris tak terlihat

        // ---- angin, gelombang intro, kabut ----
        c = mix(c, vec3(1.0), spindrift(vWorld, uTime) * mix(0.12, 0.3, smoothstep(3.0, 6.0, r)));
        float d = introDist(vWorld);
        c += introGlow(vWorld, d);
        vec2 suv = gl_FragCoord.xy / uResolution;
        c = applyLowFog(c, vec3(vWorld.x, max(vWorld.y, -1.3), vWorld.z), suv);
        c = applyHaze(c, vWorld, suv);
        float alpha = 1.0 - smoothstep(600.0, 770.0, r);
        gl_FragColor = vec4(clamp(c, 0.0, 1.0), alpha * uAlpha * introReveal(d));
      }
    `,
  })
  const mesh = new Mesh(buildSnowGeometry(heights, farGroundHeight), mat)
  mesh.name = 'snowfield'
  // paling awal di antara objek transparan: gunung, kabut, salju digambar di atasnya
  mesh.renderOrder = -1
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  return mesh
}
