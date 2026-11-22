#!/usr/bin/env python3
"""
Build daq_animated.glb from the ORIGINAL DAQ_board.glb without touching any geometry.

What it does
  * Reads the GLB and keeps every byte of the original BIN chunk (meshes, materials, normals, UVs).
  * Adds ONE glTF animation clip "Explode_Cycle" that moves/rotates the 253 component groups.
  * The PCB node is never animated.
  * Adds node "extras" (compId/category) to the component groups so the website can pick them.
  * Writes components.json (metadata that is really in the model) next to the GLB.

Usage:  python3 tools/build_animated_glb.py DAQ_board.glb public/models
Needs:  Python 3.9+ and numpy only (no Blender, no network).
"""
import json, struct, sys, re, math, collections, os
import numpy as np

SRC = sys.argv[1] if len(sys.argv) > 1 else "DAQ_board.glb"
OUT = sys.argv[2] if len(sys.argv) > 2 else "public/models"
os.makedirs(OUT, exist_ok=True)

# ---------------------------------------------------------------- timing
FPS_SAMPLES = 15            # keyframes per second on eased segments
T_EXPLODE, T_HOLD, T_RETURN = 2.5, 1.5, 2.5
T_END = T_EXPLODE + T_HOLD + T_RETURN
STAGGER = 0.12              # seconds between height tiers

# ---------------------------------------------------------------- read GLB
raw = open(SRC, "rb").read()
magic, ver, total = struct.unpack("<4sII", raw[:12])
assert magic == b"glTF" and ver == 2
off, gltf, binchunk = 12, None, None
while off < len(raw):
    ln, tp = struct.unpack("<I4s", raw[off:off + 8])
    body = raw[off + 8: off + 8 + ln]
    if tp == b"JSON": gltf = json.loads(body)
    elif tp.startswith(b"BIN"): binchunk = body
    off += 8 + ln
N, M, A = gltf["nodes"], gltf["meshes"], gltf["accessors"]


def local(n):
    if "matrix" in n: return np.array(n["matrix"], float).reshape(4, 4).T
    m = np.eye(4)
    if "translation" in n: m[:3, 3] = n["translation"]
    return m


def mesh_bbox(mi):
    mn, mx, tris = np.full(3, np.inf), np.full(3, -np.inf), 0
    for p in M[mi]["primitives"]:
        a = A[p["attributes"]["POSITION"]]
        mn, mx = np.minimum(mn, a["min"]), np.maximum(mx, a["max"])
        if "indices" in p: tris += A[p["indices"]]["count"] // 3
    return mn, mx, tris


def walk(i, W, acc):
    n = N[i]; W = W @ local(n)
    if "mesh" in n:
        mn, mx, t = mesh_bbox(n["mesh"])
        c = np.array([[x, y, z, 1] for x in (mn[0], mx[0]) for y in (mn[1], mx[1]) for z in (mn[2], mx[2])]) @ W.T
        acc["pts"].append(c[:, :3]); acc["meshes"] += 1; acc["tris"] += t
    for ch in n.get("children", []): walk(ch, W, acc)


ASSEMBLY = 1
assert "20Kg_DAQ" in N[ASSEMBLY]["name"]
W_ASM = local(N[0]) @ local(N[ASSEMBLY])


def family(name): return name.split("^")[0]


def category(fam):
    if "PCB" in fam: return "PCB"
    if re.match(r"R_\d", fam): return "Resistors"
    if re.match(r"C_\d", fam): return "Capacitors"
    if fam.startswith("LED"): return "LEDs"
    if fam.startswith(("S2B", "S3B", "S4B", "S5B", "S6B", "HR911105A", "XT60", "BarrelJack",
                       "USB_C", "PinHeader", "PinSocket")): return "Connectors"
    if fam.startswith(("SRR", "LM76003", "AP2114", "IRF")): return "Power Components"
    if fam.startswith("Crystal"): return "Other Components"
    if fam.startswith(("TLV9062", "HX711", "W5500", "LQFP", "SOIC", "SOT-23-5", "SOT-23-6")): return "Integrated Circuits"
    return "Other Components"      # e.g. plain SOT-23 footprints, buzzer


# ---------------------------------------------------------------- gather groups
groups = []
for ci in N[ASSEMBLY]["children"]:
    acc = {"pts": [], "meshes": 0, "tris": 0}
    walk(ci, W_ASM, acc)
    pts = np.vstack(acc["pts"])
    nm = N[ci]["name"]
    groups.append(dict(node=ci, name=nm, fam=family(nm), cat=category(family(nm)),
                       mn=pts.min(0), mx=pts.max(0), meshes=acc["meshes"], tris=acc["tris"]))
pcb = [g for g in groups if g["cat"] == "PCB"]
assert len(pcb) == 1
pcb = pcb[0]
comps = [g for g in groups if g is not pcb]
def mat_to_trs(m):
    """Decompose a rigid 4x4 (column-vector) matrix into translation, quaternion (x,y,z,w), scale."""
    t = m[:3, 3].copy()
    s = np.linalg.norm(m[:3, :3], axis=0)
    R = m[:3, :3] / s
    assert np.linalg.det(R) > 0, "mirrored transform cannot be decomposed"
    tr = R[0, 0] + R[1, 1] + R[2, 2]
    if tr > 0:
        S = math.sqrt(tr + 1.0) * 2; w = 0.25 * S
        x = (R[2, 1] - R[1, 2]) / S; y = (R[0, 2] - R[2, 0]) / S; z = (R[1, 0] - R[0, 1]) / S
    elif R[0, 0] > R[1, 1] and R[0, 0] > R[2, 2]:
        S = math.sqrt(1.0 + R[0, 0] - R[1, 1] - R[2, 2]) * 2
        w = (R[2, 1] - R[1, 2]) / S; x = 0.25 * S; y = (R[0, 1] + R[1, 0]) / S; z = (R[0, 2] + R[2, 0]) / S
    elif R[1, 1] > R[2, 2]:
        S = math.sqrt(1.0 + R[1, 1] - R[0, 0] - R[2, 2]) * 2
        w = (R[0, 2] - R[2, 0]) / S; x = (R[0, 1] + R[1, 0]) / S; y = 0.25 * S; z = (R[1, 2] + R[2, 1]) / S
    else:
        S = math.sqrt(1.0 + R[2, 2] - R[0, 0] - R[1, 1]) * 2
        w = (R[1, 0] - R[0, 1]) / S; x = (R[0, 2] + R[2, 0]) / S; y = (R[1, 2] + R[2, 1]) / S; z = 0.25 * S
    q = np.array([x, y, z, w]); q /= np.linalg.norm(q)
    return t, q, s


def qmul(a, b):
    """Hamilton product a*b, quaternions as (x, y, z, w)."""
    ax, ay, az, aw = a; bx, by, bz, bw = b
    return np.array([aw * bx + ax * bw + ay * bz - az * by,
                     aw * by - ax * bz + ay * bw + az * bx,
                     aw * bz + ax * by - ay * bx + az * bw,
                     aw * bw - ax * bx - ay * by - az * bz])


# glTF forbids animating a node that has a `matrix`. 238 groups have one, so convert it to the
# mathematically identical translation/rotation/scale form. World positions do not change.
for g in comps:
    n = N[g["node"]]
    if "matrix" in n:
        t, q, s = mat_to_trs(np.array(n.pop("matrix"), float).reshape(4, 4).T)
        n["translation"], n["rotation"], n["scale"] = t.tolist(), q.tolist(), s.tolist()
    g["t0"] = np.array(n.get("translation", [0, 0, 0]), float)
    g["q0"] = np.array(n.get("rotation", [0, 0, 0, 1]), float)

# ---------------------------------------------------------------- explode layout
cx = (pcb["mn"][0] + pcb["mx"][0]) / 2
cy = (pcb["mn"][1] + pcb["mx"][1]) / 2
zmid = (pcb["mn"][2] + pcb["mx"][2]) / 2
LIFT = {"Resistors": .014, "Capacitors": .014, "LEDs": .014, "Other Components": .022,
        "Integrated Circuits": .028, "Power Components": .040, "Connectors": .054}
TIER = {"Resistors": 0, "Capacitors": 0, "LEDs": 0, "Other Components": 1,
        "Integrated Circuits": 1, "Power Components": 2, "Connectors": 3}
BOTTOM_LIFT = {"Connectors": .030}
SPREAD = 0.22   # outward XY spread proportional to distance from board centre

for g in comps:
    c = (g["mn"] + g["mx"]) / 2
    g["side"] = 1 if c[2] > zmid else -1
    lift = LIFT[g["cat"]]
    if g["side"] < 0: lift = BOTTOM_LIFT.get(g["cat"], .016)
    g["delta"] = np.array([SPREAD * (c[0] - cx), SPREAD * (c[1] - cy), g["side"] * lift])
    g["tier"] = TIER[g["cat"]]
    g["yaw"] = 0.0
    if g["cat"] in ("Connectors", "Integrated Circuits", "Power Components"):
        g["yaw"] = math.radians(3.0) * (1 if g["node"] % 2 else -1)   # subtle, alternating


# ---------------------------------------------------------------- easing: cubic-bezier(0.65, 0, 0.35, 1)
def bezier_ease(x, p1=(0.65, 0.0), p2=(0.35, 1.0)):
    x = min(max(x, 0.0), 1.0)
    if x in (0.0, 1.0): return x
    bx = lambda t: 3 * (1 - t) ** 2 * t * p1[0] + 3 * (1 - t) * t ** 2 * p2[0] + t ** 3
    by = lambda t: 3 * (1 - t) ** 2 * t * p1[1] + 3 * (1 - t) * t ** 2 * p2[1] + t ** 3
    lo, hi = 0.0, 1.0
    for _ in range(40):
        mid = (lo + hi) / 2
        if bx(mid) < x: lo = mid
        else: hi = mid
    return by((lo + hi) / 2)


max_tier = max(g["tier"] for g in comps)


def progress(t, tier):
    """0 = assembled, 1 = exploded, for a time and a height tier (staggered, eased)."""
    dur = T_EXPLODE - max_tier * STAGGER
    if t <= T_EXPLODE:                                   # explode: low tiers first
        return bezier_ease((t - tier * STAGGER) / dur)
    if t <= T_EXPLODE + T_HOLD: return 1.0
    tt = t - (T_EXPLODE + T_HOLD)                        # return: high tiers first
    return 1.0 - bezier_ease((tt - (max_tier - tier) * STAGGER) / dur)


n_seg = int(round(T_EXPLODE * FPS_SAMPLES))
times = sorted(set([round(i * T_EXPLODE / n_seg, 6) for i in range(n_seg + 1)]
                   + [T_EXPLODE + T_HOLD]
                   + [round(T_EXPLODE + T_HOLD + i * T_RETURN / n_seg, 6) for i in range(n_seg + 1)]))
times = np.array(times, dtype=np.float32)
assert abs(float(times[-1]) - T_END) < 1e-4

# ---------------------------------------------------------------- append animation data to the BIN chunk
bin_out = bytearray(binchunk)
orig_bin_len = len(binchunk)


def add_accessor(arr, typ, minmax=False):
    while len(bin_out) % 4: bin_out.append(0)
    data = np.ascontiguousarray(arr, dtype=np.float32).tobytes()
    gltf["bufferViews"].append({"buffer": 0, "byteOffset": len(bin_out), "byteLength": len(data)})
    bin_out.extend(data)
    acc = {"bufferView": len(gltf["bufferViews"]) - 1, "componentType": 5126, "count": len(arr), "type": typ}
    if minmax:
        acc["min"] = [float(arr.min())]; acc["max"] = [float(arr.max())]
    gltf["accessors"].append(acc)
    return len(gltf["accessors"]) - 1


time_acc = add_accessor(times, "SCALAR", minmax=True)
samplers, channels = [], []


def sampler(out_acc):
    samplers.append({"input": time_acc, "output": out_acc, "interpolation": "LINEAR"})
    return len(samplers) - 1


for g in comps:
    p = np.array([progress(float(t), g["tier"]) for t in times])
    trans = g["t0"][None, :] + p[:, None] * g["delta"][None, :]
    channels.append({"sampler": sampler(add_accessor(trans, "VEC3")),
                     "target": {"node": g["node"], "path": "translation"}})
    if g["yaw"]:
        a = p * g["yaw"]            # extra rotation about parent-space Z (= board normal), on top of the original
        q = np.stack([qmul(np.array([0, 0, math.sin(x / 2), math.cos(x / 2)]), g["q0"]) for x in a])
        channels.append({"sampler": sampler(add_accessor(q, "VEC4")),
                         "target": {"node": g["node"], "path": "rotation"}})

gltf["animations"] = [{"name": "Explode_Cycle", "samplers": samplers, "channels": channels}]
gltf["buffers"][0]["byteLength"] = len(bin_out)

# ---------------------------------------------------------------- node extras + metadata
fam_counter = collections.Counter()
meta = []
for i, g in enumerate(sorted(comps, key=lambda x: x["node"])):
    fam_counter[g["fam"]] += 1
    cid = f"C{i + 1:03d}"
    N[g["node"]].setdefault("extras", {}).update({"compId": cid, "category": g["cat"]})
    size = (g["mx"] - g["mn"]) * 1000
    meta.append({
        "id": cid, "name": f'{g["fam"]} #{fam_counter[g["fam"]]}', "part": g["fam"], "category": g["cat"],
        "nodeName": g["name"], "nodeIndex": g["node"], "parentAssembly": N[ASSEMBLY]["name"],
        "meshCount": g["meshes"], "triangles": int(g["tris"]),
        "sizeMm": [round(float(v), 2) for v in size],
        "side": "top" if g["side"] > 0 else "bottom",
    })
N[pcb["node"]].setdefault("extras", {}).update({"compId": "PCB", "category": "PCB", "isPCB": True})
meta_doc = {
    "source": os.path.basename(SRC), "assembly": N[ASSEMBLY]["name"],
    "pcb": {"nodeName": pcb["name"], "triangles": int(pcb["tris"]),
            "sizeMm": [round(float(v), 2) for v in (pcb["mx"] - pcb["mn"]) * 1000]},
    "clip": {"name": "Explode_Cycle", "explode": T_EXPLODE, "hold": T_HOLD, "return": T_RETURN, "duration": T_END},
    "components": meta,
}
json.dump(meta_doc, open(os.path.join(OUT, "components.json"), "w"), indent=1)

# ---------------------------------------------------------------- write the GLB
js = json.dumps(gltf, separators=(",", ":")).encode()
js += b" " * ((-len(js)) % 4)
final_bin = bytes(bin_out) + b"\0" * ((-len(bin_out)) % 4)
glb = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(js) + 8 + len(final_bin))
glb += struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(final_bin), b"BIN\0") + final_bin
path = os.path.join(OUT, "daq_animated.glb")
open(path, "wb").write(glb)
print(f"wrote {path} ({len(glb) / 1e6:.1f} MB), {len(comps)} animated groups, "
      f"{len(channels)} channels, {len(times)} keyframes")
print("original BIN preserved byte-for-byte:", final_bin[:orig_bin_len] == binchunk)
