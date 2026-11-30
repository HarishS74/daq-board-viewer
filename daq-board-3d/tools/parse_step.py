import re
import sys
import os

step_path = '20Kg_DAQ_V1 1.STEP'
if not os.path.exists(step_path):
    step_path = os.path.join(os.path.dirname(__file__), '..', '20Kg_DAQ_V1 1.STEP')

print("Reading STEP file...")
with open(step_path, 'r', encoding='utf-8', errors='ignore') as f:
    text = f.read()

print(f"STEP file size: {len(text)} chars")

products = re.findall(r"PRODUCT\s*\(\s*'([^']*)'\s*,\s*'([^']*)'", text)
print(f"Total PRODUCT entries: {len(products)}")
for i, p in enumerate(products[:40]):
    print(f"  [{i}] {p}")

# Also search for NEXT_ASSEMBLY_USAGE_OCCURRENCE or SHAPE_REPRESENTATION_RELATIONSHIP
nauo = re.findall(r"NEXT_ASSEMBLY_USAGE_OCCURRENCE\s*\(\s*'([^']*)'\s*,\s*'([^']*)'", text)
print(f"Total NAUO entries: {len(nauo)}")
for i, n in enumerate(nauo[:40]):
    print(f"  NAUO [{i}] {n}")

# Let's inspect NAUO definitions and transforms
# Format: #id = NEXT_ASSEMBLY_USAGE_OCCURRENCE ( 'name', 'desc', #relating, #related, $ ) ;
# and CONTEXT_DEPENDENT_SHAPE_REPRESENTATION or ITEM_DEFINED_TRANSFORMATION

nauo_lines = re.findall(r"(#\d+\s*=\s*NEXT_ASSEMBLY_USAGE_OCCURRENCE\s*\([^;]+;)", text)
print(f"Found {len(nauo_lines)} NAUO lines.")
for line in nauo_lines[:15]:
    print(" ", line)

# Look for CONTEXT_DEPENDENT_SHAPE_REPRESENTATION
cdsr_lines = re.findall(r"(#\d+\s*=\s*CONTEXT_DEPENDENT_SHAPE_REPRESENTATION\s*\([^;]+;)", text)
print(f"Found {len(cdsr_lines)} CDSR lines.")
for line in cdsr_lines[:10]:
    print(" ", line)

# Look for ITEM_DEFINED_TRANSFORMATION
idt_lines = re.findall(r"(#\d+\s*=\s*ITEM_DEFINED_TRANSFORMATION\s*\([^;]+;)", text)
print(f"Found {len(idt_lines)} IDT lines.")
for line in idt_lines[:10]:
    print(" ", line)

