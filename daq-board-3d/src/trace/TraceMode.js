/**
 * TraceMode.js
 * 
 * Main orchestrator for PCB Trace Mode.
 * Coordinates LayerManager, DrawingEngine, NetManager, TracePanel,
 * and smooth camera helpers (Top / Bottom orthogonal snaps).
 * 
 * Manages active/inactive lifecycle:
 * - Dormant on initial boot (no layers visible, panel closed, pointer listeners removed).
 * - Full activation on user click of "Trace Mode" button.
 * - Clean deactivation with preserved trace memory on close.
 */

import * as THREE from 'three';
import { LayerManager } from './LayerManager.js';
import { DrawingEngine } from './DrawingEngine.js';
import { NetManager } from './NetManager.js';
import { TracePanel } from './TracePanel.js';

export class TraceMode {
  constructor({ scene, camera, renderer, controls, pcbNode, stage, container }) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.controls = controls;
    this.pcbNode = pcbNode;
    this.stage = stage;
    this.container = container;

    this.isActive = false;

    // 1. Layer Manager (starts with traceGroup.visible = false)
    this.layerManager = new LayerManager(this.scene, this.pcbNode);
    this.layerManager.setVisible(false);

    // 2. Net Manager
    this.netManager = new NetManager();

    // 3. Drawing Engine (starts disabled with 0 event listeners on canvas)
    this.drawingEngine = new DrawingEngine(
      this.renderer.domElement,
      this.camera,
      this.layerManager,
      this.controls
    );
    this.drawingEngine.disable();

    // 4. Camera Snapping Helper
    this.cameraController = {
      snapTop: () => this.snapToTopView(),
      snapBottom: () => this.snapToBottomView()
    };

    // 5. On-screen floating HUD hint line (hidden on boot)
    this.hintEl = this.createFloatingHint();

    // 6. Trace Side Panel (starts closed)
    this.panel = new TracePanel(
      this.container,
      this.layerManager,
      this.drawingEngine,
      this.netManager,
      this.cameraController
    );
    this.panel.close();

    // Update floating hint whenever tool / layer / net changes
    this.drawingEngine.setOnChange((state) => {
      this.panel.updateToolUI();
      this.updateHintText(state);
    });

    // Listen for panel close button click to sync state
    window.addEventListener('trace-panel-closed', () => {
      this.disable();
    });
  }

  setStage(stage, dataManager) {
    this.stage = stage;
    this.drawingEngine.setStage(stage, dataManager);
  }

  setPcbNode(node) {
    this.pcbNode = node;
    this.layerManager.setPcbNode(node);
  }

  createFloatingHint() {
    const el = document.createElement('div');
    el.className = 'trace-floating-hint';
    el.id = 'traceFloatingHint';
    el.style.display = 'none';
    el.innerHTML = `
      <svg class="hint-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="3 17 8 12 13 12 17 7 21 7"/>
        <circle cx="3" cy="17" r="1.5" fill="currentColor"/>
        <circle cx="21" cy="7" r="1.5" fill="currentColor"/>
      </svg>
      <span class="hint-text" id="traceHintText">Top · Pen (6px) · [P/E/1/2/Z]</span>
    `;
    this.container.appendChild(el);
    return el;
  }

  updateHintText(state) {
    const textEl = document.getElementById('traceHintText');
    if (!textEl) return;
    const layer = this.layerManager.getActiveLayer();
    const side = layer ? (layer.side === 'top' ? 'Top' : 'Bottom') : 'Top';
    const tool = state.tool === 'pen' ? `Pen (${state.brushSize}px)` : 'Erase';
    const net = state.activeNet ? (state.activeNet.name.split(' ')[0] || state.activeNet.name) : 'No Net';

    // Shortened status line format per user specification
    textEl.textContent = `${side} · ${tool} · ${net} · [P/E/1/2/Z]`;
  }

  enable() {
    if (this.isActive) return;
    this.isActive = true;

    // Show trace group meshes in 3D scene
    this.layerManager.setVisible(true);

    // Open side panel
    this.panel.open();

    // Enable drawing raycaster and listeners
    this.drawingEngine.enable();

    // Show HUD hint
    this.hintEl.style.display = 'flex';
    this.updateHintText({
      tool: this.drawingEngine.tool,
      brushSize: this.drawingEngine.brushSize,
      activeNet: this.netManager.getActiveNet()
    });

    // Default snap to top perpendicular view for accurate tracing
    this.snapToTopView();

    window.dispatchEvent(new CustomEvent('trace-mode-activated'));
  }

  disable() {
    if (!this.isActive) return;
    this.isActive = false;

    // Hide trace meshes from 3D view
    this.layerManager.setVisible(false);

    // Close panel
    this.panel.close();

    // Detach all drawing pointer listeners and ensure OrbitControls is enabled
    this.drawingEngine.disable();
    if (this.controls) this.controls.enabled = true;

    // Hide HUD hint
    this.hintEl.style.display = 'none';

    window.dispatchEvent(new CustomEvent('trace-mode-deactivated'));
  }

  toggle() {
    this.isActive ? this.disable() : this.enable();
    return this.isActive;
  }

  /**
   * Smoothly animates camera to perpendicular top-down view (ortho-style)
   */
  snapToTopView() {
    this.layerManager.setActiveLayer('top');
    this.layerManager.setViewMode('top');
    this.panel.updateLayerStateUI();

    // Board normal is world +Y
    const targetLookAt = new THREE.Vector3(0, 0, 0);
    const targetEye = new THREE.Vector3(0, 2.2, 0.001); // 0.001 slight offset to keep up vector defined

    this.animateCamera(targetLookAt, targetEye);
  }

  /**
   * Smoothly animates camera to perpendicular bottom-up view
   */
  snapToBottomView() {
    this.layerManager.setActiveLayer('bottom');
    this.layerManager.setViewMode('bottom');
    this.panel.updateLayerStateUI();

    // Looking from underneath (-Y)
    const targetLookAt = new THREE.Vector3(0, 0, 0);
    const targetEye = new THREE.Vector3(0, -2.2, 0.001);

    this.animateCamera(targetLookAt, targetEye);
  }

  animateCamera(targetLookAt, targetEye) {
    window.dispatchEvent(new CustomEvent('trace-camera-snap', {
      detail: { lookAt: targetLookAt, eye: targetEye }
    }));
  }

  dispose() {
    this.disable();
    this.layerManager?.dispose?.();
  }
}
