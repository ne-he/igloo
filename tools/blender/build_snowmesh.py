"""Data web untuk hamparan salju: tinggi vertex, tekstur butiran, dan konversi bake ke WebP.

Pakai (dari root projek, sesudah build_snowfield.py):
  python tools/blender/build_snowmesh.py [--only mesh,detail,bakes]

Output:
  public/assets/geometries/snowfield.bin   grid polar cincin x segmen (posisi dihitung ulang di src/scenes/igloo/
        snowGeometry.js, file ini cuma tinggi): 'SNW1', uint16 cincin, uint16 segmen, uint32 panjang gzip,
        lalu gzip(int16 selisih antar segmen, satuan 1/4096 m)
  public/assets/textures/snow_{inner,outer,contact,glow}.webp   bake Cycles
  public/assets/textures/snow_detail.webp   butiran salju berulang 4 x 4 m: RG = kemiringan, B = tinggi (data linear)
"""
import gzip
import os
import struct
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
sys.path.insert(0, HERE)
import snow_height as S  # noqa: E402

ARGS = sys.argv[1:]
ONLY = (ARGS[ARGS.index('--only') + 1] if '--only' in ARGS else 'mesh,detail,bakes').split(',')
TEX = os.path.join(ROOT, 'public', 'assets', 'textures')
SEGS = 352
R_NEAR = 64.0


def ring_radii():
    """Sama persis dengan ringRadii() di snowGeometry.js (dites silang di tests/snow_geometry.test.js)."""
    r = [0.35 + 0.44 * i for i in range(6)]  # dataran di bawah igloo: jarang
    while r[-1] < 14.0:
        r.append(r[-1] + 0.145)
    while r[-1] < R_NEAR:
        r.append(r[-1] * 1.034)
    r[-1] = R_NEAR
    return np.array(r)


def mesh():
    rr = ring_radii()
    a = np.arange(SEGS) / SEGS * 2 * np.pi
    x, z = np.cos(a)[None] * rr[:, None], np.sin(a)[None] * rr[:, None]
    # tinggi dirata-rata kecil di sekitar vertex (bukan satu titik) supaya grid jarang tidak menangkap derau
    h = np.zeros_like(x)
    cell = np.maximum(np.gradient(rr), rr * 2 * np.pi / SEGS)[:, None] * 0.28
    for dx, dz in ((0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)):
        h += S.snow_height(x + dx * cell, z + dz * cell)[0]
    q = np.round(h / 5 * 4096).astype(np.int32)  # h = jumlah 5 contoh
    d = q.copy()
    d[:, 1:] = q[:, 1:] - q[:, :-1]
    d[1:, 0] = q[1:, 0] - q[:-1, 0]
    comp = gzip.compress(d.astype('<i2').tobytes(), 9, mtime=0)
    out = os.path.join(ROOT, 'public', 'assets', 'geometries', 'snowfield.bin')
    open(out, 'wb').write(struct.pack('<4sHHI', b'SNW1', len(rr), SEGS, len(comp)) + comp)
    print(f'snowfield.bin {len(rr)} cincin x {SEGS} = {q.size} vertex, {os.path.getsize(out) / 1024:.0f} KB')


def tile_noise(n, freq, seed):
    """Noise gradient yang berulang mulus (kisi freq x freq dibungkus)."""
    rng = np.random.default_rng(seed)
    ang = rng.random((freq, freq)) * 2 * np.pi
    g = np.stack([np.cos(ang), np.sin(ang)], -1)
    c = np.arange(n) / n * freq
    y, x = np.meshgrid(c, c, indexing='ij')
    i, j = np.floor(y).astype(int), np.floor(x).astype(int)
    fy, fx = y - i, x - j
    u, v = fx ** 3 * (fx * (fx * 6 - 15) + 10), fy ** 3 * (fy * (fy * 6 - 15) + 10)

    def dot(di, dj):
        q = g[(i + di) % freq, (j + dj) % freq]
        return q[..., 0] * (fx - dj) + q[..., 1] * (fy - di)
    return (dot(0, 0) * (1 - u) + dot(0, 1) * u) * (1 - v) + (dot(1, 0) * (1 - u) + dot(1, 1) * u) * v


def tile_worley(n, freq, seed):
    rng = np.random.default_rng(seed)
    pt, rad = rng.random((freq, freq, 2)), rng.random((freq, freq))
    c = np.arange(n) / n * freq
    y, x = np.meshgrid(c, c, indexing='ij')
    i, j = np.floor(y).astype(int), np.floor(x).astype(int)
    best = np.full((n, n), 9.0)
    for di in (-1, 0, 1):
        for dj in (-1, 0, 1):
            a, b = (i + di) % freq, (j + dj) % freq
            d = np.hypot(i + di + pt[a, b, 0] - y, j + dj + pt[a, b, 1] - x) / (0.55 + 0.75 * rad[a, b])
            best = np.minimum(best, d)
    return best


def detail(n=1024, size=4.0):
    # gumpalan kerak pecah + butir, celah lebih tajam daripada puncaknya
    h = np.zeros((n, n))
    for f, amp, sd in ((5, 0.050, 1), (11, 0.030, 2), (23, 0.016, 3)):
        h += (1 - np.clip(tile_worley(n, f, sd), 0, 1) ** 1.7) * amp
    for f, amp, sd in ((4, 0.060, 11), (9, 0.034, 12), (19, 0.020, 13), (41, 0.012, 14), (87, 0.0065, 15), (171, 0.0035, 16)):
        h += tile_noise(n, f, sd) * amp
    step = size / n
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / (2 * step)
    gz = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / (2 * step)
    lo, hi = np.percentile(h, [1, 99])
    rgb = np.stack([gx / 2 + 0.5, gz / 2 + 0.5, (h - lo) / (hi - lo)], -1)
    # baris 0 gambar = v 1 di GPU (flipY). Simpan terbalik supaya uv = xz / 4 langsung cocok dengan arah +z
    img = Image.fromarray((np.clip(rgb[::-1], 0, 1) * 255 + 0.5).astype(np.uint8))
    out = os.path.join(TEX, 'snow_detail.webp')
    img.save(out, 'WEBP', quality=88, method=6)
    print(f'snow_detail.webp {os.path.getsize(out) / 1024:.0f} KB, kemiringan rms {np.sqrt((gx ** 2 + gz ** 2).mean()):.2f}')


def bakes():
    for name, q in (('snow_inner', 84), ('snow_outer', 80), ('snow_contact', 86), ('snow_glow', 82)):
        im = Image.open(os.path.join(HERE, 'out', 'bakes', f'{name}.png')).convert('RGB')
        out = os.path.join(TEX, f'{name}.webp')
        im.save(out, 'WEBP', quality=q, method=6)
        print(f'{name}.webp {im.width}px {os.path.getsize(out) / 1024:.0f} KB, rata-rata {np.asarray(im).mean() / 255:.3f}')


for k, fn in (('mesh', mesh), ('detail', detail), ('bakes', bakes)):
    if k in ONLY:
        fn()
