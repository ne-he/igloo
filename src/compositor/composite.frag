// Compositor transisi antar scene (blueprint 5.2), versi M1 lengkap.
// Garis depan diagonal bergerigi, ice cut dari mask R, blok geser dari mask G, gerigi dari mask B,
// chromatic aberration spektral 5 sampel x blue noise, parallax vertikal 0.4.
// Digerakkan posisi scroll saja (uProgress). Mask dan blue noise = tekstur buatan sendiri.
#include <igloo_common>
#include <igloo_globals>
#include <igloo_sceneuv>

uniform sampler2D tScene1;
uniform sampler2D tScene2;
uniform sampler2D tMask; // R ice, G blok, B halus (repeat, linear, tanpa mip, data)
uniform sampler2D tBlue; // blue noise 128, repeat, nearest
uniform vec2 uBlueOffset; // acak tiap frame (dither temporal)
uniform float uProgress;
uniform vec2 uSceneUv1; // porsi RT yang terisi (skala render selama transisi)
uniform vec2 uSceneUv2;
uniform sampler2D tDetail;
uniform float uDetailProgress; // 0..1, tepat 1 = kamera sudah di dalam es (flight.js)
uniform vec2 uSceneUvD; // porsi RT detail yang terisi
uniform float uDetailWarp; // 0..1, kecepatan terbang: tarikan lensa di tepi layar
uniform float uDetailFade; // 0..1, lebur biasa untuk prefers-reduced-motion
varying vec2 vUv;

#define CA_SAMPLES 5

vec3 blueNoise() {
  return texture2D(tBlue, gl_FragCoord.xy / 128.0 + uBlueOffset).rgb;
}

// Bobot spektral: sampel awal merah, tengah hijau, akhir biru.
vec3 spectral(float t) {
  return clamp(vec3(1.0 - 2.0 * t, 1.0 - abs(2.0 * t - 1.0), 2.0 * t - 1.0), 0.0, 1.0);
}

// CA radial: tiap sampel memakai uv yang didistorsi barrel makin besar.
vec3 chromaticAberration(sampler2D tex, vec2 region, vec2 uv, float amount) {
  vec2 cc = uv - 0.5;
  float d2 = dot(cc, cc);
  vec3 sum = vec3(0.0);
  vec3 wsum = vec3(0.0);
  for (int i = 0; i < CA_SAMPLES; i++) {
    float t = float(i) / float(CA_SAMPLES - 1);
    vec3 w = pow(spectral(t) + 0.0001, vec3(1.0 / 2.2));
    vec2 suv = uv + cc * d2 * amount * (float(i) / float(CA_SAMPLES));
    sum += texture2D(tex, sceneUv(tex, suv, region)).rgb * w;
    wsum += w;
  }
  return sum / wsum;
}

// Cabang detail (30 Des 2026): kamera masuk lewat kulit kristal yang terbuka, bukan dua gambar yang dilebur.
// Scene kristal menulis alpha 0 di celah antar keping (premultiplied), isinya scene detail di piksel yang sama.
// Selama melaju tepi layar tertarik seperti lensa + pelangi tipis, tengahnya selalu tajam.
// Scroll sudah dipusatkan ke kristal (uProgress 0), jadi sisi kristal cukup satu scene: tScene1, atau tScene2 kalau
// scroll ternyata sudah lewat separuh transisi.
vec3 detailAt(vec2 uv) {
  vec3 d = texture2D(tDetail, sceneUv(tDetail, uv, uSceneUvD)).rgb;
  if (uDetailProgress < 1.0) {
    vec4 s = uProgress < 0.5 ? texture2D(tScene1, sceneUv(tScene1, uv, uSceneUv1)) : texture2D(tScene2, sceneUv(tScene2, uv, uSceneUv2));
    d = mix(s.rgb + (1.0 - clamp(s.a, 0.0, 1.0)) * d, d, uDetailFade);
  }
  return d;
}

vec3 detailComposite() {
  vec3 sum = vec3(0.0);
  vec3 wsum = vec3(1.0);
  if (uDetailWarp <= 0.001) {
    sum = detailAt(vUv);
  } else {
    vec2 cc = vUv - 0.5;
    float d2 = dot(cc, cc);
    float bn = blueNoise().r;
    vec2 uv = vUv - cc * d2 * 0.22 * uDetailWarp;
    wsum = vec3(0.0);
    for (int i = 0; i < CA_SAMPLES; i++) {
      float t = float(i) / float(CA_SAMPLES - 1);
      vec3 w = pow(spectral(t) + 0.0001, vec3(1.0 / 2.2));
      sum += detailAt(uv - cc * d2 * 0.30 * uDetailWarp * (float(i) + bn) / float(CA_SAMPLES)) * w;
      wsum += w;
    }
  }
  return clamp(sum / wsum, 0.0, 1.0);
}

void main() {
  if (uDetailProgress > 0.0) {
    gl_FragColor = vec4(detailComposite(), 1.0);
    return;
  }
  if (uProgress <= 0.0) {
    gl_FragColor = vec4(texture2D(tScene1, sceneUv(tScene1, vUv, uSceneUv1)).rgb, 1.0);
    return;
  }
  if (uProgress >= 1.0) {
    gl_FragColor = vec4(texture2D(tScene2, sceneUv(tScene2, vUv, uSceneUv2)).rgb, 1.0);
    return;
  }

  vec3 bn = blueNoise();
  vec2 uvTex = vec2(vUv.x * uAspect, vUv.y);
  vec3 mask = texture2D(tMask, uvTex).rgb;

  // 1. garis depan miring, dibuat bergerigi oleh kanal B
  float slope = 0.2 * uAspect;
  float X = vUv.y + slope * (vUv.x + (mask.b * 2.0 - 1.0) * 0.4);
  float p = uProgress * (1.0 + slope);

  // 2. tiga ramp dengan kelembutan berbeda
  float rampCA = falloff(X, 0.0, 1.0, 2.0, p);
  float rampDisp = falloff(X, 0.0, 1.0, 0.9, p);
  float rampCut = falloff(X, 0.0, 1.0, 0.2, p);

  // 3. blok geser (kanal G) menyala bertahap saat garis depan mendekat
  float dispMask = falloff(mask.g, 0.0, 1.0, 1.0, rampDisp);
  // 4. ice cut (kanal R): ambang per piksel terhadap garis depan
  float cut = falloff(mask.r, 0.0, 1.0, 2.0, rampCut);

  // 5. parallax + geser blok
  vec2 uv1 = vUv - vec2(0.0, 0.4 * cubicIn(uProgress) + 0.025 * dispMask);
  vec2 uv2 = vUv + vec2(0.0, 0.4 * cubicIn(1.0 - uProgress) + 0.025 * (1.0 - dispMask));

  // 6. CA spektral, nol di tepi layar supaya tidak membaca di luar frame
  float edge = smoothstep(1.0, 0.7, abs(2.0 * vUv.x - 1.0)) * smoothstep(1.0, 0.7, abs(2.0 * vUv.y - 1.0));
  float modulator = 12.0 * edge;

  vec3 s1 = vec3(0.0);
  vec3 s2 = vec3(0.0);
  if (cut < 1.0) s1 = chromaticAberration(tScene1, uSceneUv1, uv1, modulator * rampCA * bn.r);
  if (cut > 0.0) s2 = chromaticAberration(tScene2, uSceneUv2, uv2, modulator * (1.0 - rampCA) * bn.g);
  gl_FragColor = vec4(clamp(mix(s1, s2, cut), 0.0, 1.0), 1.0);
}
