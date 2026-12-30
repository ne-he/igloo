// Permukaan batu salju dan es (30 Des 2026), dipakai bata igloo (Bricks.js) dan cincin portal (Rings.js) supaya
// keduanya terbaca dari bahan yang sama. Bake memberi cahaya dan bentuk besar, ubin ini memberi yang kecil: goresan
// pahat, kerak es, lubang rontok, retakan. Tekstur: tools/textures/gen_ice_detail.py.
//   tIceDetail : RG = kemiringan permukaan (0.5 netral), B = cekungan / tonjolan
//   tIceVeins  : R = retakan di dalam es, G = bercak es jernih, B = salju tabur
// Dipasang triplanar di ruang LOKAL keping, jadi pola menempel di batu saat batu berputar atau meledak.
export const ICE_DETAIL = /* glsl */ `
  uniform sampler2D tIceDetail;
  uniform sampler2D tIceVeins;

  vec3 iceWeights(vec3 n) {
    vec3 w = pow(abs(n), vec3(4.0));
    return w / (w.x + w.y + w.z);
  }
  // hasil: xyz = kemiringan di ruang lokal, w = cekungan (0.5 netral)
  vec4 iceRelief(vec3 p, vec3 w, float scale) {
    vec3 q = p * scale;
    vec3 a = texture2D(tIceDetail, q.zy).rgb;
    vec3 b = texture2D(tIceDetail, q.xz + 0.37).rgb;
    vec3 c = texture2D(tIceDetail, q.xy + 0.71).rgb;
    vec3 g = w.x * vec3(0.0, a.g - 0.5, a.r - 0.5)
           + w.y * vec3(b.r - 0.5, 0.0, b.g - 0.5)
           + w.z * vec3(c.r - 0.5, c.g - 0.5, 0.0);
    return vec4(g, dot(w, vec3(a.b, b.b, c.b)));
  }
  vec3 iceVeins(vec3 p, vec3 w, float scale) {
    vec3 q = p * scale;
    return w.x * texture2D(tIceVeins, q.zy + 0.13).rgb + w.y * texture2D(tIceVeins, q.xz + 0.57).rgb
         + w.z * texture2D(tIceVeins, q.xy + 0.29).rgb;
  }
  // normal lokal yang sudah dimiringkan relief (surface gradient: bagian yang searah normal dibuang)
  vec3 iceBend(vec3 n, vec3 g) { return normalize(n - (g - dot(g, n) * n)); }
  // terang di bawah langit + matahari, dipakai sebagai RASIO terhadap permukaan tanpa relief: bake tetap yang utama
  float iceSun(vec3 n, vec3 sun, vec3 up, float amb) {
    return amb * (0.75 + 0.25 * dot(n, up)) + (1.0 - amb) * max((dot(n, sun) + 0.25) / 1.25, 0.0);
  }
`
