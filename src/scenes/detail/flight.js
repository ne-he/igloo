import { clamp, fit, lerp, smoothstep } from '../../engine/math.js'

// Penerbangan masuk ke dalam kristal (30 Des 2026, pengganti lebur + distorsi). Satu angka p (0 = di luar, 1 = di
// dalam) menggerakkan dua kamera sekaligus: kamera scene kristal menembus muka es, kamera scene detail melaju ke objek.
// Fungsi murni: tutup = p yang sama diputar mundur, dan semua kurvanya dites di tests/flight.test.js.
//   0.00 .. 0.07  ancang-ancang, kamera mundur sedikit
//   0.07 .. 0.20  garis retak menyala dari titik tengah, isi es berganti ke ruang dalam (objeknya tetap di tempat)
//   0.20 .. 0.62  kulit es terbuka jadi keping, kamera lewat di antaranya
//   0.64          kamera sudah di dalam (scene kristal berhenti dirender)
//   sampai 1.00   melewati serpihan di ruang dalam, melambat di depan objek
export const FLIGHT = {
  in: 2.3, // detik buka
  out: 1.7, // detik tutup
  pass: 0.64,
  start: 5, // jarak kamera ke pusat kristal saat diam (CrystalsScene)
  near: 2.5, // jarak akhir kamera ke objek di scene detail
  pull: 0.16, // mundur ancang-ancang
  panelAt: 0.7, // p saat panel teks mulai muncul
}

const ease = (x) => x * x * (3 - 2 * x)

/** Jarak kamera scene kristal ke pusat kristal. */
export function crystalDistance(p) {
  const s = clamp(fit(p, 0.05, FLIGHT.pass, 0, 1), 0, 1)
  return FLIGHT.start + FLIGHT.pull * Math.sin(Math.PI * clamp(p / 0.22, 0, 1)) - FLIGHT.start * ease(s)
}

/**
 * @param {number} p 0..1
 * @param {number} ratio ukuran objek di scene detail dibagi ukurannya di dalam kristal. Di awal jarak kamera detail
 *   = ratio x jarak kamera kristal, jadi objek yang terlihat lewat retakan persis sebesar yang tadi terlihat di es.
 */
export function flightState(p, ratio = 1.5) {
  p = clamp(p, 0, 1)
  const dist = crystalDistance(p)
  const matched = ratio * dist
  const arrive = FLIGHT.near + (ratio * FLIGHT.start - FLIGHT.near) * Math.pow(1 - p, 1.8)
  const x = clamp(fit(p, 0.2, 0.62, 0, 1), 0, 1)
  const crack = smoothstep(0.07, 0.2, p)
  return {
    p,
    dist,
    detailZ: lerp(matched, arrive, smoothstep(0.1, 0.34, p)),
    settle: smoothstep(0.2, 1, p), // posisi dan putaran objek: dari yang di es ke komposisi panel
    crack,
    open: 1 - Math.pow(1 - x, 1.7),
    glow: crack * (1 - smoothstep(0.18, 0.28, p)),
    inside: smoothstep(0.05, 0.22, p),
    warp: Math.sin(Math.PI * clamp(fit(p, 0.16, 0.86, 0, 1), 0, 1)) ** 2,
    covered: p > 0.48 && p < FLIGHT.pass, // kulit kristal menutup seluruh layar, latar scene kristal tidak terlihat
    // 1 = tiga pass sekaligus, resolusi boleh turun. Scene detail sudah turun sejak awal: ia baru terlihat lewat es.
    load: smoothstep(0.2, 0.32, p) * (1 - smoothstep(0.56, 0.66, p)),
    loadDetail: 1 - smoothstep(0.56, 0.66, p),
    dp: p >= FLIGHT.pass ? 1 : p / FLIGHT.pass, // uDetailProgress: tepat 1 = scene kristal tidak dirender
    dp2: smoothstep(0.5, 1, p),
    stream: Math.pow(1 - p, 1.2), // serpihan di ruang dalam: 1 = masih jauh di depan, 0 = sudah di belakang kamera
  }
}
