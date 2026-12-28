// Ritme putar bentuk partikel di ruang kontak (logika murni, dites di tests/entry_spin.test.js).
// Dulu uRotation turun rata 0.75 rad/s sejak scene dimuat, jadi saat pengunjung sampai di ruang kebetulan yang
// menghadap kamera adalah punggung logo (NW terbaca cermin). Sekarang bentuk menunggu di pov kanan selama kamera
// masih turun, baru berputar masuk dan menghadap depan. Putarannya melambat di depan dan menyusul di belakang,
// jadi sisi yang terbaca lebih lama terlihat.

export const FRONT = 1.5 * Math.PI // uRotation saat muka bentuk tepat menghadap kamera
export const SPIN = {
  speed: 0.75, // rad/s rata-rata (data asli igloo)
  dwell: 0.4, // 0 = putaran rata, 0.4 = 0.45 rad/s di depan dan 1.05 rad/s di belakang
  frontDelay: 1.4, // detik dari ganti link sampai menghadap depan (permintaan 24 Okt 2026)
  arriveDelay: 1.1, // detik dari kamera sampai di ruang sampai menghadap depan
  arriveAt: 0.76, // progress istirahat ruang (sections.js finalAutocenter)
}

/** Kecepatan putar (rad/s, positif) di sudut uRotation tertentu. */
export function spinRate(rotation) {
  return SPIN.speed * (1 - SPIN.dwell * Math.cos(rotation - FRONT))
}

/** Sudut awal supaya bentuk menghadap depan tepat `seconds` detik kemudian (uRotation selalu turun). */
export function startAngle(seconds, step = 1 / 240) {
  let r = FRONT
  for (let t = 0; t < seconds; t += step) r += spinRate(r) * Math.min(step, seconds - t)
  return r
}

/** Sudut `t` detik sesudah berangkat dari `from`. */
export function angleAfter(from, t, step = 1 / 240) {
  let r = from
  for (let s = 0; s < t; s += step) r -= spinRate(r) * Math.min(step, t - s)
  return r
}

/** 0 = kamera belum sampai (bentuk menunggu), 1 = sudah di titik istirahat ruang. p = progress kamera. */
export function arrival(p) {
  const x = Math.min(1, Math.max(0, (Math.abs(p - SPIN.arriveAt) - 0.04) / 0.1))
  return 1 - x * x * (3 - 2 * x)
}
