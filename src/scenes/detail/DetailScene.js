import { Mesh, Group, Quaternion, Euler, Vector3 } from 'three'
import { BaseScene } from '../../engine/BaseScene.js'
import { loadGeometry, loadTexture } from '../../engine/Assets.js'
import { bus } from '../../engine/Bus.js'
import { CRYSTAL_COUNT } from '../sections.js'
import { lerp } from '../../engine/math.js'
import { MouseSim } from './MouseSim.js'
import { createTunnel, TUNNEL } from './Tunnel.js'
import { FLIGHT, flightState } from './flight.js'
import {
  createBackground, createObjectMaterial, createLightShaft, createBokeh, createSparkles, createTrailParticles,
} from './parts.js'

// Warna dan angka forensik (blueprint 5.4, skill ref 01 bagian 2.5, ref 02 bagian 6.8).
// *Gain, objectExposure dan causticScale = tuning kita sendiri karena tekstur caustics/bokeh igloo diganti
// prosedural dan bake gelap kita lebih gelap. Dipilih lewat grid luminans 8x6 vs ref 08 (selisih rata-rata 6/255).
// objectExposure 1 = rumus asli (bake x 0.025..0.15), di bake kita hasilnya hampir hitam pekat.
export const DETAIL_LOOK = {
  bgDark: '#09121f',
  bgLight: '#6b7685',
  light: '#d1e3ff',
  little: '#2d3133',
  causticScale: 2.2,
  causticGain: 0.15,
  objectExposure: 1.4, // 2.5 terlalu terang dan menutupi panel teks vs ref 08
  shaftGain: 4,
  bokehGain: 5,
  sparkleGain: 1,
  trailGain: 3,
}

export const DETAIL = {
  sparkles: 250,
  trail: 10000, // jumlah asli igloo, tidak dikurangi (lihat laporan M6)
  objectRadius: 0.95, // radius bounding sphere objek setelah dinormalisasi
  objectScale: [1.1, 1.2, 1.2], // skala per objek (igloo)
  objectPosition: [0.12, 0.08, 0],
  wobble: 0.035, // rad, goyang idle @ 0.3
  shake: 0.05,
  lerpTarget: 0.035,
}

const _q = new Quaternion()
const _e = new Euler()
const _v = new Vector3()

/**
 * Scene detail proyek (M6): BaseScene dengan composer sendiri, dirender Engine hanya saat
 * uDetailProgress > 0. Isi: latar gradient navy, objek dalam kristal versi bake gelap + caustics,
 * light shaft, plane bokeh, 250 partikel berkelip, partikel jejak mouse (sim resolusi / 5).
 * Panel teks proyek ada di scene UI (DetailPanel), bukan di sini, jadi tidak kena transisi.
 */
export class DetailScene extends BaseScene {
  constructor() {
    super({ key: 'detail' }, { fov: 45 })
    this.camera.basePosition.set(0, 0, FLIGHT.near)
    this.camera.baseTarget.set(0, 0, 0)
    this.camera.displacement.set(0, 0) // tanpa parallax
    this.camera.lerpPosition = 1 // gerak majunya sudah halus dari flight.js
    this.camera.shake = DETAIL.shake
    this.camera.shakeSpeed = 0.05
    this.look = { ...DETAIL_LOOK }
    this.objects = []
    this.index = -1
    this.centers = [] // pusat geometri objek (ruang kristal), dipakai menyamakan posisi saat masuk
    this.scales = [] // ukuran objek di sini dibagi ukurannya di dalam kristal
    this.flight = flightState(1)
    this.source = null
    this.sim = null
  }

  async build(engine) {
    this.engine = engine
    const g = engine.globals
    const names = Array.from({ length: CRYSTAL_COUNT }, (_, t) => t + 1)
    const [chunks, geos, maps, perlin] = await Promise.all([
      loadGeometry('shatter3'),
      Promise.all(names.map((n) => loadGeometry(`inner${n}`))),
      Promise.all(names.map((n) => loadTexture(`inner${n}_dark_color.webp`, 'srgb-noflip').then(noFlip))),
      loadTexture('perlin.png', 'repeat'),
    ])
    this.sim = new MouseSim(engine.renderer)

    this.add(createBackground(g, this.look))
    this.objectGroup = new Group()
    this.objectGroup.position.fromArray(DETAIL.objectPosition)
    this.add(this.objectGroup)
    geos.forEach((geo, t) => {
      if (!geo.boundingSphere) geo.computeBoundingSphere()
      const bs = geo.boundingSphere
      // geometri dipakai bersama scene kristal: normalisasi lewat transform mesh, bukan geometri
      const mesh = new Mesh(geo, createObjectMaterial(g, { map: maps[t], perlin }, this.look))
      mesh.name = `detail_inner${t + 1}`
      const s = (DETAIL.objectRadius / bs.radius) * (DETAIL.objectScale[t] ?? 1) / 1.2
      const pivot = new Group()
      pivot.add(mesh)
      mesh.scale.setScalar(s)
      mesh.position.copy(bs.center).multiplyScalar(-s)
      pivot.visible = false
      this.objectGroup.add(pivot)
      this.objects.push(pivot)
      this.centers.push(bs.center.clone())
      this.scales.push(s)
    })
    this.shaft = createLightShaft(g, { perlin }, this.look)
    this.bokeh = createBokeh(g, { perlin }, this.look)
    this.sparkles = createSparkles(g, this.look, DETAIL.sparkles)
    this.trail = createTrailParticles(g, this.sim.uniform, this.look, DETAIL.trail)
    this.tunnel = createTunnel(g, chunks, this.look)
    this.add(this.shaft, this.bokeh, this.sparkles, this.trail, this.tunnel)

    bus.on('resize', ({ W, H, aspect }) => this.sim.setSize(W, H, aspect))
  }

  /** Tuning live (verifikasi side-by-side): __igloo.engine.detail.setLook({ objectExposure: 4, ... }). */
  setLook(params) {
    Object.assign(this.look, params)
    const L = this.look
    for (const o of this.objects) {
      const u = o.children[0].material.uniforms
      u.uExposure.value = L.objectExposure
      u.uCausticGain.value = L.causticGain
      u.uCausticScale.value = L.causticScale
    }
    this.shaft.material.uniforms.uGain.value = L.shaftGain
    this.bokeh.material.uniforms.uGain.value = L.bokehGain
    this.sparkles.material.uniforms.uGain.value = L.sparkleGain
    this.trail.material.uniforms.uGain.value = L.trailGain
  }

  /** Pilih objek proyek t (hanya satu yang terlihat). */
  setProject(t) {
    this.index = t
    this.objects.forEach((o, i) => (o.visible = i === t))
  }

  /** Mulai masuk ke proyek t. source = CrystalsScene.flightSource (null = deep link, langsung di posisi akhir). */
  begin(t, source) {
    this.setProject(t)
    this.source = source
    this.sim.clear()
    this.camera.snap()
  }

  setFlight(s) {
    this.flight = s
  }

  update({ time, input }) {
    const f = this.flight
    const t = Math.max(0, this.index)
    const cam = this.camera
    const g = this.objectGroup
    const w = DETAIL.wobble
    g.quaternion.setFromEuler(_e.set(Math.sin(time * 0.3) * w, Math.cos(time * 0.3 * 0.83 + 1.1) * w, 0))
    g.position.fromArray(DETAIL.objectPosition)
    cam.basePosition.set(0, 0, f.detailZ)
    cam.baseTarget.set(0, 0, 0)
    const k = f.settle
    if (this.source && k < 1) {
      // awal masuk: kamera dan objek = yang di scene kristal, dikali skala objek, jadi gambarnya berimpit
      const { camera, origin, quaternion } = this.source
      const s = this.scales[t]
      cam.basePosition.x = (camera.position.x - origin.x) * s * (1 - k)
      cam.basePosition.y = (camera.position.y - origin.y) * s * (1 - k)
      cam.baseTarget.copy(camera.target).sub(origin).multiplyScalar(s * (1 - k))
      _v.copy(this.centers[t]).applyQuaternion(quaternion).multiplyScalar(s)
      g.position.lerp(_v, 1 - k)
      g.quaternion.slerp(_q.copy(quaternion), 1 - k)
    }
    cam.shake = DETAIL.shake * k
    cam.lerpTarget = lerp(1, DETAIL.lerpTarget, k)
    this.tunnel.visible = f.p < 0.98
    this.tunnel.position.z = -TUNNEL.travel * f.stream
    // posisi bokeh: x = -2.2 + sin(0.3 t) * 0.2, y = -0.87 + cos(0.24 t) * 0.2
    this.bokeh.position.x = -2.2 + Math.sin(0.3 * time) * 0.2
    this.bokeh.position.y = -0.87 + Math.cos(0.24 * time) * 0.2
    this.sim.update(performance.now(), input.position01)
  }
}

/** Bake Blender pakai UV glTF (origin kiri atas): jangan di-flip. */
function noFlip(tex) {
  if (tex.flipY) {
    tex.flipY = false
    tex.needsUpdate = true
  }
  return tex
}
