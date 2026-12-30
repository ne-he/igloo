"""Bentuk hamparan salju lembah igloo (28 Des 2026), numpy murni, deterministik.

Menggantikan 13 salinan mesh tanah 24 x 24 m yang ditumpuk (tepi antar potongan kelihatan terpotong saat intro dan
saat kamera mundur). Sekarang satu fungsi tinggi untuk seluruh lembah, dipakai build_snowfield.py (bake Cycles) dan
build_snowmesh.py (tinggi vertex untuk web), jadi bake dan mesh selalu cocok.

Di r < 3.1 hasilnya persis ground_height() lama, jadi kaki igloo dan terowongan tetap duduk pas.
Koordinat three: x ke kanan, z ke arah penonton. A = dari igloo ke kamera istirahat, B = ke kanan layar.
"""
import os
import re

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))


def load_valley():
    """Fungsi noise + ground_height dari build_valley.py tanpa bpy dan tanpa menjalankan main()-nya."""
    src = open(os.path.join(HERE, 'build_valley.py'), encoding='utf-8').read()
    src = re.sub(r'^main\(\)\s*$', 'pass', src, flags=re.M)
    src = re.sub(r'^import bpy\s*$', 'bpy = None', src, flags=re.M)
    ns = {'__name__': 'build_valley', '__file__': os.path.join(HERE, 'build_valley.py')}
    exec(compile(src, 'build_valley.py', 'exec'), ns)
    return ns


V = load_valley()
gnoise, gfbm, ridged_mf, smoothstep = V['gnoise'], V['gfbm'], V['ridged_mf'], V['smoothstep']

# Gundukan di luar lembah lama (A, B, tinggi, sigma A, sigma B), komposisi mengikuti ref 03: punggung gelap di kanan
# depan dan kanan belakang, bukit landai di kiri, dataran terbuka di tengah ke arah kamera.
OUTER_FEATURES = [
    (10.4, 5.6, 1.15, 1.3, 1.9),    # punggung kanan depan (pojok kanan bawah layar istirahat)
    (12.6, -6.6, 0.95, 1.6, 2.0),   # kiri depan
    (2.5, 11.5, 1.50, 2.6, 2.2),    # punggung kanan
    (-7.5, 12.0, 1.90, 2.8, 3.2),   # kanan belakang
    (-1.5, -11.5, 1.45, 3.0, 2.6),  # kiri
    (-12.5, -7.0, 1.70, 3.0, 4.0),  # kiri belakang
    (-15.0, 3.0, 1.10, 2.6, 5.0),   # belakang igloo
    (20.0, 12.5, 1.6, 4.0, 3.4), (21.0, -13.0, 1.7, 4.0, 3.6),  # pinggir koridor saat kamera mundur
    (34.0, 19.0, 2.2, 6.0, 5.0), (36.0, -21.0, 2.4, 6.5, 5.5),
]


def _hash2(ix, iy, seed):
    a = np.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453
    b = np.sin(ix * 269.5 + iy * 183.3 + seed * 31.9) * 28001.8384
    return a - np.floor(a), b - np.floor(b)


def worley(x, z, seed):
    """Jarak ke titik sel terdekat dan angka acak sel itu (0..1)."""
    ix, iz = np.floor(x), np.floor(z)
    best = np.full(x.shape, 9.0)
    rnd = np.zeros(x.shape)
    for dx in (-1, 0, 1):
        for dz in (-1, 0, 1):
            hx, hz = _hash2(ix + dx, iz + dz, seed)
            d = np.hypot(ix + dx + 0.15 + 0.7 * hx - x, iz + dz + 0.15 + 0.7 * hz - z)
            m = d < best
            best = np.where(m, d, best)
            rnd = np.where(m, np.mod(hx * 7.31 + hz * 3.17, 1.0), rnd)
    return best, rnd


def cam_axes(x, z):
    ca, sr = V['CAM_TOWARD'], V['SCREEN_RIGHT']
    return x * ca[0] + z * ca[1], x * sr[0] + z * sr[1]


def snow_height(x, z):
    """Tinggi (m) dan masker batu 0..1."""
    A, B = cam_axes(x, z)
    r = np.hypot(x, z)
    near = V['ground_height'](x, z)

    warp = gfbm(x * 0.07 + 3.0, z * 0.07, 3, 21.0) * 6.0
    # koridor pandang kamera (igloo -> kamera, melebar): rendah dan tenang supaya igloo tidak pernah tertutup
    open_ = np.exp(-((B / (3.2 + 0.30 * np.maximum(A, 0.0))) ** 2)) * smoothstep(5.0, 8.0, A)
    out = -0.95 + gfbm(x / 19.0, z / 19.0, 4, 22.0) * 1.9
    out += (ridged_mf((x + warp) / 11.0, (z + warp * 0.4) / 4.6, 4, 23.0) - 0.4) * 0.95
    for a0, b0, amp, sa, sb in OUTER_FEATURES:
        out += amp * np.exp(-((A - a0) ** 2 / (2 * sa * sa) + (B - b0) ** 2 / (2 * sb * sb)))
    out = out * (1 - 0.72 * open_) - 0.72 * open_ * 1.05
    w = smoothstep(7.0, 12.5, r)
    h = near + (out - near) * w

    # ---- kerak salju: gumpalan membulat dengan celah tajam, kuat di gundukan, tenang di dataran ----
    away = smoothstep(3.1, 5.6, r)  # kaki igloo (r 2.6) dan mulut terowongan tetap di dataran rata
    mound = np.clip((h + 0.75) / 1.1, 0, 1)
    # tidak semua permukaan sama kasarnya: ada hamparan yang disapu angin sampai licin, ada yang kerak pecah
    swept = 0.22 + 0.78 * smoothstep(-0.10, 0.16, gfbm(x * 0.13 + 4.0, z * 0.13 - 2.0, 3, 30.0))
    rough = (0.24 + 0.66 * mound) * (1 - 0.35 * open_) * swept
    w1 = gfbm(x * 0.5, z * 0.5, 3, 31.0) * 1.4
    lumps = 1 - ridged_mf(x * 0.62 + w1, z * 0.62 - w1 * 0.6, 5, 32.0, gain=1.6)
    crust = 1 - ridged_mf(x * 2.1 + w1 * 1.7, z * 2.1 + w1, 4, 33.0, gain=1.5)
    h = h + away * rough * ((lumps - 0.55) * 0.34 + (crust - 0.55) * 0.075)
    # sastrugi: guratan angin memanjang searah angin (1, 0, 1) di dataran
    u, v = (x + z) * 0.7071, (z - x) * 0.7071
    sas = ridged_mf(u * 0.20 + w1 * 0.2, v * 1.05 + w1 * 0.5, 4, 34.0)
    h = h + away * (1 - 0.65 * mound) * (sas - 0.4) * 0.12 * (1.25 - 0.6 * swept)
    # butir terbesar yang masih ketangkap grid bake (sisanya tekstur detail di shader)
    h = h + away * gfbm(x * 7.0, z * 7.0, 3, 35.0) * 0.022 * (0.4 + 0.6 * rough)

    # ---- batu: menyembul berkelompok di punggung, tertutup salju di bagian datar (albedo diatur di bake) ----
    patch = smoothstep(0.06, 0.24, gfbm(x * 0.16 + 9.0, z * 0.16, 3, 41.0)) * smoothstep(0.3, 0.8, mound)
    patch = patch * (1 - 0.6 * smoothstep(3.0, 6.0, A))  # latar depan: kerikil saja, bongkah menutupi pandangan
    rock = np.zeros_like(h)
    for k, (f, amp, keep) in enumerate(((0.75, 0.34, 0.4), (1.9, 0.15, 0.5), (4.6, 0.055, 0.5))):
        d, rnd = worley(x * f + w1 * 0.4, z * f, 42.0 + k)
        size = 0.30 + 0.30 * np.mod(rnd * 5.7, 1.0)
        body = np.clip(1 - d / size, 0, 1) ** 0.55 * (rnd > 1 - keep)
        chip = 1 + 0.45 * gfbm(x * f * 3.1, z * f * 3.1, 3, 45.0 + k)
        rock = np.maximum(rock, body * chip * amp * patch * away)
    h = h + rock

    # ---- garis pandang: dari kamera istirahat (A 19.7, tinggi 2.65) seluruh kaki igloo harus kelihatan ----
    # tinggi di antara kamera dan igloo dijepit halus sedikit di bawah garis lurus ke kaki bata terdepan
    line = -0.62 + np.clip(A - 2.2, 0, None) * (3.2 / 17.5)
    half = 3.1 * (1 - np.clip(A, 0, 19) / 19.7)  # setengah lebar igloo di sepanjang kerucut pandang
    inside = (1 - smoothstep(half, half + 1.9, np.abs(B))) * smoothstep(2.4, 3.6, A)
    over = np.logaddexp(0.0, (h - line) / 0.10) * 0.10  # softplus: tidak ada bibir datar di tempat terpotong
    h = h - inside * over * 0.94
    return h, np.clip(rock / 0.09, 0, 1) * (1 - inside * 0.8)
