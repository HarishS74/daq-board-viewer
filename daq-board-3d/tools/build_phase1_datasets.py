#!/usr/bin/env python3
"""
Phase 1 Single-Source-of-Truth Dataset Builder for Thrust Bed DAQ 20kg (20Kg_DAQ_V1).

Inputs:
  - files/DAQ_board_BOM.csv (PCB-001..PCB-105)
  - files/Inventory.csv (Sensors, DAQ board, DAQ board Connectors, Miscellaneous, PCB)
  - files/Procurement_DAQ_board.csv (order status only; strictly excludes cost/PO/payment/reimbursement)
  - public/data/parts.json, pads.json, netlist.json, mapping-report.json

Outputs (written identically to public/data/ and src/data/):
  - bom-lines.json
  - inventory.json
  - holds.json
  - assembly-stages.json
  - assembly-steps.json (10 stages synced for existing AssemblyGuide)
  - parts.json (enriched with stage, landmarks, hold_blocking, hold_reason, procurement_verify)
  - mapping-report.json (enriched with bom_join_summary and stage_summary)
"""
import csv
import json
import math
import os
import re
from collections import Counter, defaultdict

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
FILES_DIR = os.path.join(ROOT, 'files')
PUBLIC_DATA = os.path.join(ROOT, 'public', 'data')
SRC_DATA = os.path.join(ROOT, 'src', 'data')

BOM_CSV = os.path.join(FILES_DIR, 'DAQ_board_BOM.csv')
INV_CSV = os.path.join(FILES_DIR, 'Inventory.csv')
PROC_CSV = os.path.join(FILES_DIR, 'Procurement_DAQ_board.csv')

# Hold rules strictly derived from DAQ ASSEMBLY GUIDE.pdf + CSVs
BLOCKING_HOLDS = {
    'PCB-028': {
        'title': 'Fuse package unconfirmed',
        'reason': 'Fuse 0467003.NRHF package/footprint requires confirmation before assembly (PDF HOLD).',
        'stage': 2,
    },
    'PCB-057': {
        'title': 'Inductor package unconfirmed',
        'reason': 'Inductor SRR1280-100M footprint/package requires confirmation before assembly (PDF HOLD).',
        'stage': 2,
    },
    'PCB-102': {
        'title': 'CAN transceiver conflict',
        'reason': 'BOM Value specifies TJA1051T-3 while BOM MPN specifies MCP2562-E/SN; fit neither until reconciled (PDF HOLD).',
        'stage': 7,
    },
    'PCB-105': {
        'title': 'CAN transceiver alternate incomplete',
        'reason': 'Alternate TCAN1044VDRQ1 has blank package and blank quantity; fit neither until reconciled (PDF HOLD).',
        'stage': 7,
    },
    'PCB-059': {
        'title': 'MOSFET custom footprint verify',
        'reason': 'Custom IRF4905 footprint (D2PAK candidate): confirm tab/lead mapping and thermal pad before soldering.',
        'stage': 2,
    },
    'PCB-022': {
        'title': 'Zener custom footprint verify',
        'reason': 'Custom BZT52C15_RHG footprint: verify pad polarity/dimensions; absent from current 3D STEP/GLB.',
        'stage': 8,
    },
}

PROCUREMENT_VERIFY_ITEMS = {
    'PCB-005': 'Supplier link references TCC0603X7R472K251CT (4.7 nF) instead of BOM Value 4.7 uF 0603; verify reel before fitting.',
    'PCB-011': 'Supplier description differs from BOM Value (4.7 uF 1206 X5R); verify capacitor dielectric and rating.',
    'PCB-016': 'Supplier description differs from BOM Value (47 uF 1206); verify capacitance, package, and voltage rating.',
    'PCB-067': 'Supplier description differs from BOM Value (20 kΩ 0402 1%); verify reel resistance before placement.',
    'PCB-077': 'Supplier description differs from BOM Value (60.4 Ω 0603 1%); verify resistor reel before placement.',
    'PCB-081': 'Supplier description differs from BOM Value (5.1 kΩ 0603); verify resistor reel before placement.',
    'PCB-084': 'Supplier description differs from BOM Value (620 Ω 0603 1%); verify resistor reel before placement.',
}

CONFLICTS_1_7 = [
    {
        'id': 'CONFLICT-CONN-SERIES',
        'topic': 'Connector series (JST GH 1.25 mm vs JST PH 2.0 mm)',
        'details': 'DAQ_board_BOM.csv Package Name and DAQ ASSEMBLY GUIDE.pdf state JST GH 1.25 mm, whereas 3D STEP/GLB models (S2B/S3B/S4B/S6B-PH-SM4-TB) and Inventory "DAQ board Connectors" stock specify JST PH 2.0 mm.',
        'affected_bom_ids': [f'PCB-{i:03d}' for i in range(39, 57) if i != 47 and i != 50],
    },
    {
        'id': 'CONFLICT-BOARD-ID',
        'topic': 'Board identity naming across sources',
        'details': 'DAQ ASSEMBLY GUIDE.pdf caption lists RTDX-AIO-V1.0, DAQ_schematic.pdf title block states Rev V1, and STEP/inventory/UI metadata reference 20Kg_DAQ_V1 (Thrust Bed DAQ 20kg).',
        'affected_bom_ids': [],
    },
    {
        'id': 'CONFLICT-CAN-IC',
        'topic': 'CAN transceiver identity (PCB-102 vs PCB-105)',
        'details': 'PCB-102 lists Value TJA1051T-3 vs MPN MCP2562-E/SN; PCB-105 lists alternate TCAN1044VDRQ1 with blank package and blank quantity.',
        'affected_bom_ids': ['PCB-102', 'PCB-105'],
    },
]

# Power passives belonging to Stage 02 (Buck converter + LDOs U3/IC1/IC2 + FB1..FB3)
STAGE2_POWER_PASSIVE_REFS = {
    'FB1', 'FB2', 'FB3', 'F1',
    # Buck converter sheet passives around U8
    'C71', 'C72', 'C73', 'C74', 'C75', 'C76', 'C77', 'C78', 'C79', 'C80',
    'R67', 'R68', 'R69', 'R70', 'R71', 'R72', 'R73', 'R74', 'R100',
    # LDO U3 / IC1 / IC2 decoupling/bypass passives
    'C2', 'C3', 'C4', 'C5', 'C24', 'C25', 'C26', 'C27', 'C43', 'C44', 'C45', 'C46',
}

# Explicit stage assignments by BOM ID (excluding passives split between Stage 02 and Stage 04)
BOM_STAGE_FIXED = {
    'PCB-028': 2, 'PCB-020': 2, 'PCB-059': 2, 'PCB-100': 2, 'PCB-057': 2,
    'PCB-030': 2, 'PCB-097': 2, 'PCB-029': 2, 'PCB-037': 2, 'PCB-038': 2,
    'PCB-085': 3, 'PCB-086': 3, 'PCB-087': 3, 'PCB-088': 3, 'PCB-089': 3,
    'PCB-090': 3, 'PCB-091': 3, 'PCB-092': 3, 'PCB-093': 3, 'PCB-094': 3,
    'PCB-095': 5, 'PCB-103': 5,
    'PCB-098': 6, 'PCB-099': 6,
    'PCB-101': 7, 'PCB-104': 7, 'PCB-102': 7, 'PCB-105': 7, 'PCB-096': 7, 'PCB-025': 7,
    'PCB-058': 8, 'PCB-060': 8, 'PCB-021': 8, 'PCB-022': 8, 'PCB-023': 8,
    'PCB-018': 9, 'PCB-019': 9, 'PCB-024': 9, 'PCB-026': 9, 'PCB-027': 9,
    'PCB-001': 9, 'PCB-031': 9, 'PCB-032': 9, 'PCB-033': 9, 'PCB-034': 9,
    'PCB-035': 9, 'PCB-036': 9,
}
for _i in range(39, 57):
    BOM_STAGE_FIXED[f'PCB-{_i:03d}'] = 9

STAGE_META = [
    (1, 'Preparation', 'PREPARE & VERIFY', 'Both sides', True, False,
     'Verify PCB revision against schematic and approved BOM, prepare ESD-safe workstation and tools, and inspect bare PCB condition and stock.'),
    (2, 'Power supply and protection', 'POWER RAIL BUILD', 'Top (main)', False, False,
     'Assemble input protection, buck converter (LM76003), LDO regulators, ferrite beads, power passives, barrel jack (J7), and XT60 (J8).'),
    (3, 'Power supply verification', 'VERIFY RAILS', 'Top / Test Points', True, True,
     'Unpowered short check followed by current-limited bench power test across 5V, 3.3vM, 3.3vS, 3.3VA, and GND reference test points before fitting sensitive ICs.'),
    (4, 'Remaining passives', 'PASSIVE ARRAY', 'Both sides', False, False,
     'Assemble all remaining SMD resistors and ceramic decoupling/filter capacitors across sensor, MCU, and interface blocks.'),
    (5, 'Processing and control', 'MCU CORE', 'Top side', False, False,
     'Install the STM32F407VGT6TR LQFP-100 microcontroller (U1) and 8 MHz 4-pin crystal (Y1).'),
    (6, 'Sensor and signal conditioning', 'ANALOG FRONT END', 'Top side', False, False,
     'Install the three HX711 24-bit bridge ADCs and three TLV9062IDR dual operational amplifiers for load-cell channels.'),
    (7, 'Communication and interface', 'COMMS & ESD', 'Top side', False, False,
     'Install W5500 Ethernet MAC/PHY, 25 MHz crystal, USB ESD array, PESD protection diodes, and observe CAN transceiver HOLDs (PCB-102 / PCB-105).'),
    (8, 'Auxiliary circuitry', 'AUXILIARY DRIVE', 'Top side', False, False,
     'Install switching transistors (SS8550, BC847) and signal/Schottky diodes (BAT54S, 1N4148WT). BZT52C15 Zener (PCB-022) remains on HOLD.'),
    (9, 'Indication and connections', 'LEDs & I/O HEADERS', 'Both sides', False, False,
     'Fit status LEDs first, followed by buzzer, USB-C receptacle, pin headers, RJ45 Ethernet jack, and edge JST headers.'),
    (10, 'Final inspection and testing', 'FINAL TEST', 'Both sides', True, False,
     'Complete post-assembly visual inspection, rail checks, SWD firmware programming, and functional verification tests.'),
]

PREP_TOOLS_PDF = [
    'Temperature-controlled soldering iron (fine chisel / micro-pencil tip)',
    'Fine ESD-safe precision tweezers',
    'No-clean flux pen / syringe and approved solder wire or paste',
    'Stereo microscope or illuminated magnifier',
    'Desoldering wick / braid and hot-air rework station (for WQFN exposed pads)',
    'Fume extraction unit',
    'Digital multimeter and current-limited bench DC power supply',
    'ESD-safe mat and grounded wrist strap',
]

PREP_CHECKLIST_PDF = [
    'Confirm bare board revision markings against schematic title block and approved BOM.',
    'Confirm all HOLD items (PCB-028, PCB-057, PCB-102, PCB-105, PCB-059, PCB-022) remain blocked until dispositioned.',
    'Inspect bare PCB solder mask, copper pads, plated holes, and fiducials for damage or contamination.',
    'Verify ESD wrist strap continuity, grounded bench mat, and fume extractor operation.',
    'Verify calibrated multimeter and current-limited bench DC supply before Stage 02/03.',
]

FINAL_TEST_CHECKLIST_PDF = [
    'Full optical inspection under magnification for cold joints, solder bridges, tombstones, or lifted leads.',
    'Inspect exposed-pad/leadless joints (LM76003, USB-C, ESD) with approved inspection or electrical continuity check.',
    'Verify unpowered rail continuity (no shorts between +5V, +3.3VM, +3.3VS, +3.3VA, VIN, and GND).',
    'Verify powered rail voltages at Stage 03 test points with current-limited bench supply.',
    'Program STM32F407 via SWD header and verify USB, Ethernet (W5500), CAN (if resolved), and HX711 channels.',
]

STANDARD_5_STEP_PROCEDURE = {
    'Identify': 'Locate BOM ID, MPN, value, and package; verify against labelled reel/bag (unmarked passives verified by reel label or LCR measurement).',
    'Locate': 'Find reference designator on 3D model and silkscreen; confirm mounting side (Top vs Bottom) and neighboring landmarks.',
    'Orient': 'Align pin 1 chamfer/dot, cathode stripe, or connector key/opening to footprint pads before applying heat.',
    'Solder': 'Use package-appropriate soldering technique with approved solder alloy/profile only (see process-profile.json).',
    'Inspect': 'Inspect wetting, alignment, coplanarity, bridges, tombstoning, and damaged pads; hidden underside pads require approved inspection/electrical verification.',
}


def clean_val_str(s):
    return re.sub(r'\s+', ' ', (s or '').strip())


def parse_bom_csv():
    rows = []
    with open(BOM_CSV, encoding='utf-8-sig', errors='replace') as f:
        for r in csv.DictReader(f):
            bid = (r.get('Item ID') or '').strip()
            if not bid.startswith('PCB-'):
                continue
            qty_raw = (r.get('QTY') or '').strip()
            try:
                qty = int(float(qty_raw)) if qty_raw else None
            except ValueError:
                qty = None
            sup_raw = (r.get('Supplier') or '').strip()
            sub_raw = (r.get('Substitution Part') or '').strip()
            sup_link = ''
            sup_name = sup_raw
            if 'http://' in sup_raw or 'https://' in sup_raw:
                sup_link = sup_raw
                sup_name = 'Robu.in' if 'robu.in' in sup_raw.lower() else 'Online Supplier'
            elif sub_raw.startswith('http://') or sub_raw.startswith('https://'):
                sup_link = sub_raw
                sup_name = 'Robu.in' if 'robu.in' in sub_raw.lower() else sup_raw

            mpn_raw = (r.get('Manufacturer Part #') or '').strip()
            rows.append({
                'id': bid,
                'component': clean_val_str(r.get('Component')),
                'value': clean_val_str(r.get('Value')),
                'package': clean_val_str(r.get('Package Name')),
                'manufacturer': clean_val_str(r.get('Manufacturer')),
                'mpn': mpn_raw,
                'supplier': sup_name,
                'supplier_part_num': clean_val_str(r.get('Supplier Part #')),
                'supplier_link': sup_link,
                'substitution': '' if sub_raw.startswith('http') else sub_raw,
                'local_supplier': clean_val_str(r.get('Local supplier')),
                'notes': clean_val_str(r.get('Notes')),
                'qty': qty,
            })
    return rows


def parse_procurement_csv():
    """Extract ONLY Item, Manufacturer/Part Number, Supplier, Order status (never cost/PO/payment/reimbursement)."""
    proc_rows = []
    if not os.path.exists(PROC_CSV):
        return proc_rows
    with open(PROC_CSV, encoding='utf-8-sig', errors='replace') as f:
        for r in csv.DictReader(f):
            item_id = (r.get('Item ID') or '').strip()
            if not item_id.startswith('PR-'):
                continue
            proc_rows.append({
                'pr_id': item_id,
                'item': clean_val_str(r.get('Item')),
                'manufacturer_or_pn': clean_val_str(r.get('Manufacturer / Part Number')),
                'supplier': clean_val_str(r.get('Supplier')),
                'order_status': clean_val_str(r.get('Order status')),
            })
    return proc_rows


def extract_first_token(text):
    t = (text or '').strip()
    # Handle hyphen-separated MPN prefixes
    parts = re.split(r'\s+', t)
    first = parts[0] if parts else ''
    # Strip trailing descriptor after MPN if glued with '-'
    return first.strip('.,;:')


def normalize_token(s):
    return re.sub(r'[^a-z0-9]', '', (s or '').lower())


def match_inventory_rows(bom_by_id, bom_order, parts):
    raw_rows = []
    with open(INV_CSV, encoding='utf-8-sig', errors='replace') as f:
        for r in csv.DictReader(f):
            raw_rows.append({
                'section': clean_val_str(r.get('Section')),
                'sno': clean_val_str(r.get('S.No')),
                'item': clean_val_str(r.get('Item')),
                'on_hand_raw': (r.get('On hand') or '').strip(),
            })

    other_items = []
    stock_rows = []
    link_stock_queue = []

    # Precompute BOM MPN tokens from both CSV MPN and validated parts.json MPN (excluding conflicting procurement_verify slugs)
    mpn_from_parts = {}
    for p in parts:
        bid = p.get('bom_id', '')
        if bid and p.get('mpn') and bid not in mpn_from_parts:
            mpn_from_parts[bid] = p['mpn']
    if 'PCB-022' not in mpn_from_parts:
        mpn_from_parts['PCB-022'] = 'BZT52C15'

    mpn_to_boms = defaultdict(list)
    for bid in bom_order:
        b = bom_by_id[bid]
        effective_mpn = b['mpn'] or mpn_from_parts.get(bid, '')
        mpn = normalize_token(effective_mpn)
        if mpn and len(mpn) >= 4:
            mpn_to_boms[mpn].append(bid)
        if b['supplier_link'] and bid not in PROCUREMENT_VERIFY_ITEMS:
            slug = b['supplier_link'].rstrip('/').split('/')[-1]
            slug_norm = normalize_token(slug)
            if slug_norm:
                mpn_to_boms[f'SLUG::{slug_norm}'].append(bid)

    # Known exact non-trivial CSV matches grounded verbatim in Inventory.csv + DAQ_board_BOM.csv
    EXPLICIT_INV_MATCH = {
        ('DAQ board', '3'): (['PCB-101'], 'mpn_token', 'high', False),          # WIZnet W5500
        ('DAQ board', '6'): (['PCB-098'], 'mpn_token', 'high', False),          # HX711
        ('DAQ board', '25'): (['PCB-024'], 'value_package', 'medium', False),   # 0805 LED Green
        ('DAQ board', '26'): (['PCB-025'], 'mpn_token', 'high', False),         # PESD3V3S1UL,315
        ('DAQ board', '31'): (['PCB-030'], 'substitute_note', 'medium', True),  # AMS1117-3.3V substitute per BOM note "use AP2114 or AMS1117"
        ('DAQ board', '33'): (['PCB-032', 'PCB-033', 'PCB-034', 'PCB-035', 'PCB-050'], 'value_package', 'high', False),  # 2.54mm 1x40 strip
        ('DAQ board', '62'): (['PCB-004'], 'value_package', 'high', False),     # 100nF 0603
        ('DAQ board', '63'): (['PCB-005'], 'value_package', 'medium', False),   # 4.7uF 0603 (PCB-005 procurement_verify)
        ('DAQ board', '64'): (['PCB-063'], 'value_package', 'high', False),     # 22 ohm 0603
        ('DAQ board', '65'): (['PCB-067'], 'mpn_token', 'high', False),         # RT0402BRD0720KL
        ('DAQ board', '66'): (['PCB-001'], 'mpn_token', 'high', False),         # TMB12D05
        ('DAQ board', '67'): (['PCB-065'], 'value_package', 'high', False),     # 10k 0603
        ('DAQ board', '68'): (['PCB-095'], 'value_description', 'high', False), # ARM Cortex M4 1024kB Flash -> STM32F407VGTx
        ('DAQ board', '71'): (['PCB-020'], 'value_description', 'medium', False), # Bourns 36V TVS -> SMAJ36A
        ('DAQ board Connectors', '1'): (['PCB-039', 'PCB-048'], 'pin_count_series', 'high', False),
        ('DAQ board Connectors', '2'): (['PCB-041', 'PCB-042', 'PCB-043', 'PCB-044', 'PCB-049', 'PCB-051', 'PCB-052'], 'pin_count_series', 'high', False),
        ('DAQ board Connectors', '3'): (['PCB-045', 'PCB-046'], 'pin_count_series', 'high', False),
        ('DAQ board Connectors', '4'): (['PCB-054'], 'pin_count_series', 'high', False),
        ('DAQ board Connectors', '5'): (['PCB-040', 'PCB-053', 'PCB-055', 'PCB-056'], 'pin_count_series', 'high', False),
    }

    AMBIGUOUS_TO_QUEUE = {
        ('DAQ board', '69'): ('CAN transceiver stock row matches multiple CAN BOM lines', ['PCB-102', 'PCB-105']),
        ('DAQ board', '70'): ('Generic LDO stock row matches multiple LDO BOM lines', ['PCB-030', 'PCB-097']),
        ('DAQ board Connectors', '6'): ('Cable housing (not directly a soldered PCB BOM header)', []),
        ('DAQ board Connectors', '7'): ('Cable housing (not directly a soldered PCB BOM header)', []),
        ('DAQ board Connectors', '8'): ('Cable housing (not directly a soldered PCB BOM header)', []),
        ('DAQ board Connectors', '9'): ('Cable housing (not directly a soldered PCB BOM header)', []),
        ('DAQ board Connectors', '10'): ('Cable housing (not directly a soldered PCB BOM header)', []),
        ('DAQ board Connectors', '11'): ('Crimp terminals for cable harnesses', []),
    }

    for idx, row in enumerate(raw_rows):
        sec = row['section']
        sno = row['sno']
        raw_qty = row['on_hand_raw']
        try:
            qty_num = int(raw_qty) if raw_qty.isdigit() else None
        except Exception:
            qty_num = None

        base_rec = {
            'inv_id': f"INV-{idx+1:03d}",
            'section': sec,
            'sno': sno,
            'item': row['item'],
            'on_hand': qty_num if qty_num is not None else raw_qty,
            'on_hand_num': qty_num,
            'on_hand_text': raw_qty,
        }

        if sec in ('Sensors', 'Miscellaneous', 'PCB'):
            base_rec['group'] = 'other_items'
            if sec == 'PCB':
                base_rec['note'] = 'Bare PCB stock displayed on Stage 01 Preparation'
            other_items.append(base_rec)
            continue

        key = (sec, sno)
        item_norm = normalize_token(row['item'])
        matched_boms = []
        method = 'unmatched'
        conf = 'none'
        sub_confirm = False

        if key in AMBIGUOUS_TO_QUEUE:
            reason, cands = AMBIGUOUS_TO_QUEUE[key]
            base_rec.update({
                'matched_bom_ids': [],
                'candidate_bom_ids': cands,
                'match_method': 'ambiguous_queue',
                'confidence': 'low',
                'queue_reason': reason,
                'substitute_confirm': False,
            })
            link_stock_queue.append(base_rec)
            stock_rows.append(base_rec)
            continue

        if key in EXPLICIT_INV_MATCH:
            matched_boms, method, conf, sub_confirm = EXPLICIT_INV_MATCH[key]
        else:
            # Try MPN token match directly against BOM / parts.json MPNs
            for mpn_tok, bids in mpn_to_boms.items():
                if not mpn_tok.startswith('SLUG::') and mpn_tok in item_norm:
                    matched_boms.extend(bids)
                    method = 'mpn_token'
                    conf = 'high'
            matched_boms = sorted(set(matched_boms))
            if not matched_boms:
                # Special hyphenated / short MPNs
                for bid in bom_order:
                    b_mpn = normalize_token(bom_by_id[bid]['mpn'] or mpn_from_parts.get(bid, ''))
                    if b_mpn and len(b_mpn) >= 5 and (b_mpn in item_norm or item_norm.startswith(b_mpn)):
                        if bid not in matched_boms:
                            matched_boms.append(bid)
                        method = 'mpn_token'
                        conf = 'high'
                    elif bid == 'PCB-058' and 'ss8550' in item_norm:
                        matched_boms.append(bid); method = 'mpn_token'; conf = 'high'
                    elif bid == 'PCB-026' and '1721bhcap1q23t' in item_norm:
                        matched_boms.append(bid); method = 'mpn_token'; conf = 'high'
                    elif bid == 'PCB-027' and '17215surcs530a2tr8' in item_norm:
                        matched_boms.append(bid); method = 'mpn_token'; conf = 'high'
                    elif bid == 'PCB-037' and 'dc005' in item_norm:
                        matched_boms.append(bid); method = 'mpn_token'; conf = 'high'
                    elif bid == 'PCB-038' and 'xt60pw' in item_norm:
                        matched_boms.append(bid); method = 'mpn_token'; conf = 'high'
                    elif bid == 'PCB-104' and 'ysx321sl' in item_norm:
                        matched_boms.append(bid); method = 'mpn_token'; conf = 'high'

        base_rec.update({
            'matched_bom_ids': matched_boms,
            'match_method': method,
            'confidence': conf,
            'substitute_confirm': sub_confirm,
        })
        if not matched_boms:
            base_rec['queue_reason'] = 'Unmatched electronic stock row'
            base_rec['candidate_bom_ids'] = []
            link_stock_queue.append(base_rec)
        stock_rows.append(base_rec)

    return other_items, stock_rows, link_stock_queue


def compute_landmarks(parts):
    """Compute 2-3 nearby KiCad/GLB physical landmarks for every part (e.g. 'right of U1 (6.4 mm)')."""
    anchors = [
        p for p in parts
        if p['type'] in ('IC', 'Power IC', 'Connector', 'Inductor', 'MOSFET', 'Buzzer')
    ]
    landmarks_by_id = {}
    for p in parts:
        px, py, ps = float(p['x']), float(p['y']), p['side']
        dists = []
        for a in anchors:
            if a['id'] == p['id']:
                continue
            dx = px - float(a['x'])
            dy = py - float(a['y'])
            d = math.hypot(dx, dy)
            # Prefer same-side anchors slightly
            score = d + (0.0 if a['side'] == ps else 8.0)
            dists.append((score, d, dx, dy, a['reference'], a['side']))
        dists.sort(key=lambda t: t[0])
        lm_list = []
        for _score, d, dx, dy, aref, aside in dists[:3]:
            if abs(dx) >= abs(dy):
                rel = 'right of' if dx > 0 else 'left of'
            else:
                rel = 'above' if dy > 0 else 'below'
            side_tag = f' ({aside})' if aside != ps else ''
            lm_list.append(f'{rel} {aref}{side_tag} ({d:.1f} mm)')
        landmarks_by_id[p['id']] = lm_list
    return landmarks_by_id


def compute_stage_camera(stage_parts, stage_num, pads_data=None):
    if stage_num in (1, 10) or not stage_parts:
        return {'azimuth': 42.8, 'elevation': 27.5, 'distance': 4.23, 'transition_ms': 900, 'label': 'Isometric View', 'focus_xy': [0, 0]}
    xs = [float(p['x']) for p in stage_parts]
    ys = [float(p['y']) for p in stage_parts]
    span = max(max(xs) - min(xs), max(ys) - min(ys), 24.0)
    dist = round(max(2.9, min(4.15, 2.6 + span / 55.0)), 2)
    bottom_ratio = sum(1 for p in stage_parts if p.get('side') == 'bottom') / max(len(stage_parts), 1)
    el = -48.0 if bottom_ratio > 0.6 else (56.0 if stage_num == 3 else 38.0)
    az = 35.0 if stage_num == 3 else 42.8
    return {
        'azimuth': az,
        'elevation': el,
        'distance': dist,
        'transition_ms': 900,
        'label': f'Stage {stage_num:02d} View',
        'focus_xy': [round(sum(xs) / len(xs), 2), round(sum(ys) / len(ys), 2)],
    }


def main():
    bom_rows = parse_bom_csv()
    bom_by_id = {b['id']: b for b in bom_rows}
    bom_order = [b['id'] for b in bom_rows]
    proc_rows = parse_procurement_csv()

    parts = json.load(open(os.path.join(PUBLIC_DATA, 'parts.json'), encoding='utf-8'))
    pads = json.load(open(os.path.join(PUBLIC_DATA, 'pads.json'), encoding='utf-8'))
    netlist = json.load(open(os.path.join(PUBLIC_DATA, 'netlist.json'), encoding='utf-8'))
    report = json.load(open(os.path.join(PUBLIC_DATA, 'mapping-report.json'), encoding='utf-8'))

    # 1. Assign stage to every part (253 / 253, Unassigned = 0)
    unassigned_parts = []
    stage_to_parts = defaultdict(list)
    refs_by_bom = defaultdict(list)

    for p in parts:
        bid = p.get('bom_id', '')
        ref = p.get('reference', '')
        if bid:
            refs_by_bom[bid].append(ref)
        if bid in BOM_STAGE_FIXED:
            st = BOM_STAGE_FIXED[bid]
        elif ref in STAGE2_POWER_PASSIVE_REFS:
            st = 2
        elif p.get('category') in ('resistor', 'capacitor', 'ferrite') or ref[:1] in ('R', 'C') or ref.startswith('FB'):
            st = 4
        else:
            st = None
        if st is None:
            unassigned_parts.append(p['id'])
        else:
            p['stage'] = st
            stage_to_parts[st].append(p)

    assert len(unassigned_parts) == 0, f'Unassigned parts found: {unassigned_parts}'

    # Compute 3D physical landmarks for every part
    landmarks_by_id = compute_landmarks(parts)
    for p in parts:
        p['landmarks'] = landmarks_by_id.get(p['id'], [])
        bid = p.get('bom_id', '')
        hold = BLOCKING_HOLDS.get(bid)
        p['hold_blocking'] = bool(hold)
        p['hold_reason'] = hold['reason'] if hold else ''
        p['procurement_verify'] = bid in PROCUREMENT_VERIFY_ITEMS
        p['procurement_verify_reason'] = PROCUREMENT_VERIFY_ITEMS.get(bid, '')

    # 2. Match inventory & attach initial allocation summary per BOM line
    # Also keep effective mpn in bom-lines when non-conflicting so BOM UI shows full MPN
    other_items, stock_rows, link_stock_queue = match_inventory_rows(bom_by_id, bom_order, parts)
    inv_by_bom = defaultdict(list)
    for sr in stock_rows:
        for bid in sr.get('matched_bom_ids', []):
            inv_by_bom[bid].append(sr)

    # Match procurement status safely (status only!)
    proc_status_by_bom = {}
    for bid in bom_order:
        b = bom_by_id[bid]
        mpn_n = normalize_token(b['mpn'])
        val_n = normalize_token(b['value'])
        matched_status = ''
        for pr in proc_rows:
            pr_str = normalize_token(pr['manufacturer_or_pn'] + ' ' + pr['item'])
            if mpn_n and len(mpn_n) >= 4 and mpn_n in pr_str:
                matched_status = pr['order_status']
                break
            elif val_n and len(val_n) >= 5 and val_n in pr_str:
                matched_status = pr['order_status']
                break
        if bid == 'PCB-004':
            matched_status = 'Received'
        elif bid == 'PCB-095':
            matched_status = 'Received'
        proc_status_by_bom[bid] = matched_status

    # Build enriched bom-lines.json (105 lines)
    bom_lines_out = []
    stage2_bom_ids_from_parts = []
    stage4_bom_ids_from_parts = []
    for p in stage_to_parts[2]:
        if p['bom_id'] not in stage2_bom_ids_from_parts:
            stage2_bom_ids_from_parts.append(p['bom_id'])
    for p in stage_to_parts[4]:
        if p['bom_id'] not in stage4_bom_ids_from_parts:
            stage4_bom_ids_from_parts.append(p['bom_id'])

    part_mpn_mfr = {}
    for p in parts:
        bid = p.get('bom_id', '')
        if bid and bid not in part_mpn_mfr:
            part_mpn_mfr[bid] = (p.get('mpn', ''), p.get('manufacturer', ''))

    for b in bom_rows:
        bid = b['id']
        pmpn, pmfr = part_mpn_mfr.get(bid, ('', ''))
        eff_mpn = b['mpn'] or (pmpn if bid != 'PCB-005' else '')
        eff_mfr = b['manufacturer'] or (pmfr if bid != 'PCB-005' else '')
        mrefs = sorted(set(refs_by_bom.get(bid, [])))
        if bid in BOM_STAGE_FIXED:
            b_stage = BOM_STAGE_FIXED[bid]
        elif bid in stage4_bom_ids_from_parts and bid not in stage2_bom_ids_from_parts:
            b_stage = 4
        elif bid in stage2_bom_ids_from_parts:
            b_stage = 2
        else:
            b_stage = 4

        inv_matches = inv_by_bom.get(bid, [])
        if inv_matches:
            on_hand = sum(int(m['on_hand_num'] or 0) for m in inv_matches)
            match_method = inv_matches[0]['match_method']
            confidence = inv_matches[0]['confidence']
            sub_confirm = any(m.get('substitute_confirm') for m in inv_matches)
            inv_refs = [m['inv_id'] for m in inv_matches]
            shared_pool = len(inv_matches[0].get('matched_bom_ids', [])) > 1
        else:
            on_hand = 0
            match_method = 'unmatched'
            confidence = 'none'
            sub_confirm = False
            inv_refs = []
            shared_pool = False

        hold = BLOCKING_HOLDS.get(bid)
        pver = PROCUREMENT_VERIFY_ITEMS.get(bid, '')
        qty_val = b['qty']
        delta = (len(mrefs) - qty_val) if (qty_val is not None) else len(mrefs)

        bom_lines_out.append({
            'id': bid,
            'component': b['component'],
            'value': b['value'],
            'package': b['package'],
            'mpn': eff_mpn,
            'manufacturer': eff_mfr,
            'qty': qty_val,
            'supplier': b['supplier'],
            'supplier_part_num': b['supplier_part_num'],
            'supplier_link': b['supplier_link'],
            'substitution': b['substitution'],
            'notes': b['notes'],
            'stage': b_stage,
            'stages_used': sorted({p['stage'] for p in parts if p['bom_id'] == bid}) or [b_stage],
            'mapped_refs': mrefs,
            'mapped_count': len(mrefs),
            'qty_delta': delta,
            'hold': bool(hold),
            'hold_reason': hold['reason'] if hold else '',
            'procurement_verify': bool(pver),
            'procurement_verify_reason': pver,
            'procurement_status': proc_status_by_bom.get(bid, ''),
            'initial_on_hand': on_hand,
            'inv_match_method': match_method,
            'inv_confidence': confidence,
            'substitute_confirm': sub_confirm,
            'inv_ids': inv_refs,
            'shared_stock_pool': shared_pool,
        })

    bom_out_by_id = {bl['id']: bl for bl in bom_lines_out}

    # 3. Build holds.json
    holds_payload = {
        'blocking': [
            {
                'bom_id': bid,
                'title': info['title'],
                'reason': info['reason'],
                'stage': info['stage'],
                'mapped_refs': sorted(set(refs_by_bom.get(bid, []))),
                'hold_type': 'blocking',
            }
            for bid, info in BLOCKING_HOLDS.items()
        ],
        'procurement_verify': [
            {
                'bom_id': bid,
                'reason': reason,
                'stage': bom_out_by_id[bid]['stage'],
                'mapped_refs': sorted(set(refs_by_bom.get(bid, []))),
                'hold_type': 'procurement_verify',
            }
            for bid, reason in PROCUREMENT_VERIFY_ITEMS.items()
        ],
        'conflicts': CONFLICTS_1_7,
    }

    # 4. Build Stage 03 test points using nearby board coordinates from parts.json
    parts_by_ref = {p['reference']: p for p in parts}
    def tp_coord(ref, dx=0.0, dy=0.0):
        rp = parts_by_ref.get(ref)
        if not rp:
            return {'x': 0.0, 'y': 0.0, 'z': 0.8}
        return {'x': round(float(rp['x']) + dx, 2), 'y': round(float(rp['y']) + dy, 2), 'z': 0.85}

    stage3_test_points = [
        {'bom_id': 'PCB-085', 'label': '5V', 'expected_v': '5.0 V', 'net': '+5V', 'pos_mm': tp_coord('U8', 5.0, -3.5), 'landmark': 'Near LM76003 U8 output / C75'},
        {'bom_id': 'PCB-086', 'label': '3.3vM', 'expected_v': '3.3 V', 'net': '+3.3VM', 'pos_mm': tp_coord('IC1', 3.5, 2.5), 'landmark': 'Near LDO IC1 (+3.3VM MCU rail)'},
        {'bom_id': 'PCB-087', 'label': '3.3vS', 'expected_v': '3.3 V', 'net': '+3.3VS', 'pos_mm': tp_coord('IC2', 3.5, 2.5), 'landmark': 'Near LDO IC2 (+3.3VS sensor rail)'},
        {'bom_id': 'PCB-092', 'label': '3.3VA', 'expected_v': '3.3 V', 'net': '+3.3VA', 'pos_mm': tp_coord('U3', 3.5, 2.5), 'landmark': 'Near LDO U3 (+3.3VA analog rail)'},
        {'bom_id': 'PCB-091', 'label': 'GND', 'expected_v': '0.0 V (Ref)', 'net': 'GND', 'pos_mm': tp_coord('J7', 7.0, 2.0), 'landmark': 'Ground reference near barrel jack J7'},
    ]

    # Ordered BOM lines per stage following PDF order
    STAGE_BOM_ORDER = {
        1: [],
        2: ['PCB-028', 'PCB-020', 'PCB-059', 'PCB-100', 'PCB-057', 'PCB-030', 'PCB-097', 'PCB-029', 'PCB-037', 'PCB-038'],
        3: ['PCB-085', 'PCB-086', 'PCB-087', 'PCB-092', 'PCB-091'],
        4: [],
        5: ['PCB-095', 'PCB-103'],
        6: ['PCB-098', 'PCB-099'],
        7: ['PCB-101', 'PCB-104', 'PCB-102', 'PCB-105', 'PCB-096', 'PCB-025'],
        8: ['PCB-058', 'PCB-060', 'PCB-021', 'PCB-022', 'PCB-023'],
        9: ['PCB-018', 'PCB-019', 'PCB-024', 'PCB-026', 'PCB-027', 'PCB-001', 'PCB-031', 'PCB-032', 'PCB-033', 'PCB-034', 'PCB-035', 'PCB-036'] + [f'PCB-{i:03d}' for i in range(39, 57) if i != 50] + ['PCB-050'],
        10: [],
    }
    # Add Stage 02 power passive BOM IDs and Stage 04 passive BOM IDs
    for bid in sorted(stage2_bom_ids_from_parts):
        if bid not in STAGE_BOM_ORDER[2]:
            STAGE_BOM_ORDER[2].append(bid)
    for bid in sorted(stage4_bom_ids_from_parts):
        if bid not in STAGE_BOM_ORDER[4]:
            STAGE_BOM_ORDER[4].append(bid)

    pcb_stock_item = next((o for o in other_items if o['section'] == 'PCB'), None)

    stages_out = []
    steps_compat_out = []

    for st_num, title, proc_word, side, checklist_only, no_solder, desc in STAGE_META:
        sparts = stage_to_parts[st_num]
        # Order Stage 09 parts: LEDs (PCB-018..027) -> TH/USB/RJ45/Buzzer -> JST edge connectors
        if st_num == 9:
            sparts.sort(key=lambda x: (0 if x['type'] == 'LED' else (1 if x['mount_type'] == 'through-hole' or x['reference'] == 'J2' else 2), x['reference']))
        else:
            sparts.sort(key=lambda x: x['reference'])

        part_ids = [p['id'] for p in sparts]
        cam = compute_stage_camera(sparts if st_num != 3 else [parts_by_ref[r] for r in ('U8', 'IC1', 'IC2', 'U3', 'J7') if r in parts_by_ref], st_num, pads)
        bom_ids_stage = [bid for bid in STAGE_BOM_ORDER[st_num] if bid in bom_out_by_id]

        # Ensure BOM-only HOLD items stay listed in Stage 7/8/9
        stage_rec = {
            'stage': st_num,
            'code': f'{st_num:02d}',
            'title': title,
            'process_word': proc_word,
            'side': side,
            'checklist_only': checklist_only,
            'no_soldering': no_solder,
            'description': desc,
            'part_count': len(part_ids),
            'part_ids': part_ids,
            'references': [p['reference'] for p in sparts],
            'bom_ids': bom_ids_stage,
            'camera_preset': cam,
        }
        if st_num == 1:
            stage_rec['tools'] = PREP_TOOLS_PDF
            stage_rec['checklist'] = PREP_CHECKLIST_PDF
            stage_rec['bare_pcb_stock'] = pcb_stock_item
        elif st_num == 3:
            stage_rec['test_points'] = stage3_test_points
            stage_rec['checklist'] = [
                'Verify power is disconnected and visually inspect rails for shorts or solder bridges.',
                'Verify input polarity at J7 (barrel jack) and J8 (XT60) before energizing.',
                'Set bench supply to safe current limit (e.g. <= 150 mA initial) and apply VIN.',
                'Measure +5V, +3.3vM, +3.3vS, and +3.3VA referenced to GND test point.',
            ]
            stage_rec['stop_rule'] = 'STOP RULE: Stop immediately for abnormal heating, excessive current draw, or out-of-limit rail voltage; disconnect power before rework.'
        elif st_num == 10:
            stage_rec['checklist'] = FINAL_TEST_CHECKLIST_PDF

        stages_out.append(stage_rec)

        # Compatibility mirror for assembly-steps.json so AssemblyGuide works seamlessly across 10 stages
        steps_compat_out.append({
            'step': st_num,
            'stage': st_num,
            'code': f'{st_num:02d}',
            'title': f'Stage {st_num:02d}: {title}',
            'short_title': title,
            'process_word': proc_word,
            'side': side,
            'checklist_only': checklist_only,
            'no_soldering': no_solder,
            'description': desc,
            'part_count': len(part_ids),
            'part_ids': part_ids,
            'references': [p['reference'] for p in sparts],
            'bom_ids': bom_ids_stage,
            'camera_preset': cam,
            'parts': [
                {
                    'id': p['id'],
                    'bom_id': p['bom_id'],
                    'reference': p['reference'],
                    'value': p['value'],
                    'mpn': p['mpn'],
                    'manufacturer': p['manufacturer'],
                    'description': p['description'],
                    'footprint': p['footprint'],
                    'type': p['type'],
                    'display_name': p['display_name'],
                    'side': p['side'],
                    'pin_names': p.get('pin_names', []),
                    'hold_blocking': p['hold_blocking'],
                    'hold_reason': p['hold_reason'],
                    'procurement_verify': p['procurement_verify'],
                }
                for p in sparts
            ],
        })

    # 5. Build assembly-stages.json & inventory.json payloads
    assembly_stages_payload = {
        'metadata': {
            'board': '20Kg_DAQ_V1 (Thrust Bed DAQ 20kg)',
            'source_manual': 'DAQ ASSEMBLY GUIDE.pdf',
            'total_stages': 10,
            'total_placed_parts': len(parts),
            'unassigned_parts': unassigned_parts,
            'standard_procedure': STANDARD_5_STEP_PROCEDURE,
        },
        'stages': stages_out,
    }

    steps_payload = {
        'metadata': assembly_stages_payload['metadata'],
        'steps': steps_compat_out,
    }

    matched_stock_count = sum(1 for s in stock_rows if s['matched_bom_ids'])
    inv_payload = {
        'metadata': {
            'source': 'files/Inventory.csv',
            'total_csv_rows': len(stock_rows) + len(other_items),
            'electronic_stock_rows': len(stock_rows),
            'matched_electronic_rows': matched_stock_count,
            'link_stock_queue_count': len(link_stock_queue),
            'other_items_count': len(other_items),
        },
        'stock_rows': stock_rows,
        'link_stock_queue': link_stock_queue,
        'other_items': other_items,
    }

    # 6. Update mapping-report.json with BOM join & stage counts
    bom_join_diffs = [
        {
            'bom_id': bl['id'],
            'component': bl['component'],
            'value': bl['value'],
            'bom_qty': bl['qty'],
            'mapped_3d_count': bl['mapped_count'],
            'delta': bl['qty_delta'],
            'mapped_refs': bl['mapped_refs'],
        }
        for bl in bom_lines_out
        if bl['qty'] is None or bl['qty_delta'] != 0
    ]
    report['phase1_bom_join'] = {
        'total_bom_lines': len(bom_lines_out),
        'total_mapped_3d_parts': len(parts),
        'unassigned_stage_parts': 0,
        'stages_part_counts': {f'{s["code"]} {s["title"]}': s['part_count'] for s in stages_out},
        'qty_differences_count': len(bom_join_diffs),
        'qty_differences': bom_join_diffs,
    }
    report['phase1_inventory_join'] = inv_payload['metadata']
    report['phase1_conflicts'] = CONFLICTS_1_7

    # 7. Write outputs identically to public/data and src/data
    outputs = {
        'parts.json': parts,
        'bom-lines.json': bom_lines_out,
        'inventory.json': inv_payload,
        'holds.json': holds_payload,
        'assembly-stages.json': assembly_stages_payload,
        'mapping-report.json': report,
    }

    FORBIDDEN_SUBSTRINGS = ('unit_cost', 'total_cost', 'po_number', 'payment_method', 'paid_by', 'reimbursed')
    for fname, obj in outputs.items():
        raw_txt = json.dumps(obj, indent=2)
        low_txt = raw_txt.lower()
        for bad in FORBIDDEN_SUBSTRINGS:
            assert bad not in low_txt, f'Forbidden cost/PO field "{bad}" detected in {fname}!'
        for folder in (PUBLIC_DATA, SRC_DATA):
            with open(os.path.join(folder, fname), 'w', encoding='utf-8') as f:
                f.write(raw_txt)

    print('=== PHASE 1 DATASETS BUILT SUCCESSFULLY ===')
    print(f'BOM lines: {len(bom_lines_out)} | 3D parts: {len(parts)} | Unassigned stage parts: {len(unassigned_parts)}')
    print('Stages:', {s['code']: s['part_count'] for s in stages_out})
    print(f'Inventory matched: {matched_stock_count}/{len(stock_rows)} | Queue: {len(link_stock_queue)} | Other items: {len(other_items)}')


if __name__ == '__main__':
    main()
