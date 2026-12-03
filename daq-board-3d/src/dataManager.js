/**
 * dataManager.js
 * 
 * Central engineering data manager for the 20Kg DAQ Board.
 * Manages verified schematic parts list, netlist, 3D part mapping,
 * localStorage persistence, export/import, and route validation.
 */

export class DataManager {
  constructor() {
    this.parts = [];
    this.netlist = { rails: [], signalGroups: [] };
    this.assemblyData = { metadata: {}, steps: [] };
    this.partMap = {}; // compId (e.g. C159) -> ref (e.g. U1)
    this.defaultPartMap = {};
    this.solderGuides = {};
    this.processProfile = {};
    this.padsData = { byId: {}, byRef: {}, metadata: {} };
    this.atombergBom = [];
    this.isLoaded = false;
    this.listeners = new Set();
  }

  async init() {
    try {
      const [partsRes, netlistRes, mapRes, stepsRes, guidesRes, profileRes, padsRes, bomRes] = await Promise.all([
        fetch('/data/parts.json'),
        fetch('/data/netlist.json'),
        fetch('/data/part-map.json'),
        fetch('/data/assembly-steps.json'),
        fetch('/data/solder-guides.json').catch(() => null),
        fetch('/data/process-profile.json').catch(() => null),
        fetch('/data/pads.json').catch(() => null),
        fetch('/data/atomberg-bom.json').catch(() => null)
      ]);

      if (partsRes.ok) this.parts = await partsRes.json();
      if (netlistRes.ok) this.netlist = await netlistRes.json();
      if (mapRes.ok) {
        const mapData = await mapRes.json();
        this.defaultPartMap = mapData.mappings || {};
      }
      if (stepsRes.ok) {
        this.assemblyData = await stepsRes.json();
      }
      if (guidesRes && guidesRes.ok) {
        try {
          this.solderGuides = await guidesRes.json();
        } catch {
          this.solderGuides = {};
        }
      }
      if (profileRes && profileRes.ok) {
        try {
          this.processProfile = await profileRes.json();
        } catch {
          this.processProfile = {};
        }
      }
      if (padsRes && padsRes.ok) {
        try {
          this.padsData = await padsRes.json();
        } catch {
          this.padsData = { byId: {}, byRef: {}, metadata: {} };
        }
      }
      if (bomRes && bomRes.ok) {
        try {
          this.atombergBom = await bomRes.json();
        } catch {
          this.atombergBom = [];
        }
      }

      // Load user mappings from localStorage if present, else use default
      const saved = localStorage.getItem('daq_part_map_v1');
      if (saved) {
        try {
          this.partMap = { ...this.defaultPartMap, ...JSON.parse(saved) };
        } catch {
          this.partMap = { ...this.defaultPartMap };
        }
      } else {
        this.partMap = { ...this.defaultPartMap };
      }

      this.isLoaded = true;
      this.notify();
      return true;
    } catch (err) {
      console.error('Failed to load data files:', err);
      return false;
    }
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    this.listeners.forEach((fn) => fn(this));
  }

  // ─── Part Mapping ─────────────────────────────────────────────────────────
  setMapping(compId, ref) {
    if (!compId) return;
    if (ref) {
      this.partMap[compId] = ref;
    } else {
      delete this.partMap[compId];
    }
    this.persist();
    this.notify();
  }

  removeMapping(compId) {
    if (this.partMap[compId]) {
      delete this.partMap[compId];
      this.persist();
      this.notify();
    }
  }

  resetMappings() {
    this.partMap = { ...this.defaultPartMap };
    this.persist();
    this.notify();
  }

  persist() {
    try {
      localStorage.setItem('daq_part_map_v1', JSON.stringify(this.partMap));
    } catch (e) {
      console.warn('LocalStorage save failed:', e);
    }
  }

  exportMappingJSON() {
    const payload = {
      version: '1.0',
      board: 'Thrust bed DAQ 20kg F407 (KiCad 9.0.4)',
      exportedAt: new Date().toISOString(),
      mappings: this.partMap
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DAQ_Part_Map_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  importMappingJSON(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const parsed = JSON.parse(e.target.result);
          if (parsed && typeof parsed.mappings === 'object') {
            this.partMap = { ...this.partMap, ...parsed.mappings };
            this.persist();
            this.notify();
            resolve(true);
          } else {
            reject(new Error('Invalid format: missing mappings object'));
          }
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = reject;
      reader.readAsText(file);
    });
  }

  // ─── Query Helpers ────────────────────────────────────────────────────────
  getPartByRef(ref) {
    if (!ref) return null;
    const rLow = String(ref).toLowerCase();
    return this.parts.find((p) => (p.reference || '').toLowerCase() === rLow) || null;
  }

  getRefForCompId(compId) {
    return this.partMap[compId] || null;
  }

  getCompIdForRef(ref) {
    for (const [compId, r] of Object.entries(this.partMap)) {
      if (r.toLowerCase() === ref.toLowerCase()) return compId;
    }
    return null;
  }

  getPartForCompId(compId) {
    const ref = this.getRefForCompId(compId);
    if (!ref) return null;
    return this.getPartByRef(ref);
  }

  getPartByCompId(compId) {
    if (!compId) return null;
    return this.parts.find((p) => p.id === compId) || null;
  }

  getNetsForRef(ref) {
    if (!ref) return [];
    const connectedNets = [];
    const rLower = ref.toLowerCase();

    // Check power rails
    (this.netlist.rails || []).forEach((rail) => {
      const match = (rail.connectedParts || []).some((cp) => cp.reference.toLowerCase() === rLower);
      if (match) {
        connectedNets.push({
          net: rail.net,
          category: rail.category || 'Power',
          color: rail.color || '#ef4444'
        });
      }
    });

    // Check signal groups
    (this.netlist.signalGroups || []).forEach((group) => {
      (group.nets || []).forEach((sigNet) => {
        const match = (sigNet.connectedParts || []).some((cp) => cp.reference.toLowerCase() === rLower);
        if (match) {
          connectedNets.push({
            net: sigNet.net,
            category: group.category || 'Signals',
            color: '#3b82f6'
          });
        }
      });
    });

    return connectedNets;
  }

  getPartsForNet(netName) {
    if (!netName) return [];
    const nLower = netName.toLowerCase();

    // Check rails
    for (const rail of this.netlist.rails || []) {
      if (rail.net.toLowerCase() === nLower) {
        return rail.connectedParts || [];
      }
    }

    // Check signal groups
    for (const group of this.netlist.signalGroups || []) {
      for (const sigNet of group.nets || []) {
        if (sigNet.net.toLowerCase() === nLower) {
          return sigNet.connectedParts || [];
        }
      }
    }

    return [];
  }

  getAllNets() {
    const list = [];
    (this.netlist.rails || []).forEach((rail) => {
      list.push({
        net: rail.net,
        category: rail.category || 'Power',
        color: rail.color || '#ef4444',
        partsCount: (rail.connectedParts || []).length
      });
    });
    (this.netlist.signalGroups || []).forEach((group) => {
      (group.nets || []).forEach((sigNet) => {
        list.push({
          net: sigNet.net,
          category: group.category || 'Signals',
          color: '#3b82f6',
          partsCount: (sigNet.connectedParts || []).length
        });
      });
    });
    return list;
  }

  validateRoute(refA, refB, netName) {
    if (!refA || !refB) {
      return { valid: true, warning: null };
    }
    if (!netName) {
      return { valid: true, warning: 'No active net selected for route validation.' };
    }

    const netParts = this.getPartsForNet(netName).map((p) => p.reference.toLowerCase());
    const aOnNet = netParts.includes(refA.toLowerCase());
    const bOnNet = netParts.includes(refB.toLowerCase());

    if (aOnNet && bOnNet) {
      return {
        valid: true,
        message: `Verified: Both ${refA} and ${refB} belong to net ${netName}.`
      };
    }

    const unverified = [];
    if (!aOnNet) unverified.push(refA);
    if (!bOnNet) unverified.push(refB);

    return {
      valid: false,
      warning: `Net Mismatch Warning: ${unverified.join(' and ')} not listed on net ${netName} in KiCad schematic!`
    };
  }

  getMappingStats() {
    const totalSchematicParts = this.parts.length;
    const mappedRefs = new Set(Object.values(this.partMap || {}).filter(Boolean));
    const unmappedKey = this.parts.filter((p) => !mappedRefs.has(p.reference) && !this.partMap?.[p.id]);
    const mappedCount = totalSchematicParts - unmappedKey.length;

    return {
      total: totalSchematicParts,
      mapped: mappedCount,
      unmapped: unmappedKey
    };
  }

  exportPartsCSV() {
    const headers = [
      'Reference', 'Display Name', 'Type', 'Value', 'MPN', 'Manufacturer', 'Description',
      'Footprint', 'Side', 'Mount Type', 'Function', 'Pin Names', 'Schematic Sheet', 'GLB Mesh ID', 'Nets'
    ];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = this.parts.map((p) => [
      esc(p.reference || ''),
      esc(p.display_name || ''),
      esc(p.type || ''),
      esc(p.value || ''),
      esc(p.mpn || ''),
      esc(p.manufacturer || ''),
      esc(p.description || ''),
      esc(p.footprint || ''),
      esc(p.side || ''),
      esc(p.mount_type === 'through_hole' ? 'through-hole' : (p.mount_type || '')),
      esc(p.function || ''),
      esc(Array.isArray(p.pin_names) ? p.pin_names.join('; ') : ''),
      esc(p.sheet || ''),
      esc(p.id || ''),
      esc((p.nets || []).join('; '))
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Thrust_Bed_DAQ_Parts_List_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  getPadsForPart(compId, ref) {
    if (compId && this.padsData?.byId?.[compId]) {
      return this.padsData.byId[compId];
    }
    if (ref && this.padsData?.byRef?.[ref]) {
      return this.padsData.byRef[ref];
    }
    return null;
  }

  _buildDynamicSolderSteps(padInfo, baseGuide) {
    if (!padInfo || !Array.isArray(padInfo.pads) || padInfo.pads.length === 0) {
      return baseGuide?.steps || [];
    }

    const order = padInfo.solder_order || [];
    const mech = padInfo.mechanical_pads || [];
    const thermal = padInfo.thermal_pads || [];
    const sigCount = padInfo.signal_pad_count || padInfo.pad_count;
    const totalCount = padInfo.pad_count;
    const pitchStr = padInfo.pitch_mm ? `${padInfo.pitch_mm} mm pitch` : 'standard spacing';
    const specSummary = `${totalCount} ${totalCount === 1 ? 'pad' : 'pads'}, ${pitchStr}${padInfo.approximate ? ' (STEP/GLB fallback)' : ''}`;
    const steps = [];

    if (padInfo.strategy === 'two_pad' && order.length === 2) {
      steps.push(
        { step: 1, title: `Pre-tin Pad ${order[0]} (${specSummary})`, description: `Apply flux to both pads and tin anchor pad ${order[0]} lightly.`, target_pads: [order[0]] },
        { step: 2, title: `Tack Pad ${order[0]}`, description: `Align component over footprint and reflow pad ${order[0]} to lock position.`, target_pads: [order[0]] },
        { step: 3, title: `Solder Pad ${order[1]}`, description: `Heat pad ${order[1]} and terminal together, feeding solder for a clean fillet.`, target_pads: [order[1]] },
        { step: 4, title: 'Inspect Both Fillets', description: 'Verify flat seating and bright concave solder fillets on pads 1 and 2.', target_pads: [order[0], order[1]] }
      );
    } else if (padInfo.strategy === 'connector_mech_first') {
      const sigOrder = order.filter((n) => !mech.includes(n));
      steps.push(
        { step: 1, title: `Seat Connector (${specSummary})`, description: 'Align connector housing flush against PCB pads and keying edge.', target_pads: mech.slice(0, 1) },
        { step: 2, title: `Solder Mechanical Tabs (${mech.join(', ')})`, description: `Solder mechanical/shield pads (${mech.join(', ')}) first to anchor connector firmly.`, target_pads: mech },
        { step: 3, title: `Solder Signal Pins (${sigOrder[0]}–${sigOrder[sigOrder.length - 1]})`, description: `Solder ${sigCount} signal pins sequentially in order: ${sigOrder.join(', ')}.`, target_pads: sigOrder },
        { step: 4, title: 'Inspect Tabs & Signal Joints', description: `${padInfo.solder_from_opposite_side ? 'Soldered from opposite side: verify full barrel fill and flush seating.' : 'Verify tab strain relief and clean wetting on all signal pins.'}`, target_pads: order }
      );
    } else if (padInfo.strategy === 'ic_tack_opposite_then_edges') {
      const tackA = order[0];
      const tackB = order[1];
      const rest = order.slice(2);
      steps.push(
        { step: 1, title: `Align Package (${specSummary})`, description: `Align Pin 1 mark and all ${sigCount} peripheral leads over pads.`, target_pads: [tackA] },
        { step: 2, title: `Tack Opposite Corners (Pin ${tackA} & Pin ${tackB})`, description: `Tack Pin ${tackA}, verify registration, then tack opposite corner Pin ${tackB}.`, target_pads: [tackA, tackB] },
        { step: 3, title: 'Solder Remaining Edge Leads', description: `Solder remaining ${rest.length} leads edge by edge in sequence (${rest.slice(0, 4).join(', ')}${rest.length > 4 ? '…' : ''}).`, target_pads: rest },
        { step: 4, title: 'Inspect Leads & Clear Bridges', description: 'Check every lead under magnification for full heel/toe wetting and zero bridges.', target_pads: order }
      );
    } else if (padInfo.solder_from_opposite_side) {
      steps.push(
        { step: 1, title: `Insert & Seat (${specSummary})`, description: 'Insert through-hole leads through plated holes and seat flush on component side.', target_pads: order.slice(0, 1) },
        { step: 2, title: `Solder from Opposite Side (${order.join(', ')})`, description: `Flip board and solder pin by pin from the opposite side in order: ${order.join(', ')}.`, target_pads: order },
        { step: 3, title: 'Inspect Barrel Fill', description: 'Verify 360-degree wetting and top-side capillary fill on every plated hole.', target_pads: order }
      );
    } else {
      steps.push(
        { step: 1, title: `Align Component (${specSummary})`, description: 'Align Pin 1 and leads cleanly over PCB pads.', target_pads: order.slice(0, 1) },
        { step: 2, title: `Solder Pins (${order.join(', ')})`, description: `Solder pins sequentially in order: ${order.join(', ')}.`, target_pads: order },
        { step: 3, title: 'Inspect Solder Fillets', description: 'Verify clean, bright fillets on all soldered pads.', target_pads: order }
      );
    }

    if (thermal.length > 0) {
      steps.push({
        step: steps.length + 1,
        title: `Thermal / Exposed Pad (${thermal.join(', ')})`,
        description: 'This pad needs solder paste or hot air reflow (do not use hand iron directly).',
        target_pads: thermal,
        is_thermal_note: true
      });
    }

    return steps;
  }

  getSolderGuideForPart(partMeta) {
    if (!partMeta) return null;
    const cat = partMeta.category || '';
    const fp = (partMeta.raw_fp || partMeta.footprint || '').toUpperCase();
    const mt = (partMeta.mount_type || '').toLowerCase();
    const cats = this.solderGuides?.categories || {};

    let guideKey = 'smd_chip_passives';

    if (mt === 'through_hole') {
      if (fp.includes('XT60') || fp.includes('RJ45') || fp.includes('HR911105A') || fp.includes('BUZZER') || fp.includes('BARREL') || cat === 'Buzzer') {
        guideKey = 'th_large';
      } else {
        guideKey = 'th_small';
      }
    } else {
      if (fp.includes('LQFP') || fp.includes('QFP') || fp.includes('QFN') || fp.includes('LM76003') || fp.includes('W5500')) {
        guideKey = 'fine_pitch_ic';
      } else if (cat === 'Connectors' || fp.includes('PH-SM4') || fp.includes('USB')) {
        guideKey = 'smd_connector';
      } else if (cat === 'Oscillators' || fp.includes('CRYSTAL') || fp.includes('3225') || fp.includes('LED')) {
        guideKey = 'test_points_leds_crystals';
      } else if (
        fp.includes('SOT') ||
        fp.includes('SOIC') ||
        fp.includes('SOP') ||
        fp.includes('SOD') ||
        fp.includes('MSOP') ||
        fp.includes('HX711') ||
        fp.includes('TLV9062') ||
        fp.includes('AP2114') ||
        fp.includes('IRF4905') ||
        cat === 'Transistors' ||
        cat === 'Diodes' ||
        cat === 'Integrated Circuits'
      ) {
        guideKey = 'smd_small_pin_ic';
      } else {
        guideKey = 'smd_chip_passives';
      }
    }

    const baseGuide = cats[guideKey] || cats['smd_chip_passives'] || {};
    const padInfo = this.getPadsForPart(partMeta.id, partMeta.reference);
    const dynamicSteps = this._buildDynamicSolderSteps(padInfo, baseGuide);

    const beforeStart = [...(baseGuide.before_start || [])];
    if (padInfo?.solder_from_opposite_side) {
      beforeStart.push('Through-hole component: solder pins from the opposite side of the PCB.');
    }
    if (padInfo?.has_thermal_pad) {
      beforeStart.push('Thermal / exposed pad present: this pad needs paste or hot air.');
    }

    const guide = {
      ...baseGuide,
      before_start: beforeStart,
      steps: dynamicSteps
    };

    return {
      categoryKey: guideKey,
      guide,
      padInfo,
      processProfile: this.processProfile || {}
    };
  }
}

export const dataManager = new DataManager();
