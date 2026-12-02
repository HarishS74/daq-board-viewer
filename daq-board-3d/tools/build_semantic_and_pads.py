#!/usr/bin/env python3
"""
build_semantic_and_pads.py

Generates:
  1. public/data/parts.json & src/data/parts.json (semantic records for all 253 parts)
  2. public/data/part-map.json & src/data/part-map.json (verified compId -> reference mappings)
  3. public/data/assembly-steps.json & src/data/assembly-steps.json (same step order/counts, corrected part fields)
  4. public/data/mapping-report.json & src/data/mapping-report.json (BOM column mapping, conflicts, unresolved, pad alignment)
  5. public/data/pads.json & src/data/pads.json (per-part footprint pads, soldering order, pitch, thermal pad flag, alignment)
"""

import json
import math
import os
import struct
import zipfile
import xml.etree.ElementTree as ET
import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, '..'))

BOM_CANDIDATES = [
    r'D:\Reude Tech\Atomberg - TBD-20KG-R1.xlsx',
    r'C:\Users\Hp\.gemini\antigravity\brain\e4193d5d-3c25-490a-a38c-5252d38343d9\.user_uploaded\media_1796222118758_6919e7c4.xlsx',
]

GLB_PATH = os.path.join(PROJECT_DIR, 'public', 'DAQ_board.glb')
COMPS_PATH = os.path.join(PROJECT_DIR, 'public', 'models', 'components.json')
NETLIST_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'netlist.json')
STEPS_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'assembly-steps.json')
OLD_PART_MAP_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'part-map.json')
OLD_PARTS_PATH = os.path.join(PROJECT_DIR, 'public', 'data', 'parts.json')


def find_bom_path():
    for p in BOM_CANDIDATES:
        if os.path.exists(p):
            return p
    raise FileNotFoundError('Could not locate Atomberg - TBD-20KG-R1.xlsx')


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


def parse_bom_and_procurement(bom_path):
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
    'PCB-037': ('DC-005', ''),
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
    'PCB-082': ('RC0603JR-070RL', 'YAGEO'),
    'PCB-083': ('RC0603FR-074K7L', 'YAGEO'),
    'PCB-095': ('STM32F407VGT6TR', 'STMicroelectronics'),
    'PCB-096': ('USBLC6-2SC6', 'MSKSEMI'),
    'PCB-097': ('TLV75533PDBVR', 'Texas Instruments'),
    'PCB-098': ('HX711', ''),
    'PCB-099': ('TLV9062IDR', 'Texas Instruments'),
    'PCB-100': ('LM76003RNPR', 'Texas Instruments'),
    'PCB-101': ('W5500', 'WIZnet'),
    'PCB-102': ('MCP2562-E/SN', 'Microchip'),
    'PCB-103': ('X32258MOB4SI', 'YXC'),
    'PCB-104': ('YSX321SL', 'YXC'),
}

VERIFIED_COMPONENTS = {
    'C159': ('U1',  'PCB-095', 'Sheet 1: MCU & IO',        'ARM Cortex-M4 master microcontroller (1024KB flash, 168 MHz)', 'LQFP-100 (14x14mm, 0.5mm pitch)'),
    'C088': ('U2',  'PCB-096', 'Sheet 1: MCU & IO',        'Low-capacitance USB 2.0 ESD protection diode array', 'SOT-23-6'),
    'C160': ('U3',  'PCB-097', 'Sheet 1: MCU & IO',        '500mA 3.3V fixed low-dropout linear regulator for MCU', 'SOT-23-5'),
    'C055': ('U4',  'PCB-098', 'Sheet 2: Sensors',         '24-bit dual-channel ADC for load cell bridge (HX711)', 'SOP-16 (1.27mm pitch)'),
    'C012': ('U5',  'PCB-099', 'Sheet 2: Sensors',         'Dual rail-to-rail operational amplifier buffering RPM_A signal', 'SOIC-8 (1.27mm pitch)'),
    'C094': ('U6',  'PCB-098', 'Sheet 2: Sensors',         '24-bit dual-channel ADC for load cell bridge (HX711)', 'SOP-16 (1.27mm pitch)'),
    'C210': ('U7',  'PCB-098', 'Sheet 2: Sensors',         '24-bit dual-channel ADC for load cell bridge (HX711)', 'SOP-16 (1.27mm pitch)'),
    'C067': ('U8',  'PCB-100', 'Sheet 4: Buck Converter',  '3.5A 3.5V-60V synchronous step-down DC-DC buck converter (+5V rail)', 'WQFN-30-EP (4x6mm, 0.5mm pitch)'),
    'C082': ('U10', 'PCB-101', 'Sheet 3: Ethernet & CAN',  'Hardwired TCP/IP embedded Ethernet controller', 'LQFP-48 (7x7mm, 0.5mm pitch)'),
    'C006': ('U11', 'PCB-099', 'Sheet 2: Sensors',         'Dual operational amplifier buffering battery voltage sense divider', 'SOIC-8 (1.27mm pitch)'),
    'C043': ('U12', 'PCB-102', 'Sheet 3: Ethernet & CAN',  'High-speed CAN bus transceiver with separate VIO supply', 'SOIC-8 (3.9x4.9mm, 1.27mm pitch)'),
    'C007': ('U13', 'PCB-099', 'Sheet 2: Sensors',         'Dual operational amplifier buffering LEM current sensor VOUT/VREF', 'SOIC-8 (1.27mm pitch)'),
    'C035': ('IC1', 'PCB-030', 'Sheet 1: MCU & IO',        '1A 3.3V fixed low-dropout linear regulator (+3.3V digital supply)', 'SOT-223'),
    'C218': ('IC2', 'PCB-030', 'Sheet 1: MCU & IO',        '1A 3.3V fixed low-dropout linear regulator (+3.3VA analog supply)', 'SOT-223'),

    'C016': ('Y1',  'PCB-103', 'Sheet 1: MCU & IO',        '8 MHz surface-mount quartz crystal for STM32F407 MCU', 'SMD 3225 4-Pin (3.2x2.5mm)'),
    'C090': ('Y2',  'PCB-104', 'Sheet 3: Ethernet & CAN',  '25 MHz surface-mount quartz crystal for W5500 Ethernet PHY', 'SMD 3225 4-Pin (3.2x2.5mm)'),
    'C057': ('L1',  'PCB-057', 'Sheet 4: Buck Converter',  '10 uH 6.3A shielded power inductor for LM76003 buck output', 'SMD Inductor 12x12mm (SRR1280)'),
    'C154': ('BZ1', 'PCB-001', 'Sheet 1: MCU & IO',        '5V active electromagnetic buzzer annunciator', 'Through-Hole 12x9.5mm RM7.6'),

    'C026': ('Q1',  'PCB-058', 'Sheet 2: Sensors',         'PNP excitation pass transistor for HX711 channel 1', 'SOT-23'),
    'C029': ('Q2',  'PCB-058', 'Sheet 2: Sensors',         'PNP excitation pass transistor for HX711 channel 2', 'SOT-23'),
    'C187': ('Q3',  'PCB-058', 'Sheet 2: Sensors',         'PNP excitation pass transistor for HX711 channel 3', 'SOT-23'),
    'C085': ('Q4',  'PCB-059', 'Sheet 4: Buck Converter',  'P-channel MOSFET for input reverse-polarity protection', 'D2PAK (TO-263)'),
    'C044': ('Q5',  'PCB-060', 'Sheet 1: MCU & IO',        'NPN general-purpose transistor driving active buzzer BZ1', 'SOT-23'),

    'C224': ('D1',  'PCB-018', 'Sheet 1: MCU & IO',        'Red LED indicator for MCU 3.3V rail (MCU_PWR_LED)', '0805 SMD'),
    'C123': ('D2',  'PCB-019', 'Sheet 1: MCU & IO',        'Red LED indicator for analog 3.3VA rail (M_PWR)', '0805 SMD'),
    'C157': ('D3',  'PCB-020', 'Sheet 4: Buck Converter',  '36V unidirectional TVS diode for DC input surge protection', 'SMA (DO-214AC)'),
    'C058': ('D4',  'PCB-021', 'Sheet 2: Sensors',         'Dual series Schottky clamping diode for voltage sense ADC pin', 'SOT-23'),
    'C251': ('D6',  'PCB-023', 'Sheet 1: MCU & IO',        '100V fast switching flyback diode across buzzer BZ1', 'SOD-523'),
    'C238': ('D8',  'PCB-025', 'Sheet 2: Sensors',         '3.3V ESD protection diode on battery voltage sense divider', 'SOD-882'),

    'C100': ('J1',  'PCB-031', 'Sheet 1: MCU & IO',        'USB 2.0 Type-C 16-pin receptacle for host telemetry', 'USB-C 16P Mid/Top Mount SMD'),
    'C011': ('J6',  'PCB-036', 'Sheet 3: Ethernet & CAN',  '10/100Base-T RJ45 MagJack Ethernet connector with LEDs', 'Through-Hole RJ45 (HR911105A)'),
    'C190': ('J7',  'PCB-037', 'Sheet 4: Buck Converter',  'DC barrel jack 5.5x2.1mm auxiliary +12V power input', 'Through-Hole Barrel Jack'),
    'C009': ('J8',  'PCB-038', 'Sheet 4: Buck Converter',  'High-current XT60 right-angle DC power input connector', 'Through-Hole XT60PW'),
    'C001': ('J9',  'PCB-039', 'Sheet 1: MCU & IO',        '4-pin JST connector for UART serial interface', 'JST 4-Pin SMD (STEP: PH 2.0mm)'),
    'C002': ('J10', 'PCB-040', 'Sheet 1: MCU & IO',        '4-pin JST connector for CAN differential bus (CANH/CANL)', 'JST 4-Pin SMD (STEP: PH 2.0mm)'),
    'C250': ('J12', 'PCB-042', 'Sheet 1: MCU & IO',        '3-pin JST connector for analog RPM sensor input (RPM_A)', 'JST 3-Pin SMD (STEP: PH 2.0mm)'),
    'C010': ('J14', 'PCB-044', 'Sheet 1: MCU & IO',        '4-pin JST connector for load cell channel 1 (HX711_1)', 'JST 4-Pin SMD (STEP: PH 2.0mm)'),
    'C005': ('J15', 'PCB-045', 'Sheet 1: MCU & IO',        '4-pin JST connector for load cell channel 2 (HX711_2)', 'JST 4-Pin SMD (STEP: PH 2.0mm)'),
    'C008': ('J16', 'PCB-046', 'Sheet 1: MCU & IO',        '4-pin JST connector for load cell channel 3 (HX711_3)', 'JST 4-Pin SMD (STEP: PH 2.0mm)'),
    'C133': ('J17', 'PCB-047', 'Sheet 1: MCU & IO',        '1x03 horizontal 2.54mm pin socket for ESC PWM signal', 'Through-Hole Socket 1x03 2.54mm'),
    'C070': ('J18', 'PCB-048', 'Sheet 1: MCU & IO',        '2-pin JST connector for battery voltage sense (BATT+/BATT-)', 'JST 2-Pin SMD (STEP: PH 2.0mm)'),
    'C004': ('J19', 'PCB-049', 'Sheet 1: MCU & IO',        '5-pin JST connector for LEM current sensor (VOUT/VREF/OCD)', 'JST 5-Pin SMD (STEP: PH 2.0mm)'),
    'C137': ('J21', 'PCB-050', 'Sheet 1: MCU & IO',        '1x04 vertical 2.54mm pin header for SWD programming/debug', 'Through-Hole Header 1x04 2.54mm'),
    'C014': ('J28', 'PCB-056', 'Sheet 1: MCU & IO',        '6-pin JST connector for SPI2 expansion bus', 'JST 6-Pin SMD (STEP: PH 2.0mm)'),

    'C149': ('C1',  'PCB-002', 'Sheet 1: MCU & IO',        '4.7 nF USB shield-to-GND RC decoupling capacitor', '0402 SMD'),
    'C108': ('C76', 'PCB-014', 'Sheet 4: Buck Converter',  '1 uF buck converter output/bias decoupling capacitor', '0805 SMD'),
}

AMBIGUOUS_GROUPS = {
    'C212': ('R1/R2',       'PCB-061', 'Sheet 1: MCU & IO',        'USB-C CC pull-down resistor (R1 or R2)',                              '0402 SMD',                       ['R1', 'R2'],            '5.1K'),
    'C223': ('R1/R2',       'PCB-061', 'Sheet 1: MCU & IO',        'USB-C CC pull-down resistor (R1 or R2)',                              '0402 SMD',                       ['R1', 'R2'],            '5.1K'),
    'C032': ('D7/D9/D14',   None,      'Sheet 1: MCU & IO',        'Status indicator LED (D7 Green, D9 Blue, or D14 Red)',               '0805 LED SMD',                   ['D7', 'D9', 'D14'],     'GREEN / BLUE / RED'),
    'C066': ('D7/D9/D14',   None,      'Sheet 1: MCU & IO',        'Status indicator LED (D7 Green, D9 Blue, or D14 Red)',               '0805 LED SMD',                   ['D7', 'D9', 'D14'],     'GREEN / BLUE / RED'),
    'C142': ('D7/D9/D14',   None,      'Sheet 1: MCU & IO',        'Status indicator LED (D7 Green, D9 Blue, or D14 Red)',               '0805 LED SMD',                   ['D7', 'D9', 'D14'],     'GREEN / BLUE / RED'),
    'C060': ('J2-J5',       None,      'Sheet 1: MCU & IO',        '2.54mm 1x01 boot/reset jumper header (J2, J3, J4, or J5)',            'Through-Hole Header 1x01 2.54mm', ['J2', 'J3', 'J4', 'J5'], 'BOOT / RESET'),
    'C121': ('J2-J5',       None,      'Sheet 1: MCU & IO',        '2.54mm 1x01 boot/reset jumper header (J2, J3, J4, or J5)',            'Through-Hole Header 1x01 2.54mm', ['J2', 'J3', 'J4', 'J5'], 'BOOT / RESET'),
    'C174': ('J2-J5',       None,      'Sheet 1: MCU & IO',        '2.54mm 1x01 boot/reset jumper header (J2, J3, J4, or J5)',            'Through-Hole Header 1x01 2.54mm', ['J2', 'J3', 'J4', 'J5'], 'BOOT / RESET'),
    'C216': ('J2-J5',       None,      'Sheet 1: MCU & IO',        '2.54mm 1x01 boot/reset jumper header (J2, J3, J4, or J5)',            'Through-Hole Header 1x01 2.54mm', ['J2', 'J3', 'J4', 'J5'], 'BOOT / RESET'),
    'C003': ('J25-J27',     None,      'Sheet 1: MCU & IO',        '4-pin JST sensor/I2C connector (J25 ADXL1, J26 ADXL2, or J27 I2C2)',   'JST 4-Pin SMD (STEP: PH 2.0mm)', ['J25', 'J26', 'J27'],   'ADXL / I2C2'),
    'C013': ('J25-J27',     None,      'Sheet 1: MCU & IO',        '4-pin JST sensor/I2C connector (J25 ADXL1, J26 ADXL2, or J27 I2C2)',   'JST 4-Pin SMD (STEP: PH 2.0mm)', ['J25', 'J26', 'J27'],   'ADXL / I2C2'),
    'C015': ('J25-J27',     None,      'Sheet 1: MCU & IO',        '4-pin JST sensor/I2C connector (J25 ADXL1, J26 ADXL2, or J27 I2C2)',   'JST 4-Pin SMD (STEP: PH 2.0mm)', ['J25', 'J26', 'J27'],   'ADXL / I2C2'),
    'C093': ('J11/13/23/24', None,     'Sheet 1: MCU & IO',        '3-pin JST sensor connector (J11 RPM_D, J13 RPM_2, J23 TEMP1, J24 TEMP2)', 'JST 3-Pin SMD (STEP: PH 2.0mm)', ['J11', 'J13', 'J23', 'J24'], 'RPM / TEMP'),
    'C244': ('J11/13/23/24', None,     'Sheet 1: MCU & IO',        '3-pin JST sensor connector (J11 RPM_D, J13 RPM_2, J23 TEMP1, J24 TEMP2)', 'JST 3-Pin SMD (STEP: PH 2.0mm)', ['J11', 'J13', 'J23', 'J24'], 'RPM / TEMP'),
    'C247': ('J11/13/23/24', None,     'Sheet 1: MCU & IO',        '3-pin JST sensor connector (J11 RPM_D, J13 RPM_2, J23 TEMP1, J24 TEMP2)', 'JST 3-Pin SMD (STEP: PH 2.0mm)', ['J11', 'J13', 'J23', 'J24'], 'RPM / TEMP'),
    'C249': ('J11/13/23/24', None,     'Sheet 1: MCU & IO',        '3-pin JST sensor connector (J11 RPM_D, J13 RPM_2, J23 TEMP1, J24 TEMP2)', 'JST 3-Pin SMD (STEP: PH 2.0mm)', ['J11', 'J13', 'J23', 'J24'], 'RPM / TEMP'),
    'C075': ('R10/R11',     None,      'Sheet 2: Sensors',         'HX711 channel 1 excitation divider resistor (20k or 8.2k)',              '0402 SMD',                       ['R10', 'R11'],          '20k / 8.2k'),
    'C144': ('R10/R11',     None,      'Sheet 2: Sensors',         'HX711 channel 1 excitation divider resistor (20k or 8.2k)',              '0402 SMD',                       ['R10', 'R11'],          '20k / 8.2k'),
    'C103': ('R16/R17',     None,      'Sheet 2: Sensors',         'HX711 channel 2 excitation divider resistor (20k or 8.2k)',              '0402 SMD',                       ['R16', 'R17'],          '20k / 8.2k'),
    'C181': ('R16/R17',     None,      'Sheet 2: Sensors',         'HX711 channel 2 excitation divider resistor (20k or 8.2k)',              '0402 SMD',                       ['R16', 'R17'],          '20k / 8.2k'),
    'C064': ('R20/R21',     None,      'Sheet 2: Sensors',         'HX711 channel 3 excitation divider resistor (20k or 8.2k)',              '0402 SMD',                       ['R20', 'R21'],          '20k / 8.2k'),
    'C156': ('R20/R21',     None,      'Sheet 2: Sensors',         'HX711 channel 3 excitation divider resistor (20k or 8.2k)',              '0402 SMD',                       ['R20', 'R21'],          '20k / 8.2k'),
    'C061': ('C72-C74',     None,      'Sheet 4: Buck Converter',  'Buck converter PVIN 1206 capacitor (C72/C73 4.7uF or C74 470nF)',       '1206 SMD',                       ['C72', 'C73', 'C74'],   '4.7uF / 470nF'),
    'C220': ('C72-C74',     None,      'Sheet 4: Buck Converter',  'Buck converter PVIN 1206 capacitor (C72/C73 4.7uF or C74 470nF)',       '1206 SMD',                       ['C72', 'C73', 'C74'],   '4.7uF / 470nF'),
    'C201': ('C72-C74',     None,      'Sheet 4: Buck Converter',  'Buck converter PVIN 1206 capacitor (C72/C73 4.7uF or C74 470nF)',       '1206 SMD',                       ['C72', 'C73', 'C74'],   '4.7uF / 470nF'),
    'C227': ('C78-C80',     None,      'Sheet 4: Buck Converter',  'Buck converter +5V output 1206 capacitor (C78/C79 47uF or C80 470nF)',   '1206 SMD',                       ['C78', 'C79', 'C80'],   '47uF / 470nF'),
    'C146': ('C78-C80',     None,      'Sheet 4: Buck Converter',  'Buck converter +5V output 1206 capacitor (C78/C79 47uF or C80 470nF)',   '1206 SMD',                       ['C78', 'C79', 'C80'],   '47uF / 470nF'),
    'C037': ('C78-C80',     None,      'Sheet 4: Buck Converter',  'Buck converter +5V output 1206 capacitor (C78/C79 47uF or C80 470nF)',   '1206 SMD',                       ['C78', 'C79', 'C80'],   '47uF / 470nF'),
    'C155': ('C1206 (C155)', None,     'Board-wide',               '1206 SMD capacitor (7th 1206 in GLB; Atomberg BOM lists 6 total)',     '1206 SMD',                       [],                      '4.7uF / 47uF'),
    'C243': ('D-ESD (C243)', 'PCB-025', 'Board-wide',              'SOD-882 3.3V ESD diode (extra instance in GLB; BOM lists PESD3V3S1UL)', 'SOD-882',                       [],                      'PESD3V3S1UL'),
    'C245': ('D-ESD (C245)', 'PCB-025', 'Board-wide',              'SOD-882 3.3V ESD diode (extra instance in GLB; BOM lists PESD3V3S1UL)', 'SOD-882',                       [],                      'PESD3V3S1UL'),
}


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
        'BarrelJack_GCT_DCJ200-10-A_Horizontal': 'DC Barrel Jack 2.1mm',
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
    """Order perimeter IC pads edge-by-edge CCW starting from nearest Pin 1."""
    def angle_from_center(item):
        px, py = item[0], item[1]
        return math.atan2(py - cy, px - cx)

    # Sort CCW starting near top-left or Pin 1 marker
    items = list(pad_items)
    if pin1_xy is not None:
        start_idx = min(range(len(items)), key=lambda i: (items[i][0] - pin1_xy[0]) ** 2 + (items[i][1] - pin1_xy[1]) ** 2)
    else:
        # Fallback: top-left corner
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
    if geom_side != part['side']:
        notes.append(f"GLB rotated Z center is on {geom_side} side while parts.json side='{part['side']}' (from unrotated step build)")

    # 1. JST PH SM4-TB Connectors (S2B/S3B/S4B/S5B/S6B) — all have exact submeshes!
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

    # 2. TLV9062IDR (SOIC-8 with submesh leads + Body003 Pin 1 dot)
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

    # 3. SOIC-8_3.9x4.9mm_P1.27mm (U12)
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

    # 4. LQFP-100_14x14mm_P0.5mm (U1)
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

    # 5. W5500 (LQFP-48 — extract exact 48 lead submeshes + Pin 1 dot!)
    elif 'W5500' in raw_fp:
        pin_subs = [s for s in subs if (s['mx_mm'][2] - s['mn_mm'][2]) < 1.2 and (abs((s['mx_mm'][0] - s['mn_mm'][0]) - 0.22) < 0.05 or abs((s['mx_mm'][1] - s['mn_mm'][1]) - 0.22) < 0.05)]
        dot_sub = next((s for s in subs if abs((s['mx_mm'][0] - s['mn_mm'][0]) - 1.20) < 0.1 and abs((s['mx_mm'][1] - s['mn_mm'][1]) - 1.20) < 0.1), None)
        dot_xy = ((dot_sub['mn_mm'][0] + dot_sub['mx_mm'][0]) / 2, (dot_sub['mn_mm'][1] + dot_sub['mx_mm'][1]) / 2) if dot_sub else None
        raw_items = []
        for s in pin_subs:
            pc = (s['mn_mm'] + s['mx_mm']) / 2
            psz = s['mx_mm'] - s['mn_mm']
            pw = 1.30 if psz[0] > psz[1] else 0.30
            ph = 0.30 if psz[0] > psz[1] else 1.30
            raw_items.append((pc[0], pc[1], pw, ph))
        ordered = sort_perimeter_ccw(raw_items, cx, cy, dot_xy)
        for idx, (px, py, pw, ph) in enumerate(ordered, 1):
            pads.append(make_pad(idx, px, py, z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))

    # 6. LM76003RNPR (WQFN-30-EP — extract exact 30 pins + thermal EP + Pin 1 dot from GLB!)
    elif 'LM76003' in raw_fp:
        # Flat submeshes at z ~ 1.64mm with sz_z ~ 0.10mm:
        # 30 pins have (0.55x0.25) or (0.25x0.55); EP has (1.80x4.50); Pin 1 dot has (0.40x0.40)
        pin_subs = []
        ep_sub = None
        dot_sub = None
        for s in subs:
            ssz = s['mx_mm'] - s['mn_mm']
            if ssz[2] > 0.2:
                continue
            area = ssz[0] * ssz[1]
            if area > 4.0:
                ep_sub = s
            elif abs(ssz[0] - 0.40) < 0.05 and abs(ssz[1] - 0.40) < 0.05:
                dot_sub = s
            elif (abs(ssz[0] - 0.55) < 0.06 and abs(ssz[1] - 0.25) < 0.06) or (abs(ssz[0] - 0.25) < 0.06 and abs(ssz[1] - 0.55) < 0.06):
                pin_subs.append(s)

        dot_xy = ((dot_sub['mn_mm'][0] + dot_sub['mx_mm'][0]) / 2, (dot_sub['mn_mm'][1] + dot_sub['mx_mm'][1]) / 2) if dot_sub else None
        raw_items = []
        for s in pin_subs:
            pc = (s['mn_mm'] + s['mx_mm']) / 2
            psz = s['mx_mm'] - s['mn_mm']
            pw = max(psz[0], 0.25)
            ph = max(psz[1], 0.25)
            raw_items.append((pc[0], pc[1], pw, ph))
        ordered = sort_perimeter_ccw(raw_items, cx, cy, dot_xy)
        for idx, (px, py, pw, ph) in enumerate(ordered, 1):
            pads.append(make_pad(idx, px, py, z_pad, pw, ph, 'rect', 0, 'smd', layers_smd))
        if ep_sub is not None:
            ec = (ep_sub['mn_mm'] + ep_sub['mx_mm']) / 2
            esz = ep_sub['mx_mm'] - ep_sub['mn_mm']
            pads.append(make_pad(len(ordered) + 1, ec[0], ec[1], z_pad, max(esz[0], 1.8), max(esz[1], 4.5), 'rect', 0, 'smd', layers_smd, is_thermal=True))

    # 7. HX711 (SOP-16 — extract exact 16 leads + Pin 1 dot from GLB!)
    elif 'HX711' in raw_fp:
        pin_subs = [
            s for s in subs
            if (s['mx_mm'][2] - s['mn_mm'][2]) > 0.5
            and (s['mx_mm'][2] - s['mn_mm'][2]) < 1.2
            and min(s['mx_mm'][0] - s['mn_mm'][0], s['mx_mm'][1] - s['mn_mm'][1]) < 0.6
        ]
        dot_sub = next(
            (s for s in subs if (s['mx_mm'][2] - s['mn_mm'][2]) < 0.2 and (s['mx_mm'][0] - s['mn_mm'][0]) < 0.5),
            None
        )
        ctrs = [((s['mn_mm'] + s['mx_mm']) / 2, s['mx_mm'] - s['mn_mm']) for s in pin_subs]
        if len(ctrs) == 16:
            is_row_x = ctrs[0][1][0] < ctrs[0][1][1]
            if is_row_x:
                ymid = sum(c[0][1] for c in ctrs) / 16.0
                row_a = sorted([c for c in ctrs if c[0][1] < ymid], key=lambda c: c[0][0])
                row_b = sorted([c for c in ctrs if c[0][1] >= ymid], key=lambda c: -c[0][0])
                if dot_sub is not None:
                    dc = (dot_sub['mn_mm'] + dot_sub['mx_mm']) / 2
                    if abs(dc[1] - row_b[0][0][1]) < abs(dc[1] - row_a[0][0][1]):
                        row_a, row_b = sorted(row_b, key=lambda c: -c[0][0]), sorted(row_a, key=lambda c: c[0][0])
                for i, (pc, _) in enumerate(row_a + row_b, 1):
                    pads.append(make_pad(i, pc[0], pc[1], z_pad, 0.60, 1.55, 'rect', 0, 'smd', layers_smd))
            else:
                xmid = sum(c[0][0] for c in ctrs) / 16.0
                row_a = sorted([c for c in ctrs if c[0][0] < xmid], key=lambda c: c[0][1])
                row_b = sorted([c for c in ctrs if c[0][0] >= xmid], key=lambda c: -c[0][1])
                if dot_sub is not None:
                    dc = (dot_sub['mn_mm'] + dot_sub['mx_mm']) / 2
                    if abs(dc[0] - row_b[0][0][0]) < abs(dc[0] - row_a[0][0][0]):
                        row_a, row_b = sorted(row_b, key=lambda c: -c[0][1]), sorted(row_a, key=lambda c: c[0][1])
                for i, (pc, _) in enumerate(row_a + row_b, 1):
                    pads.append(make_pad(i, pc[0], pc[1], z_pad, 1.55, 0.60, 'rect', 0, 'smd', layers_smd))

    # 8. AP2114H-3.3TRG1 (SOT-223 — extract exact 3 pins + tab from GLB!)
    elif 'AP2114H' in raw_fp:
        body = max(subs, key=lambda s: np.prod(s['mx_mm'] - s['mn_mm']))
        others = [s for s in subs if s is not body]
        tab_sub = max(others, key=lambda s: (s['mx_mm'][0] - s['mn_mm'][0]) * (s['mx_mm'][1] - s['mn_mm'][1]))
        pin_subs = [s for s in others if s is not tab_sub]
        pin_subs.sort(key=lambda s: ((s['mn_mm'][1] + s['mx_mm'][1]) / 2, (s['mn_mm'][0] + s['mx_mm'][0]) / 2))
        for i, ps in enumerate(pin_subs, 1):
            pc = (ps['mn_mm'] + ps['mx_mm']) / 2
            psz = ps['mx_mm'] - ps['mn_mm']
            pads.append(make_pad(i, pc[0], pc[1], z_pad, max(psz[0], 0.9), max(psz[1], 0.9), 'rect', 0, 'smd', layers_smd))
        tc = (tab_sub['mn_mm'] + tab_sub['mx_mm']) / 2
        tsz = tab_sub['mx_mm'] - tab_sub['mn_mm']
        pads.append(make_pad(len(pin_subs) + 1, tc[0], tc[1], z_pad, max(tsz[0], 1.8), max(tsz[1], 3.1), 'rect', 0, 'smd', layers_smd, is_thermal=True))

    # 9. IRF4905STRLPBF (D2PAK — extract exact 2 leads + drain tab from GLB!)
    elif 'IRF4905' in raw_fp:
        tab_sub = next((s for s in subs if 'Imported1' in s['name']), None)
        lead_subs = [s for s in subs if 'Imported2' in s['name'] or 'Imported3' in s['name']]
        lead_subs.sort(key=lambda s: (s['mn_mm'][0] + s['mx_mm'][0]) / 2)
        for idx, ls in zip([1, 3], lead_subs):
            lc = (ls['mn_mm'] + ls['mx_mm']) / 2
            lsz = ls['mx_mm'] - ls['mn_mm']
            pads.append(make_pad(idx, lc[0], lc[1], z_pad, max(lsz[0], 1.5), max(lsz[1], 3.5), 'rect', 0, 'smd', layers_smd))
        if tab_sub is not None:
            tc = (tab_sub['mn_mm'] + tab_sub['mx_mm']) / 2
            tsz = tab_sub['mx_mm'] - tab_sub['mn_mm']
            pads.append(make_pad(2, tc[0], tc[1], z_pad, max(tsz[0], 9.0), max(tsz[1], 6.5), 'rect', 0, 'smd', layers_smd, is_thermal=True))

    # 10. SOT-23 / SOT-23-5 / SOT-23-6
    elif raw_fp == 'SOT-23':
        if sx < sy:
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

    # 11. Crystal_SMD_3225-4Pin
    elif 'Crystal_SMD_3225' in raw_fp:
        dx, dy = (1.1, 0.8) if sx >= sy else (0.8, 1.1)
        pads.append(make_pad(1, cx - dx, cy - dy, z_pad, 1.2, 0.95, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(2, cx + dx, cy - dy, z_pad, 1.2, 0.95, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(3, cx + dx, cy + dy, z_pad, 1.2, 0.95, 'rect', 0, 'smd', layers_smd))
        pads.append(make_pad(4, cx - dx, cy + dy, z_pad, 1.2, 0.95, 'rect', 0, 'smd', layers_smd))

    # 12. SRR1280A Power Inductor (L1)
    elif 'SRR1280' in raw_fp:
        pad_subs = [s for s in subs if 'Imported8' in s['name'] or 'Imported9' in s['name']]
        for idx, ps in enumerate(sorted(pad_subs, key=lambda s: s['mn_mm'][1]), 1):
            pc = (ps['mn_mm'] + ps['mx_mm']) / 2
            psz = ps['mx_mm'] - ps['mn_mm']
            pads.append(make_pad(idx, pc[0], pc[1], z_pad, psz[0], psz[1], 'rect', 0, 'smd', layers_smd))

    # 13. USB-C 16P Receptacle (J1)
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

    # 14. RJ45 HR911105A (J6)
    elif 'HR911105A' in raw_fp:
        # 2 side shield tabs (sz_z ~ 1.70mm) + 12 TH signal/LED pins (sz_z ~ 3.40mm)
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

    # 15. XT60PW (J8)
    elif 'XT60PW' in raw_fp:
        peg_subs = [s for s in subs if abs((s['mx_mm'][0] - s['mn_mm'][0]) - 2.50) < 0.2 and abs((s['mx_mm'][1] - s['mn_mm'][1]) - 2.50) < 0.2]
        peg_subs.sort(key=lambda s: (s['mn_mm'][1] + s['mx_mm'][1]) / 2)
        for idx, pg in enumerate(peg_subs, 1):
            pc = (pg['mn_mm'] + pg['mx_mm']) / 2
            pads.append(make_pad(f'MH{idx}', pc[0], pc[1], z_btm - 0.02, 3.2, 3.2, 'circle', 0, 'thru_hole', layers_th, is_mech=True))
        # Main contacts sit at y-offset relative to pegs along board-inward direction
        for idx, pg in enumerate(peg_subs, 1):
            pc = (pg['mn_mm'] + pg['mx_mm']) / 2
            pads.append(make_pad(idx, pc[0], pc[1] + 6.0 if sy >= sx else pc[1], z_btm - 0.02, 4.5, 4.5, 'circle', 0, 'thru_hole', layers_th))
        # Wait: let's check actual contact submeshes for XT60PW!
        contact_subs = [s for s in subs if abs((s['mx_mm'][1] - s['mn_mm'][1]) - 4.11) < 0.2 or abs((s['mx_mm'][0] - s['mn_mm'][0]) - 4.11) < 0.2]
        if len(contact_subs) == 2 and len(peg_subs) == 2:
            # Recompute accurately from peg + contact alignment
            pads = []
            for idx, pg in enumerate(peg_subs, 1):
                pc = (pg['mn_mm'] + pg['mx_mm']) / 2
                pads.append(make_pad(f'MH{idx}', pc[0], pc[1], z_btm - 0.02, 3.2, 3.2, 'circle', 0, 'thru_hole', layers_th, is_mech=True))
            # Power solder pins sit at Imported1/Imported2 locations (vertical pins 1.51x0.51)
            pin_ct_subs = [s for s in subs if 'Imported1 ' in s['name'] or 'Imported2 ' in s['name']]
            pin_ct_subs.sort(key=lambda s: (s['mn_mm'][0] + s['mx_mm'][0]) / 2)
            for idx, ps in enumerate(pin_ct_subs, 1):
                pc = (ps['mn_mm'] + ps['mx_mm']) / 2
                pads.append(make_pad(idx, pc[0], pc[1], z_btm - 0.02, 4.5, 4.5, 'circle', 0, 'thru_hole', layers_th))

    # 16. Barrel Jack (J7)
    elif 'BarrelJack' in raw_fp:
        pads.append(make_pad(1, cx, cy - 4.0, z_btm - 0.02, 2.8, 2.8, 'circle', 0, 'thru_hole', layers_th))
        pads.append(make_pad(2, cx - 3.0, cy + 2.0, z_btm - 0.02, 2.8, 2.8, 'circle', 0, 'thru_hole', layers_th))
        pads.append(make_pad(3, cx + 3.0, cy + 2.0, z_btm - 0.02, 2.8, 2.8, 'circle', 0, 'thru_hole', layers_th))

    # 17. Buzzer (BZ1, RM7.6)
    elif 'Buzzer' in raw_fp:
        pads.append(make_pad(1, cx - 3.8, cy, z_btm - 0.02, 2.2, 2.2, 'circle', 0, 'thru_hole', layers_th))
        pads.append(make_pad(2, cx + 3.8, cy, z_btm - 0.02, 2.2, 2.2, 'circle', 0, 'thru_hole', layers_th))

    # 18. Pin Headers & Sockets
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

    # 19. 2-Terminal SMD Passives & Diodes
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

    # Verify alignment: check every pad falls inside the part's mesh XY bounding box (with 0.6mm tolerance)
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
    bom_path = find_bom_path()
    sheet_names, bom_by_id = parse_bom_and_procurement(bom_path)
    pcb_mn, pcb_mx, comp_geom = read_glb_geometry(GLB_PATH, COMPS_PATH)
    netlist = json.load(open(NETLIST_PATH, encoding='utf-8'))
    steps_data = json.load(open(STEPS_PATH, encoding='utf-8'))
    # Compare against original git baseline part-map.json so counts remain idempotent
    import subprocess
    try:
        git_pm = subprocess.check_output(
            ['git', '-C', os.path.abspath(os.path.join(PROJECT_DIR, '..')), 'show', 'HEAD:daq-board-3d/public/data/part-map.json'],
            stderr=subprocess.DEVNULL
        ).decode('utf-8')
        old_part_map = json.loads(git_pm).get('mappings', {})
    except Exception:
        old_part_map = json.load(open(OLD_PART_MAP_PATH, encoding='utf-8')).get('mappings', {})
    old_parts = json.load(open(OLD_PARTS_PATH, encoding='utf-8'))
    old_by_id = {p['id']: p for p in old_parts}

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
    resolved_ids = []
    fixed_from_fallback_ids = []
    fixed_wrong_mapping = []
    unresolved_ids = []

    for cid in sorted(comp_geom.keys()):
        old_p = old_by_id[cid]
        raw_fp = old_p['raw_fp']
        fp_readable = readable_footprint(raw_fp)
        side = old_p['side']
        mount_type = old_p['mount_type']
        category = old_p['category']

        if cid in VERIFIED_COMPONENTS:
            ref, bom_id, sheet, func, fp_disp = VERIFIED_COMPONENTS[cid]
            bom = bom_by_id.get(bom_id, {})
            val = bom.get('value', '')
            desc = bom.get('component', '')
            mpn, mfr = WORKBOOK_MPN_BY_PCB_ID.get(bom_id, (bom.get('mpn', ''), bom.get('manufacturer', '')))
            if not mpn:
                mpn = bom.get('mpn', '')
            if not mfr:
                mfr = bom.get('manufacturer', '')

            new_part_map[cid] = ref
            resolved_ids.append(cid)

            old_ref = old_part_map.get(cid)
            if not old_ref:
                fixed_from_fallback_ids.append({'id': cid, 'old_reference': old_p.get('reference', ''), 'new_reference': ref})
            elif old_ref != ref:
                fixed_wrong_mapping.append({'id': cid, 'old_reference': old_ref, 'new_reference': ref})

            status = 'VERIFIED'
            nets = sorted(set(nets_by_ref.get(ref, [])))
        elif cid in AMBIGUOUS_GROUPS:
            group_ref, bom_id, sheet, func, fp_disp, candidates, fallback_val = AMBIGUOUS_GROUPS[cid]
            bom = bom_by_id.get(bom_id, {}) if bom_id else {}
            ref = group_ref
            val = bom.get('value', '') or fallback_val
            desc = bom.get('component', '') or func
            mpn, mfr = WORKBOOK_MPN_BY_PCB_ID.get(bom_id, ('', '')) if bom_id else ('', '')
            status = 'GROUP_CANDIDATE'
            nets = []
            unresolved_ids.append({
                'id': cid,
                'display_reference': ref,
                'raw_fp': raw_fp,
                'side': side,
                'reason': 'Multiple identical-footprint parts; exact reference requires .kicad_pcb',
                'candidate_references': candidates,
            })
        else:
            mpn = ''
            mfr = ''
            fp_disp = fp_readable
            if raw_fp == 'C_0603_1608Metric':
                ref = f'C ({cid})'
                val = '0603 Cap (BOM)'
                desc = 'Unpolarized 0603 MLCC capacitor (Atomberg BOM: 100nF/10uF/10nF/18pF/2.2uF/4.7uF/6.8nF/22nF/470nF/12pF)'
                func = 'SMD 0603 ceramic capacitor per Atomberg BOM (exact designator requires .kicad_pcb)'
                sheet = 'Board-wide'
            elif raw_fp == 'R_0603_1608Metric':
                ref = f'R ({cid})'
                val = '0603 Res/FB (BOM)'
                desc = 'SMD 0603 resistor, ferrite bead (100R-600R), or 3A fuse per Atomberg BOM'
                func = 'SMD 0603 two-terminal passive per Atomberg BOM (exact designator requires .kicad_pcb)'
                sheet = 'Board-wide'
            else:
                ref = f'{category[:1] or "P"} ({cid})'
                val = f'{fp_readable} (BOM)'
                desc = fp_readable
                func = ''
                sheet = 'Board-wide'
            status = 'BOM_PACKAGE_GROUP'
            nets = []
            unresolved_ids.append({
                'id': cid,
                'display_reference': ref,
                'raw_fp': raw_fp,
                'side': side,
                'reason': 'DAQ board BOM PCB designation column is empty and .kicad_pcb is missing',
            })

        part_rec = {
            'id': cid,
            'reference': ref,
            'raw_reference': ref if ref else '',
            'raw_fp': raw_fp,
            'name': val if val else (ref if ref else ''),
            'value': val,
            'mpn': mpn,
            'manufacturer': mfr,
            'description': desc,
            'package': fp_disp,
            'footprint': fp_disp,
            'function': func,
            'sheet': sheet,
            'category': category,
            'side': side,
            'x': old_p['x'],
            'y': old_p['y'],
            'z': old_p['z'],
            'height_mm': old_p.get('height_mm', 0),
            'volume_mm3': old_p.get('volume_mm3', 0),
            'mount_type': mount_type,
            'nets': nets,
            'status': status,
        }
        new_parts.append(part_rec)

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
            sp['type'] = master['category']
            step_refs.append(master['reference'])
        step['references'] = step_refs

    pads_by_id = {}
    pads_by_ref = {}
    good_align = 0
    poor_align = []
    for p in new_parts:
        pad_rec = generate_pads_for_part(p, comp_geom[p['id']], pcb_mn, pcb_mx)
        pads_by_id[p['id']] = pad_rec
        if p['reference']:
            pads_by_ref[p['reference']] = pad_rec
        if pad_rec['alignment']['status'] == 'good':
            good_align += 1
        else:
            poor_align.append({
                'id': p['id'],
                'reference': p['reference'] or None,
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

    conflicts = [
        {
            'type': 'BOM vs Schematic/Old Data (MCU Variant)',
            'reference': 'U1',
            'bom_value': 'STM32F407VGTx / MPN STM32F407VGT6TR',
            'other_source': 'Schematic Sheet 1 says STM32F407VETx; old parts.json said STM32F407VET6',
            'resolution': 'Kept BOM value (STM32F407VGTx, MPN STM32F407VGT6TR) for display',
        },
        {
            'type': 'BOM Value vs BOM MPN (CAN Transceiver)',
            'reference': 'U12',
            'bom_value': 'TJA1051T-3',
            'other_source': 'BOM Col F/G lists Microchip MCP2562-E/SN; BOM PCB-105 also lists TI TCAN1044VDRQ1',
            'resolution': 'Kept BOM Value TJA1051T-3 with BOM Col F/G MPN MCP2562-E/SN',
        },
        {
            'type': 'BOM vs STEP/GLB (JST Connector Series & Pitch)',
            'reference': 'J9, J10, J12, J14-J16, J18, J19, J28 (+ ambiguous J11/J13/J23-J27)',
            'bom_value': 'DAQ board BOM Col E lists JST_GH (1.25mm pitch)',
            'other_source': 'Procurement Tracker PR-084..088 and STEP/GLB 3D models use S*B-PH-SM4-TB (JST PH 2.0mm pitch)',
            'resolution': 'Used actual STEP/GLB 2.0mm PH geometry for pads & noted conflict',
        },
        {
            'type': 'BOM vs STEP/GLB (XT60 Gender)',
            'reference': 'J8',
            'bom_value': 'XT60PW-M (Male)',
            'other_source': 'STEP/GLB mesh is XT60PW-F (Female)',
            'resolution': 'Kept BOM Value XT60PW-M for display',
        },
        {
            'type': 'BOM Value vs Robu URL (PCB-005 4.7uF vs 4.7nF)',
            'reference': 'C_0603 group',
            'bom_value': '4.7uF',
            'other_source': 'BOM Col H URL points to tcc0603x7r472k251ct (4.7nF); Procurement PR-072 has 0603X475K160NT (4.7uF)',
            'resolution': 'Kept BOM Value 4.7uF; left MPN empty due to conflict',
        },
        {
            'type': 'BOM Value vs Robu URL (PCB-067 0402 vs 0603)',
            'reference': 'HX711 20k resistors',
            'bom_value': '20k (R_0402)',
            'other_source': 'BOM Col H URL has rt0603brd0720kl (0603); Procurement PR-075 & GLB have RT0402BRD0720KL (0402)',
            'resolution': 'Used 0402 footprint from BOM Col E & GLB, MPN RT0402BRD0720KL',
        },
        {
            'type': 'BOM Value vs Robu URL (PCB-077, PCB-081, PCB-084)',
            'reference': 'R_0603 group',
            'bom_value': '60R / 5K / 700R',
            'other_source': 'BOM URLs point to 60.4R / 5.1K / 620R',
            'resolution': 'Kept BOM Value 60R / 5K / 700R; left ambiguous MPNs empty for 5K/700R',
        },
        {
            'type': 'BOM/Schematic vs GLB Quantity Mismatches',
            'reference': 'D_SOD-882, C_1206, BZT52C15_RHG (D5)',
            'bom_value': 'PESD3V3S1UL QTY=1; C_1206 QTY=6; BZT52C15_RHG QTY=1',
            'other_source': 'GLB has 3 D_SOD-882 (C238, C243, C245), 7 C_1206 (incl C155), and 0 SOD-123 (D5 missing from STEP/GLB)',
            'resolution': 'Mapped C238->D8; left C243, C245, C155 flagged in report',
        },
        {
            'type': 'Existing build_assembly_data.py Side Classification Bug (C070, C093)',
            'reference': 'J18 (C070), C093',
            'bom_value': 'Top side in GLB (z=[1.49, 7.10] mm)',
            'other_source': 'Existing parts.json / assembly-steps.json put C070 and C093 in Step 1 (bottom) because build_assembly_data.py ignored GLB node rotations',
            'resolution': 'Preserved step order per scope rule; placed pads on actual GLB top surface in pads.json and flagged in report',
        },
        {
            'type': 'Missing KiCad Designator Column & Missing .kicad_pcb',
            'reference': '180+ passives / 14 multi-instance connectors/LEDs',
            'bom_value': 'DAQ board BOM Col B (PCB designation) is completely empty',
            'other_source': '.kicad_pcb and .kicad_sch files are not present in project or uploads',
            'resolution': 'Left unresolvable references/values empty instead of inventing values',
        },
    ]

    report = {
        'workbook_sheets': sheet_names,
        'bom_sheet': 'DAQ board BOM',
        'bom_columns_mapped': {
            'A (Item ID)': 'Internal BOM line ID (PCB-001..PCB-105)',
            'B (PCB designation)': 'Expected reference designator — EMPTY in all 105 rows',
            'C (Component)': 'description',
            'D (Value)': 'value',
            'E (Package Name)': 'KiCad footprint string (mapped to readable footprint)',
            'F (Manufacturer)': 'manufacturer (supplemented from Procurement Tracker where unambiguous)',
            'G (Manufacturer Part #)': 'mpn (supplemented from Procurement Tracker where unambiguous)',
            'J (QTY)': 'quantity',
        },
        'ambiguous_columns': [
            'B (PCB designation): empty in all rows',
            'H (Supplier): mixes vendor names (Mouser, Sunrom Electroncis) with Robu product URLs',
            'P (Substitution Part): occasionally holds primary Robu product URLs (PCB-094, PCB-100)',
            'C (Component): sometimes holds package/dielectric (e.g. X7R, SOT-23, Do-214) rather than description',
        ],
        'summary': {
            'total_glb_parts': len(new_parts),
            'resolved_real_references': len(resolved_ids),
            'newly_resolved_from_fallback': len(fixed_from_fallback_ids),
            'corrected_wrong_mappings': len(fixed_wrong_mapping),
            'unresolved_remaining': len(unresolved_ids),
            'all_parts_marked_approximate_pads': len(new_parts),
            'pad_alignment_good': good_align,
            'pad_alignment_poor': len(poor_align),
        },
        'newly_resolved_from_fallback': fixed_from_fallback_ids,
        'corrected_wrong_mappings': fixed_wrong_mapping,
        'bom_vs_kicad_step_conflicts': conflicts,
        'unresolved_parts': unresolved_ids,
        'pad_alignment_poor_matches': poor_align,
    }

    part_map_payload = {
        'version': '2.0',
        'board': 'Thrust bed DAQ 20kg F407 (20Kg_DAQ_V1)',
        'mappings': new_part_map,
    }

    # Build strict Atomberg BOM table directly from 'DAQ board BOM' sheet in Atomberg - TBD-20KG-R1.xlsx
    refs_by_bom_id = {}
    for cid, (ref, bom_id, *_rest) in VERIFIED_COMPONENTS.items():
        refs_by_bom_id.setdefault(bom_id, []).append(ref)
    for cid, (group_ref, bom_id, *_rest) in AMBIGUOUS_GROUPS.items():
        if bom_id:
            refs_by_bom_id.setdefault(bom_id, []).append(group_ref)

    atomberg_bom = []
    for item_id in sorted(bom_by_id.keys()):
        b = bom_by_id[item_id]
        wb_mpn, wb_mfr = WORKBOOK_MPN_BY_PCB_ID.get(item_id, ('', ''))
        pkg_raw = b.get('package_name', '')
        pkg_short = pkg_raw.split(':')[-1] if ':' in pkg_raw else pkg_raw
        atomberg_bom.append({
            'item_id': item_id,
            'pcb_designation': b.get('pcb_designation', ''),
            'component': b.get('component', ''),
            'value': b.get('value', ''),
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

    print('=== BUILD SEMANTIC & PADS COMPLETE ===')
    print(json.dumps(report['summary'], indent=2))
    print(f'Poor pad alignment count: {len(poor_align)}')
    for pa in poor_align:
        print('  POOR:', pa['id'], pa['reference'], pa['raw_fp'], f"err={pa['max_error_mm']}mm")


if __name__ == '__main__':
    main()
