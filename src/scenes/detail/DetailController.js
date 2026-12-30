import gsap from 'gsap'
import { bus } from '../../engine/Bus.js'
import { fit, mod } from '../../engine/math.js'
import { crystalCenter } from '../sections.js'
import { projectPath, HOME } from '../../router/Router.js'
import { audio, SOUNDS } from './audio.js'
import content from '../../content/content.js'
import { FLIGHT, flightState } from './flight.js'

// Orkestrasi buka/tutup detail proyek. 30 Des 2026: dulu dua gambar dilebur dengan distorsi (cara igloo), sekarang
// kristalnya pecah dan kamera masuk ke dalamnya. Semua gerak dari satu angka this.fly.p (flight.js):
//  buka : scroll dipusatkan ke kristal (durasi expo.out(fit(jarak, 0, 0.2, 0.05, 1)) * 1.5), a = setengahnya,
//         p 0 -> 1 mulai di a selama FLIGHT.in, panel teks di p = FLIGHT.panelAt, navigasi dibuka lagi di p = 1.
//  tutup: p diputar mundur selama FLIGHT.out, kristal merapat lagi, scroll aktif sesudah utuh.
//  deep link: langsung p = 1. prefers-reduced-motion: tanpa terbang, lebur singkat (fade).
export const DETAIL_FADE = 0.45 // detik lebur untuk prefers-reduced-motion

const expoOut = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x))

export class DetailController {
  /**
   * @param {object} o
   * @param {import('../../engine/Engine.js').Engine} o.engine
   * @param {import('../crystals/CrystalsScene.js').CrystalsScene} o.crystals
   * @param {import('./DetailScene.js').DetailScene} o.detail
   * @param {import('./DetailPanel.js').DetailPanel} o.panel
   */
  constructor({ engine, crystals, detail, panel }) {
    this.engine = engine
    this.crystals = crystals
    this.detail = detail
    this.panel = panel
    this.router = null // dipasang main.js sesudah Router dibuat
    this.u = engine.composite.uniforms
    this.state = 'closed' // closed | opening | open | closing
    this.index = -1
    this.slug = null
    this.tl = null
    this.fly = { p: 0, fade: 0 }
    this._mqReduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

    bus.on('crystal_click', ({ index }) => this.requestOpen(index))
    bus.on('detail_close', () => this.requestClose())
    bus.on('keydown', (e) => {
      if (e.key === 'Escape') this.requestClose()
    })
  }

  /** Router: rute proyek hanya boleh kalau scene kristal sedang terlihat dan detail tertutup. */
  canEnterProject() {
    return this.crystals.active && this.state === 'closed'
  }

  /** Handler onRoute Router. */
  route(route, { first }) {
    if (route.name === 'project') this.open(route.slug, { instant: first })
    else if (!first) this.close()
  }

  requestOpen(index) {
    const p = content.projects[index]
    if (!p || !this.router || this.state !== 'closed') return false
    return this.router.go(projectPath(p.slug))
  }

  requestClose() {
    if (this.state !== 'open' || !this.router) return false
    return this.router.go(HOME.path)
  }

  _kill() {
    this.tl?.kill()
    this.tl = null
    gsap.killTweensOf(this.fly)
  }

  /** Terapkan this.fly.p ke kedua scene dan composite. */
  _applyFlight() {
    const u = this.u
    const s = flightState(this.fly.p, this.detail.scales[this.index])
    u.uDetailProgress.value = s.dp
    u.uDetailProgress2.value = s.dp2
    u.uDetailWarp.value = s.warp
    u.uDetailFade.value = 0
    this.detail.setFlight(s)
    this.crystals.setFlight(this.index, s.p > 0 ? s : null)
  }

  /** Versi tanpa gerak: detail sudah di posisi akhir, gambarnya dilebur. */
  _applyFade() {
    const u = this.u
    const f = this.fly.fade
    u.uDetailProgress.value = u.uDetailProgress2.value = u.uDetailFade.value = f
    u.uDetailWarp.value = 0
    this.detail.setFlight(flightState(1))
    this.crystals.setFlight(this.index, null)
  }

  open(slug, { instant = false } = {}) {
    const index = content.projects.findIndex((p) => p.slug === slug)
    if (index < 0) return false
    const e = this.engine
    const s = e.scroll
    // rute proyek ke proyek lain saat sudah terbuka (lewat history): ganti isi langsung
    if (this.state === 'open' && !instant) {
      this._setContent(index)
      this.detail.setProject(index)
      this.panel.show()
      return true
    }
    this._kill()
    this.index = index
    this.slug = slug
    s.enabled = false
    s.stopAutoCenter()
    const crystalsIndex = e.scenes.indexOf(this.crystals)
    const targetN = s.progressToN(crystalsIndex, crystalCenter(index))

    if (instant) {
      s.setN(targetN)
      this.crystals.camera.snap()
      this.crystals.detailIn(index, { instant: true })
      this.detail.begin(index, null)
      this.fly.p = 1
      this._applyFlight()
      this._setContent(index)
      this.panel.show()
      e.ui?.setDetailMode(true, { instant: true })
      this.state = 'open'
      return true
    }

    this.router?.block()
    this.state = 'opening'
    audio.play(SOUNDS.click)
    // pusatkan scroll ke kristal lewat jalur terpendek di loop scroll
    let dy = targetN - mod(s.y, s.total)
    dy = mod(dy + s.total / 2, s.total) - s.total / 2
    const section = s.sections[crystalsIndex]
    const dist = Math.abs(dy) / (section.height + 1) // satuan progress scene kristal
    const dur = expoOut(fit(dist, 0, 0.2, 0.05, 1)) * 1.5
    if (Math.abs(dy) > 1e-5) {
      const from = s.y
      s.centering = e._tween(from, from + dy, dur, (v) => {
        s.y = s.target1 = s.target2 = v
      }, () => {
        s.centering = null
      })
    }
    const a = dur * 0.5
    this.crystals.detailIn(index)
    this._setContent(index)
    this.panel.prime()
    const showPanel = () => {
      this.panel.show()
      e.ui?.setDetailMode(true)
      audio.play(SOUNDS.projectText)
    }
    const opened = () => {
      this.state = 'open'
      this.router?.unblock()
    }
    const tl = gsap.timeline()
    if (this._mqReduced?.matches) {
      tl.call(() => {
        audio.play(SOUNDS.enter)
        this.detail.begin(index, null)
      }, null, dur)
      tl.fromTo(this.fly, { p: 0, fade: 0 }, {
        fade: 1, duration: DETAIL_FADE, ease: 'none', immediateRender: false, onUpdate: () => this._applyFade(),
      }, dur)
      tl.call(() => {
        this.fly.p = 1
        this._applyFlight()
        showPanel()
      }, null, dur + DETAIL_FADE)
      tl.call(opened, null, dur + DETAIL_FADE + 0.4)
    } else {
      tl.call(() => {
        audio.play(SOUNDS.enter)
        this.detail.begin(index, this.crystals.flightSource(index))
      }, null, a)
      tl.fromTo(this.fly, { p: 0 }, {
        p: 1, duration: FLIGHT.in, ease: 'none', immediateRender: false, onUpdate: () => this._applyFlight(),
      }, a)
      tl.call(showPanel, null, a + FLIGHT.in * FLIGHT.panelAt)
      tl.call(opened, null, a + FLIGHT.in)
    }
    this.tl = tl
    return true
  }

  close({ instant = false } = {}) {
    if (this.state === 'closed') return false
    this._kill()
    const e = this.engine
    this.state = 'closing'
    audio.play(SOUNDS.leave)
    this.panel.hide()
    e.ui?.setDetailMode(false, { instant })
    const closed = () => {
      this.fly.p = this.fly.fade = 0
      this._applyFlight()
      this.crystals.detailOut()
      e.scroll.enabled = true
      // timer diam auto-center mulai dari sini, bukan dari input terakhir sebelum detail
      e.scroll.lastInputTime = e.ticker.time * 1000
      this.state = 'closed'
      this.index = -1
      this.slug = null
    }
    if (instant) {
      closed()
      return true
    }
    this.router?.block()
    const reduced = this._mqReduced?.matches
    const tl = gsap.timeline({
      onComplete: () => {
        closed()
        this.router?.unblock()
      },
    })
    if (reduced) {
      this.fly.fade = 1
      tl.to(this.fly, { fade: 0, duration: DETAIL_FADE, ease: 'none', onUpdate: () => this._applyFade() })
    } else {
      // sumber posisi dipasang ulang: deep link dan ganti proyek lewat history belum punya
      this.detail.source = this.crystals.flightSource(this.index)
      tl.to(this.fly, { p: 0, duration: FLIGHT.out * this.fly.p, ease: 'none', onUpdate: () => this._applyFlight() })
    }
    this.tl = tl
    return true
  }

  _setContent(index) {
    this.index = index
    this.slug = content.projects[index].slug
    this.panel.setProject(content.projects[index])
  }

  /** Dipanggil tiap frame sebelum render (main.js lewat bus 'prerender'): scroll panel. */
  update(ratio) {
    this.panel.update(ratio)
  }
}
