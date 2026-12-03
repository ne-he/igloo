import { Engine } from './engine/Engine.js'
import { SECTIONS } from './scenes/sections.js'
import { IglooScene } from './scenes/igloo/IglooScene.js'
import { CrystalsScene } from './scenes/crystals/CrystalsScene.js'
import { EntryScene } from './scenes/entry/EntryScene.js'
import { UIScene } from './scenes/ui/UIScene.js'
import { IntroTimeline, shouldSkipIntro } from './intro/IntroTimeline.js'
import { DetailScene } from './scenes/detail/DetailScene.js'
import { DetailPanel } from './scenes/detail/DetailPanel.js'
import { DetailController } from './scenes/detail/DetailController.js'
import { Router } from './router/Router.js'
import { bus } from './engine/Bus.js'
import { LoaderProgress } from './engine/LoaderProgress.js'
import { AudioManager } from './audio/Audio.js'
import content from './content/content.js'
import { installAssetVersion } from './engine/assetVersion.js'
import { MsdfFont } from './text/MsdfFont.js'

const IGLOO_REST_N = 0.658 // progress igloo 0.495
// Font judul + label panel detail (Michroma, 3 Des 2026). Cuma dipakai panel, jadi diunduh di tahap kedua.
const DISPLAY_FONT_URL = '/assets/fonts/michroma-msdf'
// Muat bertahap: precompile scene yang ditunda baru mulai saat intro sampai detik ini (igloo sudah selesai
// terbangun di layar, sisa intro tinggal kamera turun pelan, jadi jeda compile tidak merusak momen utama)
const REST_UPLOAD_AT = 3

// bundle selesai diunduh, di-parse dan dievaluasi (fase muat diukur tools/verify/load_phases.py)
performance.mark?.('boot:start')
// Versi aset dipasang sebelum apa pun dimuat (LoaderProgress membungkus fetch yang sudah berversi)
installAssetVersion()

const loaderEl = document.getElementById('loader')
// Loader dekripsi nama dipasang paling awal supaya semua muatan aset ikut terhitung
const loader = new LoaderProgress(loaderEl)

async function boot() {
  const engine = new Engine(document.getElementById('app'), SECTIONS)
  const byKey = Object.fromEntries(SECTIONS.map((s) => [s.key, s]))
  const igloo = engine.addScene(new IglooScene(byKey.igloo))
  const crystals = engine.addScene(new CrystalsScene(byKey.crystals))
  const entry = engine.addScene(new EntryScene(byKey.entry))
  // Scene UI ortho (logo, copyright, hint, sound), dirender setelah composite sebelum bloom.
  const ui = engine.setUI(new UIScene())
  // Scene detail proyek (M6): render target sendiri, dicampur composite lewat uDetailProgress.
  const detail = engine.setDetail(new DetailScene())

  if (import.meta.env.DEV) {
    const { installDebugHandle } = await import('./debug/handle.js')
    installDebugHandle(engine)
  }

  // Muat bertahap (2 Des 2026, permintaan Nehemiah: loader jangan lama). Dengan intro, loader cuma menunggu igloo
  // + UI. Kristal, partikel, dan detail diunduh dan di-precompile selama intro (scroll memang dikunci sampai
  // detik 5, dan dibuka setelah semuanya siap). Deep link dan ?nointro tetap memuat semuanya dulu.
  const skip = shouldSkipIntro()
  // ?eager = muat semuanya dulu seperti sebelum Des 2026 (pembanding untuk tools/verify/load_phases.py)
  const eager = skip || new URLSearchParams(window.location.search).has('eager')
  await engine.init({ defer: eager ? [] : [crystals, entry, detail] })
  performance.mark?.('boot:init')

  // Panel teks proyek hidup di scene UI (tidak kena transisi), memakai font UI (badan), Michroma (judul + label)
  // dan sim mouse detail.
  // Router mikro (blueprint 6.6): '/' dan '/portfolio/:slug'. Deep link membuka detail langsung (intro sudah
  // dilewati shouldSkipIntro). Butuh scene detail dan kristal, jadi dipasang setelah keduanya siap.
  let displayFont = null
  const loadDisplayFont = () => (displayFont ??= MsdfFont.load(DISPLAY_FONT_URL))
  const setupDetail = async () => {
    const display = await loadDisplayFont()
    // atlas diunggah sekarang, bukan saat detail pertama dibuka
    engine.renderer.initTexture(display.texture)
    const panel = new DetailPanel(ui.font, detail.sim.uniform, engine.globals, engine, display)
    ui.add(panel)
    panel.resize(engine.container.clientWidth, engine.container.clientHeight)
    await panel.compile(engine.renderer, ui.camera, ui)
    const controller = (engine.detailController = new DetailController({ engine, crystals, detail, panel }))
    bus.on('prerender', ({ ratio }) => controller.update(ratio))
    const router = (engine.router = new Router({
      history: window.history,
      location: window.location,
      events: window,
      base: import.meta.env.BASE_URL || '/',
      slugs: content.projects.map((p) => p.slug),
      canEnterProject: () => controller.canEnterProject(),
      onRoute: (route, info) => controller.route(route, info),
    }))
    controller.router = router
    return router
  }

  engine.scroll.setN(IGLOO_REST_N)
  // Intro igloo (blueprint 6.5): scroll dikunci sampai detik 5. Deep link dan ?nointro (dev) langsung ke state akhir.
  const intro = (engine.intro = new IntroTimeline(engine, igloo))
  if (!skip) intro.prepare() // state detik 0 sudah terpasang sebelum frame pertama, tidak ada kedip dunia penuh
  // Audio (M8): mute sampai gesture pertama + tombol Sound On. File diunduh di belakang setelah loader hilang.
  const audio = (engine.audio = new AudioManager(engine))

  if (skip) {
    // semua scene sudah siap: router jalan sebelum frame pertama (ticker baru berdetak di rAF berikutnya)
    const router = await setupDetail()
    engine.start()
    loader.finish(loaderEl)
    setTimeout(() => audio.prefetch(), 1500)
    intro.skip()
    router.start()
    return
  }

  // Tahap kedua dimulai sesudah loader.finish() (hitungan progress loader sudah dilepas, jadi unduhan ini tidak
  // menarik mundur angka loader). Gagal di sini dilempar ke boot().catch seperti gagal muat biasa.
  let rest
  intro.gate = new Promise((resolve, reject) => (rest = { resolve, reject }))
  engine.start()
  // Loader menahan nama utuh sebentar sebelum pudar: intro baru diputar saat pudar dimulai (detik 0 tidak
  // habis di balik loader). Kalau intro sudah diselesaikan duluan (handle debug), jangan diputar ulang.
  const fading = loader.finish(loaderEl)
  // diunduh sejajar dengan scene tahap kedua, gagalnya dilempar lagi saat setupDetail menunggu
  loadDisplayFont().catch(() => {})
  setTimeout(() => audio.prefetch(), 1500)
  fading.then(() => intro.running && intro.play())
  const introAt = (t) =>
    new Promise((resolve) => {
      const check = () => (!intro.running || intro.timeline.time() >= t ? resolve() : requestAnimationFrame(check))
      fading.then(check)
    })
  await engine.initRest({ beforeUpload: () => introAt(REST_UPLOAD_AT) }).catch((err) => {
    rest.reject(err)
    throw err
  })
  const router = await setupDetail()
  router.start()
  performance.mark?.('boot:ready')
  rest.resolve()
}

// Gagal boot (WebGL2 tidak ada / dimatikan, GPU diblokir, aset gagal): jangan tinggalkan layar kosong atau
// pesan teknis. Tampilkan pesan ramah + tombol ke profil ringkas tanpa 3D, lalu pindah otomatis ke sana.
boot().catch((err) => {
  console.error(err)
  loader.stop()
  const quick = '/quick.html?from=no3d'
  const box = document.createElement('div')
  box.id = 'loader-fail'
  const msg = document.createElement('p')
  msg.textContent = 'The 3D view could not start in this browser. Opening the quick profile instead.'
  const link = document.createElement('a')
  link.href = quick
  link.textContent = 'OPEN THE QUICK PROFILE'
  box.append(msg, link)
  loaderEl.removeAttribute('aria-hidden')
  loaderEl.classList.remove('hidden')
  loaderEl.replaceChildren(box)
  setTimeout(() => window.location.assign(quick), 5000)
})
