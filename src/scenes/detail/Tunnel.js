import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide, Group, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, Points, ShaderMaterial,
} from 'three'
import '../../glsl/chunks.js'
import { mulberry32 } from '../../text/layout.js'

// Ruang antara kulit es dan objek (30 Des 2026): serpihan es dan gelembung yang dilewati kamera saat masuk.
// Semuanya di depan titik henti kamera (z > 2.5), jadi begitu sampai mereka sudah di belakang kamera dan komposisi
// detail yang diam tidak berubah. Keping memakai ulang geometri Blender kristal (build_shatter.py), tanpa aset baru.
// travel = jarak alir seluruh kelompok ke arah kamera selama masuk (lorongnya terasa lebih panjang dari jarak kamera).
export const TUNNEL = { near: 2.75, far: 7.4, travel: 6.4, inner: 0.56, outer: 1.6, copies: 4, bubbles: 320 }

export function createTunnel(globals, chunkGeo, look) {
  const group = new Group()
  group.name = 'detail_tunnel'

  const geo = new InstancedBufferGeometry()
  geo.index = chunkGeo.index
  for (const k of ['position', 'normal', '_centr', '_rand', '_cut']) geo.setAttribute(k, chunkGeo.getAttribute(k))
  geo.setAttribute('aCopy', new InstancedBufferAttribute(new Float32Array(Array.from({ length: TUNNEL.copies }, (_, i) => i)), 1))
  geo.instanceCount = TUNNEL.copies
  const shards = new Mesh(geo, new ShaderMaterial({
    uniforms: { ...globals, uLight: { value: new Color(look.light) }, uGain: { value: 1 } },
    vertexShader: /* glsl */ `
      #include <igloo_globals>
      attribute vec3 _centr;
      attribute vec3 _rand;
      attribute float _cut;
      attribute float aCopy;
      varying vec3 vN;
      varying vec3 vW;
      varying float vDepth;
      varying float vCut;
      vec3 rot(vec3 a, float t, vec3 p) {
        return p * cos(t) + cross(a, p) * sin(t) + a * dot(a, p) * (1.0 - cos(t));
      }
      void main() {
        vec3 r = fract(_rand * vec3(7.13, 11.7, 5.31) + aCopy * vec3(0.437, 0.291, 0.513));
        vec3 axis = normalize(r * 2.0 - 1.0 + 1e-3);
        float ang = r.x * 6.2832 + uTime * (0.12 + 0.25 * r.y);
        // tersebar melingkari sumbu kamera, sumbunya sendiri kosong
        float a = 6.2832 * fract(_rand.x * 3.7 + aCopy * 0.618);
        float rad = mix(${TUNNEL.inner.toFixed(2)}, ${TUNNEL.outer.toFixed(2)}, r.y);
        float size = mix(0.28, 0.85, r.z * r.z);
        vec3 c = vec3(cos(a) * rad * 1.25, sin(a) * rad, mix(${TUNNEL.near.toFixed(2)}, ${TUNNEL.far.toFixed(2)}, fract(r.x * 1.9 + r.z)));
        c.z += modelMatrix[3].z;
        vec3 p = c + rot(axis, ang, (position - _centr) * size);
        vN = rot(axis, ang, normal);
        vW = p;
        vCut = _cut;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uLight;
      uniform float uGain;
      varying vec3 vN;
      varying vec3 vW;
      varying float vDepth;
      varying float vCut;
      void main() {
        vec3 V = normalize(cameraPosition - vW);
        vec3 N = normalize(vN);
        if (dot(N, V) < 0.0) N = -N;
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fr = pow(1.0 - ndv, 3.0);
        // cahaya dari objek di ujung lorong dan dari sinar di kanan atas (createLightShaft)
        float back = pow(max(dot(-V, normalize(vec3(0.2, 0.15, -1.0) * -1.0)), 0.0), 2.0);
        float spec = pow(max(dot(reflect(-V, N), normalize(vec3(0.55, 0.62, 0.35))), 0.0), 26.0);
        float a = 0.025 + 0.30 * fr + 0.75 * spec + 0.05 * back + vCut * 0.035;
        // muncul halus dari jauh, pudar tepat sebelum menyentuh lensa
        a *= (1.0 - smoothstep(5.0, 9.0, vDepth)) * smoothstep(0.12, 0.7, vDepth);
        gl_FragColor = vec4(uLight * a * uGain, 1.0);
      }
    `,
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  }))
  shards.name = 'tunnel_shards'
  shards.renderOrder = 6

  const rnd = mulberry32(3012)
  const pos = new Float32Array(TUNNEL.bubbles * 3)
  const size = new Float32Array(TUNNEL.bubbles)
  for (let i = 0; i < TUNNEL.bubbles; i++) {
    const a = rnd() * Math.PI * 2
    const r = 0.16 + 1.5 * Math.sqrt(rnd())
    pos.set([Math.cos(a) * r * 1.3, Math.sin(a) * r, 2.7 + 5 * rnd()], i * 3)
    size[i] = 0.004 + 0.018 * rnd() ** 3
  }
  const bg = new BufferGeometry()
  bg.setAttribute('position', new BufferAttribute(pos, 3))
  bg.setAttribute('aSize', new BufferAttribute(size, 1))
  const bubbles = new Points(bg, new ShaderMaterial({
    uniforms: { ...globals, uLight: { value: new Color(look.light) } },
    vertexShader: /* glsl */ `
      #include <igloo_globals>
      attribute float aSize;
      varying float vFade;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float px = aSize * projectionMatrix[1][1] * uResolution.y / max(0.1, -mv.z);
        gl_PointSize = clamp(px, 1.5, 48.0);
        vFade = min(1.0, px * px / 3.0) * smoothstep(0.1, 0.6, -mv.z) * (1.0 - smoothstep(5.0, 8.0, -mv.z));
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uLight;
      varying float vFade;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;
        float ring = smoothstep(0.4, 0.85, r) * (1.0 - smoothstep(0.88, 1.0, r));
        float spec = 1.0 - smoothstep(0.0, 0.4, length(p - vec2(0.36, -0.4)));
        gl_FragColor = vec4(uLight * (ring * 0.3 + spec * 0.7 + 0.04) * vFade, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  }))
  bubbles.name = 'tunnel_bubbles'
  bubbles.renderOrder = 6
  shards.frustumCulled = bubbles.frustumCulled = false
  group.add(shards, bubbles)
  return group
}
