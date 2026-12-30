"""Tekstur detail batu salju / es untuk bata igloo dan cincin portal (30 Des 2026).

Pakai:  python tools/textures/gen_ice_detail.py [--preview FILE]

Bake bata cuma 2048 untuk 70 bata x 6 muka, jadi dari dekat permukaannya licin seperti lilin. Dua tekstur ubin ini
dipasang triplanar di shader (src/glsl/iceDetail.js) di atas bake: bake memberi cahaya, ubin memberi permukaan.
  ice_detail.webp 1024 : RG = kemiringan permukaan (0.5 netral), B = cekungan (gelap) / tonjolan (terang)
  ice_veins.webp  512  : R = retakan di dalam es, G = bercak es jernih (sisanya salju padat), B = salju tabur
Semua bisa diulang tanpa sambungan. Tinggi disusun seperti batu salju sungguhan: lapisan salju yang memadat (mendatar),
goresan pahat (miring, satu bibir tajam), lubang udara yang rontok bergerombol, lalu butiran.
"""
import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
TEX = os.path.abspath(os.path.join(HERE, '..', '..', 'public', 'assets', 'textures'))
N = 1024


def noise(n, cells, seed, sy=1):
    """Value noise ubin (cells petak mendatar, cells * sy petak tegak), 0..1."""
    r = np.random.default_rng(seed)
    cy = max(1, int(round(cells * sy)))
    g = r.random((cy, cells))
    y, x = np.meshgrid(np.arange(n) / n * cy, np.arange(n) / n * cells, indexing='ij')
    iy, ix = y.astype(int), x.astype(int)
    fy, fx = y - iy, x - ix
    fy, fx = fy * fy * fy * (fy * (fy * 6 - 15) + 10), fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    a = g[iy % cy, ix % cells] * (1 - fx) + g[iy % cy, (ix + 1) % cells] * fx
    b = g[(iy + 1) % cy, ix % cells] * (1 - fx) + g[(iy + 1) % cy, (ix + 1) % cells] * fx
    return a * (1 - fy) + b * fy


def fbm(n, cells, seed, octaves=5, gain=0.5, sy=1):
    v, amp, tot = 0, 1.0, 0
    for o in range(octaves):
        v = v + noise(n, cells * 2 ** o, seed + o * 17, sy) * amp
        tot += amp
        amp *= gain
    return v / tot


def sample(img, x, y):
    """Bilinear ubin, x y dalam piksel."""
    n = img.shape[0]
    ix, iy = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = x - ix, y - iy
    g = lambda j, i: img[j % n, i % n]
    return (g(iy, ix) * (1 - fx) + g(iy, ix + 1) * fx) * (1 - fy) + (g(iy + 1, ix) * (1 - fx) + g(iy + 1, ix + 1) * fx) * fy


def step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def tree(count, seed):
    """Titik acak + salinannya di 8 ubin tetangga, supaya jarak sel menyambung di tepi."""
    p = np.random.default_rng(seed).random((count, 2))
    off = [(i, j) for i in (-1, 0, 1) for j in (-1, 0, 1)]
    return cKDTree(np.concatenate([p + o for o in off])), count


def cells(n, count, seed, warp=0.0, wcells=6, k=2):
    y, x = np.meshgrid((np.arange(n) + 0.5) / n, (np.arange(n) + 0.5) / n, indexing='ij')
    if warp:
        x = x + (fbm(n, wcells, seed + 5, 4) - 0.5) * warp
        y = y + (fbm(n, wcells, seed + 9, 4) - 0.5) * warp
    t, c = tree(count, seed)
    d, i = t.query(np.stack([x.ravel(), y.ravel()], -1), k=k, workers=4)
    return d.reshape(n, n, k), (i % c).reshape(n, n, k)


def strokes(n, count, seed):
    """Goresan pahat: alur panjang miring dengan satu bibir tajam. Dicap satu per satu dengan indeks melingkar."""
    r = np.random.default_rng(seed)
    out = np.zeros((n, n))
    for _ in range(count):
        L, W = r.uniform(0.05, 0.17) * n, r.uniform(0.006, 0.017) * n
        ang = np.radians(r.normal(-24, 9))
        cx, cy = r.random(2) * n
        R = int(L + 4)
        yy, xx = np.meshgrid(np.arange(-R, R), np.arange(-R, R), indexing='ij')
        u = xx * np.cos(ang) + yy * np.sin(ang)
        v = -xx * np.sin(ang) + yy * np.cos(ang) + 0.0009 * u * u * r.uniform(-1, 1) / (n / 1024)
        env = np.clip(1 - (u / L) ** 2, 0, 1) ** 0.7
        q = v / (W * (0.55 + 0.45 * env))
        # satu sisi landai, sisi lain tegak lalu ada gundukan kecil serpihan salju
        prof = np.where(q < 0, np.clip(1 + q / 1.9, 0, 1), np.clip(1 - q / 0.45, 0, 1)) - 0.35 * np.exp(-((q - 0.75) / 0.35) ** 2)
        iy, ix = (yy + int(cy)) % n, (xx + int(cx)) % n
        out[iy, ix] -= prof * env * r.uniform(0.3, 0.9)
    return out


def build():
    # lapisan salju: garis mendatar yang bergelombang, tebalnya tidak sama
    warp = (fbm(N, 3, 1, 4) - 0.5) * 95 + (fbm(N, 14, 2, 3) - 0.5) * 12
    prof = np.zeros(N)
    r = np.random.default_rng(4)
    edges = np.sort(r.random(17))
    for k, e in enumerate(edges):
        d = ((np.arange(N) / N - e + 0.5) % 1) - 0.5
        prof += np.where(d > 0, np.exp(-d * 60), -0.6 * np.exp(d * 150)) * r.uniform(0.3, 1.0)
    y, x = np.meshgrid(np.arange(N), np.arange(N), indexing='ij')
    strata = sample(np.repeat(prof[:, None], N, 1), x, y + warp) * step(0.32, 0.62, fbm(N, 5, 6, 3))

    # rontok: lubang bulat tak beraturan, bergerombol
    d, i = cells(N, 900, 21, 0.03, 12)
    rad = np.random.default_rng(22).random(900) ** 2.2 * 0.021 + 0.002
    cluster = step(0.50, 0.68, fbm(N, 5, 23, 4))
    pits = np.clip(1 - d[..., 0] / (rad[i[..., 0]] * (0.35 + 0.9 * cluster) + 1e-5), 0, 1) ** 0.55
    # gumpalan: salju padat yang pecah jadi bongkah kecil
    d2, i2 = cells(N, 260, 31, 0.06, 10)
    clump = np.clip((d2[..., 1] - d2[..., 0]) * 34, 0, 1) ** 0.6
    ctone = np.random.default_rng(32).random(260)[i2[..., 0]]
    crumble = (clump * (0.6 + 0.8 * ctone)) * step(0.52, 0.66, fbm(N, 4, 33, 4))

    big = fbm(N, 5, 41, 6, 0.55)
    grain = fbm(N, 150, 51, 3, 0.75)
    speck = noise(N, 340, 52)
    gouge = strokes(N, 95, 61)
    h = big * 34 + strata * 5.5 + gouge * 7.0 - pits * 7.5 + crumble * 4.5 + grain * 3.6 + speck * 1.1

    # kerak keras: sebagian permukaan terangkat rata (es yang mencair lalu beku lagi), tepinya pecah tajam
    crust = step(0.0, 0.018, fbm(N, 6, 71, 6, 0.55) - 0.53)
    h = h + crust * 4.5 - crust * (grain - 0.5) * 2.2
    return h, crust


def slopes(h):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5
    return dx, dy


def wrap_blur(a, s):
    return gaussian_filter(a, s, mode='wrap')


def veins(n=512):
    d, _ = cells(n, 26, 81, 0.16, 5)
    e = d[..., 1] - d[..., 0]
    main = np.clip(1 - e / 0.0075, 0, 1) * step(0.40, 0.60, fbm(n, 4, 82, 3))
    d, _ = cells(n, 130, 91, 0.12, 9)
    e = d[..., 1] - d[..., 0]
    fine = np.clip(1 - e / 0.0045, 0, 1) * step(0.55, 0.70, fbm(n, 5, 92, 3)) * 0.6
    crack = np.clip(np.maximum(main, fine) + wrap_blur(main, 3.0) * 0.5, 0, 1)
    icy = step(0.47, 0.60, fbm(n, 3, 95, 6, 0.55))
    snow = fbm(n, 9, 97, 5, 0.6)
    return crack, icy, (snow - snow.min()) / (snow.max() - snow.min())


def main():
    h, crust = build()
    dx, dy = slopes(h)
    k = 0.5 / np.percentile(np.abs(np.concatenate([dx.ravel(), dy.ravel()])), 99.3)
    cav = np.clip(0.5 + (h - wrap_blur(h, 5)) / 16 + (h - wrap_blur(h, 22)) / 46, 0, 1)
    rgb = np.stack([np.clip(0.5 + dx * k, 0, 1), np.clip(0.5 + dy * k, 0, 1), cav], -1)
    out = os.path.join(TEX, 'ice_detail.webp')
    Image.fromarray((rgb * 255 + 0.5).astype(np.uint8)).save(out, quality=84, method=6)
    c, i, s = veins()
    out2 = os.path.join(TEX, 'ice_veins.webp')
    Image.fromarray((np.stack([c, i, s], -1) * 255 + 0.5).astype(np.uint8)).save(out2, quality=82, method=6)
    for f in (out, out2):
        print(os.path.basename(f), os.path.getsize(f) // 1024, 'KB')
    print('rata2', rgb.reshape(-1, 3).mean(0).round(3), 'std', rgb.reshape(-1, 3).std(0).round(3))
    if '--preview' in sys.argv:
        L = np.array([-0.55, -0.62, 0.56])
        n = np.stack([-dx * k * 2.4, -dy * k * 2.4, np.ones_like(dx)], -1)
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        s = np.clip(0.30 + 0.62 * np.clip(n @ L, 0, 1), 0, 1) * (0.75 + 0.5 * cav)
        s = np.concatenate([s, np.repeat(np.repeat(c * 0.6 + i * 0.3, 2, 0), 2, 1)], 1)
        Image.fromarray((np.clip(s, 0, 1) * 255).astype(np.uint8)).save(sys.argv[sys.argv.index('--preview') + 1])


if __name__ == '__main__':
    main()
