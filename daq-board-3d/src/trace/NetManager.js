/**
 * NetManager.js
 * 
 * Electrical Netlist & Signal Tagging Manager.
 * Allows engineers to organize reverse-engineered PCB traces into distinct
 * named signal nets (GND, 3V3, 5V, SPI_CLK, ETH_TX, etc.) with custom colors
 * and visibility toggles.
 */

export class NetManager {
  constructor() {
    this.nets = new Map();
    this.activeNetId = null;
    this.onChangeCallback = null;

    // Default industrial DAQ nets
    this.initDefaultNets();
  }

  initDefaultNets() {
    this.addNet({ id: 'gnd', name: 'GND (Ground)', color: '#3b82f6', visible: true }); // Blue
    this.addNet({ id: '3v3', name: '+3.3V (Digital/MCU)', color: '#ef4444', visible: true }); // Red
    this.addNet({ id: '5v', name: '+5V (Analog VDD)', color: '#f59e0b', visible: true }); // Amber
    this.addNet({ id: 'signal', name: 'Sensor / AFE Signal', color: '#10b981', visible: true }); // Green
    this.addNet({ id: 'eth', name: 'Ethernet TX/RX', color: '#8b5cf6', visible: true }); // Purple
    this.activeNetId = 'gnd';
  }

  addNet(config) {
    const { id, name, color = '#f97316', visible = true } = config;
    const netId = id || `net_${Date.now()}`;
    const net = { id: netId, name, color, visible };
    this.nets.set(netId, net);
    this.notifyChange();
    return net;
  }

  removeNet(netId) {
    if (this.nets.has(netId)) {
      this.nets.delete(netId);
      if (this.activeNetId === netId) {
        const first = this.nets.keys().next().value;
        this.activeNetId = first || null;
      }
      this.notifyChange();
    }
  }

  getNet(netId) {
    return this.nets.get(netId);
  }

  getActiveNet() {
    return this.nets.get(this.activeNetId) || null;
  }

  setActiveNet(netId) {
    if (this.nets.has(netId) || netId === null) {
      this.activeNetId = netId;
      this.notifyChange();
    }
  }

  setNetColor(netId, color) {
    const net = this.nets.get(netId);
    if (net) {
      net.color = color;
      this.notifyChange();
    }
  }

  setNetVisibility(netId, visible) {
    const net = this.nets.get(netId);
    if (net) {
      net.visible = visible;
      this.notifyChange();
    }
  }

  getAllNets() {
    return Array.from(this.nets.values());
  }

  setOnChange(cb) {
    this.onChangeCallback = cb;
  }

  notifyChange() {
    if (this.onChangeCallback) {
      this.onChangeCallback(this.getAllNets(), this.getActiveNet());
    }
  }

  toJSON() {
    return {
      activeNetId: this.activeNetId,
      nets: Array.from(this.nets.values())
    };
  }

  fromJSON(data) {
    if (!data || !Array.isArray(data.nets)) return;
    this.nets.clear();
    data.nets.forEach((n) => this.nets.set(n.id, n));
    this.activeNetId = data.activeNetId || (data.nets[0] ? data.nets[0].id : null);
    this.notifyChange();
  }
}
