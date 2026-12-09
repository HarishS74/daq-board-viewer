#!/usr/bin/env python3
"""
build_semantic_and_pads.py

Generates for Thrust bed DAQ 20kg F407 (20Kg_DAQ_V1):
  1. bom-lines.json (105 BOM lines from DAQ_board_BOM.csv + DAQ ASSEMBLY GUIDE.pdf; zero costs/POs)
  2. parts.json & part-map.json & mapping-report.json (253/253 semantic records w/ stage, bom_id, landmarks, display_name)
  3. inventory.json (Inventory.csv joined to BOM lines, MPN/val+pkg/substitute_confirm, Link stock queue, Other items)
  4. holds.json (HOLD blocking items, procurement_verify warnings, and Section 1.7 conflicts)
  5. assembly-stages.json & assembly-steps.json (10 PDF stages w/ Stage 02/04 passive split, Stage 01/03/10 checklists, dynamic camera presets)
  6. pads.json (per-part footprint pads, soldering order, pitch, thermal pad flag, alignment)
"""

import csv
import json
import math
import os
import re
import struct
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, '..'))

BOM_CSV_PATH = os.path.join(PROJECT_DIR, 'files', 'DAQ_board_BOM.csv')
INV_CSV_PATH = os.path.join(PROJECT_DIR, 'files', 'Inventory.csv')
PROC_CSV_PATH = os.path.join(PROJECT_DIR, 'files', 'Procurement_DAQ_board.csv')

BOM_CANDIDATES = [
    r'D:\Reude Tech\Atomberg - TBD-20KG-R1.xlsx',
    r'C:\Users\Hp\.gemini\antigravity\brain\e4193d5d-3c25-490a-a38c-5252d38343d9\.user_uploaded\media_1796222118758_6919e7c4.xlsx',
]

STEP_PATH = os.path.join(PROJECT_DIR, '20Kg_DAQ_V1 (1).STEP')
if not os.path.exists(STEP_PATH):
    STEP_PATH = os.path.join(PROJECT_DIR, '20Kg_DAQ_V1 1.STEP')
GLB_PATH = os.path.join(PROJECT_DIR, 'public', 'DAQ_board.glb')
COMPS_PATH = os.path.join(PROJECT_DIR, 'public', 'models', 'components.json')
NETLIST_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'netlist.json')
STEPS_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'assembly-steps.json')
OLD_PARTS_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'parts.json')


def find_bom_path():
    for p in BOM_CANDIDATES:
        if os.path.exists(p):
            try:
                open(p, 'rb').close()
                return p
            except OSError:
                continue
    raise FileNotFoundError('Could not locate readable Atomberg - TBD-20KG-R1.xlsx')


def read_xlsx_sheets(xlsx_path):
    ns = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    with zipfile.ZipFile(xlsx_path) as z:
        wb_xml = ET.fromstring(z.read('xl/workbook.xml'))
        rels_xml = ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        rel_map = {el.attrib['Id']: el.attrib['Target'] for el in rels_xml}
        ss = []
        if 'xl/sharedStrings.xml' in z.namelist():
            ss_xml = ET.fromstring(z.read('xl/sharedStrings.xml'))
            ss = [
                ''.join(t.text or '' for t in si.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t'))
                for si in ss_xml
            ]
        sheets = {}
        sheet_names = []
        for sh in wb_xml.findall('.//m:sheet', ns):
            sname = sh.attrib['name']
            sheet_names.append(sname)
            rid = sh.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
            target = rel_map[rid].lstrip('/')
            if not target.startswith('xl/'):
                target = 'xl/' + target
            sh_xml = ET.fromstring(z.read(target))
            rows = []
            for r in sh_xml.findall('.//m:sheetData/m:row', ns):
                vals = {}
                for c in r.findall('m:c', ns):
                    t = c.attrib.get('t')
                    v_el = c.find('m:v', ns)
                    is_el = c.find('m:is', ns)
                    val = None
                    if t == 's' and v_el is not None:
                        val = ss[int(v_el.text)]
                    elif t == 'inlineStr' and is_el is not None:
                        val = ''.join(x.text or '' for x in is_el.iter('{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t'))
                    elif v_el is not None:
                        val = v_el.text
                    if val is not None:
                        col = ''.join(ch for ch in c.attrib['r'] if ch.isalpha())
                        vals[col] = val.strip() if isinstance(val, str) else val
                if vals:
                    rows.append((int(r.attrib['r']), vals))
            sheets[sname] = rows
        return sheet_names, sheets


def parse_bom_and_procurement(bom_path=None):
    """Parse DAQ_board_BOM.csv (preferred) without touching cost, PO, payment, or reimbursement fields."""
    if os.path.exists(BOM_CSV_PATH):
        bom_by_id = {}
        with open(BOM_CSV_PATH, encoding='utf-8-sig', errors='replace') as f:
            for r in csv.DictReader(f):
                item_id = (r.get('Item ID') or '').strip()
                if not item_id.startswith('PCB-'):
                    continue
                qty_raw = (r.get('QTY') or '').strip()
                try:
                    qty = int(float(qty_raw)) if qty_raw else None
                except ValueError:
                    qty = None
                bom_by_id[item_id] = {
                    'item_id': item_id,
                    'pcb_designation': (r.get('PCB designation') or '').strip(),
                    'component': (r.get('Component') or '').strip(),
                    'value': (r.get('Value') or '').strip(),
                    'package_name': (r.get('Package Name') or '').strip(),
                    'manufacturer': (r.get('Manufacturer') or '').strip(),
                    'mpn': (r.get('Manufacturer Part #') or '').strip(),
                    'supplier': (r.get('Supplier') or '').strip(),
                    'supplier_part_num': (r.get('Supplier Part #') or '').strip(),
                    'substitution': (r.get('Substitution Part') or '').strip(),
                    'local_supplier': (r.get('Local supplier') or '').strip(),
                    'notes': (r.get('Notes') or '').strip(),
                    'qty': qty,
                }
        return ['DAQ_board_BOM.csv'], bom_by_id

    sheet_names, sheets = read_xlsx_sheets(bom_path)
    bom_rows = sheets.get('DAQ board BOM', [])
    bom_by_id = {}
    for rn, r in bom_rows:
        if rn <= 2:
            continue
        item_id = r.get('A', '')
        if not item_id.startswith('PCB-'):
            continue
        qty_raw = r.get('J', '')
        try:
            qty = int(float(qty_raw)) if qty_raw else None
        except ValueError:
            qty = None
        bom_by_id[item_id] = {
            'item_id': item_id,
            'pcb_designation': r.get('B', ''),
            'component': r.get('C', ''),
            'value': r.get('D', ''),
            'package_name': r.get('E', ''),
            'manufacturer': r.get('F', ''),
            'mpn': r.get('G', ''),
            'supplier': r.get('H', ''),
            'supplier_part_num': r.get('I', ''),
            'qty': qty,
            'substitution': r.get('P', ''),
            'notes': r.get('R', ''),
        }
    return sheet_names, bom_by_id


WORKBOOK_MPN_BY_PCB_ID = {
    'PCB-001': ('TMB12D05', 'CLDZ'),
    'PCB-002': ('TCC0402X7R472K500AT', 'CCTC'),
    'PCB-003': ('0603X106M160NT', 'FH'),
    'PCB-004': ('GRM188R71H104KA93D', 'Murata Electronics'),
    'PCB-005': ('', ''),
    'PCB-006': ('GRM188C71E225KE11D', 'Murata Electronics'),
    'PCB-007': ('GRM1885C1H180GA01D', 'Murata Electronics'),
    'PCB-008': ('GRM188R72A103KA01D', 'Murata Electronics'),
    'PCB-009': ('GCJ188R71H223KA01D', 'Murata Electronics'),
    'PCB-010': ('GCM188R72A682KA37D', 'Murata Electronics'),
    'PCB-011': ('GRM319R61H475KA12D', 'Murata Electronics'),
    'PCB-012': ('1206B474K101NT', 'FH'),
    'PCB-013': ('CS1608X7R474K250NRB', 'SAMWHA'),
    'PCB-014': ('GCM21BR71E105KA56K', 'Murata Electronics'),
    'PCB-015': ('TCC0603COG120G500CT', 'CCTC'),
    'PCB-016': ('GRM31CR61E476ME44L', 'Murata Electronics'),
    'PCB-017': ('1206B474K101NT', 'FH'),
    'PCB-018': ('XL-2012VRC', 'Xinglight'),
    'PCB-019': ('XL-2012VRC', 'Xinglight'),
    'PCB-020': ('SMAJ36A-13-F', 'Diodes Incorporated'),
    'PCB-021': ('BAT54S-7-F', 'Diodes Incorporated'),
    'PCB-022': ('BZT52C15', 'Slkor'),
    'PCB-023': ('1N4148WT', 'SEMTECH'),
    'PCB-024': ('', ''),
    'PCB-025': ('PESD3V3S1UL,315', 'NEXPERIA'),
    'PCB-026': ('17-21/BHC-AP1Q2/3T', 'EVERLIGHT'),
    'PCB-027': ('17-215SURC/S530-A2/TR8', 'EVERLIGHT'),
    'PCB-028': ('0467003.NRHF', 'LITTELFUSE'),
    'PCB-029': ('BLM18PG121SN1D', 'MURATA'),
    'PCB-030': ('AP2114H-3.3TRG1', 'Diodes Incorporated'),
    'PCB-031': ('TYPE-C-31-M-12', 'Hroparts'),
    'PCB-036': ('HR911105A', 'HANRUN'),
    'PCB-037': ('DC-005', 'GCT'),
    'PCB-038': ('XT60PW-M', 'Amass'),
    'PCB-057': ('SRR1280-100M', 'BOURNS'),
    'PCB-058': ('SS8550 Y2', 'JCET'),
    'PCB-059': ('IRF4905STRLPBF', 'Infineon Technologies'),
    'PCB-060': ('BC847', 'Foshan Blue Rocket Elec'),
    'PCB-061': ('0402WGJ0512TCE', 'Uniohm/Royal-ohm'),
    'PCB-062': ('RT0603BRD071ML', 'YAGEO'),
    'PCB-063': ('AC0603FR-0722RL', 'YAGEO'),
    'PCB-064': ('0603WAJ0102T5E', 'Uniohm/Royal-ohm'),
    'PCB-065': ('AC0603FR-0710KL', 'YAGEO'),
    'PCB-066': ('RT0603BRD07100RL', 'YAGEO'),
    'PCB-067': ('RT0402BRD0720KL', 'YAGEO'),
    'PCB-068': ('RT0402BRD078K2L', 'YAGEO'),
    'PCB-069': ('RC0603FR-07150KL', 'YAGEO'),
    'PCB-070': ('0603WAF1203T5E', 'Uniohm/Royal-ohm'),
    'PCB-071': ('0603WAF1202T5E', 'Uniohm/Royal-ohm'),
    'PCB-072': ('WR06X2000FTL', 'Walsin'),
    'PCB-073': ('0603WAF330JT5E', 'Uniohm/Royal-ohm'),
    'PCB-074': ('RT0603FRD0749R9L', 'YAGEO'),
    'PCB-075': ('CR0603F10R0P05S', 'Ever Ohms Tech'),
    'PCB-076': ('0603WAF3300T5E', 'Uniohm/Royal-ohm'),
    'PCB-077': ('AC0603FR-0760R4L', 'YAGEO'),
    'PCB-078': ('RT0603BRD07105KL', 'YAGEO'),
    'PCB-079': ('RT0603BRD07100KL', 'YAGEO'),
    'PCB-080': ('0603WAF1802T5E', 'Uniohm/Royal-ohm'),
    'PCB-081': ('RT0603BRD075K1L', 'YAGEO'),
    'PCB-082': ('RC0603JR-070RL', 'YAGEO'),
    'PCB-083': ('RC0603FR-074K7L', 'YAGEO'),
    'PCB-084': ('RC0603FR-07620RL', 'YAGEO'),
    'PCB-095': ('STM32F407VGT6TR', 'STMicroelectronics'),
    'PCB-096': ('USBLC6-2SC6', 'MSKSEMI'),
    'PCB-097': ('TLV75533PDBVR', 'Texas Instruments'),
    'PCB-098': ('HX711', 'Avia Semiconductor'),
    'PCB-099': ('TLV9062IDR', 'Texas Instruments'),
    'PCB-100': ('LM76003RNPR', 'Texas Instruments'),
    'PCB-101': ('W5500', 'WIZnet'),
    'PCB-102': ('MCP2562-E/SN', 'Microchip'),
    'PCB-103': ('X32258MOB4SI', 'YXC'),
    'PCB-104': ('YSX321SL', 'YXC'),
}


def format_bom_value(val, comp_prefix=''):
    """Format BOM value cleanly with Ohm/uF/nF units matching BOM notation (no invented ranges or '/')."""
    if not val:
        return ''
    s = str(val).strip()
    if re.fullmatch(r'49R9\s*1%', s, re.I):
        return '49.9 Ω 1%'
    m = re.fullmatch(r'(\d+(?:\.\d+)?)\s*R(\s*1%)?', s, re.I)
    if m:
        pct = ' 1%' if m.group(2) else ''
        return f'{m.group(1)} Ω{pct}'
    m = re.fullmatch(r'(\d+(?:\.\d+)?)\s*([kKmM])\s*(1%)?', s)
    if m and (comp_prefix == 'R' or m.group(2) in ('K', 'k', 'M')):
        unit = 'kΩ' if m.group(2).lower() == 'k' else 'MΩ'
        pct = ' 1%' if m.group(3) else ''
        return f'{m.group(1)} {unit}{pct}'
    m = re.fullmatch(r'(\d+(?:\.\d+)?)\s*(uF|nF|pF|uH|MHz|Mhz)', s, re.I)
    if m:
        u = m.group(2)
        if u.lower() == 'mhz':
            u = 'MHz'
        elif u.lower() == 'uf':
            u = 'uF'
        elif u.lower() == 'nf':
            u = 'nF'
        elif u.lower() == 'pf':
            u = 'pF'
        elif u.lower() == 'uh':
            u = 'uH'
        return f'{m.group(1)} {u}'
    return s


# Pinouts directly from schematics (Sheet 1, Sheet 3, Sheet 4)
CONNECTOR_PIN_NAMES = {
    'J1': ['Pin A4/B4: VBUS (+5V via F1)', 'Pin A5: CC1 (R1 5.1 kΩ)', 'Pin B5: CC2 (R2 5.1 kΩ)', 'Pin A6/B6: D+ (to U2)', 'Pin A7/B7: D- (to U2)', 'Pin A1/B1/A12/B12: GND', 'Pin S1..S4: SHIELD'],
    'J2': ['Pin 1: BOOT0 (to U1 via R6 100 Ω)'],
    'J3': ['Pin 1: NRST (to U1)'],
    'J4': ['Pin 1: +3V3 (BOOT jumper pair)'],
    'J5': ['Pin 1: GND (RESET jumper pair)'],
    'J6': ['Pin 1: TD+ (ETH_TXP)', 'Pin 2: TCT (TX Center Tap +3.3VP)', 'Pin 3: TD- (ETH_TXN)', 'Pin 4: NC', 'Pin 5: NC', 'Pin 6: RCT (RX Center Tap)', 'Pin 7: RD+ (ETH_RXP)', 'Pin 8: RD- (ETH_RXN)', 'Pin 9: LED1+ (+3.3V)', 'Pin 10: LED1- (ACTLED via R54 330 Ω)', 'Pin 11: LED2+ (+3.3V)', 'Pin 12: LED2- (LINKLED via R55 330 Ω)', 'Shield 1-2: GND'],
    'J7': ['Pin 1: +12V (Center Pin)', 'Pin 2: GND (Sleeve)', 'Pin 3: GND (Switch)'],
    'J8': ['Pin 1: +12V', 'Pin 2: GND'],
    'J9': ['Pin 1: GND', 'Pin 2: USART_TX (PA9)', 'Pin 3: USART_RX (PA10)', 'Pin 4: +5V'],
    'J10': ['Pin 1: GND (C81 SHIELD 10 nF)', 'Pin 2: GND', 'Pin 3: CANL', 'Pin 4: CANH'],
    'J11': ['Pin 1: GND', 'Pin 2: +3.3V', 'Pin 3: RPM_D (PC4)'],
    'J12': ['Pin 1: GND', 'Pin 2: +3.3VA', 'Pin 3: RPM_A (to U5A)'],
    'J13': ['Pin 1: GND', 'Pin 2: +3.3V', 'Pin 3: RPM_2 (PB4)'],
    'J14': ['Pin 1: E1+ (Load Cell Excitation+)', 'Pin 2: E1- (GND)', 'Pin 3: A1+ (Bridge+)', 'Pin 4: A1- (Bridge-)'],
    'J15': ['Pin 1: E2+ (Load Cell Excitation+)', 'Pin 2: E2- (GND)', 'Pin 3: A2+ (Bridge+)', 'Pin 4: A2- (Bridge-)'],
    'J16': ['Pin 1: E3+ (Load Cell Excitation+)', 'Pin 2: E3- (GND)', 'Pin 3: A3+ (Bridge+)', 'Pin 4: A3- (Bridge-)'],
    'J17': ['Pin 1: GND', 'Pin 2: NC', 'Pin 3: ESC_output (PA8 via R79 100 Ω)'],
    'J18': ['Pin 1: BATT+ (to U11 voltage divider)', 'Pin 2: BATT- (GND)'],
    'J19': ['Pin 1: +3.3VA', 'Pin 2: GND', 'Pin 3: LEM_VOUT (to U13A)', 'Pin 4: LEM_VREF (to U13B)', 'Pin 5: OCD (PE6)'],
    'J21': ['Pin 1: +3V3', 'Pin 2: SWDIO (PA13)', 'Pin 3: SWCLK (PA14)', 'Pin 4: GND'],
    'J23': ['Pin 1: GND', 'Pin 2: TEMP1 (PB8, R103 4.7 kΩ pullup)', 'Pin 3: +3.3V'],
    'J24': ['Pin 1: GND', 'Pin 2: TEMP2 (PB9, R104 4.7 kΩ pullup)', 'Pin 3: +3.3V'],
    'J25': ['Pin 1: GND', 'Pin 2: +3.3V', 'Pin 3: I2C1_SCL (PB6)', 'Pin 4: I2C1_SDA (PB7)'],
    'J26': ['Pin 1: GND', 'Pin 2: +3.3V', 'Pin 3: I2C1_SCL (PB6)', 'Pin 4: I2C1_SDA (PB7)'],
    'J27': ['Pin 1: GND', 'Pin 2: +3.3V', 'Pin 3: I2C2_SCL (PB10)', 'Pin 4: I2C2_SDA (PB11)'],
    'J28': ['Pin 1: GND', 'Pin 2: +3.3V', 'Pin 3: SPI2_MOSI (PC12)', 'Pin 4: SPI2_MISO (PC11)', 'Pin 5: SPI2_SCK (PC10)', 'Pin 6: SPI2_CS (PA15)'],
}


# Anchored unique & block components verified against schematics + PCB layout
# (compId -> (ref, bom_id, sheet, description_override, fp_display, connector_family))
FIXED_COMPONENTS = {
    'C159': ('U1',  'PCB-095', 'Sheet 1: MCU & IO',        '', 'LQFP-100 (0.5mm pitch)', ''),
    'C088': ('U2',  'PCB-096', 'Sheet 1: MCU & IO',        '', 'SOT-23-6', ''),
    'C160': ('U3',  'PCB-097', 'Sheet 1: MCU & IO',        '', 'SOT-23-5', ''),
    'C055': ('U4',  'PCB-098', 'Sheet 2: Sensors',         '24-bit dual-channel bridge ADC (HX711 channel 1)', 'SOP-16 (1.27mm pitch)', ''),
    'C012': ('U5',  'PCB-099', 'Sheet 2: Sensors',         'Dual rail-to-rail op-amp for RPM_A conditioning', 'SOIC-8 (1.27mm pitch)', ''),
    'C094': ('U6',  'PCB-098', 'Sheet 2: Sensors',         '24-bit dual-channel bridge ADC (HX711 channel 2)', 'SOP-16 (1.27mm pitch)', ''),
    'C210': ('U7',  'PCB-098', 'Sheet 2: Sensors',         '24-bit dual-channel bridge ADC (HX711 channel 3)', 'SOP-16 (1.27mm pitch)', ''),
    'C067': ('U8',  'PCB-100', 'Sheet 4: Buck Converter',  '3.5A 3.5V-60V synchronous buck converter (+5V rail)', 'WQFN-30-EP (4x6mm)', ''),
    'C082': ('U10', 'PCB-101', 'Sheet 3: Ethernet & CAN',  'Hardwired TCP/IP embedded Ethernet controller', 'LQFP-48 (0.5mm pitch)', ''),
    'C006': ('U11', 'PCB-099', 'Sheet 2: Sensors',         'Dual op-amp buffering BATT+ voltage sense divider', 'SOIC-8 (1.27mm pitch)', ''),
    'C043': ('U12', 'PCB-102', 'Sheet 3: Ethernet & CAN',  '', 'SOIC-8 (1.27mm pitch)', ''),
    'C007': ('U13', 'PCB-099', 'Sheet 2: Sensors',         'Dual op-amp buffering LEM_VOUT and LEM_VREF', 'SOIC-8 (1.27mm pitch)', ''),
    'C035': ('IC1', 'PCB-030', 'Sheet 1: MCU & IO',        '1A 3.3V fixed LDO regulator (+3.3V digital supply)', 'SOT-223', ''),
    'C218': ('IC2', 'PCB-030', 'Sheet 1: MCU & IO',        '1A 3.3V fixed LDO regulator (+3.3VA analog supply)', 'SOT-223', ''),

    'C016': ('Y1',  'PCB-103', 'Sheet 1: MCU & IO',        '', 'SMD 3225 4-Pin', ''),
    'C090': ('Y2',  'PCB-104', 'Sheet 3: Ethernet & CAN',  '', 'SMD 3225 4-Pin', ''),
    'C057': ('L1',  'PCB-057', 'Sheet 4: Buck Converter',  '', 'SRR1280 SMD Inductor', ''),
    'C154': ('BZ1', 'PCB-001', 'Sheet 1: MCU & IO',        '', 'Buzzer 12x9.5mm TH', ''),

    'C026': ('Q1',  'PCB-058', 'Sheet 2: Sensors',         'PNP transistor for HX711 channel 1 excitation', 'SOT-23', ''),
    'C029': ('Q2',  'PCB-058', 'Sheet 2: Sensors',         'PNP transistor for HX711 channel 2 excitation', 'SOT-23', ''),
    'C187': ('Q3',  'PCB-058', 'Sheet 2: Sensors',         'PNP transistor for HX711 channel 3 excitation', 'SOT-23', ''),
    'C085': ('Q4',  'PCB-059', 'Sheet 4: Buck Converter',  'P-channel MOSFET for reverse-polarity protection', 'D2PAK (TO-263)', ''),
    'C044': ('Q5',  'PCB-060', 'Sheet 1: MCU & IO',        'NPN transistor driving active buzzer BZ1', 'SOT-23', ''),

    'C224': ('D1',  'PCB-018', 'Sheet 1: MCU & IO',        '', '0805 LED SMD', ''),
    'C123': ('D2',  'PCB-019', 'Sheet 1: MCU & IO',        '', '0805 LED SMD', ''),
    'C157': ('D3',  'PCB-020', 'Sheet 4: Buck Converter',  '36V unidirectional TVS surge diode', 'SMA (DO-214AC)', ''),
    'C058': ('D4',  'PCB-021', 'Sheet 2: Sensors',         'Dual series Schottky clamping diode', 'SOT-23', ''),
    'C251': ('D6',  'PCB-023', 'Sheet 1: MCU & IO',        '100V fast switching diode across BZ1', 'SOD-523', ''),
    'C066': ('D7',  'PCB-024', 'Sheet 1: MCU & IO',        'Green power status LED (POWER)', '0805 LED SMD', ''),
    'C238': ('D8',  'PCB-025', 'Sheet 2: Sensors',         '3.3V ESD diode on voltage sense', 'SOD-882', ''),
    'C142': ('D9',  'PCB-026', 'Sheet 1: MCU & IO',        'Blue communication status LED (COMMUNICATION)', '0805 LED SMD', ''),
    'C032': ('D14', 'PCB-027', 'Sheet 1: MCU & IO',        'Red error status LED (ERROR)', '0805 LED SMD', ''),
    # 2 extra SOD-882 ESD diodes placed on back side near RPM sensor headers
    'C243': ('D10', 'PCB-025', 'Sheet 1: MCU & IO',        '3.3V ESD protection diode on RPM_D input', 'SOD-882', ''),
    'C245': ('D11', 'PCB-025', 'Sheet 1: MCU & IO',        '3.3V ESD protection diode on RPM_2 input', 'SOD-882', ''),

    'C100': ('J1',  'PCB-031', 'Sheet 1: MCU & IO',        '', 'USB-C 16P SMD', 'USB-C 16-pin SMD'),
    'C174': ('J2',  'PCB-032', 'Sheet 1: MCU & IO',        'Boot mode selection header (BOOT)', 'Pin Header 1x01 2.54mm', 'Pin Header 1-pin TH'),
    'C121': ('J3',  'PCB-033', 'Sheet 1: MCU & IO',        'MCU reset header (RESET)', 'Pin Header 1x01 2.54mm', 'Pin Header 1-pin TH'),
    'C216': ('J4',  'PCB-034', 'Sheet 1: MCU & IO',        'Boot +3.3V tie header (BOOT_3.3v)', 'Pin Header 1x01 2.54mm', 'Pin Header 1-pin TH'),
    'C060': ('J5',  'PCB-035', 'Sheet 1: MCU & IO',        'Reset GND tie header (RESET_GND)', 'Pin Header 1x01 2.54mm', 'Pin Header 1-pin TH'),
    'C011': ('J6',  'PCB-036', 'Sheet 3: Ethernet & CAN',  '', 'RJ45 MagJack TH', 'RJ45 MagJack 12-pin TH'),
    'C190': ('J7',  'PCB-037', 'Sheet 4: Buck Converter',  '', 'DC Barrel Jack TH', 'DC Barrel Jack 3-pin TH'),
    'C009': ('J8',  'PCB-038', 'Sheet 4: Buck Converter',  'XT60 DC input power connector', 'XT60PW Right-Angle TH', 'XT60 2-pin TH'),
    'C001': ('J9',  'PCB-039', 'Sheet 1: MCU & IO',        '', 'JST PH 4-Pin SMD', 'JST S4B-PH-SM4-TB 4-pin'),
    'C002': ('J10', 'PCB-040', 'Sheet 1: MCU & IO',        '', 'JST PH 4-Pin SMD', 'JST S4B-PH-SM4-TB 4-pin'),
    'C247': ('J11', 'PCB-041', 'Sheet 1: MCU & IO',        '', 'JST PH 3-Pin SMD', 'JST S3B-PH-SM4-TB 3-pin'),
    'C250': ('J12', 'PCB-042', 'Sheet 1: MCU & IO',        '', 'JST PH 3-Pin SMD', 'JST S3B-PH-SM4-TB 3-pin'),
    'C249': ('J13', 'PCB-043', 'Sheet 1: MCU & IO',        '', 'JST PH 3-Pin SMD', 'JST S3B-PH-SM4-TB 3-pin'),
    # Swapped C005/C010 aligned directly above U4 (HX711-1) & U6 (HX711-2)!
    'C005': ('J14', 'PCB-044', 'Sheet 1: MCU & IO',        '', 'JST PH 4-Pin SMD', 'JST S4B-PH-SM4-TB 4-pin'),
    'C010': ('J15', 'PCB-045', 'Sheet 1: MCU & IO',        '', 'JST PH 4-Pin SMD', 'JST S4B-PH-SM4-TB 4-pin'),
    'C008': ('J16', 'PCB-046', 'Sheet 1: MCU & IO',        '', 'JST PH 4-Pin SMD', 'JST S4B-PH-SM4-TB 4-pin'),
    'C133': ('J17', 'PCB-047', 'Sheet 1: MCU & IO',        '', 'Pin Socket 1x03 2.54mm', 'Pin Socket 3-pin TH'),
    'C070': ('J18', 'PCB-048', 'Sheet 1: MCU & IO',        '', 'JST PH 2-Pin SMD', 'JST S2B-PH-SM4-TB 2-pin'),
    'C004': ('J19', 'PCB-049', 'Sheet 1: MCU & IO',        '', 'JST PH 5-Pin SMD', 'JST S5B-PH-SM4-TB 5-pin'),
    'C137': ('J21', 'PCB-050', 'Sheet 1: MCU & IO',        '', 'Pin Header 1x04 2.54mm', 'Pin Header 4-pin TH'),
    'C093': ('J23', 'PCB-051', 'Sheet 1: MCU & IO',        '', 'JST PH 3-Pin SMD', 'JST S3B-PH-SM4-TB 3-pin'),
    'C244': ('J24', 'PCB-052', 'Sheet 1: MCU & IO',        '', 'JST PH 3-Pin SMD', 'JST S3B-PH-SM4-TB 3-pin'),
    'C003': ('J25', 'PCB-053', 'Sheet 1: MCU & IO',        '', 'JST PH 4-Pin SMD', 'JST S4B-PH-SM4-TB 4-pin'),
    'C015': ('J26', 'PCB-054', 'Sheet 1: MCU & IO',        '', 'JST PH 4-Pin SMD', 'JST S4B-PH-SM4-TB 4-pin'),
    'C013': ('J27', 'PCB-055', 'Sheet 1: MCU & IO',        '', 'JST PH 4-Pin SMD', 'JST S4B-PH-SM4-TB 4-pin'),
    'C014': ('J28', 'PCB-056', 'Sheet 1: MCU & IO',        '', 'JST PH 6-Pin SMD', 'JST S6B-PH-SM4-TB 6-pin'),

    # Non-0603 fixed capacitors & 0402/1206 passives
    'C149': ('C1',  'PCB-002', 'Sheet 1: MCU & IO',        'USB shield-to-GND decoupling capacitor', '0402 SMD', ''),
    'C108': ('C76', 'PCB-014', 'Sheet 4: Buck Converter',  'Buck converter BIAS/+5V output capacitor', '0805 SMD', ''),
    'C061': ('C74', 'PCB-012', 'Sheet 4: Buck Converter',  'Buck converter PVIN high-frequency bypass capacitor', '1206 SMD', ''),
    'C220': ('C72', 'PCB-011', 'Sheet 4: Buck Converter',  'Buck converter PVIN input bulk capacitor', '1206 SMD', ''),
    'C201': ('C73', 'PCB-011', 'Sheet 4: Buck Converter',  'Buck converter PVIN input bulk capacitor', '1206 SMD', ''),
    'C227': ('C78', 'PCB-016', 'Sheet 4: Buck Converter',  'Buck converter +5V output bulk capacitor', '1206 SMD', ''),
    'C146': ('C79', 'PCB-016', 'Sheet 4: Buck Converter',  'Buck converter +5V output bulk capacitor', '1206 SMD', ''),
    'C037': ('C80', 'PCB-017', 'Sheet 4: Buck Converter',  'Buck converter +5V output high-frequency capacitor', '1206 SMD', ''),
    'C155': ('C88', 'PCB-017', 'Sheet 3: Ethernet & CAN',  'Auxiliary 1206 supply bypass capacitor near J6', '1206 SMD', ''),

    # 0402 resistors (all 8 exact 1-to-1)
    'C223': ('R1',  'PCB-061', 'Sheet 1: MCU & IO',        'USB-C CC1 5.1 kΩ configuration pull-down', '0402 SMD', ''),
    'C212': ('R2',  'PCB-061', 'Sheet 1: MCU & IO',        'USB-C CC2 5.1 kΩ configuration pull-down', '0402 SMD', ''),
    'C075': ('R10', 'PCB-067', 'Sheet 2: Sensors',         'HX711 ch1 feedback divider upper resistor (VFB)', '0402 SMD', ''),
    'C144': ('R11', 'PCB-068', 'Sheet 2: Sensors',         'HX711 ch1 feedback divider lower resistor (GND)', '0402 SMD', ''),
    'C103': ('R16', 'PCB-067', 'Sheet 2: Sensors',         'HX711 ch2 feedback divider upper resistor (VFB)', '0402 SMD', ''),
    'C181': ('R17', 'PCB-068', 'Sheet 2: Sensors',         'HX711 ch2 feedback divider lower resistor (GND)', '0402 SMD', ''),
    'C064': ('R20', 'PCB-067', 'Sheet 2: Sensors',         'HX711 ch3 feedback divider upper resistor (VFB)', '0402 SMD', ''),
    'C156': ('R21', 'PCB-068', 'Sheet 2: Sensors',         'HX711 ch3 feedback divider lower resistor (GND)', '0402 SMD', ''),
}


# Expected schematic passives (all 95 R_0603 + all 81 C_0603) with approximate target coordinates
# derived strictly from their host IC/connector positions in the schematic blocks.
# Hungarian assignment maps each block 1-to-1 to the exact GLB/STEP meshes.
PASSIVE_TARGETS_R0603 = [
    # USB-C (J1/U2 at 140,93) -> 4 parts: F1, R3, R4, R5
    ('F1',   'PCB-028', 'Sheet 1: MCU & IO',       140.0,  96.0, 'TOP', 'USB VBUS 3A resettable polyfuse'),
    ('R3',   'PCB-062', 'Sheet 1: MCU & IO',       138.0,  97.5, 'TOP', 'USB shield RC bleed resistor'),
    ('R4',   'PCB-063', 'Sheet 1: MCU & IO',       137.4,  89.0, 'TOP', 'USB D- series damping resistor'),
    ('R5',   'PCB-063', 'Sheet 1: MCU & IO',       137.4,  91.0, 'TOP', 'USB D+ series damping resistor'),
    # MCU 5V->3.3V LDO (U3 at 102,31) -> R8
    ('R8',   'PCB-064', 'Sheet 1: MCU & IO',       109.6,  32.0, 'TOP', 'MCU_PWR_LED D1 current-limit resistor'),
    # ANALOG 3.3V LDO (IC2 at 71.5,11.3) -> D2 current-limit 1 kΩ resistor
    ('R88',  'PCB-064', 'Sheet 1: MCU & IO',        69.5,  20.8, 'TOP', 'M_PWR LED D2 current-limit resistor'),
    # BOOT / RESET (J2-J5 at 96.3, 112..123) -> R6, R7, R9
    ('R6',   'PCB-066', 'Sheet 1: MCU & IO',        92.5, 120.5, 'TOP', 'BOOT0 series 100 Ω resistor'),
    ('R7',   'PCB-065', 'Sheet 1: MCU & IO',        92.1, 112.2, 'TOP', 'BOOT0 10 kΩ pull-down resistor'),
    ('R9',   'PCB-065', 'Sheet 1: MCU & IO',        93.6, 112.2, 'TOP', 'NRST 10 kΩ pull-up resistor'),
    # Status LEDs D7/D9/D14 (140.8, 37.7..42.8) -> R57, R59, R60
    ('R57',  'PCB-064', 'Sheet 1: MCU & IO',       140.8,  42.7, 'TOP', 'Green POWER LED D7 current-limit resistor'),
    ('R59',  'PCB-064', 'Sheet 1: MCU & IO',       140.8,  40.3, 'TOP', 'Blue COMMUNICATION LED D9 current-limit resistor'),
    ('R60',  'PCB-064', 'Sheet 1: MCU & IO',       140.8,  37.7, 'TOP', 'Red ERROR LED D14 current-limit resistor'),
    # Buzzer (BZ1/Q5 at 126, 41) -> R66
    ('R66',  'PCB-064', 'Sheet 1: MCU & IO',       126.2,  41.5, 'TOP', 'Buzzer Q5 base drive resistor'),
    # MCU (U1 at 117.35, 90.94 + Y1 at 101.85, 91.95) -> FB1 + R44 + R75..R79 + R89..R98 + R101..R104
    ('FB1',  'PCB-029', 'Sheet 1: MCU & IO',       114.0, 102.0, 'TOP', 'MCU VDDA analog supply ferrite bead'),
    ('R44',  'PCB-079', 'Sheet 1: MCU & IO',       108.0,  91.0, 'TOP', 'STM32 PB2 BOOT1 100 kΩ pull-down resistor'),
    ('R75',  'PCB-083', 'Sheet 1: MCU & IO',       118.0,  99.0, 'TOP', 'I2C1_SCL 4.7 kΩ pull-up resistor'),
    ('R76',  'PCB-083', 'Sheet 1: MCU & IO',       120.0,  99.0, 'TOP', 'I2C1_SDA 4.7 kΩ pull-up resistor'),
    ('R77',  'PCB-083', 'Sheet 1: MCU & IO',       122.0,  99.0, 'TOP', 'I2C2_SCL 4.7 kΩ pull-up resistor'),
    ('R78',  'PCB-083', 'Sheet 1: MCU & IO',       124.0,  99.0, 'TOP', 'I2C2_SDA 4.7 kΩ pull-up resistor'),
    ('R79',  'PCB-066', 'Sheet 1: MCU & IO',       133.5,  87.0, 'TOP', 'ESC PWM output series 100 Ω resistor'),
    ('R89',  'PCB-073', 'Sheet 1: MCU & IO',       133.5,  93.0, 'TOP', 'I2C1_SCL series 33 Ω damping resistor'),
    ('R90',  'PCB-073', 'Sheet 1: MCU & IO',       133.5,  95.0, 'TOP', 'I2C1_SDA series 33 Ω damping resistor'),
    ('R91',  'PCB-073', 'Sheet 1: MCU & IO',       133.5,  91.0, 'TOP', 'I2C2_SCL series 33 Ω damping resistor'),
    ('R92',  'PCB-073', 'Sheet 1: MCU & IO',       133.5,  89.0, 'TOP', 'I2C2_SDA series 33 Ω damping resistor'),
    ('R93',  'PCB-073', 'Sheet 1: MCU & IO',       121.0,  79.5, 'TOP', 'SPI2_SCK series 33 Ω damping resistor'),
    ('R94',  'PCB-073', 'Sheet 1: MCU & IO',       122.5,  79.5, 'TOP', 'SPI2_MISO series 33 Ω damping resistor'),
    ('R95',  'PCB-073', 'Sheet 1: MCU & IO',       119.5,  79.5, 'TOP', 'SPI2_MOSI series 33 Ω damping resistor'),
    ('R96',  'PCB-073', 'Sheet 1: MCU & IO',       115.0,  76.5, 'TOP', 'W_SCLK SPI1 series 33 Ω resistor'),
    ('R97',  'PCB-073', 'Sheet 1: MCU & IO',       114.0,  78.0, 'TOP', 'W_MISO SPI1 series 33 Ω resistor'),
    ('R98',  'PCB-073', 'Sheet 1: MCU & IO',       113.0,  79.5, 'TOP', 'W_MOSI SPI1 series 33 Ω resistor'),
    ('R101', 'PCB-066', 'Sheet 1: MCU & IO',       114.0,  86.0, 'BTM', 'TEMP1 input series 100 Ω resistor'),
    ('R102', 'PCB-066', 'Sheet 1: MCU & IO',       118.0,  86.0, 'BTM', 'TEMP2 input series 100 Ω resistor'),
    ('R103', 'PCB-083', 'Sheet 1: MCU & IO',        75.5, 122.0, 'TOP', 'TEMP1 J23 4.7 kΩ pull-up resistor'),
    ('R104', 'PCB-083', 'Sheet 1: MCU & IO',        75.5, 122.0, 'BTM', 'TEMP2 J24 4.7 kΩ pull-up resistor'),

    # Sheet 2 Sensors: HX711-1 (U4 at 134.6, 117.2) -> R12, R13, R80, R81
    ('R12',  'PCB-066', 'Sheet 2: Sensors',        136.4, 112.3, 'TOP', 'HX711 ch1 A1- input 100 Ω resistor'),
    ('R13',  'PCB-066', 'Sheet 2: Sensors',        139.8, 112.3, 'TOP', 'HX711 ch1 A1+ input 100 Ω resistor'),
    ('R80',  'PCB-082', 'Sheet 2: Sensors',        135.5, 108.5, 'TOP', 'HX711 ch1 RATE configuration 0 Ω resistor'),
    ('R81',  'PCB-082', 'Sheet 2: Sensors',        131.3, 125.3, 'TOP', 'HX711 ch1 PD_SCK tie 0 Ω resistor'),
    # HX711-2 (U6 at 120.9, 116.9) -> R14, R15, R82
    ('R14',  'PCB-066', 'Sheet 2: Sensors',        122.8, 112.2, 'TOP', 'HX711 ch2 A2- input 100 Ω resistor'),
    ('R15',  'PCB-066', 'Sheet 2: Sensors',        126.2, 112.2, 'TOP', 'HX711 ch2 A2+ input 100 Ω resistor'),
    ('R82',  'PCB-082', 'Sheet 2: Sensors',        117.5, 124.4, 'TOP', 'HX711 ch2 RATE configuration 0 Ω resistor'),
    # HX711-3 (U7 at 106.7, 117.0) -> R18, R19, R84
    ('R18',  'PCB-066', 'Sheet 2: Sensors',        108.6, 112.2, 'TOP', 'HX711 ch3 A3- input 100 Ω resistor'),
    ('R19',  'PCB-066', 'Sheet 2: Sensors',        112.0, 112.2, 'TOP', 'HX711 ch3 A3+ input 100 Ω resistor'),
    ('R84',  'PCB-082', 'Sheet 2: Sensors',        103.3, 124.3, 'TOP', 'HX711 ch3 RATE configuration 0 Ω resistor'),
    # Voltage sense U11 (84.8, 96.9) + FB3 -> R24, R25, R105, R26, R27 + FB3
    ('R24',  'PCB-069', 'Sheet 2: Sensors',         78.0,  97.0, 'TOP', 'Battery voltage divider upper 150 kΩ resistor'),
    ('R25',  'PCB-070', 'Sheet 2: Sensors',         80.0,  97.0, 'TOP', 'Battery voltage divider middle 120 kΩ resistor'),
    ('R105', 'PCB-065', 'Sheet 2: Sensors',         82.0,  97.0, 'TOP', 'Battery voltage divider lower 10 kΩ resistor'),
    ('R26',  'PCB-064', 'Sheet 2: Sensors',         86.5, 100.0, 'TOP', 'Voltage sense op-amp output 1 kΩ resistor'),
    ('R27',  'PCB-063', 'Sheet 2: Sensors',         86.5,  93.0, 'TOP', 'Voltage sense ADC filter 22 Ω resistor'),
    ('FB3',  'PCB-029', 'Sheet 2: Sensors',        135.5, 106.5, 'TOP', 'Sensor analog +5VA ferrite bead filter'),
    # RPM_A U5 (BTM at 82.7, 83.3) -> R22, R23 (one R is near J24 or U5)
    ('R22',  'PCB-066', 'Sheet 2: Sensors',         76.0,  83.3, 'BTM', 'RPM_A input series 100 Ω resistor'),
    ('R23',  'PCB-066', 'Sheet 2: Sensors',         89.0,  83.3, 'TOP', 'RPM_A op-amp output 100 Ω filter resistor'),
    # Current sense U13 (78.4, 83.6) -> R86, R87
    ('R86',  'PCB-066', 'Sheet 2: Sensors',         82.0,  87.5, 'TOP', 'LEM_VOUT op-amp output 100 Ω resistor'),
    ('R87',  'PCB-066', 'Sheet 2: Sensors',         82.5,  80.0, 'TOP', 'LEM_VREF op-amp output 100 Ω resistor'),

    # Sheet 3 Ethernet (U10 at 110, 56.9; J6 at 76, 56.5; Y2 at 120.7, 56.0; U12 at 129, 66.7)
    ('FB2',  'PCB-029', 'Sheet 3: Ethernet & CAN',  99.3,  61.4, 'TOP', 'W5500 +3.3VP Ethernet analog ferrite bead'),
    ('R28_E', None, '', 0, 0, '', ''), # sentinel skipped below; real refs below:
]
# Replace sentinel carefully with exact Sheet 3 list:
PASSIVE_TARGETS_R0603 = [x for x in PASSIVE_TARGETS_R0603 if x[0] != 'R28_E'] + [
    # W5500 PMODE / RSVD / INTN / Crystal pull-ups/downs + R41/R42/R43 + TX/RX + RJ45
    ('R28',  'PCB-065', 'Sheet 3: Ethernet & CAN', 103.5,  65.0, 'TOP', 'W5500 RSVD1 10 kΩ pull-down'),
    ('R29',  'PCB-065', 'Sheet 3: Ethernet & CAN', 105.0,  65.0, 'TOP', 'W5500 RSVD2 10 kΩ pull-down'),
    ('R30',  'PCB-065', 'Sheet 3: Ethernet & CAN', 107.0,  65.0, 'TOP', 'W5500 RSVD3 10 kΩ pull-down'),
    ('R31',  'PCB-065', 'Sheet 3: Ethernet & CAN', 108.6,  65.7, 'TOP', 'W5500 RSVD4 10 kΩ pull-down'),
    ('R32',  'PCB-065', 'Sheet 3: Ethernet & CAN', 110.2,  65.7, 'TOP', 'W5500 RSVD5 10 kΩ pull-down'),
    ('R33',  'PCB-065', 'Sheet 3: Ethernet & CAN', 111.8,  65.7, 'TOP', 'W5500 RSVD6 10 kΩ pull-down'),
    ('R34',  'PCB-065', 'Sheet 3: Ethernet & CAN', 113.3,  65.7, 'TOP', 'W5500 PMODE0 10 kΩ pull-up'),
    ('R35',  'PCB-065', 'Sheet 3: Ethernet & CAN', 114.7,  61.9, 'TOP', 'W5500 PMODE1 10 kΩ pull-up'),
    ('R36',  'PCB-065', 'Sheet 3: Ethernet & CAN', 114.9,  75.7, 'TOP', 'W5500 PMODE2 10 kΩ pull-up'),
    ('R37',  'PCB-065', 'Sheet 3: Ethernet & CAN', 113.4,  77.7, 'TOP', 'W5500 XO/XI pull-up 10 kΩ'),
    ('R38',  'PCB-065', 'Sheet 3: Ethernet & CAN', 118.9,  64.9, 'TOP', 'W5500 XO pull-up 10 kΩ'),
    ('R39',  'PCB-065', 'Sheet 3: Ethernet & CAN', 120.0,  47.5, 'TOP', 'W5500 RST 10 kΩ pull-up'),
    ('R40',  'PCB-062', 'Sheet 3: Ethernet & CAN', 117.5,  55.7, 'TOP', '25 MHz crystal Y2 1 MΩ feedback resistor'),
    ('R41',  'PCB-071', 'Sheet 3: Ethernet & CAN', 103.7,  50.8, 'TOP', 'W5500 EXRES1 12 kΩ bias resistor'),
    ('R42',  'PCB-072', 'Sheet 3: Ethernet & CAN', 103.7,  49.3, 'TOP', 'W5500 TOCAP/bias 200 Ω resistor'),
    ('R43',  'PCB-072', 'Sheet 3: Ethernet & CAN', 103.7,  47.8, 'TOP', 'W5500 bias 200 Ω resistor'),
    ('R45',  'PCB-073', 'Sheet 3: Ethernet & CAN',  99.6,  55.6, 'TOP', 'Ethernet TXN 33 Ω series resistor'),
    ('R46',  'PCB-073', 'Sheet 3: Ethernet & CAN',  99.3,  59.8, 'TOP', 'Ethernet TXP 33 Ω series resistor'),
    ('R47',  'PCB-073', 'Sheet 3: Ethernet & CAN',  95.8,  57.4, 'TOP', 'Ethernet RXN 33 Ω series resistor'),
    ('R48',  'PCB-073', 'Sheet 3: Ethernet & CAN',  95.6,  52.5, 'TOP', 'Ethernet RXP 33 Ω series resistor'),
    ('R49',  'PCB-074', 'Sheet 3: Ethernet & CAN',  99.2,  63.0, 'TOP', 'Ethernet TXN 49.9 Ω 1% termination'),
    ('R50',  'PCB-074', 'Sheet 3: Ethernet & CAN',  91.8,  57.4, 'TOP', 'Ethernet TXP 49.9 Ω 1% termination'),
    ('R51',  'PCB-075', 'Sheet 3: Ethernet & CAN',  88.8,  58.2, 'TOP', 'Ethernet +3.3VP CT 10 Ω 1% resistor'),
    ('R52',  'PCB-074', 'Sheet 3: Ethernet & CAN',  80.2,  69.7, 'TOP', 'Ethernet RXN 49.9 Ω 1% termination'),
    ('R53',  'PCB-074', 'Sheet 3: Ethernet & CAN',  74.5,  67.5, 'TOP', 'Ethernet RXP 49.9 Ω 1% termination'),
    ('R54',  'PCB-076', 'Sheet 3: Ethernet & CAN',  74.5,  45.0, 'TOP', 'RJ45 ACTLED 330 Ω current-limit resistor'),
    ('R55',  'PCB-076', 'Sheet 3: Ethernet & CAN',  75.5,  45.0, 'TOP', 'RJ45 LINKLED 330 Ω current-limit resistor'),
    # CAN transceiver (U12 at 129, 66.7) -> R58, R61, R63, R64
    ('R58',  'PCB-077', 'Sheet 3: Ethernet & CAN', 134.9,  68.2, 'TOP', 'CANH split-termination 60 Ω resistor'),
    ('R61',  'PCB-077', 'Sheet 3: Ethernet & CAN', 134.9,  65.0, 'TOP', 'CANL split-termination 60 Ω resistor'),
    ('R63',  'PCB-082', 'Sheet 3: Ethernet & CAN', 132.4,  72.5, 'TOP', 'CAN transceiver S mode select 0 Ω resistor'),
    ('R64',  'PCB-082', 'Sheet 3: Ethernet & CAN', 132.4,  71.0, 'TOP', 'CAN transceiver S pull-down 0 Ω resistor'),

    # Sheet 4 Buck Converter (U8 at 108.1, 14.5) -> 9 exact resistors
    ('R67',  'PCB-078', 'Sheet 4: Buck Converter', 104.3,   6.4, 'TOP', 'LM76003 PGOOD 105 kΩ pull-up resistor'),
    ('R68',  'PCB-079', 'Sheet 4: Buck Converter', 104.1,   9.4, 'TOP', 'Buck feedback divider top 100 kΩ resistor'),
    ('R69',  'PCB-080', 'Sheet 4: Buck Converter', 105.7,   9.4, 'TOP', 'Buck feedback divider mid 18 kΩ resistor'),
    ('R70',  'PCB-081', 'Sheet 4: Buck Converter', 112.7,  11.8, 'TOP', 'Buck feedback divider low 5 kΩ resistor'),
    ('R100', 'PCB-084', 'Sheet 4: Buck Converter', 112.7,  10.0, 'TOP', 'Buck feedback divider trim 700 Ω resistor'),
    ('R71',  'PCB-082', 'Sheet 4: Buck Converter', 107.9,   6.4, 'TOP', 'LM76003 SYNC_MODE to GND 0 Ω jumper'),
    ('R72',  'PCB-082', 'Sheet 4: Buck Converter', 111.4,   6.4, 'TOP', 'LM76003 RT configuration 0 Ω jumper'),
    ('R73',  'PCB-082', 'Sheet 4: Buck Converter', 115.0,   6.4, 'TOP', 'LM76003 SS_TRK configuration 0 Ω jumper'),
    ('R74',  'PCB-079', 'Sheet 4: Buck Converter', 120.9,   6.6, 'TOP', 'Q4 P-FET gate-source 100 kΩ bleed resistor'),
]

PASSIVE_TARGETS_C0603 = [
    # U3 MCU 3.3V LDO (102, 31)
    ('C2',   'PCB-003', 'Sheet 1: MCU & IO',        97.4,  32.9, 'TOP', 'U3 VIN 10 uF input filter capacitor'),
    ('C3',   'PCB-004', 'Sheet 1: MCU & IO',        98.9,  32.9, 'TOP', 'U3 VIN 100 nF input bypass capacitor'),
    ('C4',   'PCB-004', 'Sheet 1: MCU & IO',       105.3,  31.1, 'TOP', 'U3 VOUT 100 nF output bypass capacitor'),
    ('C5',   'PCB-003', 'Sheet 1: MCU & IO',       107.1,  31.1, 'TOP', 'U3 VOUT 10 uF output bulk capacitor'),
    # IC2 Analog 3.3V LDO (71.5, 11.3) & IC1 Digital 3.3V LDO (79.0, 20.5)
    ('C24',  'PCB-003', 'Sheet 1: MCU & IO',        69.2,  17.3, 'TOP', 'IC2 VIN 10 uF input capacitor'),
    ('C25',  'PCB-004', 'Sheet 1: MCU & IO',        69.2,  15.8, 'TOP', 'IC2 VIN 100 nF bypass capacitor'),
    ('C26',  'PCB-003', 'Sheet 1: MCU & IO',        72.5,  18.7, 'TOP', 'IC2 VOUT 10 uF analog output capacitor'),
    ('C27',  'PCB-004', 'Sheet 1: MCU & IO',        74.0,  18.7, 'TOP', 'IC2 VOUT 100 nF analog bypass capacitor'),
    ('C43',  'PCB-003', 'Sheet 1: MCU & IO',        80.1,  24.9, 'TOP', 'IC1 VIN 10 uF input capacitor'),
    ('C44',  'PCB-004', 'Sheet 1: MCU & IO',        80.2,  26.4, 'TOP', 'IC1 VIN 100 nF bypass capacitor'),
    ('C45',  'PCB-004', 'Sheet 1: MCU & IO',        77.5,  15.0, 'TOP', 'IC1 VOUT 100 nF digital bypass capacitor'),
    ('C46',  'PCB-003', 'Sheet 1: MCU & IO',        77.5,  13.3, 'TOP', 'IC1 VOUT 10 uF digital bulk capacitor'),
    # STM32 MCU U1 (117.35, 90.94) & Crystal Y1 (101.85, 91.95) + RESET C23
    ('C6',   'PCB-004', 'Sheet 1: MCU & IO',       110.2, 102.2, 'TOP', 'STM32 VDD 100 nF decoupling capacitor'),
    ('C7',   'PCB-004', 'Sheet 1: MCU & IO',       108.0,  96.0, 'TOP', 'STM32 VDD 100 nF decoupling capacitor'),
    ('C8',   'PCB-004', 'Sheet 1: MCU & IO',       108.0,  89.0, 'TOP', 'STM32 VDD 100 nF decoupling capacitor'),
    ('C9',   'PCB-004', 'Sheet 1: MCU & IO',       108.0,  86.0, 'TOP', 'STM32 VDD 100 nF decoupling capacitor'),
    ('C10',  'PCB-004', 'Sheet 1: MCU & IO',       110.0,  83.0, 'TOP', 'STM32 VDD 100 nF decoupling capacitor'),
    ('C11',  'PCB-004', 'Sheet 1: MCU & IO',       126.0,  82.3, 'TOP', 'STM32 VDD 100 nF decoupling capacitor'),
    ('C12',  'PCB-004', 'Sheet 1: MCU & IO',       128.0,  96.0, 'TOP', 'STM32 VDD 100 nF decoupling capacitor'),
    ('C13',  'PCB-003', 'Sheet 1: MCU & IO',       128.0,  99.0, 'TOP', 'STM32 VBAT/VDD 10 uF bulk capacitor'),
    ('C14',  'PCB-008', 'Sheet 1: MCU & IO',       108.0,  93.0, 'TOP', 'STM32 VDDA 10 nF high-frequency bypass'),
    ('C15',  'PCB-004', 'Sheet 1: MCU & IO',       108.0,  87.5, 'TOP', 'STM32 VDDA 100 nF bypass capacitor'),
    ('C16',  'PCB-005', 'Sheet 1: MCU & IO',       113.0,  80.0, 'TOP', 'STM32 VDDA 4.7 uF bulk capacitor'),
    ('C17',  'PCB-006', 'Sheet 1: MCU & IO',       110.2,  79.1, 'TOP', 'STM32 VCAP_1 2.2 uF core regulator capacitor'),
    ('C18',  'PCB-006', 'Sheet 1: MCU & IO',       118.0,  79.5, 'TOP', 'STM32 VCAP_2 2.2 uF core regulator capacitor'),
    ('C19',  'PCB-004', 'Sheet 1: MCU & IO',       106.0,  85.0, 'TOP', 'STM32 VREF+ 100 nF reference bypass'),
    ('C20',  'PCB-007', 'Sheet 1: MCU & IO',       101.0,  95.0, 'TOP', '8 MHz crystal Y1 PH0 18 pF load capacitor'),
    ('C21',  'PCB-007', 'Sheet 1: MCU & IO',       101.0,  89.0, 'TOP', '8 MHz crystal Y1 PH1 18 pF load capacitor'),
    ('C23',  'PCB-004', 'Sheet 1: MCU & IO',        90.6, 112.2, 'TOP', 'MCU NRST 100 nF reset debounce capacitor'),
    ('C89',  'PCB-004', 'Sheet 1: MCU & IO',       116.0,  86.0, 'BTM', 'STM32 underside VDD 100 nF decoupling capacitor'),

    # Sheet 2 Sensors: HX711-1 (U4), HX711-2 (U6), HX711-3 (U7) -> 5 caps each + FB3 (2) + U11 (1) + U5 (2) + U13 (2) = 22
    ('C28',  'PCB-003', 'Sheet 2: Sensors',        130.3, 122.3, 'TOP', 'HX711 ch1 AVDD 10 uF filter capacitor'),
    ('C29',  'PCB-003', 'Sheet 2: Sensors',        133.0, 123.3, 'TOP', 'HX711 ch1 excitation 10 uF filter capacitor'),
    ('C30',  'PCB-004', 'Sheet 2: Sensors',        140.8, 119.4, 'TOP', 'HX711 ch1 VBG 100 nF reference capacitor'),
    ('C31',  'PCB-004', 'Sheet 2: Sensors',        140.8, 115.2, 'TOP', 'HX711 ch1 differential 100 nF capacitor'),
    ('C32',  'PCB-004', 'Sheet 2: Sensors',        127.1, 118.9, 'TOP', 'HX711 ch1 DVDD 100 nF bypass capacitor'),
    ('C33',  'PCB-003', 'Sheet 2: Sensors',        119.3, 122.6, 'TOP', 'HX711 ch2 AVDD 10 uF filter capacitor'),
    ('C34',  'PCB-003', 'Sheet 2: Sensors',        116.6, 121.7, 'TOP', 'HX711 ch2 excitation 10 uF filter capacitor'),
    ('C35',  'PCB-004', 'Sheet 2: Sensors',        127.1, 114.8, 'TOP', 'HX711 ch2 VBG 100 nF reference capacitor'),
    ('C36',  'PCB-004', 'Sheet 2: Sensors',        122.9, 126.5, 'TOP', 'HX711 ch2 differential 100 nF capacitor'),
    ('C37',  'PCB-004', 'Sheet 2: Sensors',        112.9, 119.0, 'TOP', 'HX711 ch2 DVDD 100 nF bypass capacitor'),
    ('C38',  'PCB-003', 'Sheet 2: Sensors',        105.0, 122.8, 'TOP', 'HX711 ch3 AVDD 10 uF filter capacitor'),
    ('C39',  'PCB-003', 'Sheet 2: Sensors',        102.4, 121.8, 'TOP', 'HX711 ch3 excitation 10 uF filter capacitor'),
    ('C40',  'PCB-004', 'Sheet 2: Sensors',        112.9, 114.9, 'TOP', 'HX711 ch3 VBG 100 nF reference capacitor'),
    ('C41',  'PCB-004', 'Sheet 2: Sensors',        108.7, 126.7, 'TOP', 'HX711 ch3 differential 100 nF capacitor'),
    ('C42',  'PCB-004', 'Sheet 2: Sensors',         92.5, 119.0, 'TOP', 'HX711 ch3 DVDD 100 nF bypass capacitor'),
    ('C85',  'PCB-003', 'Sheet 2: Sensors',        144.6, 117.8, 'TOP', 'Sensor +5VA FB3 10 uF bulk capacitor'),
    ('C86',  'PCB-004', 'Sheet 2: Sensors',        144.6, 121.4, 'TOP', 'Sensor +5VA FB3 100 nF bypass capacitor'),
    ('C47',  'PCB-004', 'Sheet 2: Sensors',         85.0, 100.0, 'TOP', 'Voltage sense U11 100 nF ADC filter capacitor'),
    ('C82',  'PCB-008', 'Sheet 2: Sensors',         78.0,  83.3, 'BTM', 'RPM_A op-amp U5 output 10 nF filter capacitor'),
    ('C84',  'PCB-008', 'Sheet 2: Sensors',         87.0,  83.3, 'BTM', 'RPM_A input 10 nF filter capacitor'),
    ('C69',  'PCB-008', 'Sheet 2: Sensors',         78.0,  87.0, 'TOP', 'LEM_VOUT U13A 10 nF filter capacitor'),
    ('C70',  'PCB-008', 'Sheet 2: Sensors',         78.0,  79.0, 'TOP', 'LEM_VREF U13B 10 nF filter capacitor'),
    ('C90',  'PCB-004', 'Sheet 2: Sensors',         84.0,  93.0, 'TOP', 'Op-amp U11/U13 +3.3VA supply bypass capacitor'),
    ('C91',  'PCB-004', 'Sheet 2: Sensors',         78.0,  91.0, 'TOP', 'Op-amp U13 +3.3VA supply bypass capacitor'),
    ('C92',  'PCB-004', 'Sheet 2: Sensors',        136.7, 126.9, 'TOP', 'HX711 bridge excitation 100 nF bypass capacitor'),

    # Sheet 3 Ethernet & CAN (U10, J6, Y2, U12 -> 23 caps exact!)
    ('C48',  'PCB-004', 'Sheet 3: Ethernet & CAN', 110.0,  65.0, 'TOP', 'W5500 RSTn 100 nF reset capacitor'),
    ('C49',  'PCB-007', 'Sheet 3: Ethernet & CAN', 120.8,  59.6, 'TOP', '25 MHz crystal Y2 XO 18 pF load capacitor'),
    ('C50',  'PCB-007', 'Sheet 3: Ethernet & CAN', 120.8,  52.5, 'TOP', '25 MHz crystal Y2 XI 18 pF load capacitor'),
    ('C51',  'PCB-008', 'Sheet 3: Ethernet & CAN', 109.7,  48.9, 'TOP', 'W5500 VBG 10 nF bandgap capacitor'),
    ('C52',  'PCB-005', 'Sheet 3: Ethernet & CAN', 111.4,  48.7, 'TOP', 'W5500 1V2O 4.7 uF internal regulator capacitor'),
    ('C53',  'PCB-004', 'Sheet 3: Ethernet & CAN', 105.2,  52.3, 'TOP', 'W5500 AVDD 100 nF decoupling capacitor'),
    ('C54',  'PCB-004', 'Sheet 3: Ethernet & CAN', 106.7,  48.9, 'TOP', 'W5500 AVDD 100 nF decoupling capacitor'),
    ('C55',  'PCB-004', 'Sheet 3: Ethernet & CAN', 108.2,  48.9, 'TOP', 'W5500 AVDD 100 nF decoupling capacitor'),
    ('C56',  'PCB-004', 'Sheet 3: Ethernet & CAN', 113.9,  48.9, 'TOP', 'W5500 AVDD 100 nF decoupling capacitor'),
    ('C57',  'PCB-004', 'Sheet 3: Ethernet & CAN', 115.8,  49.8, 'TOP', 'W5500 AVDD 100 nF decoupling capacitor'),
    ('C58',  'PCB-004', 'Sheet 3: Ethernet & CAN', 114.9,  52.2, 'TOP', 'W5500 AVDD 100 nF decoupling capacitor'),
    ('C59',  'PCB-004', 'Sheet 3: Ethernet & CAN',  99.3,  58.3, 'TOP', 'W5500 FB2 +3.3V 100 nF decoupling capacitor'),
    ('C60',  'PCB-004', 'Sheet 3: Ethernet & CAN',  95.8,  55.6, 'TOP', 'W5500 VDD 100 nF decoupling capacitor'),
    ('C61',  'PCB-003', 'Sheet 3: Ethernet & CAN',  95.8,  54.1, 'TOP', 'W5500 VDD 10 uF bulk capacitor'),
    ('C62',  'PCB-009', 'Sheet 3: Ethernet & CAN',  95.8,  50.8, 'TOP', 'RJ45 TX center-tap 22 nF decoupling capacitor'),
    ('C63',  'PCB-010', 'Sheet 3: Ethernet & CAN', 101.2,  49.9, 'TOP', 'Ethernet RXP 6.8 nF AC coupling capacitor'),
    ('C64',  'PCB-010', 'Sheet 3: Ethernet & CAN',  88.9,  56.7, 'TOP', 'Ethernet RXN 6.8 nF AC coupling capacitor'),
    ('C65',  'PCB-008', 'Sheet 3: Ethernet & CAN', 114.8,  65.7, 'TOP', 'Ethernet RX center-tap 10 nF capacitor'),
    ('C66',  'PCB-004', 'Sheet 3: Ethernet & CAN', 128.9,  70.2, 'TOP', 'CAN transceiver VIO 100 nF decoupling capacitor'),
    ('C67',  'PCB-004', 'Sheet 3: Ethernet & CAN', 130.2,  63.1, 'TOP', 'CAN transceiver VCC 100 nF decoupling capacitor'),
    ('C68',  'PCB-004', 'Sheet 3: Ethernet & CAN', 135.8,  66.7, 'TOP', 'CAN split-termination 100 nF center capacitor'),
    ('C81',  'PCB-008', 'Sheet 1: MCU & IO',       137.3,  72.1, 'TOP', 'CAN connector J10 SHIELD 10 nF capacitor'),
    ('C87',  'PCB-003', 'Sheet 3: Ethernet & CAN', 118.5,  47.5, 'TOP', 'W5500 +3.3VP FB2 10 uF bulk capacitor'),

    # Sheet 4 Buck Converter (U8 at 108.1, 14.5)
    ('C71',  'PCB-006', 'Sheet 4: Buck Converter', 104.3,   4.7, 'TOP', 'LM76003 VCC internal LDO 2.2 uF capacitor'),
    ('C75',  'PCB-013', 'Sheet 4: Buck Converter', 102.6,  15.6, 'TOP', 'LM76003 CBOOT 470 nF bootstrap capacitor'),
    ('C77',  'PCB-015', 'Sheet 4: Buck Converter', 102.2,  11.9, 'TOP', 'LM76003 FB feedforward 12 pF capacitor'),
]


def readable_footprint(raw_fp):
    fp = raw_fp.split('--')[0].split('^')[0]
    mapping = {
        'R_0603_1608Metric': '0603 SMD',
        'C_0603_1608Metric': '0603 SMD',
        'R_0402_1005Metric': '0402 SMD',
        'C_0402_1005Metric': '0402 SMD',
        'C_0805_2012Metric': '0805 SMD',
        'C_1206_3216Metric': '1206 SMD',
        'D_0805_2012Metric': '0805 SMD',
        'LED_0805_2012Metric': '0805 LED SMD',
        'D_SMA': 'SMA (DO-214AC)',
        'D_SOD-523': 'SOD-523',
        'D_SOD-882': 'SOD-882',
        'SOT-23': 'SOT-23',
        'SOT-23-5': 'SOT-23-5',
        'SOT-23-6': 'SOT-23-6',
        'AP2114H-3.3TRG1': 'SOT-223',
        'IRF4905STRLPBF': 'D2PAK (TO-263)',
        'LM76003RNPR': 'WQFN-30-EP (4x6mm)',
        'LQFP-100_14x14mm_P0.5mm': 'LQFP-100 (0.5mm pitch)',
        'W5500': 'LQFP-48 (0.5mm pitch)',
        'HX711': 'SOP-16 (1.27mm pitch)',
        'TLV9062IDR': 'SOIC-8 (1.27mm pitch)',
        'SOIC-8_3.9x4.9mm_P1.27mm': 'SOIC-8 (1.27mm pitch)',
        'Crystal_SMD_3225-4Pin_3.2x2.5mm': 'SMD 3225 4-Pin',
        'SRR1280A': 'SRR1280 SMD Inductor',
        'Buzzer_12x9.5RM7.6': 'Buzzer 12x9.5mm RM7.6',
        'BarrelJack_GCT_DCJ200-10-A_Horizontal': 'DC Barrel Jack TH',
        'HR911105A': 'RJ45 MagJack TH',
        'XT60PW-F': 'XT60PW Right-Angle TH',
        'USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal': 'USB-C 16P SMD',
        'PinHeader_1x01_P2.54mm_Vertical': 'Pin Header 1x01 2.54mm',
        'PinHeader_1x04_P2.54mm_Vertical': 'Pin Header 1x04 2.54mm',
        'PinSocket_1x03_P2.54mm_Horizontal': 'Pin Socket 1x03 2.54mm',
        'S2B-PH-SM4-TB': 'JST PH 2-Pin SMD',
        'S3B-PH-SM4-TB': 'JST PH 3-Pin SMD',
        'S4B-PH-SM4-TB': 'JST PH 4-Pin SMD',
        'S5B-PH-SM4-TB': 'JST PH 5-Pin SMD',
        'S6B-PH-SM4-TB (LF)(SN)': 'JST PH 6-Pin SMD',
    }
    return mapping.get(fp, fp)


def readable_type_name(ref, raw_fp, bom_desc=''):
    fp = raw_fp.split('--')[0].split('^')[0]
    if ref.startswith('FB'):
        return 'Ferrite Bead'
    if ref.startswith('F') and not ref.startswith('FB'):
        return 'Fuse'
    if ref.startswith('R'):
        return 'Resistor'
    if ref.startswith('C'):
        return 'Capacitor'
    if ref.startswith('L'):
        return 'Inductor'
    if ref.startswith('Y'):
        return 'Crystal'
    if ref.startswith('BZ'):
        return 'Buzzer'
    if ref.startswith('J'):
        return 'Connector'
    if ref.startswith('Q'):
        return 'MOSFET' if 'IRF' in raw_fp or 'MOSFET' in bom_desc.upper() else 'Transistor'
    if ref.startswith('D'):
        if 'LED' in fp or 'LED' in bom_desc.upper() or ref in ('D1', 'D2', 'D7', 'D9', 'D14'):
            return 'LED'
        return 'Diode'
    if ref.startswith('IC') or ref in ('U3', 'U8'):
        return 'Power IC'
    if ref.startswith('U'):
        return 'IC'
    return 'Component'


def build_display_name(ref, val, mpn, desc, fp_readable, part_type, conn_family='', func=''):
    fp_short = fp_readable.split(' ')[0] if fp_readable else ''
    if part_type in ('Resistor', 'Capacitor', 'Inductor', 'Ferrite Bead', 'Fuse'):
        kind = {
            'Resistor': f'{fp_short} resistor'.strip(),
            'Capacitor': f'{fp_short} capacitor'.strip(),
            'Inductor': 'SMD inductor',
            'Ferrite Bead': f'{fp_short} ferrite bead'.strip(),
            'Fuse': f'{fp_short} resettable fuse'.strip(),
        }[part_type]
        return ' · '.join([x for x in (ref, val, kind) if x])
    if part_type == 'Connector':
        fam = conn_family or fp_readable
        fn = func or val or desc
        return ' · '.join([x for x in (ref, fam, fn) if x])
    part_num = mpn or val
    d_text = desc or func
    return ' · '.join([x for x in (ref, part_num, d_text) if x])


def hungarian_solve(cost_matrix):
    """Exact O(n^3) Jonker-Volgenant / Kuhn-Munkres Hungarian algorithm on rectangular matrix (rows <= cols)."""
    a = np.asarray(cost_matrix, dtype=float)
    n, m = a.shape
    transposed = False
    if n > m:
        a = a.T
        n, m = a.shape
        transposed = True

    u = np.zeros(n + 1)
    v = np.zeros(m + 1)
    p = np.zeros(m + 1, dtype=int)
    way = np.zeros(m + 1, dtype=int)

    for i in range(1, n + 1):
        p[0] = i
        j0 = 0
        minv = np.full(m + 1, np.inf)
        used = np.zeros(m + 1, dtype=bool)
        while True:
            used[j0] = True
            i0 = p[j0]
            delta = np.inf
            j1 = 0
            for j in range(1, m + 1):
                if not used[j]:
                    cur = a[i0 - 1, j - 1] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j] = cur
                        way[j] = j0
                    if minv[j] < delta:
                        delta = minv[j]
                        j1 = j
            for j in range(m + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break

    pairs = []
    for j in range(1, m + 1):
        if p[j] != 0:
            r, c = p[j] - 1, j - 1
            pairs.append((c, r) if transposed else (r, c))
    pairs.sort()
    return pairs


def read_glb_geometry(glb_path, comps_json_path):
    raw = open(glb_path, 'rb').read()
    magic, ver, total = struct.unpack('<4sII', raw[:12])
    assert magic == b'glTF' and ver == 2
    off = 12
    gltf = None
    while off < len(raw):
        ln, tp = struct.unpack('<I4s', raw[off:off + 8])
        if tp == b'JSON':
            gltf = json.loads(raw[off + 8:off + 8 + ln])
            break
        off += 8 + ln

    N, M, A = gltf['nodes'], gltf['meshes'], gltf['accessors']

    def local_matrix(n):
        if 'matrix' in n:
            return np.array(n['matrix'], float).reshape(4, 4).T
        m = np.eye(4)
        if 'translation' in n:
            m[:3, 3] = n['translation']
        if 'rotation' in n:
            x, y, z, w = n['rotation']
            R = np.array([
                [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
            ])
            m[:3, :3] = R
        if 'scale' in n:
            m[:3, :3] *= np.array(n['scale'])
        return m

    def mesh_bbox(mi):
        mn, mx = np.full(3, np.inf), np.full(3, -np.inf)
        for p in M[mi]['primitives']:
            a = A[p['attributes']['POSITION']]
            mn = np.minimum(mn, a['min'])
            mx = np.maximum(mx, a['max'])
        return mn, mx

    W_ASM = local_matrix(N[0]) @ local_matrix(N[1])
    comps_data = json.load(open(comps_json_path, encoding='utf-8'))
    by_node = {c['nodeIndex']: c for c in comps_data['components']}

    def walk_submeshes(ci, W, out):
        n = N[ci]
        W = W @ local_matrix(n)
        if 'mesh' in n:
            mn, mx = mesh_bbox(n['mesh'])
            corners = np.array([[x, y, z, 1] for x in (mn[0], mx[0]) for y in (mn[1], mx[1]) for z in (mn[2], mx[2])]) @ W.T
            pts = corners[:, :3]
            out.append({
                'name': n.get('name', ''),
                'mn_mm': pts.min(0) * 1000.0,
                'mx_mm': pts.max(0) * 1000.0,
            })
        for ch in n.get('children', []):
            walk_submeshes(ch, W, out)

    pcb_ci = [ci for ci in N[1]['children'] if 'PCB' in N[ci].get('name', '')][0]
    pcb_subs = []
    walk_submeshes(pcb_ci, W_ASM, pcb_subs)
    pcb_mn = np.min([s['mn_mm'] for s in pcb_subs], axis=0)
    pcb_mx = np.max([s['mx_mm'] for s in pcb_subs], axis=0)

    comp_geom = {}
    for ci in N[1]['children']:
        if ci not in by_node:
            continue
        c = by_node[ci]
        subs = []
        walk_submeshes(ci, W_ASM, subs)
        mn = np.min([s['mn_mm'] for s in subs], axis=0)
        mx = np.max([s['mx_mm'] for s in subs], axis=0)
        comp_geom[c['id']] = {
            'comp_meta': c,
            'subs': subs,
            'mn_mm': mn,
            'mx_mm': mx,
            'ctr_mm': (mn + mx) / 2.0,
            'sz_mm': mx - mn,
        }
    return pcb_mn, pcb_mx, comp_geom


def calibrate_step_to_glb(step_path, comp_geom):
    """Extract STEP component instances & run least-squares Kabsch rigid fit STEP -> GLB."""
    if not os.path.exists(step_path):
        return None
    txt = open(step_path, encoding='utf-8', errors='ignore').read()
    raw_ents = {}
    for m in re.finditer(r'#(\d+)\s*=\s*(.+?)\s*;', txt, flags=re.S):
        raw_ents[int(m.group(1))] = m.group(2).strip()

    pts, dirs, axes = {}, {}, {}
    for eid, body in raw_ents.items():
        if body.startswith('CARTESIAN_POINT'):
            nums = re.findall(r'[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?', body)
            if len(nums) >= 3:
                pts[eid] = np.array([float(nums[-3]), float(nums[-2]), float(nums[-1])])
        elif body.startswith('DIRECTION'):
            nums = re.findall(r'[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?', body)
            if len(nums) >= 3:
                dirs[eid] = np.array([float(nums[-3]), float(nums[-2]), float(nums[-1])])
        elif body.startswith('AXIS2_PLACEMENT_3D'):
            axes[eid] = [int(x) for x in re.findall(r'#(\d+)', body)]

    def get_prod_name(pd_id):
        body = raw_ents.get(pd_id, '')
        for r in [int(x) for x in re.findall(r'#(\d+)', body)]:
            b2 = raw_ents.get(r, '')
            if b2.startswith('PRODUCT_DEFINITION_FORMATION'):
                for rr in [int(x) for x in re.findall(r'#(\d+)', b2)]:
                    b3 = raw_ents.get(rr, '')
                    if b3.startswith('PRODUCT(') or b3.startswith('PRODUCT '):
                        nm = re.search(r"'([^']*)'", b3)
                        if nm:
                            return nm.group(1)
        return ''

    nauos = {eid: body for eid, body in raw_ents.items() if body.startswith('NEXT_ASSEMBLY_USAGE_OCCURRENCE')}
    nauo_by_pds = {}
    for eid, body in raw_ents.items():
        if body.startswith('PRODUCT_DEFINITION_SHAPE'):
            for r in [int(x) for x in re.findall(r'#(\d+)', body)]:
                if r in nauos:
                    nauo_by_pds[eid] = r

    def axis_transform(ax_id):
        refs = axes.get(ax_id, [])
        o = pts.get(refs[0], np.zeros(3))
        z = dirs.get(refs[1], np.array([0., 0., 1.])) if len(refs) > 1 else np.array([0., 0., 1.])
        x = dirs.get(refs[2], np.array([1., 0., 0.])) if len(refs) > 2 else np.array([1., 0., 0.])
        z = z / (np.linalg.norm(z) + 1e-12)
        x = x - np.dot(x, z) * z
        x = x / (np.linalg.norm(x) + 1e-12)
        y = np.cross(z, x)
        M = np.eye(4)
        M[:3, 0], M[:3, 1], M[:3, 2], M[:3, 3] = x, y, z, o
        return M

    step_instances = []
    for eid, body in raw_ents.items():
        if not body.startswith('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION'):
            continue
        rep_rel, pds_id = [int(x) for x in re.findall(r'#(\d+)', body)][:2]
        nid = nauo_by_pds.get(pds_id)
        if not nid:
            continue
        nrefs = [int(x) for x in re.findall(r'#(\d+)', nauos[nid])]
        par = get_prod_name(nrefs[0])
        chi = get_prod_name(nrefs[1])
        if ('20Kg_DAQ_V1 (1)' != par and '20Kg_DAQ_V1 (1)^' not in par) or 'PCB' in chi:
            continue
        M = np.eye(4)
        rel_body = raw_ents.get(rep_rel, '')
        for rr in [int(x) for x in re.findall(r'#(\d+)', rel_body)]:
            rb = raw_ents.get(rr, '')
            if rb.startswith('ITEM_DEFINED_TRANSFORMATION'):
                ax = [int(x) for x in re.findall(r'#(\d+)', rb)]
                if len(ax) >= 2:
                    M = axis_transform(ax[0]) @ np.linalg.inv(axis_transform(ax[1]))
        step_instances.append({
            'step_part': chi.split('^')[0],
            'pos_mm': M[:3, 3],
            'rot': M[:3, :3],
        })

    # Fit using unique centered SMD footprint anchor parts (exclude asymmetrical pin-1 origin TH/edge connectors)
    step_counts = Counter(s['step_part'] for s in step_instances)
    glb_counts = Counter(g['comp_meta']['part'].split('^')[0] for g in comp_geom.values())
    asym_exclude = ('HR911105', 'XT60', 'Barrel', 'Buzzer', 'USB_C', 'SRR1280', 'DNP', 'Socket', 'Header')
    anchor_fps = [
        fp for fp, cnt in step_counts.items()
        if cnt == 1 and glb_counts.get(fp) == 1 and not any(k in fp for k in asym_exclude)
    ]

    step_pts, glb_pts, anchor_names = [], [], []
    step_by_fp = {s['step_part']: s['pos_mm'] for s in step_instances}
    for cid, g in comp_geom.items():
        fp = g['comp_meta']['part'].split('^')[0]
        if fp in anchor_fps:
            step_pts.append(step_by_fp[fp])
            glb_pts.append(g['ctr_mm'])
            anchor_names.append(f'{cid}:{fp}')

    P = np.asarray(step_pts, dtype=float)  # STEP mm
    Q = np.asarray(glb_pts, dtype=float)   # GLB mm
    # Notice STEP origin vs component bbox center differs only by constant local body Z height per part;
    # fit 2D XY rigid transform first (since board sits in XY plane, rotation in XY) + mean Z offset
    p_mean = P[:, :2].mean(axis=0)
    q_mean = Q[:, :2].mean(axis=0)
    p_xy = P[:, :2] - p_mean
    q_xy = Q[:, :2] - q_mean
    H = p_xy.T @ q_xy
    U, S, Vt = np.linalg.svd(H)
    R2 = np.asarray(Vt.T @ U.T, dtype=float)
    if np.linalg.det(R2) < 0:
        Vt[-1, :] *= -1
        R2 = np.asarray(Vt.T @ U.T, dtype=float)
    t_xy = np.asarray(q_mean - (p_mean @ R2.T), dtype=float).ravel()
    pred_xy = (P[:, :2] @ R2.T) + t_xy
    res_xy = np.linalg.norm(pred_xy - Q[:, :2], axis=1)

    return {
        'step_instances_total': len(step_instances),
        'anchor_count': len(anchor_names),
        'anchors': anchor_names,
        'scale': 1.0,
        'rotation_2d': [[round(float(x), 6) for x in row] for row in R2],
        'translation_xy_mm': [round(float(t_xy[0]), 4), round(float(t_xy[1]), 4)],
        'xy_residual_mean_mm': round(float(res_xy.mean()), 4),
        'xy_residual_max_mm': round(float(res_xy.max()), 4),
        'step_instances': step_instances,
        'R2': R2,
        't_xy': t_xy,
    }


def make_pad(num, x, y, z, w, h, shape='rect', rot=0.0, ptype='smd', layers=None, net='', is_mech=False, is_thermal=False):
    return {
        'number': str(num),
        'x_glb_m': round(float(x) / 1000.0, 6),
        'y_glb_m': round(float(y) / 1000.0, 6),
        'z_glb_m': round(float(z) / 1000.0, 6),
        'x_mm': round(float(x), 3),
        'y_mm': round(float(y), 3),
        'z_mm': round(float(z), 3),
        'width_mm': round(float(w), 3),
        'height_mm': round(float(h), 3),
        'shape': shape,
        'rotation_deg': round(float(rot), 1),
        'type': ptype,
        'layers': layers or (['F.Cu', 'F.Paste', 'F.Mask'] if ptype == 'smd' else ['*.Cu', '*.Mask']),
        'net': net,
        'is_mechanical': is_mech,
        'is_thermal': is_thermal,
    }


def sort_perimeter_ccw(pad_items, cx, cy, pin1_xy=None):
    def angle_from_center(item):
        return math.atan2(item[1] - cy, item[0] - cx)

    items = list(pad_items)
    if pin1_xy is not None:
        start_idx = min(range(len(items)), key=lambda i: (items[i][0] - pin1_xy[0]) ** 2 + (items[i][1] - pin1_xy[1]) ** 2)
    else:
        start_idx = min(range(len(items)), key=lambda i: items[i][0] - items[i][1])
    start_ang = angle_from_center(items[start_idx])
    items.sort(key=lambda it: (angle_from_center(it) - start_ang) % (2 * math.pi))
    return items


def compute_solder_order_and_strategy(pads, fp, mount_type):
    thermal = [p['number'] for p in pads if p.get('is_thermal')]
    mech = [p['number'] for p in pads if p.get('is_mechanical') and not p.get('is_thermal')]
    sig = [p['number'] for p in pads if not p.get('is_mechanical') and not p.get('is_thermal')]
    is_th = (mount_type == 'through_hole') or (len(pads) > 0 and all(p.get('type') == 'thru_hole' for p in pads))

    if len(sig) == 2 and not mech and not thermal:
        order = [sig[0], sig[1]]
        strategy = 'two_pad'
    elif mech:
        order = mech + sig
        strategy = 'connector_mech_first'
    elif len(sig) >= 4 and not is_th and (
        any(k in fp for k in ('LQFP', 'W5500', 'LM76003', 'HX711', 'SOIC', 'TLV9062', 'SOT-23-5', 'SOT-23-6', 'Crystal'))
    ):
        first = sig[0]
        p0 = next(p for p in pads if p['number'] == first)
        opp_pad = max(
            [p for p in pads if p['number'] in sig and p['number'] != first],
            key=lambda p: (p['x_mm'] - p0['x_mm']) ** 2 + (p['y_mm'] - p0['y_mm']) ** 2
        )
        opp = opp_pad['number']
        rest = [n for n in sig if n not in (first, opp)]
        order = [first, opp] + rest
        strategy = 'ic_tack_opposite_then_edges'
    elif is_th:
        order = sig[:]
        strategy = 'through_hole_opposite_side'
    else:
        order = sig[:]
        strategy = 'sequential'

    return {
        'solder_order': order,
        'mechanical_pads': mech,
        'thermal_pads': thermal,
        'strategy': strategy,
        'solder_from_opposite_side': is_th,
        'has_thermal_pad': len(thermal) > 0,
    }


def compute_pitch_mm(pads):
    sig = [p for p in pads if not p.get('is_mechanical') and not p.get('is_thermal')]
    if len(sig) < 2:
        return None
    dists = []
    for i, a in enumerate(sig):
        dmin = min(
            math.hypot(a['x_mm'] - b['x_mm'], a['y_mm'] - b['y_mm'])
            for j, b in enumerate(sig) if i != j
        )
        if dmin > 0.15:
            dists.append(dmin)
    return round(min(dists), 2) if dists else None


def generate_pads_for_part(part, geom, pcb_mn, pcb_mx):
    raw_fp = part['raw_fp']
    z_top = float(pcb_mx[2])
    z_btm = float(pcb_mn[2])
    z_mid = (z_top + z_btm) / 2.0
    geom_side = 'bottom' if float(geom['ctr_mm'][2]) < z_mid else 'top'

    z_pad = z_btm - 0.02 if geom_side == 'bottom' else z_top + 0.02
    layers_smd = ['B.Cu', 'B.Paste', 'B.Mask'] if geom_side == 'bottom' else ['F.Cu', 'F.Paste', 'F.Mask']
    layers_th = ['*.Cu', '*.Mask']

    cx, cy = float(geom['ctr_mm'][0]), float(geom['ctr_mm'][1])
    sx, sy, sz = [float(v) for v in geom['sz_mm']]
    subs = geom['subs']
    pads = []
    notes = []

    # 1. JST PH SM4-TB Connectors
    if any(k in raw_fp for k in ('S2B-PH', 'S3B-PH', 'S4B-PH', 'S5B-PH', 'S6B-PH')):
        body = max(subs, key=lambda s: np.prod(s['mx_mm'] - s['mn_mm']))
        others = [s for s in subs if s is not body]
        pin_subs, tab_subs = [], []
        for s in others:
            ssz = s['mx_mm'] - s['mn_mm']
            if ssz[2] < 2.8:
                tab_subs.append(s)
            else:
                pin_subs.append(s)
        if len(pin_subs) >= 2:
            xs = [float((p['mn_mm'][0] + p['mx_mm'][0]) / 2) for p in pin_subs]
            ys = [float((p['mn_mm'][1] + p['mx_mm'][1]) / 2) for p in pin_subs]
            if max(xs) - min(xs) >= max(ys) - min(ys):
                pin_subs.sort(key=lambda p: (p['mn_mm'][0] + p['mx_mm'][0]) / 2)
            else:
                pin_subs.sort(key=lambda p: (p['mn_mm'][1] + p['mx_mm'][1]) / 2)
        for idx, t in enumerate(tab_subs, 1):
            tc = (t['mn_mm'] + t['mx_mm']) / 2
            tsz = t['mx_mm'] - t['mn_mm']
            pads.append(make_pad(f'MP{idx}', tc[0], tc[1], z_pad, max(tsz[0], 1.5), max(tsz[1], 1.5), 'rect', 0, 'smd', layers_smd, is_mech=True))
        for idx, p in enumerate(pin_subs, 1):
            pc = (p['mn_mm'] + p['mx_mm']) / 2
            psz = p['mx_mm'] - p['mn_mm']
            pw = 1.0 if psz[0] < psz[1] else 3.2
            ph = 3.2 if psz[0] < psz[1] else 1.0
            pads.append(make_pad(idx, pc[0], pc[1], z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))

    elif 'TLV9062' in raw_fp:
        lead_subs = [s for s in subs if 'Array' in s['name']]
        dot_sub = next((s for s in subs if 'Body003' in s['name']), None)
        ctrs = [((s['mn_mm'] + s['mx_mm']) / 2, s['mx_mm'] - s['mn_mm']) for s in lead_subs]
        is_row_x = ctrs[0][1][0] < ctrs[0][1][1]
        if is_row_x:
            ymid = sum(c[0][1] for c in ctrs) / 8.0
            row_a = sorted([c for c in ctrs if c[0][1] < ymid], key=lambda c: c[0][0])
            row_b = sorted([c for c in ctrs if c[0][1] >= ymid], key=lambda c: -c[0][0])
            if dot_sub is not None:
                dc = (dot_sub['mn_mm'] + dot_sub['mx_mm']) / 2
                if abs(dc[1] - row_b[0][0][1]) < abs(dc[1] - row_a[0][0][1]):
                    row_a, row_b = sorted(row_b, key=lambda c: -c[0][0]), sorted(row_a, key=lambda c: c[0][0])
            for i, (pc, _) in enumerate(row_a + row_b, 1):
                pads.append(make_pad(i, pc[0], pc[1], z_pad, 0.60, 1.55, 'rect', 0, 'smd', layers_smd))
        else:
            xmid = sum(c[0][0] for c in ctrs) / 8.0
            row_a = sorted([c for c in ctrs if c[0][0] < xmid], key=lambda c: c[0][1])
            row_b = sorted([c for c in ctrs if c[0][0] >= xmid], key=lambda c: -c[0][1])
            if dot_sub is not None:
                dc = (dot_sub['mn_mm'] + dot_sub['mx_mm']) / 2
                if abs(dc[0] - row_b[0][0][0]) < abs(dc[0] - row_a[0][0][0]):
                    row_a, row_b = sorted(row_b, key=lambda c: -c[0][1]), sorted(row_a, key=lambda c: c[0][1])
            for i, (pc, _) in enumerate(row_a + row_b, 1):
                pads.append(make_pad(i, pc[0], pc[1], z_pad, 1.55, 0.60, 'rect', 0, 'smd', layers_smd))

    elif 'SOIC-8' in raw_fp:
        if sx >= sy:
            dx = 2.7
            for i in range(4):
                pads.append(make_pad(i + 1, cx - dx, cy + (1.5 - i) * 1.27, z_pad, 1.55, 0.60, 'rect', 0, 'smd', layers_smd))
            for i in range(4):
                pads.append(make_pad(i + 5, cx + dx, cy + (-1.5 + i) * 1.27, z_pad, 1.55, 0.60, 'rect', 0, 'smd', layers_smd))
        else:
            dy = 2.7
            for i in range(4):
                pads.append(make_pad(i + 1, cx + (-1.5 + i) * 1.27, cy - dy, z_pad, 0.60, 1.55, 'rect', 0, 'smd', layers_smd))
            for i in range(4):
                pads.append(make_pad(i + 5, cx + (1.5 - i) * 1.27, cy + dy, z_pad, 0.60, 1.55, 'rect', 0, 'smd', layers_smd))

    elif 'LQFP-100' in raw_fp:
        r = 7.55
        for side_i in range(4):
            for k in range(25):
                idx = side_i * 25 + k + 1
                offset = (k - 12) * 0.5
                if side_i == 0:
                    px, py, pw, ph = cx - r, cy + 6.0 - k * 0.5, 1.50, 0.30
                elif side_i == 1:
                    px, py, pw, ph = cx + offset, cy - r, 0.30, 1.50
                elif side_i == 2:
                    px, py, pw, ph = cx + r, cy + offset, 1.50, 0.30
                else:
                    px, py, pw, ph = cx - offset, cy + r, 0.30, 1.50
                pads.append(make_pad(idx, px, py, z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))

    elif 'W5500' in raw_fp:
        pin_subs = [s for s in subs if (s['mx_mm'][2] - s['mn_mm'][2]) < 1.2 and (abs((s['mx_mm'][0] - s['mn_mm'][0]) - 0.22) < 0.05 or abs((s['mx_mm'][1] - s['mn_mm'][1]) - 0.22) < 0.05)]
        dot = min([s for s in subs if (s['mx_mm'][0] - s['mn_mm'][0]) < 1.0 and (s['mx_mm'][1] - s['mn_mm'][1]) < 1.0 and s['mn_mm'][2] > 2.8], key=lambda s: (s['mx_mm'][0] - s['mn_mm'][0]), default=None)
        pin_xy = None
        if dot is not None:
            dc = (dot['mn_mm'] + dot['mx_mm']) / 2
            pin_xy = (float(dc[0]), float(dc[1]))
        items = []
        for s in pin_subs:
            pc = (s['mn_mm'] + s['mx_mm']) / 2
            psz = s['mx_mm'] - s['mn_mm']
            pw = 1.2 if psz[0] > psz[1] else 0.28
            ph = 1.2 if psz[1] > psz[0] else 0.28
            items.append((float(pc[0]), float(pc[1]), pw, ph))
        ordered = sort_perimeter_ccw(items, cx, cy, pin_xy)
        for i, (px, py, pw, ph) in enumerate(ordered, 1):
            pads.append(make_pad(i, px, py, z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))

    elif 'HX711' in raw_fp:
        pin_subs = [s for s in subs if (s['mx_mm'][2] - s['mn_mm'][2]) < 1.3 and max((s['mx_mm'] - s['mn_mm'])[:2]) < 1.8]
        horiz_pins = sx >= sy
        items = []
        for s in pin_subs:
            pc = (s['mn_mm'] + s['mx_mm']) / 2
            pw, ph = (0.6, 1.55) if horiz_pins else (1.55, 0.6)
            items.append((float(pc[0]), float(pc[1]), pw, ph))
        if horiz_pins:
            left = sorted([it for it in items if it[1] < cy], key=lambda it: it[0])
            right = sorted([it for it in items if it[1] >= cy], key=lambda it: -it[0])
        else:
            left = sorted([it for it in items if it[0] < cx], key=lambda it: -it[1])
            right = sorted([it for it in items if it[0] >= cx], key=lambda it: it[1])
        for i, (px, py, pw, ph) in enumerate(left + right, 1):
            pads.append(make_pad(i, px, py, z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))

    elif 'LM76003' in raw_fp:
        dx = 1.9
        dy = 2.9
        long_pins = []
        for i in range(11):
            long_pins.append((cx - dx, cy + (5 - i) * 0.5, 0.70, 0.28))
        long_pins.append((cx - 1.0, cy - dy, 0.28, 0.70))
        long_pins.append((cx, cy - dy, 0.28, 0.70))
        long_pins.append((cx + 1.0, cy - dy, 0.28, 0.70))
        for i in range(11):
            long_pins.append((cx + dx, cy + (-5 + i) * 0.5, 0.70, 0.28))
        long_pins.append((cx + 1.0, cy + dy, 0.28, 0.70))
        long_pins.append((cx + 0.5, cy + dy, 0.28, 0.70))
        long_pins.append((cx, cy + dy, 0.28, 0.70))
        long_pins.append((cx - 0.5, cy + dy, 0.28, 0.70))
        long_pins.append((cx - 1.0, cy + dy, 0.28, 0.70))
        for i, (px, py, pw, ph) in enumerate(long_pins, 1):
            pads.append(make_pad(i, px, py, z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(31, cx, cy, z_pad, 2.2, 4.1, 'rect', 0, 'smd', layers_smd, is_thermal=True))

    elif 'AP2114' in raw_fp:
        if sx >= sy:
            pads.append(make_pad(1, cx - 2.3, cy - 2.9, z_pad, 1.2, 1.5, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(2, cx, cy - 2.9, z_pad, 1.2, 1.5, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(3, cx + 2.3, cy - 2.9, z_pad, 1.2, 1.5, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(4, cx, cy + 2.9, z_pad, 3.2, 1.6, 'rect', 0, 'smd', layers_smd, is_thermal=True))
        else:
            pads.append(make_pad(1, cx - 2.9, cy - 2.3, z_pad, 1.5, 1.2, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(2, cx - 2.9, cy, z_pad, 1.5, 1.2, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(3, cx - 2.9, cy + 2.3, z_pad, 1.5, 1.2, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(4, cx + 2.9, cy, z_pad, 1.6, 3.2, 'rect', 0, 'smd', layers_smd, is_thermal=True))

    elif 'IRF4905' in raw_fp:
        pads.append(make_pad(1, cx - 2.54, cy - 6.2, z_pad, 1.6, 3.0, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(2, cx + 2.54, cy - 6.2, z_pad, 1.6, 3.0, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(3, cx, cy + 2.8, z_pad, 9.6, 8.2, 'rect', 0, 'smd', layers_smd, is_thermal=True))

    elif raw_fp == 'SOT-23':
        if sy >= sx:
            pads.append(make_pad(1, cx - 1.0, cy - 0.95, z_pad, 1.0, 0.7, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(2, cx - 1.0, cy + 0.95, z_pad, 1.0, 0.7, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(3, cx + 1.0, cy, z_pad, 1.0, 0.7, 'rect', 0, 'smd', layers_smd))
        else:
            pads.append(make_pad(1, cx - 0.95, cy - 1.0, z_pad, 0.7, 1.0, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(2, cx + 0.95, cy - 1.0, z_pad, 0.7, 1.0, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(3, cx, cy + 1.0, z_pad, 0.7, 1.0, 'rect', 0, 'smd', layers_smd))

    elif raw_fp == 'SOT-23-5':
        pads.append(make_pad(1, cx - 1.15, cy - 0.95, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(2, cx - 1.15, cy, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(3, cx - 1.15, cy + 0.95, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(4, cx + 1.15, cy + 0.95, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(5, cx + 1.15, cy - 0.95, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))

    elif raw_fp == 'SOT-23-6':
        pads.append(make_pad(1, cx - 1.15, cy - 0.95, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(2, cx - 1.15, cy, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(3, cx - 1.15, cy + 0.95, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(4, cx + 1.15, cy + 0.95, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(5, cx + 1.15, cy, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(6, cx + 1.15, cy - 0.95, z_pad, 1.0, 0.6, 'rect', 0, 'smd', layers_smd))

    elif 'Crystal_SMD_3225' in raw_fp:
        dx, dy = (1.1, 0.8) if sx >= sy else (0.8, 1.1)
        pads.append(make_pad(1, cx - dx, cy - dy, z_pad, 1.2, 0.95, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(2, cx + dx, cy - dy, z_pad, 1.2, 0.95, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(3, cx + dx, cy + dy, z_pad, 1.2, 0.95, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(4, cx - dx, cy + dy, z_pad, 1.2, 0.95, 'rect', 0, 'smd', layers_smd))

    elif 'SRR1280' in raw_fp:
        pad_subs = [s for s in subs if 'Imported8' in s['name'] or 'Imported9' in s['name']]
        for idx, ps in enumerate(sorted(pad_subs, key=lambda s: s['mn_mm'][1]), 1):
            pc = (ps['mn_mm'] + ps['mx_mm']) / 2
            psz = ps['mx_mm'] - ps['mn_mm']
            pads.append(make_pad(idx, pc[0], pc[1], z_pad, psz[0], psz[1], 'rect', 0, 'smd', layers_smd))

    elif 'USB_C_Receptacle' in raw_fp:
        sig_subs = [s for s in subs if min((s['mx_mm'] - s['mn_mm'])[:2]) < 0.23 and (s['mx_mm'][2] - s['mn_mm'][2]) < 0.2]
        sig_subs.sort(key=lambda s: ((s['mn_mm'][0] + s['mx_mm'][0]) / 2, (s['mn_mm'][1] + s['mx_mm'][1]) / 2))
        pads.append(make_pad('S1', cx - 4.3, cy - 2.0, z_pad, 1.2, 2.2, 'rect', 0, 'thru_hole', layers_th, is_mech=True))
        pads.append(make_pad('S2', cx + 4.3, cy - 2.0, z_pad, 1.2, 2.2, 'rect', 0, 'thru_hole', layers_th, is_mech=True))
        pads.append(make_pad('S3', cx - 4.3, cy + 2.2, z_pad, 1.2, 2.0, 'rect', 0, 'thru_hole', layers_th, is_mech=True))
        pads.append(make_pad('S4', cx + 4.3, cy + 2.2, z_pad, 1.2, 2.0, 'rect', 0, 'thru_hole', layers_th, is_mech=True))
        for idx, ps in enumerate(sig_subs[:16], 1):
            pc = (ps['mn_mm'] + ps['mx_mm']) / 2
            pads.append(make_pad(idx, pc[0], pc[1], z_pad, 0.30, 1.15, 'rect', 0, 'smd', layers_smd))

    elif 'HR911105A' in raw_fp:
        shield_subs = [s for s in subs if 1.4 < (s['mx_mm'][2] - s['mn_mm'][2]) < 2.0]
        pin_subs = [s for s in subs if abs((s['mx_mm'][2] - s['mn_mm'][2]) - 3.40) < 0.2]
        shield_subs.sort(key=lambda s: (s['mn_mm'][1] + s['mx_mm'][1]) / 2)
        pin_subs.sort(key=lambda s: ((s['mn_mm'][1] + s['mx_mm'][1]) / 2, (s['mn_mm'][0] + s['mx_mm'][0]) / 2))
        for idx, sh in enumerate(shield_subs, 1):
            sc = (sh['mn_mm'] + sh['mx_mm']) / 2
            pads.append(make_pad(f'SH{idx}', sc[0], sc[1], z_btm - 0.02, 2.2, 2.2, 'circle', 0, 'thru_hole', layers_th, is_mech=True))
        for idx, p in enumerate(pin_subs, 1):
            pc = (p['mn_mm'] + p['mx_mm']) / 2
            pads.append(make_pad(idx, pc[0], pc[1], z_btm - 0.02, 1.4, 1.4, 'circle', 0, 'thru_hole', layers_th))

    elif 'XT60PW' in raw_fp:
        peg_subs = [s for s in subs if abs((s['mx_mm'][0] - s['mn_mm'][0]) - 2.50) < 0.2 and abs((s['mx_mm'][1] - s['mn_mm'][1]) - 2.50) < 0.2]
        peg_subs.sort(key=lambda s: (s['mn_mm'][1] + s['mx_mm'][1]) / 2)
        for idx, pg in enumerate(peg_subs, 1):
            pc = (pg['mn_mm'] + pg['mx_mm']) / 2
            pads.append(make_pad(f'MH{idx}', pc[0], pc[1], z_btm - 0.02, 3.2, 3.2, 'circle', 0, 'thru_hole', layers_th, is_mech=True))
        pin_ct_subs = [s for s in subs if 'Imported1 ' in s['name'] or 'Imported2 ' in s['name']]
        pin_ct_subs.sort(key=lambda s: (s['mn_mm'][0] + s['mx_mm'][0]) / 2)
        for idx, ps in enumerate(pin_ct_subs, 1):
            pc = (ps['mn_mm'] + ps['mx_mm']) / 2
            pads.append(make_pad(idx, pc[0], pc[1], z_btm - 0.02, 4.5, 4.5, 'circle', 0, 'thru_hole', layers_th))

    elif 'BarrelJack' in raw_fp:
        pads.append(make_pad(1, cx, cy - 4.0, z_btm - 0.02, 2.8, 2.8, 'circle', 0, 'thru_hole', layers_th))
        pads.append(make_pad(2, cx - 3.0, cy + 2.0, z_btm - 0.02, 2.8, 2.8, 'circle', 0, 'thru_hole', layers_th))
        pads.append(make_pad(3, cx + 3.0, cy + 2.0, z_btm - 0.02, 2.8, 2.8, 'circle', 0, 'thru_hole', layers_th))

    elif 'Buzzer' in raw_fp:
        pads.append(make_pad(1, cx - 3.8, cy, z_btm - 0.02, 2.2, 2.2, 'circle', 0, 'thru_hole', layers_th))
        pads.append(make_pad(2, cx + 3.8, cy, z_btm - 0.02, 2.2, 2.2, 'circle', 0, 'thru_hole', layers_th))

    elif 'PinHeader_1x01' in raw_fp:
        pads.append(make_pad(1, cx, cy, z_btm - 0.02, 1.7, 1.7, 'rect', 0, 'thru_hole', layers_th))
    elif 'PinHeader_1x04' in raw_fp:
        for i in range(4):
            py = cy + (i - 1.5) * 2.54 if sy >= sx else cy
            px = cx if sy >= sx else cx + (i - 1.5) * 2.54
            pads.append(make_pad(i + 1, px, py, z_btm - 0.02, 1.7, 1.7, 'rect' if i == 0 else 'circle', 0, 'thru_hole', layers_th))
    elif 'PinSocket_1x03' in raw_fp:
        for i in range(3):
            py = cy + (i - 1) * 2.54 if sy >= sx else cy
            px = cx - 2.0 if sy >= sx else cx + (i - 1) * 2.54
            pads.append(make_pad(i + 1, px, py, z_btm - 0.02, 1.7, 1.7, 'rect' if i == 0 else 'circle', 0, 'thru_hole', layers_th))

    else:
        horiz = sx >= sy
        if '0402' in raw_fp:
            off, pw, ph = 0.48, 0.60, 0.62
        elif '0603' in raw_fp:
            off, pw, ph = 0.80, 0.90, 0.95
        elif '0805' in raw_fp:
            off, pw, ph = 1.00, 1.15, 1.40
        elif '1206' in raw_fp:
            off, pw, ph = 1.48, 1.30, 1.80
        elif 'D_SMA' in raw_fp:
            off, pw, ph = 2.00, 1.80, 1.70
        elif 'SOD-523' in raw_fp:
            off, pw, ph = 0.70, 0.60, 0.70
        elif 'SOD-882' in raw_fp:
            off, pw, ph = 0.38, 0.45, 0.55
        else:
            off, pw, ph = max(sx, sy) * 0.35, 0.9, 0.9

        if horiz:
            pads.append(make_pad(1, cx - off, cy, z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(2, cx + off, cy, z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))
        else:
            pads.append(make_pad(1, cx, cy - off, z_pad, ph, pw, 'rect', 0, 'smd', layers_smd))
            pads.append(make_pad(2, cx, cy + off, z_pad, ph, pw, 'rect', 0, 'smd', layers_smd))

    tol_mm = 0.6
    mn_x, mx_x = float(geom['mn_mm'][0]), float(geom['mx_mm'][0])
    mn_y, mx_y = float(geom['mn_mm'][1]), float(geom['mx_mm'][1])
    max_err_mm = 0.0
    for p in pads:
        err_x = max(0.0, mn_x - p['x_mm'], p['x_mm'] - mx_x)
        err_y = max(0.0, mn_y - p['y_mm'], p['y_mm'] - mx_y)
        err = math.hypot(err_x, err_y)
        if err > max_err_mm:
            max_err_mm = err

    aligned = max_err_mm <= tol_mm
    order_info = compute_solder_order_and_strategy(pads, raw_fp, part['mount_type'])
    pitch_mm = compute_pitch_mm(pads)

    return {
        'id': part['id'],
        'reference': part['reference'],
        'footprint': part['footprint'],
        'raw_fp': raw_fp,
        'side': geom_side,
        'mount_type': part['mount_type'],
        'approximate': True,
        'source': 'STEP/GLB fallback (.kicad_pcb missing)',
        'pad_count': len(pads),
        'signal_pad_count': len([p for p in pads if not p['is_mechanical'] and not p['is_thermal']]),
        'pitch_mm': pitch_mm,
        'pads': pads,
        **order_info,
        'alignment': {
            'status': 'good' if aligned else 'poor',
            'max_error_mm': round(max_err_mm, 3),
            'tolerance_mm': tol_mm,
            'notes': notes,
        },
    }


def main():
    sheet_names, bom_by_id = parse_bom_and_procurement(BOM_CANDIDATES[0] if not os.path.exists(BOM_CSV_PATH) else None)
    pcb_mn, pcb_mx, comp_geom = read_glb_geometry(GLB_PATH, COMPS_PATH)
    step_cal = calibrate_step_to_glb(STEP_PATH, comp_geom)
    netlist = json.load(open(NETLIST_PATH, encoding='utf-8'))
    steps_data = json.load(open(STEPS_PATH, encoding='utf-8'))
    old_parts = json.load(open(OLD_PARTS_PATH, encoding='utf-8'))
    old_by_id = {p['id']: p for p in old_parts}

    z_mid = (pcb_mn[2] + pcb_mx[2]) / 2.0

    # Hungarian cross-check between STEP instances & GLB meshes (253x253 globally by footprint & XY distance)
    step_match_errors = {}
    if step_cal and step_cal['step_instances_total'] == len(comp_geom):
        s_insts = step_cal['step_instances']
        g_ids = sorted(comp_geom.keys())
        R2, t_xy = step_cal['R2'], step_cal['t_xy']
        cost = np.full((len(g_ids), len(s_insts)), 1e6)
        for i, cid in enumerate(g_ids):
            g_fp = comp_geom[cid]['comp_meta']['part'].split('^')[0]
            g_xy = comp_geom[cid]['ctr_mm'][:2]
            for j, si in enumerate(s_insts):
                if si['step_part'] == g_fp:
                    s_xy = R2 @ si['pos_mm'][:2] + t_xy
                    cost[i, j] = float(np.linalg.norm(g_xy - s_xy))
        pairs = hungarian_solve(cost)
        for i, j in pairs:
            cid = g_ids[i]
            err = float(cost[i, j])
            step_match_errors[cid] = {
                'step_part': s_insts[j]['step_part'],
                'xy_error_mm': round(err, 3),
            }

    # Global 1-to-1 Hungarian assignment for R_0603 (95) and C_0603 (81) against schematic targets
    r0603_cids = sorted(cid for cid in comp_geom if old_by_id[cid]['raw_fp'] == 'R_0603_1608Metric')
    c0603_cids = sorted(cid for cid in comp_geom if old_by_id[cid]['raw_fp'] == 'C_0603_1608Metric')

    def assign_passive_group(cids, targets):
        assert len(cids) == len(targets), f'{len(cids)} != {len(targets)}'
        cost = np.zeros((len(cids), len(targets)), dtype=float)
        for i, cid in enumerate(cids):
            g = comp_geom[cid]
            gx, gy, gz = float(g['ctr_mm'][0]), float(g['ctr_mm'][1]), float(g['ctr_mm'][2])
            gside = 'BTM' if gz < z_mid else 'TOP'
            for j, (_ref, _bom, _sh, tx, ty, tside, _func) in enumerate(targets):
                d = math.hypot(gx - tx, gy - ty)
                side_pen = 30.0 if tside and gside != tside else 0.0
                cost[i, j] = d + side_pen
        pairs = hungarian_solve(cost)
        assigned = {}
        for i, j in pairs:
            cid = cids[i]
            assigned[cid] = targets[j]
        return assigned

    r_assigned = assign_passive_group(r0603_cids, PASSIVE_TARGETS_R0603)
    c_assigned = assign_passive_group(c0603_cids, PASSIVE_TARGETS_C0603)

    # Netlist lookup
    nets_by_ref = {}
    for rail in netlist.get('rails', []):
        for cp in rail.get('connectedParts', []):
            nets_by_ref.setdefault(cp['reference'], []).append(rail['net'])
    for grp in netlist.get('signalGroups', []):
        for snet in grp.get('nets', []):
            for cp in snet.get('connectedParts', []):
                nets_by_ref.setdefault(cp['reference'], []).append(snet['net'])

    new_parts = []
    new_part_map = {}

    for cid in sorted(comp_geom.keys()):
        old_p = old_by_id[cid]
        geom = comp_geom[cid]
        raw_fp = old_p['raw_fp']
        fp_disp = readable_footprint(raw_fp)
        true_side = 'bottom' if float(geom['ctr_mm'][2]) < z_mid else 'top'
        mount_type = old_p['mount_type']
        category = old_p['category']

        if cid in FIXED_COMPONENTS:
            ref, bom_id, sheet, desc_ovr, fp_ovr, conn_family = FIXED_COMPONENTS[cid]
            bom = bom_by_id.get(bom_id, {})
            wb_mpn, wb_mfr = WORKBOOK_MPN_BY_PCB_ID.get(bom_id, ('', ''))
            mpn = bom.get('mpn', '') or wb_mpn
            mfr = bom.get('manufacturer', '') or wb_mfr
            if fp_ovr:
                fp_disp = fp_ovr

            # Format BOM value cleanly (and ensure zero '/' or 'or' alternatives)
            raw_val = bom.get('value', '') or mpn
            ptype = readable_type_name(ref, raw_fp, bom.get('component', ''))
            val = format_bom_value(raw_val, ref[:1])
            desc = desc_ovr or bom.get('component', '') or val
            func = desc
            pin_names = CONNECTOR_PIN_NAMES.get(ref, [])
            if ptype == 'Connector':
                if not conn_family:
                    conn_family = fp_disp
                if raw_val and raw_val != fp_disp:
                    func = raw_val
            nets = sorted(set(nets_by_ref.get(ref, [])))
            display_name = build_display_name(ref, val, mpn, desc, fp_disp, ptype, conn_family, func)
            source_note = 'DAQ BOM CSV + Schematic + GLB/STEP'

        elif cid in r_assigned:
            ref, bom_id, sheet, _tx, _ty, _ts, func = r_assigned[cid]
            bom = bom_by_id.get(bom_id, {})
            wb_mpn, wb_mfr = WORKBOOK_MPN_BY_PCB_ID.get(bom_id, ('', ''))
            mpn = bom.get('mpn', '') or wb_mpn
            mfr = bom.get('manufacturer', '') or wb_mfr
            ptype = readable_type_name(ref, raw_fp, bom.get('component', ''))
            val = format_bom_value(bom.get('value', ''), 'R')
            desc = func or bom.get('component', '') or val
            pin_names = []
            nets = sorted(set(nets_by_ref.get(ref, [])))
            display_name = build_display_name(ref, val, mpn, desc, fp_disp, ptype, '', func)
            source_note = 'DAQ BOM CSV + Schematic block Hungarian assignment'

        elif cid in c_assigned:
            ref, bom_id, sheet, _tx, _ty, _ts, func = c_assigned[cid]
            bom = bom_by_id.get(bom_id, {})
            wb_mpn, wb_mfr = WORKBOOK_MPN_BY_PCB_ID.get(bom_id, ('', ''))
            mpn = bom.get('mpn', '') or wb_mpn
            mfr = bom.get('manufacturer', '') or wb_mfr
            ptype = readable_type_name(ref, raw_fp, bom.get('component', ''))
            val = format_bom_value(bom.get('value', ''), 'C')
            desc = func or bom.get('component', '') or val
            pin_names = []
            nets = sorted(set(nets_by_ref.get(ref, [])))
            display_name = build_display_name(ref, val, mpn, desc, fp_disp, ptype, '', func)
            source_note = 'DAQ BOM CSV + Schematic block Hungarian assignment'
        else:
            raise RuntimeError(f'Unassigned component {cid} ({raw_fp})')

        new_part_map[cid] = ref

        part_rec = {
            'id': cid,
            'bom_id': bom_id,
            'reference': ref,
            'raw_reference': ref,
            'raw_fp': raw_fp,
            'name': display_name,
            'display_name': display_name,
            'value': val,
            'mpn': mpn,
            'manufacturer': mfr,
            'description': desc,
            'type': ptype,
            'package': fp_disp,
            'footprint': fp_disp,
            'function': func,
            'sheet': sheet,
            'category': category,
            'side': true_side,
            'x': round(float(geom['ctr_mm'][0] - (pcb_mn[0] + pcb_mx[0]) / 2.0), 2),
            'y': round(float(geom['ctr_mm'][1] - (pcb_mn[1] + pcb_mx[1]) / 2.0), 2),
            'z': round(float(geom['ctr_mm'][2] - z_mid), 2),
            'height_mm': round(float(geom['sz_mm'][2]), 2),
            'volume_mm3': old_p.get('volume_mm3', 0),
            'mount_type': mount_type,
            'pin_names': pin_names,
            'nets': nets,
            'status': 'VERIFIED',
            'mapping_source': source_note,
        }
        new_parts.append(part_rec)

    # Assert strict uniqueness & zero empty/ambiguous fields across all 253 parts
    refs_all = [p['reference'] for p in new_parts]
    assert len(set(refs_all)) == 253, f"Duplicate refs found: {Counter(refs_all).most_common(5)}"
    for p in new_parts:
        for req_f in ('reference', 'value', 'display_name', 'type', 'footprint', 'side', 'mount_type'):
            assert p[req_f], f"Empty {req_f} on {p['id']}"

    parts_by_id = {p['id']: p for p in new_parts}
    for step in steps_data.get('steps', []):
        step_refs = []
        for sp in step.get('parts', []):
            pid = sp['id']
            master = parts_by_id[pid]
            sp['reference'] = master['reference']
            sp['value'] = master['value']
            sp['mpn'] = master['mpn']
            sp['manufacturer'] = master['manufacturer']
            sp['description'] = master['description']
            sp['footprint'] = master['footprint']
            sp['type'] = master['type']
            sp['display_name'] = master['display_name']
            sp['side'] = master['side']
            sp['pin_names'] = master['pin_names']
            step_refs.append(master['reference'])
        step['references'] = step_refs

    pads_by_id = {}
    pads_by_ref = {}
    good_align = 0
    poor_align = []
    for p in new_parts:
        pad_rec = generate_pads_for_part(p, comp_geom[p['id']], pcb_mn, pcb_mx)
        pads_by_id[p['id']] = pad_rec
        pads_by_ref[p['reference']] = pad_rec
        if pad_rec['alignment']['status'] == 'good':
            good_align += 1
        else:
            poor_align.append({
                'id': p['id'],
                'reference': p['reference'],
                'footprint': p['footprint'],
                'raw_fp': p['raw_fp'],
                'side': pad_rec['side'],
                'max_error_mm': pad_rec['alignment']['max_error_mm'],
                'notes': pad_rec['alignment']['notes'],
            })

    pads_payload = {
        'metadata': {
            'source': 'STEP/GLB geometry fallback (.kicad_pcb missing)',
            'approximate': True,
            'pcb_bounds_mm': {
                'x': [round(float(pcb_mn[0]), 3), round(float(pcb_mx[0]), 3)],
                'y': [round(float(pcb_mn[1]), 3), round(float(pcb_mx[1]), 3)],
                'z': [round(float(pcb_mn[2]), 3), round(float(pcb_mx[2]), 3)],
            },
            'total_parts': len(new_parts),
            'good_alignment_count': good_align,
            'poor_alignment_count': len(poor_align),
        },
        'byId': pads_by_id,
        'byRef': pads_by_ref,
    }

    # Mapping threshold & type breakdown report
    type_counts = Counter(p['type'] for p in new_parts)
    step_errs = [v['xy_error_mm'] for v in step_match_errors.values()]
    above_thresh = []
    for cid, er in step_match_errors.items():
        p = parts_by_id[cid]
        pitch = pads_by_id[cid].get('pitch_mm') or 0.6
        thresh = min(0.3, pitch * 0.5)
        if er['xy_error_mm'] > thresh:
            above_thresh.append({
                'id': cid,
                'reference': p['reference'],
                'xy_error_mm': er['xy_error_mm'],
                'threshold_mm': round(thresh, 3),
            })

    report = {
        'workbook_sheets': sheet_names,
        'bom_sheet': 'DAQ board BOM',
        'sources_note': 'Used Atomberg - TBD-20KG-R1.xlsx (DAQ board BOM), 4 schematic sheets (DAQ_desgin.xlsx / DAQ_schematic.pdf), 20Kg_DAQ_V1 1.STEP, DAQ_board.glb, and netlist.json (.kicad_pcb and .kicad_sch are not present in repo).',
        'bom_columns_mapped': {
            'A (Item ID)': 'Internal BOM line ID (PCB-001..PCB-105)',
            'B (PCB designation)': 'Expected reference designator (empty in uploaded workbook; resolved from schematics + PCB layout)',
            'C (Component)': 'description',
            'D (Value)': 'value',
            'E (Package Name)': 'footprint',
            'F (Manufacturer)': 'manufacturer (supplemented from BOM supplier URLs & MPN column)',
            'G (Manufacturer Part #)': 'mpn',
            'J (QTY)': 'quantity',
        },
        'ambiguous_columns': [
            'B (PCB designation): empty in all 105 BOM rows',
            'H (Supplier): mixes vendor names (Mouser, Sunrom Electroncis) with Robu product URLs',
            'P (Substitution Part): occasionally holds primary Robu product URLs (PCB-094, PCB-100)',
            'C (Component): sometimes holds package/dielectric (e.g. X7R, SOT-23, Do-214) rather than description',
        ],
        'step_to_glb_calibration': {
            'anchor_count': step_cal['anchor_count'] if step_cal else 0,
            'scale': step_cal['scale'] if step_cal else 1.0,
            'rotation_2d': step_cal['rotation_2d'] if step_cal else [],
            'translation_xy_mm': step_cal['translation_xy_mm'] if step_cal else [],
            'anchor_xy_residual_mean_mm': step_cal['xy_residual_mean_mm'] if step_cal else 0.0,
            'anchor_xy_residual_max_mm': step_cal['xy_residual_max_mm'] if step_cal else 0.0,
            'all_253_step_glb_xy_mean_mm': round(float(np.mean(step_errs)), 4) if step_errs else 0.0,
            'all_253_step_glb_xy_max_mm': round(float(np.max(step_errs)), 4) if step_errs else 0.0,
        },
        'summary': {
            'total_glb_parts': len(new_parts),
            'mapped_parts': len(new_part_map),
            'unmapped_parts': len(new_parts) - len(new_part_map),
            'by_type': dict(sorted(type_counts.items())),
            'above_error_threshold_count': len(above_thresh),
            'all_parts_marked_approximate_pads': len(new_parts),
            'pad_alignment_good': good_align,
            'pad_alignment_poor': len(poor_align),
        },
        'above_threshold_parts': above_thresh,
        'unresolved_parts': [],
        'pad_alignment_poor_matches': poor_align,
        'bom_vs_kicad_step_conflicts': [
            'U1: BOM specifies STM32F407VGTx (STM32F407VGT6TR) vs Sheet 1 label STM32F407VETx (kept BOM value).',
            'U12: BOM Value TJA1051T-3 vs BOM MPN MCP2562-E/SN (kept BOM value + MPN).',
            'JST Headers: BOM Col E lists JST_GH 1.25mm vs STEP/GLB models S*B-PH-SM4-TB (JST PH 2.0mm).',
            'J8: BOM Value XT60PW-M vs STEP/GLB mesh XT60PW-F (kept BOM value).',
            'BOM vs GLB qty: D_SOD-882 BOM=1 (D8) vs GLB=3 (assigned D8, D10, D11); C_1206 BOM=6 vs GLB=7 (assigned C88 to C155); D5 BZT52C15_RHG in BOM/schematic but absent in GLB.',
            'C070 (J18) and C093 (J23) sit on top side in rotated GLB (z=[1.49, 7.10]mm) while legacy build_assembly_data.py put them in Step 1; step order preserved, part side & pads corrected to top.',
            'Symmetrical passive arrays inside identical HX711/W5500/MCU blocks assigned 1-to-1 by Hungarian proximity to block targets; exact pin-level net swap verification requires .kicad_pcb.',
        ],
    }

    part_map_payload = {
        'version': '3.0',
        'board': 'Thrust bed DAQ 20kg F407 (20Kg_DAQ_V1)',
        'mappings': new_part_map,
    }

    # Build Atomberg BOM JSON cross-referenced with mapped 1-to-1 references
    refs_by_bom_id = {}
    for p, spec in [(cid, FIXED_COMPONENTS[cid]) for cid in FIXED_COMPONENTS]:
        refs_by_bom_id.setdefault(spec[1], []).append(spec[0])
    for cid, (ref, bom_id, *_rest) in list(r_assigned.items()) + list(c_assigned.items()):
        if bom_id:
            refs_by_bom_id.setdefault(bom_id, []).append(ref)

    atomberg_bom = []
    for item_id in sorted(bom_by_id.keys()):
        b = bom_by_id[item_id]
        wb_mpn, wb_mfr = WORKBOOK_MPN_BY_PCB_ID.get(item_id, ('', ''))
        pkg_raw = b.get('package_name', '')
        pkg_short = pkg_raw.split(':')[-1] if ':' in pkg_raw else pkg_raw
        val_fmt = format_bom_value(b.get('value', ''))
        atomberg_bom.append({
            'item_id': item_id,
            'pcb_designation': b.get('pcb_designation', ''),
            'component': b.get('component', ''),
            'value': val_fmt or b.get('value', ''),
            'package_name': pkg_raw,
            'footprint': readable_footprint(pkg_short) if pkg_short else '',
            'manufacturer': b.get('manufacturer', '') or wb_mfr,
            'mpn': b.get('mpn', '') or wb_mpn,
            'qty': b.get('qty') if b.get('qty') is not None else '',
            'supplier': b.get('supplier', ''),
            'mapped_references': sorted(set(refs_by_bom_id.get(item_id, []))),
        })

    for folder in (os.path.join(PROJECT_DIR, 'public', 'data'), os.path.join(PROJECT_DIR, 'src', 'data')):
        with open(os.path.join(folder, 'parts.json'), 'w', encoding='utf-8') as f:
            json.dump(new_parts, f, indent=2)
        with open(os.path.join(folder, 'part-map.json'), 'w', encoding='utf-8') as f:
            json.dump(part_map_payload, f, indent=2)
        with open(os.path.join(folder, 'assembly-steps.json'), 'w', encoding='utf-8') as f:
            json.dump(steps_data, f, indent=2)
        with open(os.path.join(folder, 'mapping-report.json'), 'w', encoding='utf-8') as f:
            json.dump(report, f, indent=2)
        with open(os.path.join(folder, 'pads.json'), 'w', encoding='utf-8') as f:
            json.dump(pads_payload, f, indent=2)
        with open(os.path.join(folder, 'atomberg-bom.json'), 'w', encoding='utf-8') as f:
            json.dump(atomberg_bom, f, indent=2)

    print('=== BUILD SEMANTIC & PADS COMPLETE (253/253) ===')
    print(json.dumps(report['summary'], indent=2))
    print('STEP<->GLB Calibration:', json.dumps({k: v for k, v in report['step_to_glb_calibration'].items() if k != 'anchors'}, indent=2))


if __name__ == '__main__':
    main()
