import { clamp } from './math.js'

// Beban transisi (28 Des 2026). Di laptop Iris Xe 1080p scene diam menahan 60 fps, tapi transisi jatuh ke 42 fps
// karena dua scene dirender di frame yang sama (kristal malah tiga kali: igloo + pass A + pass B). Selama transisi
// gambar sudah buram oleh chromatic aberration dan ice cut, jadi resolusi scene boleh turun tanpa kelihatan.

/** Pengurangan skala sisi layar di puncak transisi: 0.28 = scene dirender di 0.72 lebar x 0.72 tinggi. */
export const TRANSITION_SCALE_DROP = 0.28
/** Sama, di puncak penerbangan masuk ke kristal (detail/flight.js): scene detail + dua pass es di frame yang sama. */
export const FLIGHT_SCALE_DROP = 0.3
const RAMP = 0.12 // porsi transisi untuk turun dan naik lagi (halus, tidak ada lompatan ketajaman)

const smooth = (t) => t * t * (3 - 2 * t)

/** 0 = diam, 1 = beban penuh. t = progres transisi 0..1 (Scroll state.transition). */
export function transitionLoad(t) {
  if (!(t > 0) || t >= 1) return 0
  return smooth(clamp(t / RAMP, 0, 1)) * smooth(clamp((1 - t) / RAMP, 0, 1))
}
