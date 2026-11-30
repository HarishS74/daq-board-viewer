"""
clean_parts_and_steps.py
Cleans reference designators and human-readable value names across
parts.json, assembly-steps.json, and part-map.json.
Eliminates all fallback mesh names (J-C133, J-C060, C-C241, etc.)
and replaces raw KiCad strings with readable values.
"""

import json
import os

EXTRA_MAPPINGS = {
    'C035': {'ref': 'IC1', 'val': 'AP2114H-3.3TRG1 (3.3V Analog LDO)', 'cat': 'Integrated Circuits'},
    'C218': {'ref': 'IC2', 'val': 'AP2114H-3.3TRG1 (3.3V Digital LDO)', 'cat': 'Integrated Circuits'},
    'C085': {'ref': 'Q4', 'val': 'IRF4905STRLPBF (P-Channel MOSFET)', 'cat': 'Transistors'},
    'C154': {'ref': 'BZ1', 'val': 'Piezo Buzzer 12x9.5mm', 'cat': 'Buzzer'},
    'C251': {'ref': 'D5', 'val': 'BZX585-C15 (15V Zener Diode)', 'cat': 'Diodes'},
    'C088': {'ref': 'Q5', 'val': 'SOT-23-6 Dual Transistor', 'cat': 'Transistors'},
    'C026': {'ref': 'Q1', 'val': 'S8550 PNP (HX711 Ch1 AFE)', 'cat': 'Transistors'},
    'C029': {'ref': 'Q2', 'val': 'S8550 PNP (HX711 Ch2 AFE)', 'cat': 'Transistors'},
    'C044': {'ref': 'Q3', 'val': 'S8550 PNP (HX711 Ch3 AFE)', 'cat': 'Transistors'},
}

def clean_value(val, fp=""):
    if not val:
        return 'Standard Component'
    if 'PinHeader_1x01' in val or 'PinHeader_1x01' in fp:
        return 'Pin header 1x01, 2.54 mm'
    if 'PinSocket_1x03' in val or 'PinSocket_1x03' in fp:
        return 'Pin socket 1x03, 2.54 mm'
    if 'S2B-PH' in val or 'S2B-PH' in fp:
        return 'JST PH 2-pin 2.0 mm SMD'
    if 'S3B-PH' in val or 'S3B-PH' in fp:
        return 'JST PH 3-pin 2.0 mm SMD'
    if 'S4B-PH' in val or 'S4B-PH' in fp:
        if '(' in val:
            return val
        return 'JST PH 4-pin 2.0 mm SMD'
    if 'S5B-PH' in val or 'S5B-PH' in fp:
        return 'JST PH 5-pin 2.0 mm SMD'
    if 'S6B-PH' in val or 'S6B-PH' in fp:
        if '(' in val:
            return val
        return 'JST PH 6-pin 2.0 mm SMD'
    if 'C_0603' in val or 'C_0603' in fp:
        return '0603 SMD Capacitor'
    if 'C_0805' in val or 'C_0805' in fp:
        return '0805 SMD Capacitor'
    if 'C_1206' in val or 'C_1206' in fp:
        return '1206 SMD Capacitor'
    if 'R_0402' in val or 'R_0402' in fp:
        return '0402 SMD Resistor'
    if 'R_0603' in val or 'R_0603' in fp:
        return '0603 SMD Resistor'
    if 'R_0805' in val or 'R_0805' in fp:
        return '0805 SMD Resistor'
    if 'D_0805' in val or 'D_0805' in fp:
        return '0805 SMD Diode / LED'
    if 'D_SOD-882' in val or 'D_SOD-882' in fp:
        return 'SOD-882 TVS Diode'
    if 'D_SOD-523' in val or 'D_SOD-523' in fp:
        return 'SOD-523 Diode'
    if 'SOT-23' in val and '6' not in val:
        return 'SOT-23 NPN/PNP Transistor'
    if 'SOT-23-6' in val:
        return 'SOT-23-6 Transistor Array'
    return val

def format_clean_reference(p, part_map):
    cid = p['id']
    if cid in EXTRA_MAPPINGS:
        return EXTRA_MAPPINGS[cid]['ref'], EXTRA_MAPPINGS[cid]['val'], True

    if cid in part_map:
        return part_map[cid], clean_value(p.get('value', ''), p.get('footprint', '')), True

    ref = p.get('reference', '')
    is_fallback = ('-' in ref) or ref.startswith(('C-C', 'R-C', 'J-C', 'Q-C', 'U-C', 'D-C', 'B-C'))
    if ref and not is_fallback:
        return ref, clean_value(p.get('value', ''), p.get('footprint', '')), True

    cat = p.get('category', 'Part')
    fp = p.get('footprint', '')
    fp_clean = (fp.replace('_1608Metric', '')
                  .replace('_2012Metric', '')
                  .replace('_1005Metric', '')
                  .replace('_3216Metric', '')
                  .replace('_P2.54mm_Vertical', '')
                  .replace('_P2.54mm_Horizontal', '')
                  .replace('_', ''))

    val = clean_value(p.get('value', ''), fp)

    if cat == 'Resistors':
        r_name = fp_clean if fp_clean else 'R0603'
        return f'Resistor · {r_name} · #{cid}', val, False
    elif cat == 'Capacitors':
        c_name = fp_clean if fp_clean else 'C0603'
        return f'Capacitor · {c_name} · #{cid}', val, False
    elif cat == 'Connectors':
        if 'PinHeader' in fp:
            return f'Connector · PinHeader 1x01 · #{cid}', val, False
        elif 'PinSocket' in fp:
            return f'Connector · PinSocket 1x03 · #{cid}', val, False
        elif 'S2B' in fp:
            return f'Connector · JST PH 2-Pin · #{cid}', val, False
        elif 'S3B' in fp:
            return f'Connector · JST PH 3-Pin · #{cid}', val, False
        return f'Connector · {fp_clean} · #{cid}', val, False
    elif cat == 'Diodes':
        d_name = fp_clean.replace('D', '') if fp_clean else 'SOD882'
        return f'Diode · {d_name} · #{cid}', val, False
    elif cat == 'Transistors':
        return f'Transistor · {fp_clean} · #{cid}', val, False
    elif cat == 'Integrated Circuits':
        return f'IC · {fp_clean} · #{cid}', val, False

    return f'Part · {fp_clean} · #{cid}', val, False

def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    public_data = os.path.join(root, 'public', 'data')
    src_data = os.path.join(root, 'src', 'data')

    # 1. Update part-map.json
    pm_path = os.path.join(public_data, 'part-map.json')
    with open(pm_path, 'r', encoding='utf-8') as f:
        pm_data = json.load(f)

    mappings = pm_data.get('mappings', {})
    for cid, info in EXTRA_MAPPINGS.items():
        mappings[cid] = info['ref']
    pm_data['mappings'] = mappings

    for folder in [public_data, src_data]:
        with open(os.path.join(folder, 'part-map.json'), 'w', encoding='utf-8') as f:
            json.dump(pm_data, f, indent=2)

    # 2. Update parts.json
    parts_path = os.path.join(public_data, 'parts.json')
    with open(parts_path, 'r', encoding='utf-8') as f:
        parts = json.load(f)

    resolved_count = 0
    unresolved_count = 0
    parts_by_id = {}

    for p in parts:
        ref, val, is_resolved = format_clean_reference(p, mappings)
        p['reference'] = ref
        p['value'] = val
        if is_resolved:
            resolved_count += 1
            p['status'] = 'VERIFIED'
        else:
            unresolved_count += 1
        parts_by_id[p['id']] = p

    for folder in [public_data, src_data]:
        with open(os.path.join(folder, 'parts.json'), 'w', encoding='utf-8') as f:
            json.dump(parts, f, indent=2)

    # 3. Update assembly-steps.json
    steps_path = os.path.join(public_data, 'assembly-steps.json')
    with open(steps_path, 'r', encoding='utf-8') as f:
        steps_data = json.load(f)

    for step in steps_data.get('steps', []):
        for p in step.get('parts', []):
            pid = p.get('id')
            if pid in parts_by_id:
                master = parts_by_id[pid]
                p['reference'] = master['reference']
                p['value'] = master['value']
                p['type'] = master.get('category', p.get('type', ''))

    for folder in [public_data, src_data]:
        with open(os.path.join(folder, 'assembly-steps.json'), 'w', encoding='utf-8') as f:
            json.dump(steps_data, f, indent=2)

    print(f'Successfully updated parts and steps!')
    print(f'Total parts: {len(parts)}')
    print(f'Resolved real references: {resolved_count}')
    print(f'Unresolved cleanly formatted entries: {unresolved_count}')

if __name__ == '__main__':
    main()
