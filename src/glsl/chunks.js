import { ShaderChunk } from 'three'

// Helper GLSL bersama, didaftarkan ke ShaderChunk supaya bisa dipakai lewat #include <igloo_xxx>
// di ShaderMaterial mana pun. Import file ini sekali (side effect) sebelum material dibuat.

// falloff: 1 di belakang garis depan yang bergerak, 0 di depannya, ramp selebar margin.
// Garis depan = mix(start - margin, end, progress). Tulang punggung semua wipe dan reveal.
ShaderChunk.igloo_common = /* glsl */ `
float fit(float v, float a, float b, float c, float d) {
  return c + (d - c) * clamp((v - a) / (b - a), 0.0, 1.0);
}
float falloff(float x, float start, float end, float margin, float progress) {
  float front = mix(start - margin, end, progress);
  return 1.0 - clamp((x - front) / margin, 0.0, 1.0);
}
float falloffSmooth(float x, float start, float end, float margin, float progress) {
  float front = mix(start - margin, end, progress);
  return 1.0 - smoothstep(front, front + margin, x);
}
float cubicIn(float t) { return t * t * t; }
float cubicOut(float t) { float f = t - 1.0; return f * f * f + 1.0; }
float sineIn(float t) { return 1.0 - cos(t * 1.5707963); }
`

// Uniform global bersama (pengganti ringan UBO igloo): nilainya objek yang sama di semua material.
ShaderChunk.igloo_globals = /* glsl */ `
uniform float uTime;
uniform vec2 uResolution;
uniform float uAspect;
uniform float uDtRatio;
`

// uv layar 0..1 -> uv RT scene. Isi scene bisa cuma memenuhi pojok kiri bawah RT (SceneComposer.setRegion),
// jadi uv dijepit setengah texel di dalam batas isi supaya filter linear tidak membaca sisa frame lama.
ShaderChunk.igloo_sceneuv = /* glsl */ `
vec2 sceneUv(sampler2D tex, vec2 uv, vec2 region) {
  vec2 halfTexel = 0.5 / vec2(textureSize(tex, 0));
  return clamp(uv * region, halfTexel, region - halfTexel);
}
`

// Konversi ruang warna (buffer tengah linear HalfFloat, LUT dikerjakan di sRGB).
ShaderChunk.igloo_colorspace = /* glsl */ `
vec3 linearToSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
`

// Noise nilai 2D + fbm (prosedural, pengganti tekstur noise sampai M2).
ShaderChunk.igloo_noise = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.7);
    a *= 0.5;
  }
  return v;
}
`

// Gradient diagonal layar yang dipakai langit DAN kabut (blueprint 4.3): kabut tidak punya jahitan.
ShaderChunk.igloo_skygradient = /* glsl */ `
uniform vec3 uSkyDark;
uniform vec3 uSkyLight;
vec3 skyGradient(vec2 screenUv) {
  float g = (screenUv.x + screenUv.y) * 0.5;
  return mix(uSkyDark, uSkyLight, g * g);
}
`

// Kabut gunung (blueprint 5.1): tinggi + jarak, warna = gradient langit, punggung salju tetap menyala.
// Butuh igloo_skygradient di-include lebih dulu.
ShaderChunk.igloo_mountainfog = /* glsl */ `
vec3 applyMountainFog(vec3 color, float worldY, float viewZ, vec2 screenUv) {
  float fog = clamp(1.0 - worldY * 0.05 - 0.5, 0.0, 1.0) + clamp(-viewZ * 0.005, 0.0, 1.0) * 0.75;
  fog = clamp(fog, 0.0, 1.0);
  vec3 fogColor = skyGradient(screenUv) * 1.1 + smoothstep(0.5, 1.0, color.r);
  return mix(color, fogColor, fog);
}
`

// UV proyeksi atas dari posisi lokal (aset lembah dibake dengan UV ini, lihat tools/blender/build_valley.py).
ShaderChunk.igloo_planaruv = /* glsl */ `
uniform vec2 uUvScale; // (1/ukuranX, 1/ukuranZ) dalam meter
vec2 planarUv(vec3 p) { return vec2(p.x * uUvScale.x + 0.5, 0.5 - p.z * uUvScale.y); }
`

export const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`
