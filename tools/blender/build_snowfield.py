"""Bake cahaya hamparan salju (28 Des 2026), Blender headless, CPU.

Pakai (dari root projek):
  "C:/Program Files/Blender Foundation/Blender 5.1/blender.exe" --background --factory-startup \
      --python tools/blender/build_snowfield.py -- [--quick] [--only inner,outer,contact,glow]
Lalu:  python tools/blender/build_snowmesh.py   (tinggi vertex, tekstur detail, PNG -> WebP)

Bentuknya dari snow_height.py. Pencahayaan, matahari, dan langit = build_valley.py, jadi warnanya menyambung dengan
igloo dan gunung yang sudah ada. Bake (proyeksi atas, u = x / ukuran + 0.5, v = 0.5 - z / ukuran):
  snow_inner    64 px/m    persegi 32 m di sekitar igloo, tanpa igloo
  snow_outer    16 px/m    persegi 128 m
  snow_contact  85 px/m    persegi 12 m DENGAN igloo (AO + bayangan di kaki bata)
  snow_glow     32 px/m    persegi 32 m, hanya cahaya titik dari dalam igloo
"""
import os
import re
import sys
import time

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import snow_height as S  # noqa: E402

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
QUICK = '--quick' in ARGS
ONLY = (ARGS[ARGS.index('--only') + 1] if '--only' in ARGS else 'inner,outer,contact,glow').split(',')
OUT = os.path.join(HERE, 'out', 'bakes')
os.makedirs(OUT, exist_ok=True)


def load(name):
    src = open(os.path.join(HERE, name), encoding='utf-8').read()
    src = re.sub(r'^main\(\)\s*$', 'pass', src, flags=re.M)
    argv, sys.argv = sys.argv, ['blender']  # argumen kita jangan dibaca skrip itu
    ns = {'__name__': name, '__file__': os.path.join(HERE, name)}
    exec(compile(src, name, 'exec'), ns)
    sys.argv = argv
    return ns


V = load('build_valley.py')
INNER, OUTER, CONTACT = 32.0, 128.0, 12.0
GRID = 420 if QUICK else 1100
SPP = 12 if QUICK else 40
K = 4 if QUICK else 1


def grid_mesh(name, half, n, hole=0.0):
    a = np.linspace(-half, half, n + 1)
    X, Z = np.meshgrid(a, a)
    H, R = S.snow_height(X, Z)
    idx = np.arange((n + 1) ** 2, dtype=np.int32).reshape(n + 1, n + 1)
    q = np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], -1).reshape(-1, 4)
    if hole:
        c = (a[:-1] + a[1:]) / 2
        CX, CZ = np.meshgrid(c, c)
        q = q[(np.maximum(np.abs(CX), np.abs(CZ)) > hole).ravel()]
    me = bpy.data.meshes.new(name)
    me.vertices.add(X.size)
    me.vertices.foreach_set('co', np.stack([X.ravel(), -Z.ravel(), H.ravel()], -1).astype(np.float32).ravel())
    me.loops.add(q.size)
    me.loops.foreach_set('vertex_index', q.ravel())
    me.polygons.add(len(q))
    me.polygons.foreach_set('loop_start', np.arange(0, q.size, 4, dtype=np.int32))
    me.polygons.foreach_set('use_smooth', np.ones(len(q), dtype=bool))
    me.update(calc_edges=True)
    at = me.attributes.new('rock', 'FLOAT', 'POINT')
    at.data.foreach_set('value', R.astype(np.float32).ravel())
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    print(f'[mesh] {name} {len(q)} quad, tinggi {H.min():.2f}..{H.max():.2f}', flush=True)
    return ob


def material():
    """Salju dengan batu di bawahnya: batu hanya kelihatan di sisi miring, bagian datar tertutup salju."""
    m = bpy.data.materials.new('snowfield')
    m.use_nodes = True
    nt = m.node_tree
    N, L = nt.nodes.new, nt.links.new
    b = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Roughness'].default_value = 0.92
    rock = N('ShaderNodeAttribute')
    rock.attribute_name = 'rock'
    geo, sep = N('ShaderNodeNewGeometry'), N('ShaderNodeSeparateXYZ')
    L(geo.outputs['Normal'], sep.inputs['Vector'])
    steep = N('ShaderNodeMapRange')
    steep.inputs['From Min'].default_value, steep.inputs['From Max'].default_value = 0.93, 0.74
    L(sep.outputs['Z'], steep.inputs['Value'])
    mul = N('ShaderNodeMath')
    mul.operation = 'MULTIPLY'
    L(rock.outputs['Fac'], mul.inputs[0])
    L(steep.outputs['Result'], mul.inputs[1])
    ramp = N('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (0.86, 0.88, 0.93, 1)
    ramp.color_ramp.elements[1].color = (0.27, 0.28, 0.33, 1)
    ramp.color_ramp.elements[1].position = 0.75
    L(mul.outputs['Value'], ramp.inputs['Fac'])
    L(ramp.outputs['Color'], b.inputs['Base Color'])
    return m


def bake(ob, name, px, size):
    V['set_planar_uv'](ob, size, size)
    V['bake'](ob, os.path.join(OUT, f'{name}.png'), px // K)


def main():
    t0 = time.time()
    sc = V['reset_scene']()
    sc.cycles.samples = SPP
    sc.render.bake.margin = 8
    V['set_world'](V['SKY_COLOR'], V['SKY_STRENGTH'])
    sun = V['add_sun']()
    mat = material()
    inner = grid_mesh('inner', INNER / 2, GRID)
    outer = grid_mesh('outer', OUTER / 2, GRID, hole=INNER / 2)
    for o in (inner, outer):
        o.data.materials.append(mat)
    if 'inner' in ONLY:
        bake(inner, 'snow_inner', 2048, INNER)
    if 'outer' in ONLY:
        # bagian tengah outer bolong (dipakai inner), diisi grid jarang sendiri supaya mip dan filter tidak gelap
        fill = grid_mesh('fill', OUTER / 2, GRID)
        fill.data.materials.append(mat)
        inner.hide_render = outer.hide_render = True
        bake(fill, 'snow_outer', 2048, OUTER)
        bpy.data.objects.remove(fill)
        inner.hide_render = outer.hide_render = False
    if 'contact' in ONLY:
        I = load('build_igloo.py')
        igloo, _c, _i = I['build_igloo']()
        igloo.data.materials.append(I['brick_material']())
        bake(inner, 'snow_contact', 1024, CONTACT)
        igloo.hide_render = True
    if 'glow' in ONLY:
        next(n for n in sc.world.node_tree.nodes if n.type == 'BACKGROUND').inputs['Strength'].default_value = 0.0
        sun.hide_render = True
        pl = bpy.data.lights.new('IglooGlow', 'POINT')
        pl.energy, pl.shadow_soft_size, pl.color = V['GLOW_ENERGY'], 1.2, (0.78, 0.86, 1.0)
        po = bpy.data.objects.new('IglooGlow', pl)
        po.location = (0, 0, 0.6)
        sc.collection.objects.link(po)
        bake(inner, 'snow_glow', 1024, INNER)
    print(f'[done] {time.time() - t0:.1f}s', flush=True)


main()
