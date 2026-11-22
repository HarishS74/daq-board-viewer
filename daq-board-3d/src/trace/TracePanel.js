/**
 * TracePanel.js
 * 
 * Clean, modern light-theme PCB Tracer side panel.
 * Features 4 primary action buttons (Upload, Draw, Erase, Export),
 * compact essential controls (Side switch, Opacity, Net dropdown),
 * and a clean collapsed "Advanced" accordion for fine alignment and netlist management.
 */

export class TracePanel {
  constructor(container, layerManager, drawingEngine, netManager, cameraController) {
    this.container = container;
    this.layerManager = layerManager;
    this.drawingEngine = drawingEngine;
    this.netManager = netManager;
    this.cameraController = cameraController;

    this.isOpen = false;
    this.panelEl = null;

    this.render();
    this.bindEvents();

    this.drawingEngine.setOnChange(() => this.updateToolUI());
    this.netManager.setOnChange(() => this.updateNetUI());
  }

  render() {
    this.panelEl = document.createElement('div');
    this.panelEl.className = 'trace-panel-card';
    this.panelEl.id = 'tracePanelCard';
    this.panelEl.innerHTML = `
      <!-- Header -->
      <div class="tp-header">
        <div class="tp-title-group">
          <svg class="tp-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>
          </svg>
          <span class="tp-title">PCB TRACER</span>
        </div>
        <button class="tp-close-btn" id="tpClose" type="button" title="Close Trace Mode">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>

      <div class="tp-content">
        <!-- ── 4 PRIMARY ACTION BUTTONS (2x2 Grid) ── -->
        <div class="tp-action-grid">
          <!-- 1. Upload Image -->
          <div class="tp-action-card tp-upload-card" id="tpUploadCard" title="Upload reference photo or drag file here">
            <input type="file" id="tpFileInput" accept="image/png, image/jpeg, image/webp" style="display:none">
            <svg class="tp-card-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
              <circle cx="8.5" cy="8.5" r="1.5"/>
              <polyline points="21 15 16 10 5 21"/>
            </svg>
            <span class="tp-card-label">Upload Image</span>
            <button class="tp-sublink" id="tpLoadSample" type="button" title="Load sample board photo">Load sample</button>
          </div>

          <!-- 2. Draw Tool -->
          <button class="tp-action-card active" id="tpToolDraw" type="button" title="Pen Drawing Tool [Shortcut: P]">
            <svg class="tp-card-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>
            </svg>
            <span class="tp-card-label">Draw</span>
            <span class="tp-card-badge">Pen (P)</span>
          </button>

          <!-- 3. Erase Tool -->
          <button class="tp-action-card" id="tpToolErase" type="button" title="Eraser Tool [Shortcut: E]">
            <svg class="tp-card-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/>
              <path d="M22 21H7"/>
              <path d="m5 11 9 9"/>
            </svg>
            <span class="tp-card-label">Erase</span>
            <span class="tp-card-badge">Eraser (E)</span>
          </button>

          <!-- 4. Export Menu -->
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
              <span class="tp-net-indicator" id="tpNetIndicator" style="background:#3b82f6"></span>
              <select class="tp-select" id="tpNetSelect" title="Select active electrical net">
                <!-- Populated dynamically -->
              </select>
            </div>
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

          <div class="tp-accordion-body">
            <!-- Camera Alignment Helpers -->
            <div class="tp-adv-block">
              <span class="tp-adv-heading">CAMERA ALIGNMENT</span>
              <div class="tp-button-pair">
                <button class="tp-btn-secondary" id="tpSnapTop" type="button" title="Perpendicular orthographic view of Top">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                  <span>Ortho Top</span>
                </button>
                <button class="tp-btn-secondary" id="tpSnapBottom" type="button" title="Perpendicular view of Bottom">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"/><line x1="12" y1="21" x2="12" y2="9"/></svg>
                  <span>Ortho Bottom</span>
                </button>
              </div>
            </div>

            <!-- Image Filters & Toggles -->
            <div class="tp-adv-block">
              <span class="tp-adv-heading">IMAGE FILTERS</span>
              <div class="tp-toggles-pair">
                <label class="tp-toggle-item" title="Flip photo horizontally (essential for bottom layer)">
                  <input type="checkbox" id="tpFlipH">
                  <span class="tp-toggle-switch"></span>
                  <span>Flip Horizontal</span>
                </label>
                <label class="tp-toggle-item" title="Convert photo to black and white for trace contrast">
                  <input type="checkbox" id="tpGrayscale">
                  <span class="tp-toggle-switch"></span>
                  <span>Grayscale</span>
                </label>
              </div>
            </div>

            <!-- Fine Alignment Nudge -->
            <div class="tp-adv-block">
              <div class="tp-block-header">
                <span class="tp-adv-heading">FINE ALIGNMENT</span>
                <button class="tp-link-btn" id="tpAlignReset" type="button" title="Reset alignment">Reset</button>
              </div>

              <div class="tp-nudge-layout">
                <div class="tp-nudge-pad">
                  <button class="tp-nudge-btn" data-dir="up" title="Nudge Up">▲</button>
                  <div class="tp-nudge-row">
                    <button class="tp-nudge-btn" data-dir="left" title="Nudge Left">◀</button>
                    <span class="tp-nudge-cross">┼</span>
                    <button class="tp-nudge-btn" data-dir="right" title="Nudge Right">▶</button>
                  </div>
                  <button class="tp-nudge-btn" data-dir="down" title="Nudge Down">▼</button>
                </div>

                <div class="tp-nudge-metrics">
                  <div class="tp-metric">
                    <span>Pos:</span>
                    <strong id="tpValOffset">0px, 0px</strong>
                  </div>
                  <div class="tp-metric">
                    <span>Scale:</span>
                    <div class="tp-stepper">
                      <button class="tp-step-btn" data-step="scale-down">−</button>
                      <strong id="tpValScale">100.0%</strong>
                      <button class="tp-step-btn" data-step="scale-up">+</button>
                    </div>
                  </div>
                  <div class="tp-metric">
                    <span>Rot:</span>
                    <div class="tp-stepper">
                      <button class="tp-step-btn" data-step="rot-ccw">↺</button>
                      <strong id="tpValRot">0.0°</strong>
                      <button class="tp-step-btn" data-step="rot-cw">↻</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Stroke Tuning & History -->
            <div class="tp-adv-block">
              <span class="tp-adv-heading">DRAWING ADJUSTMENTS</span>
              <div class="tp-control-row">
                <div class="tp-label-with-val">
                  <span class="tp-label">Stroke Width</span>
                  <span class="tp-val" id="tpBrushSizeVal">6px</span>
                </div>
                <input type="range" class="tp-slider" id="tpBrushSlider" min="1" max="36" value="6" title="Trace stroke thickness">
              </div>

              <div class="tp-history-row">
                <button class="tp-btn-secondary" id="tpUndo" type="button" title="Undo stroke [Ctrl+Z]">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
                  <span>Undo</span>
                </button>
                <button class="tp-btn-secondary" id="tpRedo" type="button" title="Redo stroke [Ctrl+Y]">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
                  <span>Redo</span>
                </button>
                <button class="tp-btn-secondary danger" id="tpToolClear" type="button" title="Clear all drawn lines on current layer">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                  <span>Clear</span>
                </button>
              </div>
            </div>

            <!-- Net Management & Visibility -->
            <div class="tp-adv-block">
              <span class="tp-adv-heading">NETLIST MANAGEMENT</span>
              <div class="tp-net-create-row">
                <input type="text" class="tp-input" id="tpNewNetName" placeholder="Net name (e.g. SPI_CLK)" maxlength="20">
                <input type="color" class="tp-color-pick" id="tpNewNetColor" value="#f97316">
                <button class="tp-btn-primary" id="tpBtnAddNet" type="button">+ Add</button>
              </div>
              <div class="tp-net-items" id="tpNetItemsList">
                <!-- Populated dynamically -->
              </div>
            </div>

            <!-- Extensible Layers -->
            <div class="tp-adv-block">
              <span class="tp-adv-heading">STACKUP LAYERS</span>
              <button class="tp-btn-secondary full" id="tpBtnAddLayer" type="button">
                <span>+ Register New Layer (Inner / Gerber)</span>
              </button>
            </div>
          </div>
        </details>
      </div>
    `;

    this.container.appendChild(this.panelEl);
  }

  bindEvents() {
    // Close button
    this.panelEl.querySelector('#tpClose')?.addEventListener('click', () => {
      this.close();
    });

    // 1. Upload Image Card
    const uploadCard = this.panelEl.querySelector('#tpUploadCard');
    const fileInput = this.panelEl.querySelector('#tpFileInput');

    uploadCard?.addEventListener('click', (e) => {
      if (e.target.id !== 'tpLoadSample') {
        fileInput?.click();
      }
    });

    fileInput?.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        this.layerManager.loadImage(this.layerManager.activeLayerId, e.target.files[0]);
      }
    });

    // Drag and Drop on Upload Card
    uploadCard?.addEventListener('dragover', (e) => {
      e.preventDefault();
      uploadCard.classList.add('drag-over');
    });
    uploadCard?.addEventListener('dragleave', () => uploadCard.classList.remove('drag-over'));
    uploadCard?.addEventListener('drop', (e) => {
      e.preventDefault();
      uploadCard.classList.remove('drag-over');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        this.layerManager.loadImage(this.layerManager.activeLayerId, e.dataTransfer.files[0]);
      }
    });

    // Load sample link
    this.panelEl.querySelector('#tpLoadSample')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.layerManager.loadImage(this.layerManager.activeLayerId, '/reference_trace.jpg')
        .catch(() => this.layerManager.loadImage(this.layerManager.activeLayerId, '/schematic.jpg'));
    });

    // 2. Draw Tool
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
      this.netManager.setActiveNet(netId);
      const activeNet = this.netManager.getActiveNet();
      if (activeNet) {
        this.drawingEngine.setActiveNet(activeNet);
        this.updateNetIndicator(activeNet.color);
      }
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
    this.panelEl.querySelectorAll('.tp-nudge-btn').forEach((btn) => {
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

    // Populate initial UI
    this.updateNetUI();
    this.updateAlignmentMetrics();
  }

  open() {
    this.isOpen = true;
    this.panelEl.classList.add('open');
    this.updateToolUI();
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
    if (valScale) valScale.textContent = `${(layer.alignment.scale * 100).toFixed(1)}%`;

    const valRot = this.panelEl.querySelector('#tpValRot');
    if (valRot) valRot.textContent = `${layer.alignment.rotation.toFixed(1)}°`;
  }

  updateNetUI() {
    const select = this.panelEl.querySelector('#tpNetSelect');
    const itemsList = this.panelEl.querySelector('#tpNetItemsList');
    if (!select || !itemsList) return;

    const nets = this.netManager.getAllNets();
    const active = this.netManager.getActiveNet();

    // 1. Update compact dropdown
    select.innerHTML = '';
    nets.forEach((net) => {
      const opt = document.createElement('option');
      opt.value = net.id;
      opt.textContent = net.name;
      if (active && active.id === net.id) opt.selected = true;
      select.appendChild(opt);
    });

    if (active) this.updateNetIndicator(active.color);

    // 2. Update advanced list with eye toggles
    itemsList.innerHTML = '';
    nets.forEach((net) => {
      const row = document.createElement('div');
      row.className = `tp-net-row ${active && active.id === net.id ? 'active' : ''}`;
      row.innerHTML = `
        <span class="tp-net-dot" style="background:${net.color}"></span>
        <span class="tp-net-row-name">${net.name}</span>
        <button class="tp-eye-btn" title="Toggle visibility">
          ${net.visible
            ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`
            : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`
          }
        </button>
      `;

      row.addEventListener('click', (e) => {
        if (!e.target.classList.contains('tp-eye-btn')) {
          this.netManager.setActiveNet(net.id);
          this.drawingEngine.setActiveNet(net);
          select.value = net.id;
          this.updateNetIndicator(net.color);
        }
      });

      const eye = row.querySelector('.tp-eye-btn');
      eye?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.netManager.setNetVisibility(net.id, !net.visible);
      });

      itemsList.appendChild(row);
    });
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
