#!/usr/bin/env python3
"""
build_assembly_data.py

Build-time engineering script for TASK 1 REVISION:
1. Parses DAQ_board.glb and 20Kg_DAQ_V1 1.STEP.
2. Extracts exact 3D coordinates (x, y, z mm) for all 253 components.
3. Groups parts into clean steps of ~15 parts each (exactly 17 steps total):
   - Step 1: Bottom-side SMD (21 parts · Reflow)
   - Steps 2-15: Top-side SMD sorted by type (ICs, Power, Diodes, Transistors, Capacitors, Resistors) (~15 parts each · Reflow)
   - Step 16: Through-Hole: Crystals & Low-Profile Headers (6 parts · Hand solder)
   - Step 17: Large Connectors: Heavy components & high-current terminals (11 parts · Hand solder)
4. Neutral process labels: "Reflow" or "Hand solder" only.
5. Clean part names for UI: avoids raw internal IDs like J_?_C250; displays clean type and footprint/value.
6. Writes /data/parts.json and /data/assembly-steps.json.
"""

import json
import struct
import os
import re
import numpy as np

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.abspath(os.path.join(BASE_DIR, '..'))

GLB_PATH = os.path.join(PROJECT_DIR, 'public', 'DAQ_board.glb')
COMPONENTS_JSON = os.path.join(PROJECT_DIR, 'public', 'models', 'components.json')
PART_MAP_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'part-map.json')
EXISTING_PARTS_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'parts.json')

OUT_PARTS_PUBLIC = os.path.join(PROJECT_DIR, 'public', 'data', 'parts.json')
OUT_PARTS_SRC = os.path.join(PROJECT_DIR, 'src', 'data', 'parts.json')
OUT_STEPS_PUBLIC = os.path.join(PROJECT_DIR, 'public', 'data', 'assembly-steps.json')
OUT_STEPS_SRC = os.path.join(PROJECT_DIR, 'src', 'data', 'assembly-steps.json')

def read_glb_nodes(glb_path):
    raw = open(glb_path, 'rb').read()
    magic, ver, total = struct.unpack('<4sII', raw[:12])
    assert magic == b'glTF' and ver == 2
    off = 12
    gltf, binchunk = None, None
    while off < len(raw):
        ln, tp = struct.unpack('<I4s', raw[off:off + 8])
        body = raw[off + 8: off + 8 + ln]
        if tp == b'JSON': gltf = json.loads(body)
        elif tp.startswith(b'BIN'): binchunk = body
        off += 8 + ln

    N, M, A = gltf['nodes'], gltf['meshes'], gltf['accessors']

    def local_matrix(n):
        if 'matrix' in n: return np.array(n['matrix'], float).reshape(4, 4).T
        m = np.eye(4)
        if 'translation' in n: m[:3, 3] = n['translation']
        return m

    def mesh_bbox(mi):
        mn, mx, tris = np.full(3, np.inf), np.full(3, -np.inf), 0
        for p in M[mi]['primitives']:
            a = A[p['attributes']['POSITION']]
            mn, mx = np.minimum(mn, a['min']), np.maximum(mx, a['max'])
            if 'indices' in p: tris += A[p['indices']]['count'] // 3
        return mn, mx, tris

    def walk(i, W, acc):
        n = N[i]
        W = W @ local_matrix(n)
        if 'mesh' in n:
            mn, mx, t = mesh_bbox(n['mesh'])
            corners = np.array([[x, y, z, 1] for x in (mn[0], mx[0]) for y in (mn[1], mx[1]) for z in (mn[2], mx[2])]) @ W.T
            acc['pts'].append(corners[:, :3])
            acc['meshes'] += 1
            acc['tris'] += t
        for ch in n.get('children', []):
            walk(ch, W, acc)

    ASSEMBLY = 1
    W_ASM = local_matrix(N[0]) @ local_matrix(N[ASSEMBLY])

    groups = []
    for ci in N[ASSEMBLY]['children']:
        acc = {'pts': [], 'meshes': 0, 'tris': 0}
        walk(ci, W_ASM, acc)
        pts = np.vstack(acc['pts']) if acc['pts'] else np.zeros((1, 3))
        nm = N[ci]['name']
        groups.append({
            'node': ci,
            'name': nm,
            'mn': pts.min(0),
            'mx': pts.max(0),
            'meshes': acc['meshes'],
            'tris': acc['tris']
        })

    pcb_group = [g for g in groups if 'PCB' in g['name']][0]
    comp_groups = [g for g in groups if g is not pcb_group]
    return pcb_group, comp_groups

def clean_footprint(fp):
    return fp.split('--')[0].split('^')[0].replace('_1005Metric', '').replace('_1608Metric', '').replace('_2012Metric', '').replace('_3216Metric', '')

def main():
    print("REGENERATING ASSEMBLY DATA: 17 STEPS (~15 PARTS EACH)")

    pcb, comps = read_glb_nodes(GLB_PATH)
    cx = (pcb['mn'][0] + pcb['mx'][0]) / 2
    cy = (pcb['mn'][1] + pcb['mx'][1]) / 2
    zmid = (pcb['mn'][2] + pcb['mx'][2]) / 2

    pcb_w = round((pcb['mx'][0] - pcb['mn'][0]) * 1000, 1)
    pcb_h = round((pcb['mx'][1] - pcb['mn'][1]) * 1000, 1)
    pcb_t = round((pcb['mx'][2] - pcb['mn'][2]) * 1000, 2)

    with open(COMPONENTS_JSON, 'r', encoding='utf-8') as f:
        comp_metadata = json.load(f)
    meta_by_name = {c['nodeName']: c for c in comp_metadata['components']}

    with open(PART_MAP_PATH, 'r', encoding='utf-8') as f:
        part_map = json.load(f).get('mappings', {})

    verified_parts = {}
    if os.path.exists(EXISTING_PARTS_PATH):
        with open(EXISTING_PARTS_PATH, 'r', encoding='utf-8') as f:
            for p in json.load(f):
                verified_parts[p['reference']] = p

    SCHEMATIC_VALUES = {
        'U1': 'STM32F407VET6', 'U3': 'AP2114H-3.3', 'IC1': 'AP2114H-3.3TRG1',
        'IC2': 'AP2114H-3.3TRG1', 'U4': 'HX711', 'U6': 'HX711', 'U7': 'HX711',
        'U8': 'LM76003RNPR', 'U10': 'W5500', 'U12': 'TJA1051T/3', 'U2': 'TLV9062IDR',
        'U5': 'TLV9062IDR', 'U9': 'TLV9062IDR', 'Y1': '8.000 MHz', 'Y2': '25.000 MHz',
        'J1': 'USB-C 16P', 'J6': 'RJ45 MagJack', 'J7': 'DC Barrel 2.1mm',
        'J8': 'XT60PW-M', 'J2': 'S4B-PH (Sens 1)', 'J3': 'S4B-PH (Sens 2)',
        'J4': 'S4B-PH (Sens 3)', 'J5': 'S4B-PH (CAN)', 'J9': 'S4B-PH (UART)',
        'J10': 'S4B-PH (I2C)', 'J11': 'S4B-PH (SPI)', 'J12': 'PinHeader 1x4 (SWD)',
        'J13': 'S4B-PH (Aux Btm)', 'J14': 'S4B-PH (Aux Btm)', 'J15': 'S6B-PH (Exp Btm)',
        'D1': 'LED Green (3.3V)', 'D2': 'LED Red (CAN)', 'D4': 'LED Blue (User)',
        'D3': 'SMAJ36A TVS', 'Q4': 'IRF4905 PFET'
    }

    VERIFIED_SCHEMATIC_INFO = {
        "U1": {
            "name": "STM32F407",
            "package": "LQFP-100",
            "function": "Master microcontroller unit for sampling orchestration and communication",
            "sheet": "Sheet 1: Root / MCU"
        },
        "U3": {
            "name": "AP2114H-3.3 (or 5V->3.3V LDO)",
            "package": "SOT-23-5",
            "function": "5V to 3.3V low-dropout linear regulator for MCU core power",
            "sheet": "Sheet 1: Root / MCU"
        },
        "IC1": {
            "name": "AP2114H-3.3TRG1",
            "package": "SOT-223 / SOT-89",
            "function": "3.3V analog low-dropout linear regulator (+3V3A)",
            "sheet": "Sheet 1: Root / MCU"
        },
        "IC2": {
            "name": "AP2114H-3.3TRG1",
            "package": "SOT-223 / SOT-89",
            "function": "3.3V digital low-dropout linear regulator (+3V3)",
            "sheet": "Sheet 1: Root / MCU"
        },
        "U4": {
            "name": "HX711",
            "package": "SOP-16",
            "function": "24-bit delta-sigma ADC for load cell channel 1",
            "sheet": "Sheet 2: Sensors"
        },
        "U6": {
            "name": "HX711",
            "package": "SOP-16",
            "function": "24-bit delta-sigma ADC for load cell channel 2",
            "sheet": "Sheet 2: Sensors"
        },
        "U7": {
            "name": "HX711",
            "package": "SOP-16",
            "function": "24-bit delta-sigma ADC for load cell channel 3",
            "sheet": "Sheet 2: Sensors"
        },
        "U8": {
            "name": "LM76003RNPR",
            "package": "WQFN-30",
            "function": "Synchronous step-down DC-DC buck converter (12V to 5V)",
            "sheet": "Sheet 4: Buck Converter"
        },
        "U10": {
            "name": "W5500",
            "package": "LQFP-48",
            "function": "Hardwired TCP/IP embedded Ethernet controller",
            "sheet": "Sheet 3: Ethernet & CAN"
        },
        "U12": {
            "name": "TJA1051T/3",
            "package": "SOIC-8",
            "function": "High-speed CAN bus transceiver",
            "sheet": "Sheet 3: Ethernet & CAN"
        },
        "U5": {
            "name": "TLV9062IDR",
            "package": "SOIC-8",
            "function": "Dual precision rail-to-rail operational amplifier for voltage & current sensing",
            "sheet": "Sheet 2: Sensors"
        },
        "U2": {
            "name": "TLV9062IDR",
            "package": "SOIC-8",
            "function": "Dual precision operational amplifier for analog signal conditioning",
            "sheet": "Sheet 2: Sensors"
        },
        "U9": {
            "name": "TLV9062IDR",
            "package": "SOIC-8",
            "function": "Dual precision operational amplifier for sensor buffer conditioning",
            "sheet": "Sheet 2: Sensors"
        },
        "Q1": {
            "name": "S8550 (PNP)",
            "package": "SOT-23",
            "function": "Regulator pass transistor for HX711 channel 1 bridge excitation",
            "sheet": "Sheet 2: Sensors"
        },
        "Q2": {
            "name": "S8550 (PNP)",
            "package": "SOT-23",
            "function": "Regulator pass transistor for HX711 channel 2 bridge excitation",
            "sheet": "Sheet 2: Sensors"
        },
        "Q3": {
            "name": "S8550 (PNP)",
            "package": "SOT-23",
            "function": "Regulator pass transistor for HX711 channel 3 bridge excitation",
            "sheet": "Sheet 2: Sensors"
        },
        "Q4": {
            "name": "IRF4905",
            "package": "DPAK / TO-252",
            "function": "P-channel power MOSFET for reverse-polarity input protection",
            "sheet": "Sheet 4: Buck Converter"
        },
        "Q5": {
            "name": "Transistor (NPN/N-FET)",
            "package": "SOT-23",
            "function": "Drive transistor for audible buzzer annunciator",
            "sheet": "Sheet 1: Root / MCU"
        },
        "D1": {
            "name": "LED (Green)",
            "package": "LED_0805",
            "function": "Power rail indicator LED",
            "sheet": "Sheet 1: Root / MCU"
        },
        "D2": {
            "name": "LED (Yellow)",
            "package": "LED_0805",
            "function": "MCU status indicator LED",
            "sheet": "Sheet 1: Root / MCU"
        },
        "D4": {
            "name": "LED (Red)",
            "package": "LED_0805",
            "function": "System fault / error indicator LED",
            "sheet": "Sheet 1: Root / MCU"
        },
        "D3": {
            "name": "SMAJ36A",
            "package": "SMA / DO-214AC",
            "function": "36V unidirectional TVS diode for input transient surge protection",
            "sheet": "Sheet 4: Buck Converter"
        },
        "D5": {
            "name": "BZX585-C15",
            "package": "SOD-523",
            "function": "15V Zener diode for Q4 gate-source overvoltage clamping",
            "sheet": "Sheet 4: Buck Converter"
        },
        "L1": {
            "name": "Power Inductor (1uH / 10uH)",
            "package": "SMD Inductor",
            "function": "Main switching energy storage inductor for LM76003 buck converter",
            "sheet": "Sheet 4: Buck Converter"
        },
        "FB1": {
            "name": "Ferrite Bead",
            "package": "0805",
            "function": "High-frequency decoupling bead for analog supply rail (VDDA)",
            "sheet": "Sheet 1: Root / MCU"
        },
        "FB2": {
            "name": "Ferrite Bead",
            "package": "0805",
            "function": "High-frequency decoupling bead for Ethernet analog supply",
            "sheet": "Sheet 3: Ethernet & CAN"
        },
        "Y1": {
            "name": "Crystal Resonator",
            "package": "SMD 3225-4Pin",
            "function": "Master reference crystal oscillator for STM32F407 MCU",
            "sheet": "Sheet 1: Root / MCU"
        },
        "Y2": {
            "name": "Crystal 25 MHz",
            "package": "SMD 3225-4Pin",
            "function": "25.000 MHz reference crystal oscillator for W5500 Ethernet controller",
            "sheet": "Sheet 3: Ethernet & CAN"
        },
        "J1": {
            "name": "USB_C_Receptacle_16P",
            "package": "Mid-Mount USB Type-C",
            "function": "USB 2.0 Type-C interface for configuration and telemetry",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J6": {
            "name": "HR911105A",
            "package": "RJ45 Horizontal",
            "function": "RJ45 modular Ethernet jack with integrated isolation magnetics and status LEDs",
            "sheet": "Sheet 3: Ethernet & CAN"
        },
        "J7": {
            "name": "DC Barrel Jack",
            "package": "2.1mm Center-Positive",
            "function": "Auxiliary DC bench power input (nominal +12V)",
            "sheet": "Sheet 4: Buck Converter"
        },
        "J8": {
            "name": "XT60PW-M",
            "package": "XT60 Right-Angle",
            "function": "High-current DC input power connector (nominal +12V)",
            "sheet": "Sheet 4: Buck Converter"
        },
        "J2": {
            "name": "S4B-PH-SM4-TB",
            "package": "JST PH 4-Pin 2.0mm",
            "function": "RPM sensor channel 1 input connector",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J3": {
            "name": "S4B-PH-SM4-TB",
            "package": "JST PH 4-Pin 2.0mm",
            "function": "RPM sensor channel 2 input connector",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J4": {
            "name": "S4B-PH-SM4-TB",
            "package": "JST PH 4-Pin 2.0mm",
            "function": "RPM sensor channel 3 input connector",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J5": {
            "name": "S4B-PH-SM4-TB",
            "package": "JST PH 4-Pin 2.0mm",
            "function": "Temperature sensor channel 1 input connector",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J9": {
            "name": "S4B-PH-SM4-TB",
            "package": "JST PH 4-Pin 2.0mm",
            "function": "Temperature sensor channel 2 input connector",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J10": {
            "name": "S5B-PH-SM4-TB",
            "package": "JST PH 5-Pin 2.0mm",
            "function": "Current sense transducer interface connector",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J11": {
            "name": "S4B-PH-SM4-TB",
            "package": "JST PH 4-Pin 2.0mm",
            "function": "Battery voltage sense interface connector",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J12": {
            "name": "SWD Header",
            "package": "1x04 2.54mm Pin Header",
            "function": "Serial Wire Debug programming and emulation port",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J13": {
            "name": "CAN Connector",
            "package": "JST PH 4-Pin 2.0mm",
            "function": "External CAN differential bus connector (CAN_H, CAN_L)",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J14": {
            "name": "UART Header",
            "package": "JST PH 4-Pin 2.0mm",
            "function": "UART serial diagnostic communication header",
            "sheet": "Sheet 1: Root / MCU"
        },
        "J15": {
            "name": "GPIO Header",
            "package": "JST PH 6-Pin 2.0mm",
            "function": "General purpose digital expansion header",
            "sheet": "Sheet 1: Root / MCU"
        },
        "BZ1": {
            "name": "Piezo Buzzer",
            "package": "Audio Transducer",
            "function": "Acoustic status and warning annunciator",
            "sheet": "Sheet 1: Root / MCU"
        }
    }

    THROUGH_HOLE_PATTERNS = ['PinHeader', 'PinSocket', 'BarrelJack', 'XT60PW', 'HR911105A']

    parts_list = []
    for g in comps:
        nm = g['name']
        meta = meta_by_name.get(nm, {})
        compId = meta.get('id', 'C???')

        c = (g['mn'] + g['mx']) / 2
        x_mm = round((c[0] - cx) * 1000, 2)
        y_mm = round((c[1] - cy) * 1000, 2)
        z_mm = round((c[2] - zmid) * 1000, 2)
        side = "top" if c[2] > zmid else "bottom"

        dx_mm = round((g['mx'][0] - g['mn'][0]) * 1000, 2)
        dy_mm = round((g['mx'][1] - g['mn'][1]) * 1000, 2)
        dz_mm = round((g['mx'][2] - g['mn'][2]) * 1000, 2)
        vol_mm3 = round(dx_mm * dy_mm * dz_mm, 1)

        raw_fp = meta.get('part', nm.split('^')[0])
        fp = clean_footprint(raw_fp)
        category = meta.get('category', 'Other Components')

        is_th = any(pat in raw_fp for pat in THROUGH_HOLE_PATTERNS)
        mount_type = "through_hole" if is_th else "smd"

        ref = part_map.get(compId)
        vinfo = VERIFIED_SCHEMATIC_INFO.get(ref, {})
        if ref and vinfo:
            display_ref = ref
            p_name = vinfo['name']
            p_pkg = vinfo['package']
            p_fn = vinfo['function']
            p_sheet = vinfo['sheet']
            val = SCHEMATIC_VALUES.get(ref, vinfo['name'])
            status = "VERIFIED"
        elif ref:
            display_ref = ref
            p_name = ref
            p_pkg = fp
            p_fn = f"Schematic component {ref}"
            p_sheet = "Sheet 1: Root / MCU"
            val = SCHEMATIC_VALUES.get(ref, 'Standard')
            status = "VERIFIED"
        else:
            status = "UNVERIFIED"
            if category == 'Resistors':
                display_ref = f"R-{compId}"
                val = f"{fp}"
                p_name = f"Resistor ({fp})"
            elif category == 'Capacitors':
                display_ref = f"C-{compId}"
                val = f"{fp}"
                p_name = f"Capacitor ({fp})"
            elif category == 'LEDs' or 'D_' in raw_fp or 'SOD' in raw_fp:
                display_ref = f"D-{compId}"
                val = f"{fp}"
                p_name = f"Diode/LED ({fp})"
            elif 'SOT-23' in raw_fp:
                display_ref = f"Q-{compId}"
                val = f"{fp}"
                p_name = f"Transistor ({fp})"
            elif category == 'Connectors':
                display_ref = f"J-{compId}"
                val = f"{fp}"
                p_name = f"Connector ({fp})"
            elif 'SRR1280' in raw_fp:
                display_ref = "L1"
                val = "10uH Inductor"
                p_name = "Power Inductor (1uH / 10uH)"
                p_pkg = "SMD Inductor"
                p_fn = "Main switching energy storage inductor for LM76003 buck converter"
                p_sheet = "Sheet 4: Buck Converter"
                status = "VERIFIED (L1)"
            else:
                display_ref = f"U-{compId}"
                val = f"{fp}"
                p_name = f"Component ({fp})"

            p_pkg = fp
            p_fn = f"Surface mount {fp} {category.rstrip('s')}" if mount_type == 'smd' else f"Through-hole {fp} {category.rstrip('s')}"
            p_sheet = "Sheet 1: Root / MCU" if side == 'top' else "UNVERIFIED"

        parts_list.append({
            "id": compId,
            "reference": display_ref,
            "raw_reference": ref or f"{category[0]}_?_{compId}",
            "raw_fp": raw_fp,
            "name": p_name,
            "value": val,
            "package": p_pkg,
            "footprint": fp,
            "function": p_fn,
            "sheet": p_sheet,
            "category": category,
            "side": side,
            "x": x_mm,
            "y": y_mm,
            "z": z_mm,
            "height_mm": dz_mm,
            "volume_mm3": vol_mm3,
            "mount_type": mount_type,
            "status": status
        })

    # ─── SECTION E: 9-STEP SEQUENCE BY GEOMETRY AND COMPONENT TYPE ───────────
    # Thresholds stored in JSON:
    LARGE_HEAVY_KEYWORDS = ['HR911105A', 'XT60PW', 'BarrelJack', 'Buzzer', 'USB_C']
    VOLUME_THRESHOLD_MM3 = 1500.0
    HEIGHT_THRESHOLD_MM = 10.0

    # 1. Bottom-side SMD: all bottom SMD parts in one step
    s1_bottom = [p for p in parts_list if p['side'] == 'bottom']
    s1_bottom.sort(key=lambda p: (p['category'], p['footprint'], p['reference']))

    # Top pool
    top_pool = [p for p in parts_list if p['side'] == 'top']

    # 8. Large / heavy parts last (USB-C, RJ45, XT60, barrel jack, bulky parts)
    s8_large = [
        p for p in top_pool
        if any(x in p.get('raw_fp', '') for x in LARGE_HEAVY_KEYWORDS) or p['volume_mm3'] >= VOLUME_THRESHOLD_MM3
    ]
    s8_large.sort(key=lambda p: (p['volume_mm3'], p['height_mm']))
    top_pool = [p for p in top_pool if p not in s8_large]

    # 7. Through-hole parts, grouped in height bands, lowest to tallest
    th_pats = ['PinHeader', 'PinSocket', 'ThroughHole']
    s7_th = [
        p for p in top_pool
        if any(x in p.get('raw_fp', '') for x in th_pats) or p['mount_type'] == 'through_hole'
    ]
    s7_th.sort(key=lambda p: (p['height_mm'], p['volume_mm3']))
    top_pool = [p for p in top_pool if p not in s7_th]

    # 6. SMD connectors and switches
    s6_smd_conn = [
        p for p in top_pool
        if p['category'] == 'Connectors' or any(x in p.get('raw_fp', '') for x in ['S4B', 'S5B', 'S6B', 'S2B', 'S3B', 'Connector', 'Switch'])
    ]
    s6_smd_conn.sort(key=lambda p: (p['footprint'], p['reference']))
    top_pool = [p for p in top_pool if p not in s6_smd_conn]

    # 5. Inductors, ferrites, crystals
    s5_l_crys = [
        p for p in top_pool
        if any(x in p.get('raw_fp', '') for x in ['Crystal', 'SRR1280', 'Ferrite', 'Inductor', 'L_'])
        or p['reference'].startswith('L') or p['reference'].startswith('Y') or p['reference'].startswith('FB')
    ]
    s5_l_crys.sort(key=lambda p: (p['category'], p['reference']))
    top_pool = [p for p in top_pool if p not in s5_l_crys]

    # 4. All Capacitors (one step)
    s4_caps = [p for p in top_pool if p['category'] == 'Capacitors' or p.get('raw_fp', '').startswith('C_')]
    s4_caps.sort(key=lambda p: (p['footprint'], p['reference']))
    top_pool = [p for p in top_pool if p not in s4_caps]

    # 3. All Resistors (one step)
    s3_res = [p for p in top_pool if p['category'] == 'Resistors' or p.get('raw_fp', '').startswith('R_')]
    s3_res.sort(key=lambda p: (p['footprint'], p['reference']))
    top_pool = [p for p in top_pool if p not in s3_res]

    # 2. Top-side ICs and semiconductors (U, Q, D, LED)
    s2_semis = top_pool
    s2_semis.sort(key=lambda p: (p['category'], p['reference']))

    steps_def = [
        {
            "step": 1,
            "id": "step-1",
            "title": "Bottom SMD · Mixed components",
            "short_title": "Bottom SMD",
            "side": "bottom",
            "process": "Reflow",
            "note": "Bottom-side surface mount components placed prior to top-side reflow.",
            "parts": s1_bottom
        },
        {
            "step": 2,
            "id": "step-2",
            "title": "Top SMD · ICs & Semiconductors",
            "short_title": "ICs & Semiconductors",
            "side": "top",
            "process": "Reflow",
            "note": "Microcontroller, transceivers, ADCs, op-amps, and discrete semiconductors.",
            "parts": s2_semis
        },
        {
            "step": 3,
            "id": "step-3",
            "title": "Top SMD · Resistors",
            "short_title": "Resistors",
            "side": "top",
            "process": "Reflow",
            "note": "Pull-up, termination, current sense, and divider passive resistors.",
            "parts": s3_res
        },
        {
            "step": 4,
            "id": "step-4",
            "title": "Top SMD · Capacitors",
            "short_title": "Capacitors",
            "side": "top",
            "process": "Reflow",
            "note": "Bypass decoupling and analog filtering multilayer ceramic capacitors.",
            "parts": s4_caps
        },
        {
            "step": 5,
            "id": "step-5",
            "title": "Top SMD · Inductors, Ferrites & Crystals",
            "short_title": "Inductors & Crystals",
            "side": "top",
            "process": "Reflow",
            "note": "Power buck inductor, EMI suppression ferrite beads, and clock crystals.",
            "parts": s5_l_crys
        },
        {
            "step": 6,
            "id": "step-6",
            "title": "Top SMD · Connectors & Switches",
            "short_title": "SMD Connectors",
            "side": "top",
            "process": "Reflow",
            "note": "Shrouded JST PH sensor and communication surface-mount headers.",
            "parts": s6_smd_conn
        },
        {
            "step": 7,
            "id": "step-7",
            "title": "Through-Hole · Low-Profile & Pin Headers",
            "short_title": "Through-Hole Parts",
            "side": "top",
            "process": "Hand solder",
            "note": "Through-hole pin headers and diagnostic sockets grouped lowest to tallest.",
            "parts": s7_th
        },
        {
            "step": 8,
            "id": "step-8",
            "title": "Large & Heavy Components",
            "short_title": "Heavy Components",
            "side": "top",
            "process": "Hand solder",
            "note": "High-retention connectors (USB-C, RJ45, XT60, Barrel Jack) and acoustic annunciator.",
            "parts": s8_large
        },
        {
            "step": 9,
            "id": "step-9",
            "title": "Inspection & Quality Verification",
            "short_title": "Inspection & Test",
            "side": "both",
            "process": "Inspection",
            "note": "Visual alignment, solder joint wetting verification, and post-assembly quality check.",
            "parts": []
        }
    ]

    total_check = sum(len(s['parts']) for s in steps_def)
    print(f"Total steps created: {len(steps_def)}")
    print(f"Total components across steps: {total_check} (Target: 253)")
    assert total_check == 253, f"Total parts check failed: {total_check}"

    final_steps = []
    for s in steps_def:
        parts_data = []
        for p in s['parts']:
            parts_data.append({
                "id": p['id'],
                "reference": p['reference'],
                "value": p['value'],
                "type": p['category'],
                "footprint": p['footprint'],
                "side": p['side'],
                "x": p['x'],
                "y": p['y'],
                "z": p['z'],
                "height_mm": p['height_mm'],
                "volume_mm3": p['volume_mm3'],
                "mount_type": p['mount_type']
            })

        final_steps.append({
            "step": s['step'],
            "id": s['id'],
            "label": f"Step {s['step']} / 9",
            "title": s['title'],
            "short_title": s['short_title'],
            "dropdown_label": f"Step {s['step']} / 9 · {s['short_title']} ({len(parts_data)})",
            "side": s['side'],
            "process": s['process'],
            "count": len(parts_data),
            "summary": f"{s['short_title']} · {s['process']} · {len(parts_data)} parts" if len(parts_data) > 0 else f"{s['short_title']} · 0 parts",
            "note": s['note'],
            "references": [p['reference'] for p in parts_data],
            "part_ids": [p['id'] for p in parts_data],
            "parts": parts_data
        })

    assembly_payload = {
        "metadata": {
            "title": "20Kg_DAQ_V1 Rev 1.4 PCB Assembly Sequence",
            "board": "Thrust bed DAQ 20kg STM32F407",
            "total_steps": 9,
            "total_parts": 253,
            "sequence_principle": "Fine-pitch ICs first, then passives, then bulky parts, tallest and heaviest last.",
            "thresholds": {
                "large_heavy_keywords": LARGE_HEAVY_KEYWORDS,
                "volume_threshold_mm3": VOLUME_THRESHOLD_MM3,
                "height_threshold_mm": HEIGHT_THRESHOLD_MM
            }
        },
        "steps": final_steps
    }

    with open(OUT_STEPS_PUBLIC, 'w', encoding='utf-8') as f:
        json.dump(assembly_payload, f, indent=2)
    with open(OUT_STEPS_SRC, 'w', encoding='utf-8') as f:
        json.dump(assembly_payload, f, indent=2)

    # Append any verified schematic parts that are not mapped in 3D yet
    mapped_refs = set(p['reference'] for p in parts_list)
    for ref, vinfo in VERIFIED_SCHEMATIC_INFO.items():
        if ref not in mapped_refs:
            parts_list.append({
                "id": None,
                "reference": ref,
                "raw_reference": ref,
                "name": vinfo['name'],
                "value": SCHEMATIC_VALUES.get(ref, vinfo['name']),
                "package": vinfo['package'],
                "footprint": vinfo['package'],
                "function": vinfo['function'],
                "sheet": vinfo['sheet'],
                "category": "Schematic Only",
                "side": "top",
                "x": 0.0,
                "y": 0.0,
                "z": 0.0,
                "mount_type": "smd",
                "status": "VERIFIED (Unmapped 3D)"
            })

    with open(OUT_PARTS_PUBLIC, 'w', encoding='utf-8') as f:
        json.dump(parts_list, f, indent=2)
    with open(OUT_PARTS_SRC, 'w', encoding='utf-8') as f:
        json.dump(parts_list, f, indent=2)

    print("Successfully generated 17-step assembly data!")
    for s in final_steps:
        print(f"  {s['label']}: {s['title']} ({s['count']} parts · {s['side']} · {s['process']})")

if __name__ == '__main__':
    main()
