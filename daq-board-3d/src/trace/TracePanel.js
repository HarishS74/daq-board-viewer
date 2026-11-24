/**
 * TracePanel.js
 * 
 * Clean, modern light-theme PCB Tracer side panel.
 * Features 4 primary action buttons:
 *   1. Map Parts (opens 3D Part Mapping Tool)
 *   2. Draw Route (pen tool with schematic net validation)
 *   3. Erase (eraser tool)
 *   4. Export (PNG / Save Session / Load Session)
 * Compact essential controls:
 *   - Face switch: Top | Bottom | Both
 *   - Opacity slider (with current % shown)
 *   - Net dropdown selector
 * Net Explorer:
 *   - Category pills: All, Power, Load Cell, Ethernet, CAN, MCU/USB
 *   - 3D highlighting of parts on net + connected parts listing
 * Advanced Accordion (collapsed by default):
 *   - Reference image upload (PNG/JPG/WebP, drag & drop, sample load, remove image)
 *   - Ortho Top / Ortho Bottom camera snaps
 *   - Flip Horizontal & Grayscale toggles
 *   - Fine alignment nudge, scale, rotation
 *   - Stroke width, Undo / Redo / Clear Layer
 *   - Custom net addition & visibility toggles
 */

import { dataManager } from '../dataManager.js';

export class TracePanel {
  constructor(container, layerManager, drawingEngine, netManager, cameraController) {
    this.container = container;
    this.layerManager = layerManager;
    this.drawingEngine = drawingEngine;
    this.netManager = netManager;
    this.cameraController = cameraController;

    this.isOpen = false;
    this.panelEl = null;
    this.activeNetCategory = 'all';

    this.render();
    this.bindEvents();

    this.drawingEngine.setOnChange(() => this.updateToolUI());
    this.netManager.setOnChange(() => {
      this.updateNetUI();
      this.renderNetExplorer();
    });

    dataManager.onChange(() => {
      this.updateMapStatsBadge();
      this.populateNetDropdownFromDataManager();
      this.renderNetExplorer();
    });
  }

  render() {
    this.panelEl = document.createElement('div');
    this.panelEl.className = 'trace-panel-card';
    this.panelEl.id = 'tracePanelCard';
    this.panelEl.innerHTML = `
      <!-- Header -->
      <div class="tp-header">
        <div class="tp-title-group">
          <!-- Clean PCB Route Line Icon (No Dollar Sign) -->
          <svg class="tp-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 17 8 12 13 12 17 7 21 7"/>
            <circle cx="3" cy="17" r="1.5" fill="currentColor"/>
            <circle cx="21" cy="7" r="1.5" fill="currentColor"/>
          </svg>
          <span class="tp-title">PCB TRACER</span>
        </div>
        <button class="tp-close-btn" id="tpClose" type="button" title="Close Trace Mode [Esc]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>

      <div class="tp-content">
        <!-- ── 4 PRIMARY ACTION BUTTONS (2x2 Grid) ── -->
        <div class="tp-action-grid">
          <!-- 1. Map Parts Button -->
          <button class="tp-action-card" id="tpBtnMapParts" type="button" title="Map 3D components to verified KiCad schematic references">
            <svg class="tp-card-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="2" width="20" height="20" rx="4"/>
              <circle cx="8" cy="8" r="2"/>
              <path d="M16 8h.01M8 16h8M16 12h.01M12 8h.01M12 16h.01"/>
            </svg>
            <span class="tp-card-label">Map Parts</span>
            <span class="tp-card-badge" id="tpMapStatsBadge">Map Tool</span>
          </button>

          <!-- 2. Draw Route Button -->
          <button class="tp-action-card active" id="tpToolDraw" type="button" title="Draw Route with schematic net validation [Shortcut: P]">
            <svg class="tp-card-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>
            </svg>
            <span class="tp-card-label">Draw Route</span>
            <span class="tp-card-badge">Pen (P)</span>
          </button>

          <!-- 3. Erase Button -->
          <button class="tp-action-card" id="tpToolErase" type="button" title="Erase Route [Shortcut: E]">
            <svg class="tp-card-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/>
              <path d="M22 21H7"/>
              <path d="m5 11 9 9"/>
            </svg>
            <span class="tp-card-label">Erase</span>
            <span class="tp-card-badge">Eraser (E)</span>
          </button>

          <!-- 4. Export Menu Button -->
          <div class="tp-export-dropdown-wrap">
            <button class="tp-action-card" id="tpBtnExportMenu" type="button" title="Export traces or session">
              <svg class="tp-card-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
              <span class="tp-card-label">Export</span>
              <span class="tp-card-badge">PNG / JSON ▾</span>
            </button>
            <div class="tp-export-menu" id="tpExportMenu">
              <button class="tp-menu-item" id="tpExportPng" type="button">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                <span>Export Layer (PNG)</span>
              </button>
              <button class="tp-menu-item" id="tpSaveJson" type="button">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                <span>Save Session (JSON)</span>
              </button>
              <label class="tp-menu-item" style="cursor:pointer">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                <span>Load Session (JSON)</span>
                <input type="file" id="tpLoadJsonInput" accept=".json" style="display:none">
              </label>
            </div>
          </div>
        </div>

        <!-- ── DIRECT COMPACT CONTROLS ── -->
        <div class="tp-quick-controls">
          <!-- 1. Segmented Switch: Top | Bottom | Both -->
          <div class="tp-control-row">
            <span class="tp-label">Face</span>
            <div class="tp-segmented-switch" id="tpSideSwitch">
              <button class="tp-segment active" data-side="top" type="button" title="Top Face [Shortcut: 1]">Top</button>
              <button class="tp-segment" data-side="bottom" type="button" title="Bottom Face [Shortcut: 2]">Bottom</button>
              <button class="tp-segment" data-side="both" type="button" title="Overlay Both [Shortcut: 3]">Both</button>
            </div>
          </div>

          <!-- 2. Opacity Slider -->
          <div class="tp-control-row">
            <div class="tp-label-with-val">
              <span class="tp-label">Opacity</span>
              <span class="tp-val" id="tpOpacityVal">85%</span>
            </div>
            <input type="range" class="tp-slider" id="tpOpacitySlider" min="0" max="100" value="85" title="Adjust reference photo opacity">
          </div>

          <!-- 3. Signal Net Dropdown -->
          <div class="tp-control-row">
            <span class="tp-label">Net</span>
            <div class="tp-select-wrap">
              <span class="tp-net-indicator" id="tpNetIndicator" style="background:#ef4444"></span>
              <select class="tp-select" id="tpNetSelect" title="Select active electrical net for routing">
                <!-- Populated dynamically from DataManager -->
              </select>
            </div>
          </div>
        </div>

        <!-- ── NET EXPLORER SECTION ── -->
        <div class="tp-net-explorer" id="tpNetExplorer">
          <div class="tp-section-heading">NET EXPLORER</div>
          <div class="tp-category-pills" id="tpNetCategoryPills">
            <button class="tp-cat-pill active" data-cat="all" type="button">All</button>
            <button class="tp-cat-pill" data-cat="Power" type="button">Power</button>
            <button class="tp-cat-pill" data-cat="Sensors" type="button">Load Cell</button>
            <button class="tp-cat-pill" data-cat="Ethernet" type="button">Ethernet</button>
            <button class="tp-cat-pill" data-cat="CAN" type="button">CAN</button>
            <button class="tp-cat-pill" data-cat="MCU / USB" type="button">MCU/USB</button>
          </div>
          <div class="tp-net-explorer-list" id="tpNetExplorerList">
            <!-- Dynamically populated net cards -->
          </div>
        </div>

        <!-- ── COLLAPSED "ADVANCED" ACCORDION ── -->
        <details class="tp-accordion" id="tpAdvancedAccordion">
          <summary class="tp-accordion-summary">
            <span>Advanced Settings</span>
            <svg class="tp-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"/>
            </svg>
          </summary>

          <div class="tp-accordion-content">
            <!-- Reference Image Import & Clear -->
            <div class="tp-acc-section">
              <span class="tp-acc-title">REFERENCE PHOTO</span>
              <div class="tp-upload-card" id="tpUploadCard" title="Upload reference photo or drag file here">
                <input type="file" id="tpFileInput" accept="image/png, image/jpeg, image/webp" style="display:none">
                <svg class="tp-card-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                  <circle cx="8.5" cy="8.5" r="1.5"/>
                  <polyline points="21 15 16 10 5 21"/>
                </svg>
                <span class="tp-card-label" style="font-size:12px">Upload Image (PNG/JPG)</span>
                <div style="display:flex; gap:10px; align-items:center; margin-top:2px;">
                  <button class="tp-sublink" id="tpLoadSample" type="button" title="Load sample board photo">Load sample</button>
                  <button class="tp-sublink" id="tpRemoveImage" type="button" style="color:#ef4444" title="Remove reference photo and return to pure 3D GLB">Remove image</button>
                </div>
              </div>
            </div>

            <!-- Camera Alignment Helpers -->
            <div class="tp-acc-section">
              <span class="tp-acc-title">CAMERA ALIGNMENT</span>
              <div class="tp-btn-group">
                <button class="tp-mini-btn" id="tpSnapTop" type="button" title="Perpendicular orthographic view of Top">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                  <span>Ortho Top</span>
                </button>
                <button class="tp-mini-btn" id="tpSnapBottom" type="button" title="Perpendicular view of Bottom">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"/><line x1="12" y1="21" x2="12" y2="9"/></svg>
                  <span>Ortho Bottom</span>
                </button>
              </div>
            </div>

            <!-- Image Filters & Toggles -->
            <div class="tp-acc-section">
              <span class="tp-acc-title">IMAGE FILTERS</span>
              <div class="tp-toggle-row">
                <span class="tp-switch-label">Flip Horizontal</span>
                <label class="tp-switch" title="Flip photo horizontally (essential for bottom layer)">
                  <input type="checkbox" id="tpFlipH">
                  <span class="tp-switch-slider"></span>
                </label>
              </div>
              <div class="tp-toggle-row">
                <span class="tp-switch-label">Grayscale Mode</span>
                <label class="tp-switch" title="Convert photo to black and white for trace contrast">
                  <input type="checkbox" id="tpGrayscale">
                  <span class="tp-switch-slider"></span>
                </label>
              </div>
            </div>

            <!-- Fine Alignment Nudge -->
            <div class="tp-acc-section">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <span class="tp-acc-title">FINE ALIGNMENT</span>
                <button class="tp-link-btn" id="tpAlignReset" type="button" title="Reset image alignment">Reset</button>
              </div>

              <div class="tp-nudge-pad">
                <button class="tp-btn-nudge" data-dir="up" title="Nudge Up">▲</button>
                <div class="tp-nudge-mid">
                  <button class="tp-btn-nudge" data-dir="left" title="Nudge Left">◀</button>
                  <button class="tp-btn-nudge" data-dir="right" title="Nudge Right">▶</button>
                </div>
                <button class="tp-btn-nudge" data-dir="down" title="Nudge Down">▼</button>
              </div>

              <div class="tp-align-readout" id="tpAlignReadout">
                Pos: <strong id="tpValOffset">0px, 0px</strong> · Scale: <strong id="tpValScale">100%</strong> · Rot: <strong id="tpValRot">0°</strong>
              </div>

              <div class="tp-btn-group" style="margin-top:4px;">
                <button class="tp-mini-btn tp-step-btn" data-step="scale-down">Scale −</button>
                <button class="tp-mini-btn tp-step-btn" data-step="scale-up">Scale +</button>
                <button class="tp-mini-btn tp-step-btn" data-step="rot-ccw">↺ Rot</button>
                <button class="tp-mini-btn tp-step-btn" data-step="rot-cw">Rot ↻</button>
              </div>
            </div>

            <!-- Stroke Tuning & History -->
            <div class="tp-acc-section">
              <span class="tp-acc-title">DRAWING ADJUSTMENTS</span>
              <div class="tp-control-row">
                <div class="tp-label-with-val">
                  <span class="tp-label">Stroke</span>
                  <span class="tp-val" id="tpBrushSizeVal">6px</span>
                </div>
                <input type="range" class="tp-slider" id="tpBrushSlider" min="1" max="36" value="6" title="Trace stroke thickness">
              </div>

              <div class="tp-btn-group">
                <button class="tp-mini-btn" id="tpUndo" type="button" title="Undo stroke [Ctrl+Z]">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
                  <span>Undo</span>
                </button>
                <button class="tp-mini-btn" id="tpRedo" type="button" title="Redo stroke [Ctrl+Y]">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
                  <span>Redo</span>
                </button>
                <button class="tp-mini-btn danger" id="tpToolClear" type="button" title="Clear all drawn lines on current layer">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                  <span>Clear</span>
                </button>
              </div>
            </div>

            <!-- Custom Net Creation -->
            <div class="tp-acc-section">
              <span class="tp-acc-title">CUSTOM SIGNAL NET</span>
              <div class="tp-net-add-row">
                <input type="text" class="tp-input" id="tpNewNetName" placeholder="Net name (e.g. SPI_CLK)" maxlength="20">
                <input type="color" class="tp-color-input" id="tpNewNetColor" value="#f97316">
                <button class="tp-btn-add" id="tpBtnAddNet" type="button">+ Add</button>
              </div>
            </div>

            <!-- Extensible Layers -->
            <div class="tp-acc-section">
              <span class="tp-acc-title">STACKUP LAYERS</span>
              <button class="tp-mini-btn" id="tpBtnAddLayer" type="button" style="width:100%">
                <span>+ Register New Layer (Inner / Gerber)</span>
              </button>
            </div>
          </div>
        </details>
      </div>
    `;

    this.container.appendChild(this.panelEl);
    this.updateMapStatsBadge();
  }

  bindEvents() {
    // Close button
    this.panelEl.querySelector('#tpClose')?.addEventListener('click', () => {
      this.close();
    });

    // 1. Map Parts Button
    this.panelEl.querySelector('#tpBtnMapParts')?.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('daq-open-part-map'));
    });

    // 2. Draw Route Tool
    const btnDraw = this.panelEl.querySelector('#tpToolDraw');
    btnDraw?.addEventListener('click', () => {
      this.drawingEngine.setTool('pen');
      this.updateToolUI();
    });

    // 3. Erase Tool
    const btnErase = this.panelEl.querySelector('#tpToolErase');
    btnErase?.addEventListener('click', () => {
      this.drawingEngine.setTool('eraser');
      this.updateToolUI();
    });

    // 4. Export Menu Toggle
    const btnExport = this.panelEl.querySelector('#tpBtnExportMenu');
    const exportMenu = this.panelEl.querySelector('#tpExportMenu');

    btnExport?.addEventListener('click', (e) => {
      e.stopPropagation();
      exportMenu.classList.toggle('show');
    });

    document.addEventListener('click', (e) => {
      if (!exportMenu.contains(e.target) && e.target !== btnExport) {
        exportMenu.classList.remove('show');
      }
    });

    // Export PNG
    this.panelEl.querySelector('#tpExportPng')?.addEventListener('click', () => {
      exportMenu.classList.remove('show');
      const dataUrl = this.layerManager.exportLayerPNG(this.layerManager.activeLayerId, false);
      if (dataUrl) {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = `PCB_Traces_${this.layerManager.activeLayerId}.png`;
        a.click();
      }
    });

    // Save Session JSON
    this.panelEl.querySelector('#tpSaveJson')?.addEventListener('click', () => {
      exportMenu.classList.remove('show');
      this.exportSessionJSON();
    });

    // Load Session JSON
    const jsonInput = this.panelEl.querySelector('#tpLoadJsonInput');
    jsonInput?.addEventListener('change', (e) => {
      exportMenu.classList.remove('show');
      if (e.target.files && e.target.files[0]) {
        this.importSessionJSON(e.target.files[0]);
      }
    });

    // Segmented Side Switch: Top | Bottom | Both
    const sideButtons = this.panelEl.querySelectorAll('#tpSideSwitch button');
    sideButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        sideButtons.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const side = btn.getAttribute('data-side');

        if (side === 'top' || side === 'bottom') {
          this.layerManager.setActiveLayer(side);
          this.layerManager.setViewMode(side);
        } else {
          this.layerManager.setViewMode('both');
        }
        this.updateLayerStateUI();
        this.drawingEngine.notifyChange();
      });
    });

    // Opacity Slider
    const opSlider = this.panelEl.querySelector('#tpOpacitySlider');
    const opVal = this.panelEl.querySelector('#tpOpacityVal');
    opSlider?.addEventListener('input', (e) => {
      const val = parseInt(e.target.value, 10);
      opVal.textContent = `${val}%`;
      this.layerManager.setLayerOpacity(this.layerManager.activeLayerId, val / 100);
    });

    // Net Selector Dropdown
    const netSelect = this.panelEl.querySelector('#tpNetSelect');
    netSelect?.addEventListener('change', (e) => {
      const netId = e.target.value;
      this.selectNet(netId);
    });

    // Net Explorer Category Filter Pills
    this.panelEl.querySelectorAll('.tp-cat-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        this.panelEl.querySelectorAll('.tp-cat-pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        this.activeNetCategory = pill.getAttribute('data-cat');
        this.renderNetExplorer();
      });
    });

    // Advanced: Upload Image Card
    const uploadCard = this.panelEl.querySelector('#tpUploadCard');
    const fileInput = this.panelEl.querySelector('#tpFileInput');

    uploadCard?.addEventListener('click', (e) => {
      if (e.target.id !== 'tpLoadSample' && e.target.id !== 'tpRemoveImage') {
        fileInput?.click();
      }
    });

    fileInput?.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        this.layerManager.loadImage(this.layerManager.activeLayerId, e.target.files[0]);
      }
    });

    // Drag & Drop on Upload Card
    uploadCard?.addEventListener('dragover', (e) => {
      e.preventDefault();
      uploadCard.classList.add('drag-active');
    });
    uploadCard?.addEventListener('dragleave', () => uploadCard.classList.remove('drag-active'));
    uploadCard?.addEventListener('drop', (e) => {
      e.preventDefault();
      uploadCard.classList.remove('drag-active');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        this.layerManager.loadImage(this.layerManager.activeLayerId, e.dataTransfer.files[0]);
      }
    });

    // Load Sample Photo (Explicit user click only - never autosaved)
    this.panelEl.querySelector('#tpLoadSample')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.layerManager.loadImage(this.layerManager.activeLayerId, '/reference_trace.jpg')
        .catch(() => this.layerManager.loadImage(this.layerManager.activeLayerId, '/schematics/sheet1_mcu.jpg'))
        .then(() => {
          this.updateLayerStateUI();
        });
    });

    // Remove Image Button
    this.panelEl.querySelector('#tpRemoveImage')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.layerManager.removeImage(this.layerManager.activeLayerId);
      this.updateLayerStateUI();
    });

    // Advanced: Camera Snaps
    this.panelEl.querySelector('#tpSnapTop')?.addEventListener('click', () => {
      this.cameraController.snapTop();
    });
    this.panelEl.querySelector('#tpSnapBottom')?.addEventListener('click', () => {
      this.cameraController.snapBottom();
    });

    // Advanced: Image Toggles
    const flipH = this.panelEl.querySelector('#tpFlipH');
    flipH?.addEventListener('change', (e) => {
      this.layerManager.updateAlignment(this.layerManager.activeLayerId, { flipH: e.target.checked });
    });

    const grayscale = this.panelEl.querySelector('#tpGrayscale');
    grayscale?.addEventListener('change', (e) => {
      this.layerManager.setLayerGrayscale(this.layerManager.activeLayerId, e.target.checked);
    });

    // Advanced: Alignment Nudge
    this.panelEl.querySelectorAll('.tp-btn-nudge').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dir = btn.getAttribute('data-dir');
        const active = this.layerManager.getActiveLayer();
        if (!active) return;
        const step = 8;
        let { offsetX, offsetY } = active.alignment;
        if (dir === 'up') offsetY -= step;
        if (dir === 'down') offsetY += step;
        if (dir === 'left') offsetX -= step;
        if (dir === 'right') offsetX += step;
        this.layerManager.updateAlignment(active.id, { offsetX, offsetY });
        this.updateAlignmentMetrics();
      });
    });

    this.panelEl.querySelectorAll('.tp-step-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.getAttribute('data-step');
        const active = this.layerManager.getActiveLayer();
        if (!active) return;
        let { scale, rotation } = active.alignment;
        if (type === 'scale-down') scale = Math.max(0.2, scale - 0.02);
        if (type === 'scale-up') scale = Math.min(4.0, scale + 0.02);
        if (type === 'rot-ccw') rotation -= 1.0;
        if (type === 'rot-cw') rotation += 1.0;
        this.layerManager.updateAlignment(active.id, { scale, rotation });
        this.updateAlignmentMetrics();
      });
    });

    this.panelEl.querySelector('#tpAlignReset')?.addEventListener('click', () => {
      this.layerManager.resetAlignment(this.layerManager.activeLayerId);
      this.updateAlignmentMetrics();
    });

    // Advanced: Brush Size Slider
    const brushSlider = this.panelEl.querySelector('#tpBrushSlider');
    const brushVal = this.panelEl.querySelector('#tpBrushSizeVal');
    brushSlider?.addEventListener('input', (e) => {
      const size = parseInt(e.target.value, 10);
      brushVal.textContent = `${size}px`;
      this.drawingEngine.setBrushSize(size);
    });

    // Advanced: Undo / Redo / Clear
    this.panelEl.querySelector('#tpUndo')?.addEventListener('click', () => {
      this.layerManager.undo(this.layerManager.activeLayerId);
    });
    this.panelEl.querySelector('#tpRedo')?.addEventListener('click', () => {
      this.layerManager.redo(this.layerManager.activeLayerId);
    });
    this.panelEl.querySelector('#tpToolClear')?.addEventListener('click', () => {
      if (confirm('Clear all drawn traces on this layer?')) {
        this.layerManager.clearLayerStrokes(this.layerManager.activeLayerId);
      }
    });

    // Advanced: Add Net
    this.panelEl.querySelector('#tpBtnAddNet')?.addEventListener('click', () => {
      const nameInput = this.panelEl.querySelector('#tpNewNetName');
      const colorInput = this.panelEl.querySelector('#tpNewNetColor');
      const name = nameInput.value.trim();
      if (name) {
        this.netManager.addNet({ name, color: colorInput.value });
        nameInput.value = '';
        this.renderNetExplorer();
      }
    });

    // Advanced: Add Layer Hook
    this.panelEl.querySelector('#tpBtnAddLayer')?.addEventListener('click', () => {
      const name = prompt('Enter new layer name (e.g. L2 Ground Plane, Gerber Copper):', 'L2 Ground');
      if (name) {
        const id = `layer_${Date.now()}`;
        this.layerManager.registerLayer({
          id,
          name,
          side: 'top',
          offsetZ: 0.00075,
          visible: true
        });
        alert(`Registered layer "${name}". It is now ready for tracing.`);
      }
    });

    // Initial population
    this.populateNetDropdownFromDataManager();
    this.renderNetExplorer();
    this.updateAlignmentMetrics();
  }

  updateMapStatsBadge() {
    const badge = this.panelEl.querySelector('#tpMapStatsBadge');
    if (!badge) return;
    const stats = dataManager.getMappingStats();
    badge.textContent = `${stats.mapped} / ${stats.total} Mapped`;
  }

  populateNetDropdownFromDataManager() {
    const select = this.panelEl.querySelector('#tpNetSelect');
    if (!select) return;

    const allNets = dataManager.getAllNets();
    if (allNets.length === 0) return;

    select.innerHTML = '';
    allNets.forEach((netObj) => {
      const opt = document.createElement('option');
      opt.value = netObj.net;
      opt.textContent = `${netObj.net} (${netObj.category})`;
      select.appendChild(opt);
    });

    // Also populate default into netManager if needed
    if (!this.netManager.getActiveNet() && allNets.length > 0) {
      const first = allNets[0];
      this.selectNet(first.net);
    }
  }

  selectNet(netName) {
    const allNets = dataManager.getAllNets();
    const found = allNets.find((n) => n.net.toLowerCase() === netName.toLowerCase());
    const netColor = found ? found.color : '#f97316';

    const netObj = {
      id: netName,
      name: netName,
      color: netColor,
      visible: true
    };

    this.netManager.addNet(netObj);
    this.netManager.setActiveNet(netName);
    this.drawingEngine.setActiveNet(netObj);
    this.updateNetIndicator(netColor);

    const select = this.panelEl.querySelector('#tpNetSelect');
    if (select) select.value = netName;

    // Dispatch event to highlight parts in 3D
    window.dispatchEvent(new CustomEvent('daq-highlight-net', {
      detail: { net: netName, category: found?.category || 'Power', color: netColor }
    }));
  }

  renderNetExplorer() {
    const list = this.panelEl.querySelector('#tpNetExplorerList');
    if (!list) return;

    const allNets = dataManager.getAllNets();
    const activeNet = this.netManager.getActiveNet();
    const activeNetName = activeNet ? activeNet.name : '';

    const filtered = allNets.filter((n) => {
      if (this.activeNetCategory === 'all') return true;
      return n.category.toLowerCase().includes(this.activeNetCategory.toLowerCase());
    });

    list.innerHTML = '';
    if (filtered.length === 0) {
      list.innerHTML = '<div style="font-size:11px; color:var(--text-muted); padding:6px;">No nets in this section.</div>';
      return;
    }

    filtered.forEach((netObj) => {
      const isSelected = activeNetName.toLowerCase() === netObj.net.toLowerCase();
      const card = document.createElement('div');
      card.className = `tp-net-item-card ${isSelected ? 'active' : ''}`;

      const connectedParts = dataManager.getPartsForNet(netObj.net).map((p) => p.reference).join(', ');

      card.innerHTML = `
        <div class="tp-net-item-header">
          <div class="tp-net-item-name-group">
            <span class="tp-net-dot" style="background:${netObj.color}"></span>
            <strong style="font-family:var(--font-mono); font-size:11px; color:var(--text-main);">${netObj.net}</strong>
          </div>
          <span class="tp-net-count-pill">${netObj.partsCount} parts</span>
        </div>
        ${connectedParts ? `<div class="tp-net-parts-line" title="${connectedParts}">${connectedParts}</div>` : ''}
      `;

      card.addEventListener('click', () => {
        this.selectNet(netObj.net);
        this.renderNetExplorer();
      });

      list.appendChild(card);
    });
  }

  open() {
    this.isOpen = true;
    this.panelEl.classList.add('open');
    this.updateToolUI();
    this.updateMapStatsBadge();
    this.renderNetExplorer();
  }

  close() {
    this.isOpen = false;
    this.panelEl.classList.remove('open');
    window.dispatchEvent(new CustomEvent('trace-panel-closed'));
  }

  updateToolUI() {
    const { tool, brushSize } = this.drawingEngine;
    const btnDraw = this.panelEl.querySelector('#tpToolDraw');
    const btnErase = this.panelEl.querySelector('#tpToolErase');

    btnDraw?.classList.toggle('active', tool === 'pen');
    btnErase?.classList.toggle('active', tool === 'eraser');

    const brushSlider = this.panelEl.querySelector('#tpBrushSlider');
    const brushVal = this.panelEl.querySelector('#tpBrushSizeVal');
    if (brushSlider) brushSlider.value = brushSize;
    if (brushVal) brushVal.textContent = `${brushSize}px`;

    // Sync active side switch
    const activeLayer = this.layerManager.getActiveLayer();
    if (activeLayer) {
      const switchBtns = this.panelEl.querySelectorAll('#tpSideSwitch button');
      switchBtns.forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-side') === activeLayer.side);
      });
      this.updateLayerStateUI();
    }
  }

  updateLayerStateUI() {
    const layer = this.layerManager.getActiveLayer();
    if (!layer) return;

    const opSlider = this.panelEl.querySelector('#tpOpacitySlider');
    const opVal = this.panelEl.querySelector('#tpOpacityVal');
    if (opSlider && opVal) {
      const pct = Math.round(layer.opacity * 100);
      opSlider.value = pct;
      opVal.textContent = `${pct}%`;
    }

    const flipH = this.panelEl.querySelector('#tpFlipH');
    if (flipH) flipH.checked = layer.flipH;

    const grayscale = this.panelEl.querySelector('#tpGrayscale');
    if (grayscale) grayscale.checked = layer.grayscale;

    this.updateAlignmentMetrics();
  }

  updateAlignmentMetrics() {
    const layer = this.layerManager.getActiveLayer();
    if (!layer) return;

    const valOffset = this.panelEl.querySelector('#tpValOffset');
    if (valOffset) valOffset.textContent = `${layer.alignment.offsetX}px, ${layer.alignment.offsetY}px`;

    const valScale = this.panelEl.querySelector('#tpValScale');
    if (valScale) valScale.textContent = `${(layer.alignment.scale * 100).toFixed(0)}%`;

    const valRot = this.panelEl.querySelector('#tpValRot');
    if (valRot) valRot.textContent = `${layer.alignment.rotation.toFixed(0)}°`;
  }

  updateNetUI() {
    const active = this.netManager.getActiveNet();
    if (active) this.updateNetIndicator(active.color);
  }

  updateNetIndicator(color) {
    const indicator = this.panelEl.querySelector('#tpNetIndicator');
    if (indicator) indicator.style.background = color;
  }

  exportSessionJSON() {
    const session = {
      version: '1.0',
      timestamp: new Date().toISOString(),
      layers: this.layerManager.getAllLayers().map((l) => ({
        id: l.id,
        name: l.name,
        side: l.side,
        opacity: l.opacity,
        grayscale: l.grayscale,
        flipH: l.flipH,
        alignment: l.alignment,
        strokesData: l.drawCanvas.toDataURL('image/png')
      })),
      nets: this.netManager.toJSON()
    };

    const blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PCB_Trace_Session_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  importSessionJSON(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const session = JSON.parse(e.target.result);
        if (session.nets) this.netManager.fromJSON(session.nets);
        if (Array.isArray(session.layers)) {
          session.layers.forEach((layerData) => {
            let layer = this.layerManager.getLayer(layerData.id);
            if (!layer) layer = this.layerManager.registerLayer(layerData);
            if (layer) {
              layer.alignment = layerData.alignment || layer.alignment;
              layer.opacity = layerData.opacity !== undefined ? layerData.opacity : layer.opacity;
              layer.flipH = layerData.flipH !== undefined ? layerData.flipH : layer.flipH;
              layer.grayscale = !!layerData.grayscale;

              if (layerData.strokesData) {
                const img = new Image();
                img.onload = () => {
                  layer.drawCtx.clearRect(0, 0, layer.drawCanvas.width, layer.drawCanvas.height);
                  layer.drawCtx.drawImage(img, 0, 0);
                  this.layerManager.redrawLayer(layer.id);
                };
                img.src = layerData.strokesData;
              }
            }
          });
        }
        this.updateLayerStateUI();
        this.updateNetUI();
        alert('Trace session restored successfully.');
      } catch (err) {
        alert('Could not parse session JSON.');
      }
    };
    reader.readAsText(file);
  }
}
