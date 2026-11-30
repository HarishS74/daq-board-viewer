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
    this.isLoaded = false;
    this.listeners = new Set();
  }

  async init() {
    try {
      const [partsRes, netlistRes, mapRes, stepsRes, guidesRes, profileRes] = await Promise.all([
        fetch('/data/parts.json'),
        fetch('/data/netlist.json'),
        fetch('/data/part-map.json'),
        fetch('/data/assembly-steps.json'),
        fetch('/data/solder-guides.json').catch(() => null),
        fetch('/data/process-profile.json').catch(() => null)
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
    return this.parts.find((p) => p.reference.toLowerCase() === ref.toLowerCase()) || null;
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
    const mappedRefs = new Set(Object.values(this.partMap));
    const mappedCount = mappedRefs.size;

    const unmappedKey = this.parts.filter((p) => !mappedRefs.has(p.reference));
    return {
      total: totalSchematicParts,
      mapped: mappedCount,
      unmapped: unmappedKey
    };
  }

  exportPartsCSV() {
    const headers = ['Reference', 'Part Name', 'Package', 'Function', 'Schematic Sheet'];
    const rows = this.parts.map((p) => [
      `"${p.reference}"`,
      `"${p.name || ''}"`,
      `"${p.package || ''}"`,
      `"${p.function || ''}"`,
      `"${p.sheet || ''}"`
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Thrust_Bed_DAQ_Parts_List_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  getSolderGuideForPart(partMeta) {
    if (!partMeta) return null;
    const cat = partMeta.category || '';
    const fp = (partMeta.footprint || '').toUpperCase();
    const mt = (partMeta.mount_type || '').toLowerCase();
    const cats = this.solderGuides?.categories || {};

    let guideKey = 'smd_chip_passives';

    if (mt === 'through_hole') {
      if (fp.includes('XT60') || fp.includes('RJ45') || fp.includes('BUZZER') || fp.includes('BARREL') || cat === 'Buzzer') {
        guideKey = 'th_large';
      } else {
        guideKey = 'th_small';
      }
    } else {
      // Surface mount
      if (fp.includes('LQFP') || fp.includes('QFP') || fp.includes('QFN')) {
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
        cat === 'Transistors' ||
        cat === 'Diodes' ||
        cat === 'Integrated Circuits'
      ) {
        guideKey = 'smd_small_pin_ic';
      } else {
        guideKey = 'smd_chip_passives';
      }
    }

    const guide = cats[guideKey] || cats['smd_chip_passives'] || null;
    return {
      categoryKey: guideKey,
      guide,
      processProfile: this.processProfile || {}
    };
  }
}

export const dataManager = new DataManager();
