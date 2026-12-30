"""Buang cangkang rongga dari crystal{1,2,3}.glb mentah (tools/blender/out), tanpa menyentuh UV dan bake yang ada.

Pakai (dari root projek):  python tools/blender/strip_cavity.py   lalu finalize_crystals.py --geo

Rongga = pulau segitiga terpisah di dalam kulit kristal. Di refraksi dua lapis kita ia muncul sebagai kapsul lonjong
pucat di tengah es. Vertex disatukan lewat posisi (UV memecah vertex), pulau selain yang terbesar dihapus dari index.
"""
import json
import os
import struct

import numpy as np

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out')
CT = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}


def strip(path):
    b = bytearray(open(path, 'rb').read())
    jl = struct.unpack_from('<I', b, 12)[0]
    j = json.loads(b[20:20 + jl])
    base = 20 + jl + 8
    prim = j['meshes'][0]['primitives'][0]

    def acc(i):
        a = j['accessors'][i]
        v = j['bufferViews'][a['bufferView']]
        n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
        off = base + v.get('byteOffset', 0) + a.get('byteOffset', 0)
        return np.frombuffer(b, CT[a['componentType']], a['count'] * n, off).reshape(-1, n), off
    pos, _ = acc(prim['attributes']['POSITION'])
    idx, off = acc(prim['indices'])
    tri = idx.reshape(-1, 3).astype(np.int64)
    _, weld = np.unique(np.round(pos, 5), axis=0, return_inverse=True)
    t = weld.reshape(-1)[tri]
    lab = np.arange(t.max() + 1)
    while True:  # label terkecil merambat sampai stabil
        m = lab[t].min(1)
        new = lab.copy()
        for k in range(3):
            np.minimum.at(new, t[:, k], m)
        if (new == lab).all():
            break
        lab = new
    part = lab[t[:, 0]]
    ids, cnt = np.unique(part, return_counts=True)
    keep = tri[part == ids[cnt.argmax()]]
    print(os.path.basename(path), 'pulau', dict(zip(ids.tolist(), cnt.tolist())), '->', len(keep), 'tris')
    if len(ids) == 1:
        return
    a = j['accessors'][prim['indices']]
    raw = keep.astype(CT[a['componentType']]).tobytes()
    b[off:off + len(raw)] = raw
    a['count'] = int(keep.size)
    a.pop('min', None), a.pop('max', None)
    js = json.dumps(j, separators=(',', ':')).encode()
    js += b' ' * (-len(js) % 4)
    body = bytes(b[20 + jl:])
    head = struct.pack('<4sIIII', b'glTF', 2, 20 + len(js) + len(body), len(js), 0x4E4F534A)
    open(path, 'wb').write(head + js + body)


for n in (1, 2, 3):
    strip(os.path.join(OUT, f'crystal{n}.glb'))
