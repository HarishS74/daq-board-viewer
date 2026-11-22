#!/usr/bin/env python3
"""
Independently verify daq_animated.glb against the ORIGINAL GLB.

Checks
  1. Original BIN data (all geometry) is byte-identical inside the new file.
  2. Mesh/material/node counts are unchanged; one animation with valid channels.
  3. No animated node has a `matrix`; the PCB node is never a target.
  4. World transform of EVERY mesh node at t=0 and t=end equals the original (assembled state).
  5. Exploded state: reports AABB overlaps between component groups (vs. the assembled baseline).

Usage: python3 tools/verify_glb.py DAQ_board.glb public/models/daq_animated.glb
"""
import json, struct, sys, itertools
import numpy as np


def read(path):
    raw = open(path, "rb").read()
    off, js, bn = 12, None, None
    while off < len(raw):
        ln, tp = struct.unpack("<I4s", raw[off:off + 8])
        body = raw[off + 8: off + 8 + ln]
        if tp == b"JSON": js = json.loads(body)
        elif tp.startswith(b"BIN"): bn = body
        off += 8 + ln
    return js, bn


def quat_to_mat(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def node_local(n, override=None):
    override = override or {}
    if "matrix" in n and not override: return np.array(n["matrix"], float).reshape(4, 4).T
    t = override.get("translation", n.get("translation", [0, 0, 0]))
    q = override.get("rotation", n.get("rotation", [0, 0, 0, 1]))
    s = n.get("scale", [1, 1, 1])
    m = np.eye(4); m[:3, :3] = quat_to_mat(q) * np.array(s)[None, :]; m[:3, 3] = t
    return m


def read_acc(g, b, i):
    a = g["accessors"][i]; bv = g["bufferViews"][a["bufferView"]]
    n = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a["type"]]
    off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    return np.frombuffer(b, "<f4", a["count"] * n, off).reshape(a["count"], n).astype(float)


def sample(g, b, anim, t):
    """Return {node: {path: value}} at time t (LINEAR interpolation, quaternions normalized lerp)."""
    out = {}
    for ch in anim["channels"]:
        s = anim["samplers"][ch["sampler"]]
        ts = read_acc(g, b, s["input"])[:, 0]; vs = read_acc(g, b, s["output"])
        i = int(np.clip(np.searchsorted(ts, t, side="right") - 1, 0, len(ts) - 2))
        f = 0.0 if ts[i + 1] == ts[i] else np.clip((t - ts[i]) / (ts[i + 1] - ts[i]), 0, 1)
        v = vs[i] * (1 - f) + vs[i + 1] * f
        if ch["target"]["path"] == "rotation": v = v / np.linalg.norm(v)
        out.setdefault(ch["target"]["node"], {})[ch["target"]["path"]] = v
    return out


def world_matrices(g, overrides):
    N = g["nodes"]; W = {}
    def rec(i, P):
        m = P @ node_local(N[i], overrides.get(i)); W[i] = m
        for c in N[i].get("children", []): rec(c, m)
    for r in g["scenes"][0]["nodes"]: rec(r, np.eye(4))
    return W


def main(orig_path, new_path):
    go, bo = read(orig_path); gn, bn = read(new_path)
    ok = True
    def check(label, cond, extra=""):
        nonlocal ok; ok &= bool(cond); print(("PASS " if cond else "FAIL ") + label, extra)

    check("original BIN data identical inside new file", bn[:len(bo)] == bo)
    for k in ("nodes", "meshes", "materials", "scenes"):
        check(f"{k} count unchanged", len(go[k]) == len(gn[k]), f"({len(gn[k])})")
    check("exactly one animation", len(gn.get("animations", [])) == 1)
    anim = gn["animations"][0]
    targets = {c["target"]["node"] for c in anim["channels"]}
    pcb = [i for i, n in enumerate(gn["nodes"]) if n.get("extras", {}).get("isPCB")]
    check("PCB node found", len(pcb) == 1, str(pcb))
    pcb_sub = set(); stack = list(pcb)
    while stack:
        x = stack.pop(); pcb_sub.add(x); stack += gn["nodes"][x].get("children", [])
    check("PCB node and children never animated", not (targets & pcb_sub))
    check("no animated node has a matrix", all("matrix" not in gn["nodes"][t] for t in targets))
    dur = max(read_acc(gn, bn, s["input"])[-1, 0] for s in anim["samplers"])
    print(f"     clip duration {dur:.2f}s, {len(anim['channels'])} channels, {len(targets)} animated nodes")

    Wo = world_matrices(go, {})
    # assembled state: t=0 and t=end must reproduce original world matrices of every node
    for label, t in (("t=0", 0.0), ("t=end", dur)):
        Wn = world_matrices(gn, sample(gn, bn, anim, t))
        err = max(np.abs(Wn[i] - Wo[i]).max() for i in Wo)
        check(f"assembled pose at {label} equals original (max abs error {err:.2e} m)", err < 1e-6)

    # exploded-state overlap check (AABB of each component group)
    def bboxes(W):
        res = {}
        for c in gn["nodes"][1]["children"]:
            if c in pcb: continue
            pts = []
            def rec(i):
                n = gn["nodes"][i]
                if "mesh" in n:
                    mn = np.full(3, np.inf); mx = np.full(3, -np.inf)
                    for p in gn["meshes"][n["mesh"]]["primitives"]:
                        a = gn["accessors"][p["attributes"]["POSITION"]]
                        mn = np.minimum(mn, a["min"]); mx = np.maximum(mx, a["max"])
                    cs = np.array([[x, y, z, 1] for x in (mn[0], mx[0]) for y in (mn[1], mx[1]) for z in (mn[2], mx[2])]) @ W[i].T
                    pts.append(cs[:, :3])
                for ch in n.get("children", []): rec(ch)
            rec(c)
            P = np.vstack(pts); res[c] = (P.min(0), P.max(0))
        return res
    def overlaps(bb, shrink=1e-5):
        ids = list(bb); cnt = 0; ex = []
        for a, b in itertools.combinations(ids, 2):
            (amn, amx), (bmn, bmx) = bb[a], bb[b]
            if np.all(amn + shrink < bmx) and np.all(bmn + shrink < amx):
                cnt += 1
                if len(ex) < 4: ex.append((gn["nodes"][a]["name"].split("^")[0], gn["nodes"][b]["name"].split("^")[0]))
        return cnt, ex
    base, bex = overlaps(bboxes(Wo))
    t_ex = float(gn.get("extras", {}).get("tExplode", 2.5))
    Wx = world_matrices(gn, sample(gn, bn, anim, 2.5 + 0.75))
    exp, eex = overlaps(bboxes(Wx))
    print(f"     AABB overlaps between component groups: assembled={base}, fully exploded={exp}")
    if exp: print("     examples (exploded):", eex)
    print("\nRESULT:", "ALL CHECKS PASSED" if ok else "SOME CHECKS FAILED")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
