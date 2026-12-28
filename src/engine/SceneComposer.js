import { WebGLRenderTarget, HalfFloatType, LinearFilter, Vector2 } from 'three'
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js'

/**
 * Composer kecil per scene (blueprint 4.2): render scene ke RT HalfFloat linear, lalu
 * jalankan pass grade (LUT, entry post) secara ping-pong. `output` = tekstur hasil akhir.
 * Ukuran ikut layar. Sim (frost, partikel, fluid) punya RT ukuran tetap sendiri, tidak lewat sini.
 *
 * Skala render (28 Des 2026): selama transisi dua scene dirender sekaligus, jadi isinya digambar di pojok kiri
 * bawah RT yang sama seluas w x h (viewport), bukan di RT lain. Tidak ada alokasi ulang, jadi skala boleh berubah
 * tiap frame tanpa patah. Pembaca tekstur mengalikan uv dengan uvScale (lihat SCENE_UV di glsl/chunks.js).
 */
export class SceneComposer {
  /** @param {number} [type] tipe RT, default HalfFloat. Engine memberi hasil renderTargetType (fallback UnsignedByte). */
  constructor(renderer, type = HalfFloatType) {
    this.renderer = renderer
    const opts = { type, minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false }
    this.rtScene = new WebGLRenderTarget(1, 1, { ...opts, depthBuffer: true })
    this.rtA = new WebGLRenderTarget(1, 1, { ...opts, depthBuffer: false })
    this.rtB = new WebGLRenderTarget(1, 1, { ...opts, depthBuffer: false })
    this.passes = [] // ShaderMaterial dengan uniform tDiffuse
    this.quad = new FullScreenQuad(null)
    this.output = this.rtScene.texture
    this.uvScale = new Vector2(1, 1) // porsi RT yang terisi, dibaca composite dan pass berikutnya
  }

  addPass(material) {
    material.uniforms.uSceneUv ??= { value: this.uvScale }
    material.uniforms.uSceneUv.value = this.uvScale
    this.passes.push(material)
    return material
  }

  setSize(w, h) {
    this.rtScene.setSize(w, h)
    this.rtA.setSize(w, h)
    this.rtB.setSize(w, h)
    this.setRegion(w, h)
  }

  /** Luas gambar di dalam RT (piksel, <= ukuran RT). setSize mengembalikannya ke penuh. */
  setRegion(w, h) {
    this.uvScale.set(w / this.rtScene.width, h / this.rtScene.height)
    for (const rt of [this.rtScene, this.rtA, this.rtB]) rt.viewport.set(0, 0, w, h)
  }

  render(scene, camera) {
    const r = this.renderer
    // EffectComposer pmndrs mematikan renderer.autoClear, jadi RT harus dibersihkan manual.
    // Tanpa ini frame menumpuk (asap, salju, tepi alpha jadi gumpalan putih).
    r.setRenderTarget(this.rtScene)
    r.clear()
    r.render(scene, camera)

    let read = this.rtScene
    let write = this.rtA
    for (const pass of this.passes) {
      pass.uniforms.tDiffuse.value = read.texture
      this.quad.material = pass
      r.setRenderTarget(write)
      this.quad.render(r)
      read = write
      write = write === this.rtA ? this.rtB : this.rtA
    }
    r.setRenderTarget(null)
    this.output = read.texture
    return this.output
  }

  dispose() {
    this.rtScene.dispose()
    this.rtA.dispose()
    this.rtB.dispose()
    this.quad.dispose()
  }
}
