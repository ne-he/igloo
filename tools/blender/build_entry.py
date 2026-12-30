"""Bangun aset scene entry (M7a: cincin portal + lantai ruang link) secara deterministik di Blender headless.

Pakai (dari root projek):
  "C:/Program Files/Blender Foundation/Blender 5.1/blender.exe" --background --factory-startup \
      --python tools/blender/build_entry.py -- [--quick] [--no-bake] [--preview] [--only rings|floor]
      [--samples N] [--threads N]
Lalu:  python tools/blender/finalize_entry.py   (denoise + isi gutter + WebP/PNG + Draco)

Desain sendiri (bukan aset igloo), hanya spesifikasi tekniknya yang mengikuti blueprint 8.2 nomor 12 dan 13:

Cincin pecah, 2 varian (ring_a: 9 bongkah, ring_b: 11 bongkah, 30 Des 2026: dulu balok bulat dengan tombol, terbaca
plastik):
  Cincin es patah r luar 0.4, r dalam 0.27, tebal 0.13 (z -0.014..0.117). Dua bongkah bertetangga berbagi satu bidang
  patahan miring, tepi luar gompal, serpihan kecil melayang di sisi luar. Tiap bongkah / serpihan = satu keping.
  Koordinat = koordinat lokal three cincin (bidang XY, sumbu z = atas). Runtime memutar -90 derajat di x,
  jadi muka +z menghadap ke atas dunia. Di Blender mesh dibangun dengan koordinat yang sama (z Blender = atas,
  pas untuk bake), lalu diputar +90 di x sebelum ekspor supaya glTF mengeluarkan koordinat aslinya lagi.
  Atribut: _centr (vec3, centroid keping, koordinat three lokal), _rand (vec3 acak per keping 0..1).
  Bake: <nama>_color 1024 (DIFFUSE: langsung + tidak langsung + warna), <nama>_glow 256 (EMIT dari atribut
  glowsrc: muka yang menghadap pusat cincin + ujung blok di celah, tidak ikut diekspor).

Lantai ruang (floor): podium bulat bertingkat radius 1.8 (runtime diskala 0.73), alur konsentris.
  iterasi 0 podium tengah (alur ukir), 1 cincin utuh, 2 = 12 ubin bertanda, 3 = 18 ubin bertanda, plat dasar
  di bawah celah. Ubin bertanda (iterasi 2 dan 3) = _animationmask 1, bergoyang di runtime.
  Tanda (garis tick, blok glyph, lingkar putus-putus) digambar ke tekstur planar (tools/textures/
  entry_gen_floor_marks.py, jalankan dulu) lalu dipakai material bake sebagai warna ukir + bump, jadi tandanya
  ada di bake tanpa menambah geometri.
  Atribut: _iteration (0..3), _animationmask (0/1), _glow (0, 0.2, 0.95, 1: dasar alur menyala).
  Bake: floor_color 2048.

Output mentah: tools/blender/out/ring_a.glb, ring_b.glb, floor.glb (tanpa normal, tanpa material),
bake PNG ke tools/blender/out/bakes/ (finalize memindah hasil jadi ke public/assets).
"""
import math
import os
import sys
import time

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
QUICK = '--quick' in ARGS
NO_BAKE = '--no-bake' in ARGS
PREVIEW = '--preview' in ARGS
ONLY = ARGS[ARGS.index('--only') + 1] if '--only' in ARGS else 'all'
SAMPLES = int(ARGS[ARGS.index('--samples') + 1]) if '--samples' in ARGS else (8 if QUICK else 24)
THREADS = int(ARGS[ARGS.index('--threads') + 1]) if '--threads' in ARGS else 4  # mesin dipakai bersama
RING_TEX = 256 if QUICK else 1024
GLOW_TEX = 256
FLOOR_TEX = 512 if QUICK else 2048
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'tools', 'blender', 'out')
BAKES = os.path.join(OUT, 'bakes')
os.makedirs(BAKES, exist_ok=True)

rng = np.random.default_rng(20261013)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


# ---------- noise 3D deterministik ----------
def _h3(ix, iy, iz, seed):
    h = np.sin(ix * 127.1 + iy * 311.7 + iz * 74.7 + seed * 19.19) * 43758.5453
    return h - np.floor(h)


def vnoise3(p, seed=0.0):
    i = np.floor(p)
    f = p - i
    u = f * f * (3 - 2 * f)
    acc = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (u[:, 0] if dx else 1 - u[:, 0]) * (u[:, 1] if dy else 1 - u[:, 1]) * (u[:, 2] if dz else 1 - u[:, 2])
                acc = acc + w * _h3(i[:, 0] + dx, i[:, 1] + dy, i[:, 2] + dz, seed)
    return acc


def fbm3(p, octaves=4, seed=0.0):
    v = np.zeros(len(p))
    amp, f = 0.5, 1.0
    for o in range(octaves):
        v += vnoise3(p * f, seed + o * 3.7) * amp
        f *= 2.07
        amp *= 0.5
    return v


# ---------- kotak bulat di ruang parameter ----------
def axis_samples(h, r, n_mid, n_bev):
    """Sampel 1D di [-h, h]: bagian datar n_mid segmen, n_bev langkah bevel di tiap ujung."""
    inner = h - r
    ang = np.linspace(0, np.pi / 2, n_bev + 1)[1:]
    bev = inner + r * np.sin(ang)
    return np.concatenate([-bev[::-1], np.linspace(-inner, inner, n_mid + 1), bev])


def rounded_box(hs, r, n_mid, n_bev):
    """Permukaan kotak bulat setengah-ukuran hs, radius bevel r. Return (P, N, quads), P/N di ruang parameter."""
    axes = [axis_samples(hs[k], r, n_mid[k], n_bev) for k in range(3)]
    eye = np.eye(3)
    P, quads = [], []
    for a in range(3):
        b, c = [k for k in range(3) if k != a]
        for sgn in (-1, 1):
            nb, nc = len(axes[b]), len(axes[c])
            grid = np.zeros((nb, nc, 3))
            grid[..., a] = sgn * hs[a]
            grid[..., b] = axes[b][:, None]
            grid[..., c] = axes[c][None, :]
            base = sum(len(x) for x in P)
            P.append(grid.reshape(-1, 3))
            flip = np.cross(eye[b], eye[c])[a] * sgn < 0
            for i in range(nb - 1):
                for j in range(nc - 1):
                    q = [base + i * nc + j, base + (i + 1) * nc + j, base + (i + 1) * nc + j + 1, base + i * nc + j + 1]
                    quads.append(q[::-1] if flip else q)
    P = np.concatenate(P)
    inner = np.array(hs) - r
    Q = np.clip(P, -inner, inner)
    D = P - Q
    L = np.linalg.norm(D, axis=1, keepdims=True)
    N = D / np.maximum(L, 1e-9)
    P = Q + N * r
    return P, N, np.array(quads)


def merge(P, N, quads, extra=()):
    """Gabung vertex kembar (sambungan antar muka kotak), buang quad yang runtuh."""
    key = np.round(P * 1e6).astype(np.int64)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inv = inv.ravel()
    q = inv[quads]
    out = []
    for row in q:
        u = []
        for v in row:
            if v not in u:
                u.append(v)
        if len(u) >= 3:
            out.append(u)
    return P[first], N[first], out, [e[first] for e in extra]


# ---------- cincin ----------
R_OUT, R_IN = 0.4, 0.27
R_MID = (R_OUT + R_IN) / 2
HV = (R_OUT - R_IN) / 2
Z_MID, HW = (0.117 - 0.014) / 2, (0.117 + 0.014) / 2
BEVEL = 0.021
GAP = 0.0045  # setengah celah antar blok (meter busur)


def bend(P, N, ac, rm=R_MID, zm=Z_MID):
    """Param (u sepanjang busur, v radial, w tinggi) -> posisi cincin di bidang XY."""
    ang = ac + P[:, 0] / rm
    R = rm + P[:, 1]
    ca, sa = np.cos(ang), np.sin(ang)
    pos = np.stack([R * ca, R * sa, zm + P[:, 2]], -1)
    T = np.stack([-sa, ca, np.zeros_like(sa)], -1)
    Rad = np.stack([ca, sa, np.zeros_like(sa)], -1)
    nrm = N[:, :1] * T + N[:, 1:2] * Rad + N[:, 2:3] * np.array([0, 0, 1.0])
    return pos, nrm


def close_cut(bm, co, no, tag, layer):
    """Potong bm dengan bidang (buang sisi no), tutup lubangnya, muka baru ditandai tag. False = tidak kena."""
    if not any((v.co - co).dot(no) > 1e-5 for v in bm.verts):
        return False
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=1e-6, plane_co=co, plane_no=no,
                           clear_outer=True)
    edges = [e for e in bm.edges if e.is_boundary]
    if edges:
        res = bmesh.ops.triangle_fill(bm, use_beauty=True, use_dissolve=False, edges=edges, normal=no)
        for f in (g for g in res['geom'] if isinstance(g, bmesh.types.BMFace)):
            f[layer] = tag
    return True


def refine(bm, limit):
    """Pecah tepi yang lebih panjang dari limit supaya bidang patahan punya vertex untuk relief."""
    for _ in range(5):
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        long = [e for e in bm.edges if e.calc_length() > limit]
        if not long:
            return
        bmesh.ops.subdivide_edges(bm, edges=long, cuts=1)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])


GROOVE = dict(half=0.024, depth=0.024)  # alur di muka dalam: di sinilah cahaya portal duduk


def build_ring(name, blocks, seed):
    """Cincin dari `blocks` balok batu es lengkung + sedikit serpihan. Tiap balok = satu keping.

    Versi 30 Des siang (bongkah patah acak) dibuang: siluet cincinnya hilang dan tidak terbaca portal. Sekarang siluet
    dijaga: jari-jari dalam sama untuk semua balok, yang berbeda cuma panjang, tebal luar, dan tingginya, seperti batu
    yang dipahat satu per satu. Muka dalam beralur (GROOVE) dan antar balok ada celah, dua-duanya jalan keluar cahaya.
    """
    r = np.random.default_rng(seed)
    step = 2 * np.pi / blocks
    cuts = np.linspace(0, 2 * np.pi, blocks + 1)[:-1] + r.uniform(-0.17, 0.17, blocks) * step

    def frame(a):
        return Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0))

    verts, tris, piece_id = [], [], []

    def commit(bm, pid, limit=0.03):
        refine(bm, limit)
        bm.normal_update()
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.verts.index_update()
        base = len(verts)
        for v in bm.verts:
            verts.append(tuple(v.co))
            piece_id.append(pid)
        for f in bm.faces:
            tris.append([v.index + base for v in f.verts])
        bm.free()

    for i in range(blocks):
        a0, a1 = cuts[i], cuts[(i + 1) % blocks] + (2 * np.pi if i == blocks - 1 else 0)
        ac = (a0 + a1) / 2
        hu = (a1 - a0) / 2 * R_MID - GAP * 1.5
        grow, tall = r.uniform(-0.010, 0.014), r.uniform(-0.007, 0.008)
        P, N, q = rounded_box((hu, HV, HW), 0.013, (max(10, int(hu / 0.011)), 10, 10), 2)
        P, N, q, _ = merge(P, N, q)
        u, v, w = P[:, 0].copy(), P[:, 1].copy(), P[:, 2].copy()
        out = (v + HV) / (2 * HV)  # 0 di muka dalam, 1 di muka luar
        # alur cahaya di muka dalam, ujungnya sedikit menyempit ke celah
        g = smoothstep(GROOVE['half'] + 0.006, GROOVE['half'] - 0.006, np.abs(w)) * smoothstep(-HV + 0.004, -HV, v)
        P[:, 1] = v + g * GROOVE['depth'] + out * grow
        P[:, 2] = w * (1 + tall / HW * (0.3 + 0.7 * out))
        pos, nrm = bend(P, N, ac)
        # tepi aus: vertex di tikungan dua muka ditarik masuk tidak merata, muka rata cuma bergelombang tipis
        edge = 1 - np.abs(N).max(1)
        wear = np.clip(fbm3(pos * 19.0, 4, seed * 0.1) - 0.36, 0, 1) * 1.6
        big = (fbm3(pos * 9.0, 3, seed * 0.1 + 0.5) - 0.45) * 0.016
        fine = (fbm3(pos * 42.0, 3, seed * 0.1 + 0.3) - 0.45) * 0.006
        # muka dalam (kamera lewat di lubangnya) tidak boleh maju
        inner = smoothstep(0.25, 0.0, out)
        d = (big + fine) * (1 - inner) - np.clip(edge * 2.6, 0, 1) * wear * 0.020 * (1 - 0.6 * inner)
        pos = pos + nrm * d[:, None]
        bm = bmesh.new()
        layer = bm.faces.layers.int.new('cut')
        bv = [bm.verts.new(x) for x in pos]
        for row in q:
            bm.faces.new([bv[k] for k in row])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        # gompal dangkal di rusuk luar saja: tanda batu, bukan mengubah siluet
        for k in range(r.integers(2, 5)):
            a = r.uniform(a0, a1) if k else r.choice([a0, a1])
            rad, tan = frame(a)
            up = r.choice([-1.0, 1.0])
            no = (rad * r.uniform(0.5, 1.1) + Vector((0, 0, up * r.uniform(0.5, 1.0))) + tan * r.uniform(-0.28, 0.28)).normalized()
            corner = rad * (R_OUT + grow) + Vector((0, 0, Z_MID + up * (HW + tall)))
            close_cut(bm, corner - no * r.uniform(0.010, 0.019), no, 1, layer)
        commit(bm, i)

    # serpihan: sedikit, kecil, di luar celah
    pid = blocks
    for a in cuts[::2]:
        for _ in range(r.integers(1, 3)):
            rad, tan = frame(a + r.uniform(-0.16, 0.16))
            size = r.uniform(0.007, 0.017)
            c = rad * r.uniform(R_OUT + 0.035, R_OUT + 0.10) + Vector((0, 0, Z_MID + r.uniform(-0.07, 0.07)))
            bm = bmesh.new()
            for _ in range(9):
                d = Vector(r.normal(size=3)).normalized()
                bm.verts.new(c + Vector((d.x * size, d.y * size * 0.8, d.z * size * 1.2)))
            bmesh.ops.convex_hull(bm, input=bm.verts[:])
            bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
            commit(bm, pid)
            pid += 1

    V, PID = np.array(verts), np.array(piece_id)
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], [t for t in tris if len(set(t)) == 3])
    me.validate()
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    centr = np.array([V[PID == k].mean(0) for k in range(pid)])
    rnd = r.uniform(0.005, 0.995, (pid, 3))

    def attr(an, typ, data, key):
        at = me.attributes.new(name=an, type=typ, domain='POINT')
        at.data.foreach_set(key, np.asarray(data, dtype=np.float32).ravel())

    attr('_centr', 'FLOAT_VECTOR', centr[PID], 'vector')
    attr('_rand', 'FLOAT_VECTOR', rnd[PID], 'vector')
    rr = np.hypot(V[:, 0], V[:, 1])
    print(f'[{name}] {len(V)} vertex, {len(tris)} tris, {blocks} balok + {pid - blocks} serpihan, r dalam {rr.min():.3f}, '
          f'bbox {np.round(V.min(0), 3)} .. {np.round(V.max(0), 3)}', flush=True)
    return obj


# ---------- lantai ----------
FLOOR_R = 1.8
H_BASE = -0.0375


def sweep(profile, a0, a1, segs, closed, attrs):
    """Putar profil 2D (r, h) di sekitar sumbu z dari a0 ke a1. closed = lingkaran penuh.
    Ujung sektor ditutup tutup datar (fan dari titik tengah profil). attrs: dict nama -> nilai per titik profil.
    Return (V, faces, per-vertex attrs)."""
    prof = np.array(profile, dtype=float)
    m = len(prof)
    n = segs if closed else segs + 1
    ang = np.linspace(a0, a1, segs + 1)[:n]
    V = np.zeros((n, m, 3))
    V[..., 0] = prof[None, :, 0] * np.cos(ang)[:, None]
    V[..., 1] = prof[None, :, 0] * np.sin(ang)[:, None]
    V[..., 2] = prof[None, :, 1]
    faces = []
    for i in range(segs):
        i1 = (i + 1) % n
        for j in range(m - 1):
            # urutan (profil, lalu sudut) = normal atas menghadap +z, dinding dalam ke pusat
            faces.append([i * m + j, i * m + j + 1, i1 * m + j + 1, i1 * m + j])
    V = V.reshape(-1, 3)
    out = {k: np.tile(np.asarray(v, dtype=float), n) for k, v in attrs.items()}
    if not closed:
        # tutup ujung: poligon profil (cembung, sudut bawah tertutup)
        for i, flip in ((0, True), (n - 1, False)):
            ring = [i * m + j for j in range(m)]
            faces.append(ring[::-1] if flip else ring)
    return V, faces, out


def step_profile(r0, r1, ht, b=0.012, grooves=(), sub=1, inner_wall=True, outer_wall=True):
    """Profil anak tangga: dinding dalam, bevel, atas (dengan alur ukir), bevel, dinding luar.
    Return list titik (r, h) dan nilai glow per titik."""
    pts, gl = [], []

    def p(r, h, g=0.0):
        pts.append((r, h))
        gl.append(g)

    if inner_wall and r0 > 0:
        p(r0, H_BASE)
        p(r0, ht - b)
        p(r0 + b * 0.29, ht - b * 0.29)
        p(r0 + b, ht)
    else:
        p(max(r0, 0.0), ht)
    cur = r0 + (b if inner_wall and r0 > 0 else 0)
    for g0, g1, depth in grooves:
        for k in range(1, sub + 1):
            p(cur + (g0 - cur) * k / (sub + 1), ht)
        p(g0, ht)
        p(g0 + 0.003, ht - depth, 1.0)
        p(g1 - 0.003, ht - depth, 1.0)
        p(g1, ht)
        cur = g1
    end = r1 - (b if outer_wall else 0)
    for k in range(1, sub + 1):
        p(cur + (end - cur) * k / (sub + 1), ht)
    if outer_wall:
        p(r1 - b, ht)
        p(r1 - b * 0.29, ht - b * 0.29)
        p(r1, ht - b)
        p(r1, H_BASE)
    else:
        p(r1, ht)
    return pts, gl


def build_floor():
    parts = []  # (V, faces, glow, iteration, mask)

    def add(V, faces, gl, it, mask):
        parts.append((V, faces, gl, it, mask))

    # plat dasar di bawah celah (menyala), lingkaran penuh
    prof = [(0.5, H_BASE + 0.004), (0.8, H_BASE + 0.004), (1.2, H_BASE + 0.004), (1.62, H_BASE + 0.004),
            (FLOOR_R + 0.03, H_BASE + 0.004)]
    V, f, a = sweep(prof, 0, 2 * np.pi, 128, True, {'g': [0.95] * len(prof)})
    add(V, f, a['g'], 3, 0)
    # iterasi 0: podium tengah dengan alur ukir
    pts, gl = step_profile(0.0, 0.55, 0.085, b=0.016, grooves=[(0.40, 0.43, 0.012)], sub=2, inner_wall=False)
    V, f, a = sweep(pts, 0, 2 * np.pi, 128, True, {'g': gl})
    add(V, f, a['g'], 0, 0)
    # iterasi 1: cincin utuh dengan dua alur
    pts, gl = step_profile(0.6, 1.0, 0.05, grooves=[(0.72, 0.735, 0.01), (0.86, 0.875, 0.01)], sub=1)
    V, f, a = sweep(pts, 0, 2 * np.pi, 160, True, {'g': gl})
    add(V, f, a['g'], 1, 0)
    # iterasi 2 dan 3: ubin bertanda (bergoyang di runtime)
    for it, count, r0, r1, ht, segs, gap in ((2, 12, 1.05, 1.38, 0.03, 16, 0.006), (3, 18, 1.43, 1.8, 0.016, 10, 0.006)):
        span = 2 * np.pi / count
        for t in range(count):
            pts, gl = step_profile(r0, r1, ht, b=0.01, grooves=[(r0 + (r1 - r0) * 0.62, r0 + (r1 - r0) * 0.62 + 0.012, 0.007)])
            ga = gap / ((r0 + r1) / 2)
            V, f, a = sweep(pts, t * span + ga, (t + 1) * span - ga, segs, False, {'g': gl})
            # tutup ujung ubin sedikit menyala (celah antar ubin)
            g = a['g'].copy()
            m = len(pts)
            g[:m] = np.maximum(g[:m], 0.2)
            g[-m:] = np.maximum(g[-m:], 0.2)
            add(V, f, g, it, 1)

    verts, faces, G, IT, MK = [], [], [], [], []
    base = 0
    for V, f, g, it, mk in parts:
        verts.append(V)
        faces.extend([[i + base for i in x] for x in f])
        G.append(g)
        IT.append(np.full(len(V), it, dtype=float))
        MK.append(np.full(len(V), mk, dtype=float))
        base += len(V)
    V = np.concatenate(verts)
    G, IT, MK = np.concatenate(G), np.concatenate(IT), np.concatenate(MK)
    # titik pusat podium (r = 0) kembar 128 kali: gabungkan supaya tidak ada quad runtuh
    center = np.where(np.linalg.norm(V[:, :2], axis=1) < 1e-9)[0]
    if len(center):
        keep = center[0]
        remap = np.arange(len(V))
        remap[center] = keep
        new_faces = []
        for fc in faces:
            u = []
            for v in fc:
                v = int(remap[v])
                if v not in u:
                    u.append(v)
            if len(u) >= 3:
                new_faces.append(u)
        faces = new_faces
    # Blender: z = atas (koordinat three lantai (x, y, z) = Blender (x, -z, y); simetri putar jadi aman)
    me = bpy.data.meshes.new('floor')
    me.from_pydata(V.tolist(), [], faces)
    me.update()
    me.validate()
    for p in me.polygons:
        p.use_smooth = True

    def attr(an, data):
        a = me.attributes.new(name=an, type='FLOAT', domain='POINT')
        a.data.foreach_set('value', data.astype(np.float32))

    attr('_iteration', IT)
    attr('_animationmask', MK)
    attr('_glow', G)
    obj = bpy.data.objects.new('floor', me)
    bpy.context.scene.collection.objects.link(obj)
    recalc_normals(obj)
    tris = sum(len(p.vertices) - 2 for p in me.polygons)
    share = MK.mean() * 100
    print(f'[floor] {len(me.vertices)} vertex, {tris} tris, animationmask {share:.0f}% vertex, '
          f'glow level {sorted(set(np.round(G, 2)))}', flush=True)
    return obj


# ---------- scene, material, bake ----------
def reset_scene():
    if bpy.app.background:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        sc = bpy.context.scene
    else:
        # Blender yang sedang dibuka: pakai scene sendiri, scene pengguna tidak disentuh
        old = bpy.data.scenes.get('igloo_entry')
        sc = bpy.data.scenes.new('igloo_entry_next')
        bpy.context.window.scene = sc
        if old:
            for o in list(old.objects):
                bpy.data.objects.remove(o)
            bpy.data.scenes.remove(old)
        sc.name = 'igloo_entry'
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = SAMPLES
    sc.render.threads_mode = 'FIXED'
    sc.render.threads = THREADS
    sc.render.bake.margin = 16
    sc.view_settings.view_transform = 'Standard'
    return sc


def set_world(color, strength):
    w = bpy.data.worlds.new('World')
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (*color, 1)
    bg.inputs['Strength'].default_value = strength
    bpy.context.scene.world = w


def add_sun(elev_deg, azim_deg, energy, angle_deg):
    from mathutils import Vector
    sun = bpy.data.lights.new('Sun', 'SUN')
    sun.energy = energy
    sun.angle = math.radians(angle_deg)
    sun.color = (1.0, 0.99, 0.97)
    obj = bpy.data.objects.new('Sun', sun)
    bpy.context.scene.collection.objects.link(obj)
    el, az = math.radians(elev_deg), math.radians(azim_deg)
    d = Vector((math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)))
    obj.rotation_mode = 'QUATERNION'
    obj.rotation_quaternion = (-d).to_track_quat('-Z', 'Y')
    return obj


def mix_rgb(nt, blend):
    """Node Mix mode warna. Socket A/B dicari per tipe (nama A/B dipakai juga oleh socket float/vektor)."""
    m = nt.nodes.new('ShaderNodeMix')
    m.data_type = 'RGBA'
    m.blend_type = blend
    a = next(i for i in m.inputs if i.name == 'A' and i.type == 'RGBA')
    b = next(i for i in m.inputs if i.name == 'B' and i.type == 'RGBA')
    fac = next(i for i in m.inputs if i.name == 'Factor' and i.type == 'VALUE')
    out = next(o for o in m.outputs if o.name == 'Result' and o.type == 'RGBA')
    return m, fac, a, b, out


def recalc_normals(obj):
    activate(obj)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode='OBJECT')


def stone_material(name, albedo, rough, bump_scale, bump_strength, marks=None, tint_amount=0.25):
    """Bata salju padat / lantai: albedo + bump noise di koordinat objek, opsional tekstur tanda planar."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = rough
    coord = nt.nodes.new('ShaderNodeTexCoord')
    fine = nt.nodes.new('ShaderNodeTexNoise')
    fine.inputs['Scale'].default_value = bump_scale
    fine.inputs['Detail'].default_value = 6.0
    coarse = nt.nodes.new('ShaderNodeTexNoise')
    coarse.inputs['Scale'].default_value = bump_scale * 0.18
    coarse.inputs['Detail'].default_value = 2.0
    nt.links.new(coord.outputs['Object'], fine.inputs['Vector'])
    nt.links.new(coord.outputs['Object'], coarse.inputs['Vector'])
    height = nt.nodes.new('ShaderNodeMath')
    height.operation = 'MULTIPLY_ADD'
    height.inputs[1].default_value = 0.5
    nt.links.new(fine.outputs['Fac'], height.inputs[0])
    nt.links.new(coarse.outputs['Fac'], height.inputs[2])
    # variasi albedo halus dari noise kasar
    _, t_fac, t_a, t_b, color_out = mix_rgb(nt, 'MULTIPLY')
    t_fac.default_value = tint_amount
    t_a.default_value = (*albedo, 1)
    # Fac (abu), bukan Color: output Color noise berwarna dan menggeser hue bake
    nt.links.new(coarse.outputs['Fac'], t_b)
    if marks is not None:
        mapping = nt.nodes.new('ShaderNodeMapping')
        mapping.inputs['Location'].default_value = (0.5, 0.5, 0)
        mapping.inputs['Scale'].default_value = (1 / (2 * FLOOR_R), 1 / (2 * FLOOR_R), 1)
        nt.links.new(coord.outputs['Object'], mapping.inputs['Vector'])
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = marks
        tex.interpolation = 'Linear'
        tex.extension = 'CLIP'
        nt.links.new(mapping.outputs['Vector'], tex.inputs['Vector'])
        _, d_fac, d_a, d_b, d_out = mix_rgb(nt, 'MIX')
        d_b.default_value = (albedo[0] * 0.42, albedo[1] * 0.44, albedo[2] * 0.5, 1)
        nt.links.new(tex.outputs['Color'], d_fac)
        nt.links.new(color_out, d_a)
        color_out = d_out
        sub = nt.nodes.new('ShaderNodeMath')
        sub.operation = 'MULTIPLY_ADD'
        sub.inputs[1].default_value = -0.6
        nt.links.new(tex.outputs['Color'], sub.inputs[0])
        nt.links.new(height.outputs['Value'], sub.inputs[2])
        height = sub
    nt.links.new(color_out, bsdf.inputs['Base Color'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = bump_strength
    bump.inputs['Distance'].default_value = 0.004
    nt.links.new(height.outputs['Value'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    return mat


def nmath(nt, op, a, b=None, c=None):
    n = nt.nodes.new('ShaderNodeMath')
    n.operation = op
    for sock, v in zip(n.inputs, (a, b, c)):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            sock.default_value = v
        else:
            nt.links.new(v, sock)
    return n.outputs['Value']


CARVE = dict(r=0.338, half=0.0030, tick0=0.349, tick1=0.361, ticks=60)  # garis ukir di muka depan dan belakang


def carve_mask(nt):
    """Garis lingkar tipis + tanda pendek berjarak 6 derajat (tiap kelima lebih panjang), cuma di muka depan / belakang."""
    coord = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(coord.outputs['Object'], sep.inputs['Vector'])
    x, y = sep.outputs['X'], sep.outputs['Y']
    rad = nmath(nt, 'SQRT', nmath(nt, 'ADD', nmath(nt, 'MULTIPLY', x, x), nmath(nt, 'MULTIPLY', y, y)))
    line = nmath(nt, 'LESS_THAN', nmath(nt, 'ABSOLUTE', nmath(nt, 'SUBTRACT', rad, CARVE['r'])), CARVE['half'])
    turn = nmath(nt, 'MULTIPLY', nmath(nt, 'ARCTAN2', y, x), CARVE['ticks'] / (2 * math.pi))
    off = nmath(nt, 'ABSOLUTE', nmath(nt, 'SUBTRACT', turn, nmath(nt, 'ROUND', turn)))
    thin = nmath(nt, 'LESS_THAN', off, 0.055)
    five = nmath(nt, 'DIVIDE', nmath(nt, 'ROUND', turn), 5.0)
    major = nmath(nt, 'LESS_THAN', nmath(nt, 'ABSOLUTE', nmath(nt, 'SUBTRACT', five, nmath(nt, 'ROUND', five))), 0.05)
    end = nmath(nt, 'ADD', CARVE['tick1'], nmath(nt, 'MULTIPLY', major, 0.014))
    tick = nmath(nt, 'MULTIPLY', thin, nmath(nt, 'MULTIPLY', nmath(nt, 'GREATER_THAN', rad, CARVE['tick0']), nmath(nt, 'LESS_THAN', rad, end)))
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    ns = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(geo.outputs['True Normal'], ns.inputs['Vector'])
    face = nmath(nt, 'GREATER_THAN', nmath(nt, 'ABSOLUTE', ns.outputs['Z']), 0.72)
    return nmath(nt, 'MULTIPLY', nmath(nt, 'MAXIMUM', line, tick), face)


def ring_material(name):
    """Batu salju yang sama nadanya dengan bata igloo, garis ukirnya gelap (cahayanya ditambah di runtime)."""
    mat = stone_material(name, (0.72, 0.76, 0.84), 0.75, 26.0, 0.55, tint_amount=0.35)
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    base = bsdf.inputs['Base Color'].links[0].from_socket
    _, fac, a, b, out = mix_rgb(nt, 'MIX')
    nt.links.new(carve_mask(nt), fac)
    nt.links.new(base, a)
    b.default_value = (0.20, 0.23, 0.30, 1)
    nt.links.new(out, bsdf.inputs['Base Color'])
    return mat


def mask_material(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        if n.type != 'OUTPUT_MATERIAL':
            nt.nodes.remove(n)
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    em = nt.nodes.new('ShaderNodeEmission')
    nt.links.new(carve_mask(nt), em.inputs['Color'])
    nt.links.new(em.outputs['Emission'], out.inputs['Surface'])
    return mat


def add_torus_light(R, z, minor, strength):
    """Cincin cahaya (mesh emisi). Dipakai membake jatuhnya cahaya portal ke batu."""
    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=minor, major_segments=96, minor_segments=8, location=(0, 0, z))
    o = bpy.context.object
    mat = bpy.data.materials.new('portal_light')
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        if n.type != 'OUTPUT_MATERIAL':
            nt.nodes.remove(n)
    em = nt.nodes.new('ShaderNodeEmission')
    em.inputs['Strength'].default_value = strength
    nt.links.new(em.outputs['Emission'], next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL').inputs['Surface'])
    o.data.materials.append(mat)
    return o


def smart_uv(obj, angle_deg, margin):
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name='UVMap')
    activate(obj)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle_deg), island_margin=margin)
    bpy.ops.object.mode_set(mode='OBJECT')


def activate(obj):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def bake_to(obj, path, size, kind, non_color=False, filt=('DIRECT', 'INDIRECT', 'COLOR')):
    """Bake ke PNG RGBA (alpha 0 = piksel di luar pulau UV + margin, dipakai finalize untuk gutter)."""
    img = bpy.data.images.new(os.path.basename(path), size, size, alpha=True, float_buffer=True)
    img.colorspace_settings.name = 'Non-Color' if non_color else 'sRGB'
    img.generated_color = (0, 0, 0, 0)
    nt = obj.active_material.node_tree
    node = nt.nodes.new('ShaderNodeTexImage')
    node.image = img
    for n in nt.nodes:
        n.select = False
    node.select = True
    nt.nodes.active = node
    activate(obj)
    t0 = time.time()
    if kind == 'DIFFUSE':
        bpy.ops.object.bake(type='DIFFUSE', pass_filter=set(filt), margin=16, use_clear=True)
    else:
        bpy.ops.object.bake(type=kind, margin=16, use_clear=True)
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    nt.nodes.remove(node)
    print(f'[bake] {os.path.relpath(path, ROOT)} {kind} {size}px {time.time() - t0:.1f}s', flush=True)


def export_glb(obj, path):
    activate(obj)
    bpy.ops.export_scene.gltf(filepath=path, use_selection=True, use_active_scene=True, export_format='GLB', export_yup=True,
                              export_normals=False, export_texcoords=True, export_attributes=True,
                              export_materials='NONE', export_apply=True)
    print(f'[export] {os.path.relpath(path, ROOT)} {os.path.getsize(path) / 1024:.1f} KB', flush=True)


def render_preview(path, loc, look, lens_deg=40):
    from mathutils import Vector
    sc = bpy.context.scene
    cam = bpy.data.cameras.new('cam')
    cam.sensor_fit = 'VERTICAL'
    cam.angle = math.radians(lens_deg)
    co = bpy.data.objects.new('cam', cam)
    sc.collection.objects.link(co)
    co.location = loc
    co.rotation_euler = (Vector(look) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    sc.camera = co
    sc.render.resolution_x, sc.render.resolution_y = 640, 480
    old = sc.cycles.samples
    sc.cycles.samples = 12
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    sc.cycles.samples = old
    bpy.data.objects.remove(co)
    print(f'[preview] {os.path.relpath(path, ROOT)}', flush=True)


def run_rings():
    """Per cincin: _color = cahaya ruang (langit + matahari), _light = cahaya portal saja (R) dan garis ukir (G)."""
    for name, blocks, seed in (('ring_a', 8, 11), ('ring_b', 9, 23)):
        reset_scene()
        set_world((0.62, 0.66, 0.80), 0.45)
        sun = add_sun(52, 25, 2.4, 14)
        obj = build_ring(name, blocks, seed)
        smart_uv(obj, 50, 0.005)
        obj.data.materials.append(ring_material('ring_stone'))
        if PREVIEW:
            render_preview(os.path.join(OUT, f'entry_{name}_preview.png'), (0.35, -0.75, 1.25), (0, 0, 0.03), 38)
        lights = []
        if not NO_BAKE:
            bake_to(obj, os.path.join(BAKES, f'{name}_color.png'), RING_TEX, 'DIFFUSE')
        # lampu portal: satu di alur dalam, dua lagi sedikit di depan dan di belakang bibir supaya cahayanya menyapu
        # rendah di atas muka batu dan bocor lewat celah
        lights = [add_torus_light(0.281, Z_MID, 0.006, 11.0), add_torus_light(0.255, Z_MID + HW + 0.030, 0.008, 7.0),
                  add_torus_light(0.255, Z_MID - HW - 0.030, 0.008, 7.0)]
        set_world((0, 0, 0), 0.0)
        sun.hide_render = True
        if PREVIEW:
            render_preview(os.path.join(OUT, f'entry_{name}_light_preview.png'), (0.35, -0.75, 1.25), (0, 0, 0.03), 38)
        if not NO_BAKE:
            bake_to(obj, os.path.join(BAKES, f'{name}_light.png'), RING_TEX, 'DIFFUSE', non_color=True, filt=('DIRECT', 'INDIRECT'))
            stone = obj.data.materials[0]
            obj.data.materials[0] = mask_material('ring_carve')
            bake_to(obj, os.path.join(BAKES, f'{name}_carve.png'), RING_TEX, 'EMIT', non_color=True)
            obj.data.materials[0] = stone
        # kembalikan ke koordinat three lokal (lihat docstring), lalu ekspor
        obj.data.transform(Matrix.Rotation(math.radians(90), 4, 'X'))
        obj.data.update()
        export_glb(obj, os.path.join(OUT, f'{name}.glb'))


def run_floor():
    reset_scene()
    # ruang terang: lingkungan putih kebiruan + cahaya atas lebar (podium dari langit-langit)
    set_world((0.80, 0.84, 0.93), 0.75)
    add_sun(78, 40, 1.6, 35)
    # tekstur tanda dibuat Python sistem (Blender tidak punya PIL): tools/textures/entry_gen_floor_marks.py
    marks_path = os.path.join(OUT, 'floor_marks.png')
    if not os.path.exists(marks_path):
        raise SystemExit('floor_marks.png belum ada, jalankan dulu: python tools/textures/entry_gen_floor_marks.py')
    marks = bpy.data.images.load(marks_path)
    marks.colorspace_settings.name = 'Non-Color'
    floor = build_floor()
    smart_uv(floor, 50, 0.003)
    floor.data.materials.append(stone_material('floor_stone', (0.74, 0.77, 0.84), 0.6, 30.0, 0.12, marks=marks))
    if PREVIEW:
        render_preview(os.path.join(OUT, 'entry_floor_preview.png'), (0, -2.6, 1.3), (0, 0, 0), 45)
    if not NO_BAKE:
        bake_to(floor, os.path.join(BAKES, 'floor_color.png'), FLOOR_TEX, 'DIFFUSE')
    export_glb(floor, os.path.join(OUT, 'floor.glb'))


def main():
    t0 = time.time()
    if ONLY in ('all', 'rings'):
        run_rings()
    if ONLY in ('all', 'floor'):
        run_floor()
    print(f'[done] {time.time() - t0:.1f}s', flush=True)


main()
