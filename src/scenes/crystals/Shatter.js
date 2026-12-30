import {
  BackSide, Color, CustomBlending, AddEquation, DoubleSide, Group, Mesh, NoBlending, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial,
  SrcAlphaFactor, ZeroFactor,
} from 'three'
import '../../glsl/chunks.js'

// Kulit kristal yang terbuka saat detail dibuka (30 Des 2026). Tiga bagian per kristal:
//   keping  : tools/blender/build_shatter.py, memakai CrystalMaterial yang sama dengan kristal utuh + geseran per keping
//             di vertex shader. Saat rapat piksel-nya identik dengan kristal utuh, jadi pergantiannya tidak kelihatan.
//   portalA : di pass A menimpa isi es dengan gambar scene detail, jadi yang dibiaskan keping = ruang dalam yang asli.
//   portalFull : pengganti portalA begitu isinya sudah penuh ruang dalam. Kristal utuh, objek, dan gelembung tidak
//             perlu digambar lagi di pass A (hemat sekitar sepertiga beban terbang di Iris Xe).
//   portalB : di pass B bentuk kristal utuh yang ditulis sebagai lubang (alpha 0). Composite mengisi lubang itu dengan
//             scene detail, jadi lewat celah keping yang terlihat memang ruang tempat kamera akan masuk.
const PORTAL_VERT = /* glsl */ `
  void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`

export class Shatter extends Group {
  constructor(globals, { geometry, shell, material, tDetail, uDetailUv, seed }) {
    super()
    this.name = `shatter${seed}`
    this.visible = false
    this.uniforms = {
      tDetail, uDetailUv, uInside: { value: 0 }, uGlow: { value: 0 }, uGlowColor: { value: new Color('#cfe4ff') },
    }
    this.iceMaterial = material // bukan 'material': three menganggap objek ber-material sebagai mesh
    this.chunks = new Mesh(geometry, material)
    this.chunks.frustumCulled = false // vertex shader menggeser keping jauh dari bola batas aslinya
    this.chunks.raycast = () => {}

    this.portalA = new Mesh(shell, new ShaderMaterial({
      uniforms: { ...globals, ...this.uniforms },
      vertexShader: PORTAL_VERT,
      fragmentShader: /* glsl */ `
        #include <igloo_globals>
        uniform sampler2D tDetail;
        uniform vec2 uDetailUv;
        uniform float uInside;
        uniform float uGlow;
        uniform vec3 uGlowColor;
        void main() {
          vec3 d = texture2D(tDetail, gl_FragCoord.xy / uResolution * uDetailUv).rgb;
          gl_FragColor = vec4(d + uGlowColor * uGlow * 0.12, uInside);
        }
      `,
      side: BackSide, // satu lapis saja, warnanya cuma tergantung posisi layar
      transparent: true,
      depthTest: false,
      depthWrite: false,
      // alpha RT pass A = kedalaman dinding belakang (tebal es), tidak boleh tertimpa
      blending: CustomBlending,
      blendEquation: AddEquation,
      blendSrc: SrcAlphaFactor,
      blendDst: OneMinusSrcAlphaFactor,
      blendSrcAlpha: ZeroFactor,
      blendDstAlpha: OneFactor,
    }))
    this.portalA.renderOrder = 20 // sesudah objek dalam, retakan, dan gelembung

    this.portalFull = new Mesh(shell, new ShaderMaterial({
      uniforms: { ...globals, ...this.uniforms },
      vertexShader: /* glsl */ `
        varying float vDepth;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDepth = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        #include <igloo_globals>
        uniform sampler2D tDetail;
        uniform vec2 uDetailUv;
        varying float vDepth;
        void main() {
          // alpha = kedalaman dinding belakang, sama dengan yang ditulis CrystalMaterial (ICE_DEPTH_SCALE)
          gl_FragColor = vec4(texture2D(tDetail, gl_FragCoord.xy / uResolution * uDetailUv).rgb, clamp(vDepth * 0.125, 0.0, 1.0));
        }
      `,
      side: BackSide,
      blending: NoBlending,
    }))

    this.portalB = new Mesh(shell, new ShaderMaterial({
      uniforms: { ...globals, ...this.uniforms },
      // kulit utuh berimpit dengan muka keping: kedalamannya (saja) didorong 6 cm ke belakang, jadi hanya muncul di celah
      vertexShader: /* glsl */ `
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vec4 back = projectionMatrix * vec4(mv.xy, mv.z - 0.06, 1.0);
          gl_Position.z = back.z / back.w * gl_Position.w;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uGlow;
        uniform vec3 uGlowColor;
        void main() { gl_FragColor = vec4(uGlowColor * uGlow * 0.55, uGlow * 0.45); }
      `,
      side: DoubleSide, // begitu kamera di dalam kulit, dinding belakanglah yang menutup layar
      blending: NoBlending,
    }))
    for (const m of [this.portalA, this.portalFull, this.portalB]) {
      m.frustumCulled = false
      m.raycast = () => {}
    }
    this.add(this.portalA, this.portalFull, this.portalB, this.chunks)
  }

  /** s = flightState. calm = ketenangan bias kristal ini saat utuh. */
  set(s, calm) {
    const u = this.iceMaterial.shatter
    u.uOpen.value = s.open
    u.uCrack.value = s.crack
    u.uCrackGlow.value = s.glow
    this.iceMaterial.frost.uIceCalm.value = calm * (1 - 0.7 * s.open)
    this.uniforms.uInside.value = s.inside
    this.uniforms.uGlow.value = s.glow
  }

  /** true = isi es sudah sepenuhnya ruang dalam. */
  get full() {
    return this.visible && this.uniforms.uInside.value >= 1
  }

  setPass(a) {
    this.chunks.visible = !a
    this.portalA.visible = a && !this.full
    this.portalFull.visible = a && this.full
    this.portalB.visible = !a
  }
}
