"""Retakkan kulit depan crystal{1,2,3} jadi keping es untuk animasi masuk ke detail (30 Des 2026).

Pakai (dari root projek):
  "C:/Program Files/Blender Foundation/Blender 5.1/blender.exe" --background --factory-startup \
      --python tools/blender/build_shatter.py -- [--only 1,3]
Lalu:  node node_modules/@gltf-transform/cli/bin/cli.js draco tools/blender/out/shatterN.glb \
         public/assets/geometries/shatterN.glb --quantize-position 14 --quantize-texcoord 12 --quantize-normal 10 --quantize-generic 12
Bisa juga dijalankan lewat MCP di Blender yang sedang dibuka (memakai scene sendiri, 'igloo_shatter').

Sumber = tools/blender/out/crystalN.glb (glb mentah yang sama dengan kristal di web), jadi muka luar keping memakai
posisi, normal, UV0 dan UV1 yang persis sama: saat keping rapat, tampilannya identik dengan kristal utuh.
Cara: sel Voronoi dengan biji melingkar (3 cincin mengelilingi titik tengah), jadi garis retaknya memancar dari satu
titik pukul. Tiap sel dipotong bidang (bmesh bisect), ditutup, lalu dipangkas setebal kulit supaya jadi lempeng es.
Bagian belakang kristal tidak dibuat: dari kamera depan ia selalu tertutup.

Atribut per vertex: _centr (vec3 titik berat keping, koordinat three), _rand (vec3 acak per keping),
_cut (0 muka luar asli, 1 muka patahan baru).
"""
import math
import os
import sys
import time

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ONLY = [int(x) for x in ARGS[ARGS.index('--only') + 1].split(',')] if '--only' in ARGS else [1, 2, 3]
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'tools', 'blender', 'out')

# rings = (jumlah biji, jari-jari relatif) per cincin, thick = tebal lempeng, shear = condong sumbu tegak (crystal1)
CFG = {
    1: dict(seed=23, rings=[(5, 0.26), (8, 0.60), (9, 0.95)], thick=(0.16, 0.26), shear=0.2),
    2: dict(seed=8, rings=[(5, 0.24), (9, 0.58), (11, 0.95)], thick=(0.18, 0.30), shear=0.05),
    3: dict(seed=13, rings=[(5, 0.25), (8, 0.58), (10, 0.95)], thick=(0.20, 0.34), shear=0.0),
}


def scene():
    if bpy.app.background:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        return bpy.context.scene
    old = bpy.data.scenes.get('igloo_shatter')
    new = bpy.data.scenes.new('igloo_shatter_next')
    bpy.context.window.scene = new
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o)
        bpy.data.scenes.remove(old)
    new.name = 'igloo_shatter'
    return new


def load(n):
    """glb mentah -> bmesh rapat (vertex dilas), normal sudut asli disimpan di lapisan loop 'nrm'."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, f'crystal{n}.glb'))
    obj = next(o for o in bpy.data.objects if o not in before and o.type == 'MESH')
    me = obj.data
    me.transform(obj.matrix_world)
    nrm = np.zeros(len(me.loops) * 3, dtype=np.float32)
    me.corner_normals.foreach_get('vector', nrm)
    me.attributes.new('nrm', 'FLOAT_VECTOR', 'CORNER').data.foreach_set('vector', nrm)
    uvs = [u.name for u in me.uv_layers]
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=2e-5)
    # segitiga yang tidak terpakai (sisa strip_cavity) tidak ikut: buang vertex lepas
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
    bad = sum(1 for e in bm.edges if not e.is_manifold)
    print(f'[crystal{n}] {len(bm.verts)} vertex, {len(bm.faces)} muka, {bad} tepi tidak rapat', flush=True)
    for o in set(bpy.data.objects) - before:
        bpy.data.objects.remove(o)
    return bm, uvs


def cap(bm, no, cut_layer, nrm_layer, uv_layers):
    """Tutup lubang hasil potong dengan muka patahan yang menghadap no."""
    edges = [e for e in bm.edges if e.is_boundary]
    if not edges:
        return
    res = bmesh.ops.triangle_fill(bm, use_beauty=True, use_dissolve=False, edges=edges, normal=no)
    for f in (g for g in res['geom'] if isinstance(g, bmesh.types.BMFace)):
        f.normal_update()
        if f.normal.dot(no) < 0:
            f.normal_flip()
        f[cut_layer] = 1
        f.smooth = True
        for l in f.loops:
            l[nrm_layer] = no
            for uv in uv_layers:
                l[uv].uv = (0.5, 0.5)


def seeds_for(cfg, tree, lo, hi, rng):
    """Biji Voronoi di permukaan depan + arah keluar tiap keping."""
    cx, cz = (lo[0] + hi[0]) / 2, (lo[2] + hi[2]) / 2
    hx, hz = (hi[0] - lo[0]) / 2, (hi[2] - lo[2]) / 2
    hx -= abs(cfg['shear']) * hz  # lebar sebenarnya tanpa condong

    def hit(x, z):
        return tree.ray_cast(Vector((x, lo[1] - 1, z)), Vector((0, 1, 0)))[0]
    out = []
    for ri, (count, rr) in enumerate(cfg['rings']):
        a0 = rng.uniform(0, 2 * math.pi)
        for k in range(count):
            a = a0 + 2 * math.pi * (k + rng.uniform(-0.26, 0.26)) / count
            r = rr * rng.uniform(0.86, 1.12)
            p = None
            # tarik ke dalam sampai kena siluet
            while p is None and r > 0.05:
                dz = hz * r * math.sin(a)
                # titik pukul = pusat dunia (sumbu kamera), bukan pusat kotak: di situ kamera menembus
                t = min(1.0, r)
                x = (cx * t) + hx * r * math.cos(a) + cfg['shear'] * dz
                p = hit(x, cz * t + dz)
                r *= 0.95
            side = Vector((math.cos(a), 0, math.sin(a)))
            d = Vector((0, -1, 0)) + side * (0.0, 0.25, 0.75)[ri]
            out.append((p, d.normalized(), ri))
    return out


def shatter(n):
    t0 = time.time()
    cfg = CFG[n]
    rng = np.random.default_rng(cfg['seed'])
    src, uv_names = load(n)
    tree = BVHTree.FromBMesh(src)
    co = np.array([v.co for v in src.verts])
    lo, hi = co.min(0), co.max(0)
    seeds = seeds_for(cfg, tree, lo, hi, rng)
    verts, faces, lnrm, luv, attrs = [], [], [], [[] for _ in uv_names], []
    kept = failed = 0
    for i, (p, d, ri) in enumerate(seeds):
        bm = src.copy()
        bm.faces.layers.int.new('cut')
        planes = []
        for j, (q, _, _) in enumerate(seeds):
            if j != i:
                planes.append(((p + q) / 2, (q - p).normalized(), (q - p).length))
        planes.sort(key=lambda x: x[2])  # tetangga terdekat dulu, mesh cepat mengecil
        thick = rng.uniform(*cfg['thick']) * (1.0, 1.1, 1.6)[ri]
        planes.append((p - d * thick, -d, 0))
        for pc, no, _ in planes:
            if not any((v.co - pc).dot(no) > 1e-6 for v in bm.verts):
                continue
            # penampang rumit kadang gagal ditutup triangle_fill: geser bidangnya sedikit lalu ulangi
            keep = bm
            for shift in (0.0, 0.0011, -0.0013, 0.0027, -0.0031, 0.0052):
                bm = keep.copy()
                bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=1e-6,
                                       plane_co=pc + no * shift, plane_no=no, clear_outer=True)
                cap(bm, no, bm.faces.layers.int['cut'], bm.loops.layers.float_vector['nrm'],
                    [bm.loops.layers.uv[u] for u in uv_names])
                if not any(e.is_boundary for e in bm.edges):
                    break
                bm.free()
                bm = None
            if bm is None:
                bm = keep
                failed += 1
            else:
                keep.free()
        cut = bm.faces.layers.int['cut']
        nl = bm.loops.layers.float_vector['nrm']
        uls = [bm.loops.layers.uv[u] for u in uv_names]
        if len(bm.faces) < 4:
            bm.free()
            continue
        # buang pulau kecil yang terpotong lepas dari keping utama tetap disimpan: mereka serpihan yang ikut terbawa
        seam = [e for e in bm.edges if len(e.link_faces) == 2 and e.link_faces[0][cut] != e.link_faces[1][cut]]
        bmesh.ops.split_edges(bm, edges=seam)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bm.verts.index_update()
        base = len(verts)
        pts = np.array([v.co for v in bm.verts])
        c = (pts.min(0) + pts.max(0)) / 2
        rnd = rng.uniform(0.02, 0.98, 3)
        for v in bm.verts:
            verts.append(tuple(v.co))
            is_cut = 1.0 if v.link_faces and v.link_faces[0][cut] else 0.0
            attrs.append((c[0], c[2], -c[1], *rnd, is_cut))
        for f in bm.faces:
            faces.append([v.index + base for v in f.verts])
            for l in f.loops:
                lnrm.append(tuple(l[nl]))
                for k, u in enumerate(uls):
                    luv[k].append(tuple(l[u].uv))
        kept += 1
        bm.free()
    me = bpy.data.meshes.new(f'shatter{n}')
    me.from_pydata(verts, [], faces)
    for k, name in enumerate(uv_names):
        me.uv_layers.new(name=name).data.foreach_set('uv', np.array(luv[k], dtype=np.float32).ravel())
    A = np.array(attrs, dtype=np.float32)
    for name, sl in (('_centr', slice(0, 3)), ('_rand', slice(3, 6))):
        me.attributes.new(name, 'FLOAT_VECTOR', 'POINT').data.foreach_set('vector', A[:, sl].ravel())
    me.attributes.new('_cut', 'FLOAT', 'POINT').data.foreach_set('value', A[:, 6].copy())
    N = np.array(lnrm, dtype=np.float32)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-6)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.normals_split_custom_set(N.tolist())
    obj = bpy.data.objects.new(f'shatter{n}', me)
    bpy.context.scene.collection.objects.link(obj)

    # bukti keping rapat = kristal utuh: tembak kisi sinar dari kamera, bandingkan titik kenanya
    t2 = BVHTree.FromPolygons([Vector(v) for v in verts], faces)
    miss = seen = 0
    worst = 0.0
    for x in np.linspace(lo[0], hi[0], 90):
        for z in np.linspace(lo[2], hi[2], 90):
            o, dr = Vector((x, lo[1] - 1, z)), Vector((0, 1, 0))
            a = tree.ray_cast(o, dr)[0]
            if a is None:
                continue
            seen += 1
            b = t2.ray_cast(o, dr)[0]
            if b is None or (a - b).length > 0.004:
                miss += 1
            else:
                worst = max(worst, (a - b).length)
    print(f'[shatter{n}] {kept} keping, {len(faces)} tris, tertutup {100 * (1 - miss / seen):.1f}% dari {seen} sinar, '
          f'selisih maks {worst:.5f}, potongan gagal {failed}, {time.time() - t0:.1f}s', flush=True)
    src.free()
    return obj


def export(obj):
    for o in bpy.context.scene.objects:
        o.select_set(o == obj)
    bpy.context.view_layer.objects.active = obj
    path = os.path.join(OUT, f'{obj.name}.glb')
    bpy.ops.export_scene.gltf(filepath=path, use_selection=True, use_active_scene=True, export_format='GLB',
                              export_yup=True, export_normals=True, export_texcoords=True, export_attributes=True,
                              export_materials='NONE', export_tangents=False, export_apply=True)
    print(f'[export] {os.path.relpath(path, ROOT)} {os.path.getsize(path) / 1024:.0f} KB', flush=True)


scene()
for k, n in enumerate(ONLY):
    o = shatter(n)
    export(o)
    o.location.x = k * 3.2  # berjajar supaya enak dilihat di viewport, sesudah ekspor
