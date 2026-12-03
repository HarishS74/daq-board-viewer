/**
 * AssemblyPanel.js
 * 
 * Clean, compact UI for the redesigned Assembly Guide:
 * 1. LEFT POPUP (~300px):
 *    - Title "Assembly Guide" + close button
 *    - Step select dropdown (all steps)
 *    - Prev | Play/Pause | Next
 *    - Step summary ("15 parts · Top side · Reflow")
 *    - Thin progress bar ("45 / 253")
 *    - Export menu (CSV, Print Checklist)
 * 2. RIGHT PANEL (~340px):
 *    - TABLE VIEW (default): Reference | Value | Type
 *      * 16px viewport margins, no horizontal scroll, flexible ellipsis columns
 *      * Clicking a row starts in-place 3D Solder Demo and swaps view to Solder Guide Card
 *    - SOLDER GUIDE CARD VIEW (active during demo):
 *      * Full header: Ref, Value, Footprint, Side, Mount, Pin count
 *      * Before You Start, Steps (animated highlight), Tools, Inspect
 *      * Camera occlusion alert banner with 1-click view switch
 *      * Buttons: Back to list [Esc], Replay, Prev part, Next part [Arrow keys]
 */

function escHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class AssemblyPanel {
  constructor({
    guide,
    dataManager,
    showToast,
    requestRender
  }) {
    this.guide = guide;
    this.dataManager = dataManager;
    this.showToast = showToast;
    this.requestRender = requestRender;

    this.leftPopupEl = null;
    this.rightTableEl = null;
    this.isTableCollapsed = false;

    this.currentMode = 'list'; // 'list' | 'card'
    this.currentStepNum = 0;
    this.currentStepParts = [];
    this.currentPartIndex = -1;
    this.currentCardCompId = null;
    this.currentCardPartMeta = null;
    this.pendingCamPreset = null;

    this.init();
  }

  init() {
    this.createLeftPopupDOM();
    this.createRightPanelDOM();
    this.bindEvents();

    // Listen to guide step changes
    this.guide.onStepChange((step, stepData) => {
      this.currentStepNum = step;
      this.currentStepParts = stepData?.parts || [];
      // If solder card was open, close it back to table view
      if (this.currentMode === 'card') {
        this.closeSolderCard(false);
      }
      this.updateLeftPopup(step, stepData);
      this.updateRightTable(step, stepData);
    });
  }

  bindEvents() {
    // Listen to 3D Solder Demo lifecycle events
    window.addEventListener('assembly-solder-demo-started', (e) => {
      const { compId, partMeta, isOccluded, isBottom, targetPreset } = e.detail;
      this.showSolderGuideCard(compId, partMeta, isOccluded, targetPreset);
    });

    window.addEventListener('assembly-solder-step-progress', (e) => {
      const { stepIdx, total } = e.detail;
      this.updateCardStepProgress(stepIdx, total);
    });

    window.addEventListener('assembly-solder-demo-stopped', () => {
      this.closeSolderCard(true);
    });

    // Keyboard navigation when guide is active
    document.addEventListener('keydown', (e) => {
      if (!this.guide.isActive) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;

      if (this.currentMode === 'card') {
        if (e.key === 'Escape') {
          e.preventDefault();
          this.guide.stopPartSolderDemo();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          this.prevPart();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          this.nextPart();
        } else if (e.key === 'r' || e.key === 'R') {
          e.preventDefault();
          this.guide.replayPartSolderDemo();
        }
      }
    });
  }

  // ─── 1. LEFT POPUP DOM ─────────────────────────────────────────────────────
  createLeftPopupDOM() {
    let popup = document.getElementById('assemblyLeftPopup');
    if (!popup) {
      popup = document.createElement('div');
      popup.id = 'assemblyLeftPopup';
      popup.className = 'assembly-left-popup';
      popup.style.display = 'none';
      document.body.appendChild(popup);
    }
    this.leftPopupEl = popup;

    popup.innerHTML = `
      <!-- Header -->
      <div class="ag-popup-header">
        <div class="ag-title-row">
          <svg class="ag-title-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
          </svg>
          <span class="ag-title">Assembly Guide</span>
        </div>
        <button id="agCloseBtn" class="ag-close-btn" type="button" title="Close Assembly Guide [Esc]">×</button>
      </div>

      <!-- Step Select Dropdown -->
      <div class="ag-dropdown-wrap">
        <select id="agStepSelect" class="ag-step-select" title="Jump directly to any soldering step">
          <!-- Populated dynamically -->
        </select>
      </div>

      <!-- Step Navigation Row (Prev, Play/Pause, Next) -->
      <div class="ag-nav-row">
        <button id="agPrevBtn" class="ag-btn-nav" type="button" title="Previous Step [Left Arrow]">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
          <span>Prev</span>
        </button>
        <button id="agPlayBtn" class="ag-btn-nav primary" type="button" title="Play / Pause Autoplay [Space]">
          <svg id="agPlayIcon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
          <svg id="agPauseIcon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" style="display:none;"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
          <span id="agPlayText">Play</span>
        </button>
        <button id="agNextBtn" class="ag-btn-nav" type="button" title="Next Step [Right Arrow]">
          <span>Next</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>

      <!-- Single-Line Step Info -->
      <div class="ag-step-meta" id="agStepMeta">
        15 parts · Top side · Reflow
      </div>

      <!-- Thin Progress Bar with Placed Counter -->
      <div class="ag-progress-box">
        <div class="ag-progress-track">
          <div class="ag-progress-fill" id="agProgressFill" style="width: 0%;"></div>
        </div>
        <div class="ag-progress-labels">
          <span class="ag-progress-count" id="agProgressCount">0 / 253</span>
          <span class="ag-progress-pct" id="agProgressPct">0%</span>
        </div>
      </div>

      <!-- Export Menu -->
      <div class="ag-export-wrap">
        <button id="agExportTriggerBtn" class="ag-btn-export-trigger" type="button" aria-haspopup="true" aria-expanded="false" title="Export schedule or print checklist">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          <span>Export</span>
          <svg class="ag-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
        <div class="ag-export-menu" id="agExportMenu" style="display: none;">
          <button id="agExportCSVBtn" class="ag-export-menu-item" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            <span>CSV Schedule</span>
          </button>
          <button id="agPrintChecklistBtn" class="ag-export-menu-item" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
            <span>Print Checklist</span>
          </button>
          <div class="ag-export-menu-divider"></div>
          <button id="agExportGuidePdfBtn" class="ag-export-menu-item" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="M9.5 15.5 12 18l2.5-2.5"/></svg>
            <span>Assembly guide (PDF)</span>
          </button>
          <button id="agExportStepPdfBtn" class="ag-export-menu-item" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="M9.5 15.5 12 18l2.5-2.5"/></svg>
            <span>Current step (PDF)</span>
          </button>
          <button id="agExportBomPdfBtn" class="ag-export-menu-item" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="M9.5 15.5 12 18l2.5-2.5"/></svg>
            <span>Parts list / BOM (PDF)</span>
          </button>
        </div>
      </div>
    `;

    // Bind controls
    document.getElementById('agCloseBtn').addEventListener('click', () => this.guide.deactivate());
    document.getElementById('agPrevBtn').addEventListener('click', () => this.guide.prevStep());
    document.getElementById('agNextBtn').addEventListener('click', () => this.guide.nextStep());
    document.getElementById('agPlayBtn').addEventListener('click', () => this.togglePlayUI());

    const exportTrigger = document.getElementById('agExportTriggerBtn');
    const exportMenu = document.getElementById('agExportMenu');
    const closeExportMenu = () => {
      if (exportMenu) exportMenu.style.display = 'none';
      exportTrigger?.setAttribute('aria-expanded', 'false');
    };
    exportTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = exportMenu.style.display === 'block';
      exportMenu.style.display = isVisible ? 'none' : 'block';
      exportTrigger.setAttribute('aria-expanded', !isVisible);
    });

    document.getElementById('agExportCSVBtn')?.addEventListener('click', () => {
      closeExportMenu();
      this.exportCSV();
    });

    document.getElementById('agPrintChecklistBtn')?.addEventListener('click', () => {
      closeExportMenu();
      this.printChecklist();
    });

    document.getElementById('agExportGuidePdfBtn')?.addEventListener('click', async () => {
      closeExportMenu();
      try {
        const { exportAssemblyGuidePDF } = await import('../pdf/PdfExportService.js');
        await exportAssemblyGuidePDF(this.dataManager);
        if (this.showToast) this.showToast('Downloaded Assembly guide PDF', 'success');
      } catch (err) {
        console.error('Assembly guide PDF export error:', err);
        if (this.showToast) this.showToast('PDF export failed', 'error');
      }
    });

    document.getElementById('agExportStepPdfBtn')?.addEventListener('click', async () => {
      closeExportMenu();
      try {
        const { exportCurrentStepPDF } = await import('../pdf/PdfExportService.js');
        const stepNum = this.guide?.currentStep ?? this.currentStepNum ?? 0;
        await exportCurrentStepPDF(this.dataManager, stepNum);
        if (this.showToast) this.showToast(`Downloaded Step ${stepNum} PDF`, 'success');
      } catch (err) {
        console.error('Current step PDF export error:', err);
        if (this.showToast) this.showToast('PDF export failed', 'error');
      }
    });

    document.getElementById('agExportBomPdfBtn')?.addEventListener('click', async () => {
      closeExportMenu();
      try {
        const { exportBOMPartsListPDF } = await import('../pdf/PdfExportService.js');
        await exportBOMPartsListPDF(this.dataManager);
        if (this.showToast) this.showToast('Downloaded Parts list / BOM PDF', 'success');
      } catch (err) {
        console.error('BOM PDF export error:', err);
        if (this.showToast) this.showToast('PDF export failed', 'error');
      }
    });

    // Close export menu on outside click
    document.addEventListener('click', (e) => {
      if (exportMenu && !exportMenu.contains(e.target) && e.target !== exportTrigger) {
        exportMenu.style.display = 'none';
        exportTrigger?.setAttribute('aria-expanded', 'false');
      }
    });

    // Step dropdown change
    const sel = document.getElementById('agStepSelect');
    sel?.addEventListener('change', (e) => {
      const stepNum = parseInt(e.target.value, 10);
      if (!isNaN(stepNum)) {
        this.guide.goToStep(stepNum, true);
      }
    });
  }

  populateStepDropdown() {
    const sel = document.getElementById('agStepSelect');
    if (!sel) return;
    const steps = this.dataManager.assemblyData?.steps || [];
    let opts = '';
    steps.forEach((s) => {
      opts += `<option value="${s.step}">${s.label} · ${s.title} (${s.count} parts)</option>`;
    });
    sel.innerHTML = opts;
  }

  togglePlayUI() {
    if (this.guide.isPlaying) {
      this.guide.pause();
    } else {
      this.guide.play();
    }

    const playIcon = document.getElementById('agPlayIcon');
    const pauseIcon = document.getElementById('agPauseIcon');
    const playText = document.getElementById('agPlayText');
    const playBtn = document.getElementById('agPlayBtn');

    if (this.guide.isPlaying) {
      if (playIcon) playIcon.style.display = 'none';
      if (pauseIcon) pauseIcon.style.display = 'block';
      if (playText) playText.textContent = 'Pause';
      playBtn?.classList.add('playing');
    } else {
      if (playIcon) playIcon.style.display = 'block';
      if (pauseIcon) pauseIcon.style.display = 'none';
      if (playText) playText.textContent = 'Play';
      playBtn?.classList.remove('playing');
    }
  }

  updateLeftPopup(step, stepData) {
    const sel = document.getElementById('agStepSelect');
    if (sel) sel.value = step.toString();

    const metaEl = document.getElementById('agStepMeta');
    if (metaEl) {
      if (step === 0) {
        metaEl.textContent = 'Bare Board · No components placed';
      } else if (stepData) {
        metaEl.textContent = stepData.summary || `${stepData.count} parts · ${stepData.side} · ${stepData.process}`;
      }
    }

    const totalParts = 253;
    let placed = 0;
    const steps = this.dataManager.assemblyData?.steps || [];
    steps.forEach((s) => {
      if (s.step <= step && step > 0) {
        placed += (s.count || 0);
      }
    });
    placed = Math.min(placed, totalParts);
    const pct = Math.round((placed / totalParts) * 100);

    const fillEl = document.getElementById('agProgressFill');
    const countEl = document.getElementById('agProgressCount');
    const pctEl = document.getElementById('agProgressPct');

    if (fillEl) fillEl.style.width = `${pct}%`;
    if (countEl) countEl.textContent = `${placed} / ${totalParts}`;
    if (pctEl) pctEl.textContent = `${pct}%`;
  }

  // ─── 2. RIGHT PANEL DOM (Table View + Solder Guide Card View) ───────────────
  createRightPanelDOM() {
    let panelWrap = document.getElementById('assemblyRightTable');
    if (!panelWrap) {
      panelWrap = document.createElement('div');
      panelWrap.id = 'assemblyRightTable';
      panelWrap.className = 'assembly-right-table';
      panelWrap.style.display = 'none';
      document.body.appendChild(panelWrap);
    }
    this.rightTableEl = panelWrap;

    panelWrap.innerHTML = `
      <!-- A. TABLE VIEW CONTAINER -->
      <div id="agTableView" class="ag-panel-view">
        <div class="ag-table-header" id="agTableHeader">
          <div class="ag-table-title-group">
            <span class="ag-table-title" id="agTableTitle">Step Parts (15)</span>
            <span class="ag-table-hint">Click part row to view solder demo</span>
          </div>
          <button id="agTableCollapseBtn" class="ag-btn-collapse" type="button" title="Collapse / Expand table">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
        </div>
        <div class="ag-table-scroll" id="agTableScroll">
          <table class="ag-parts-table">
            <thead>
              <tr>
                <th style="width: 28%;">Reference</th>
                <th style="width: 40%;">Value</th>
                <th style="width: 32%;">Type</th>
              </tr>
            </thead>
            <tbody id="agTableBody">
              <!-- Populated dynamically -->
            </tbody>
          </table>
        </div>
      </div>

      <!-- B. SOLDER GUIDE CARD CONTAINER (replaces table during part demo) -->
      <div id="agCardView" class="ag-panel-view" style="display: none;">
        <!-- Card Header -->
        <div class="ag-card-header">
          <div class="ag-card-topbar">
            <button id="agCardBackBtn" class="ag-btn-card-back" type="button" title="Back to parts list [Esc]">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
              <span>Back to list</span>
            </button>
            <div class="ag-card-badges">
              <span class="ag-card-badge" id="agCardSideBadge">Top</span>
              <span class="ag-card-badge" id="agCardMountBadge">SMD</span>
              <span class="ag-card-badge" id="agCardPinsBadge">2 Pins</span>
            </div>
          </div>
          <div class="ag-card-title-row">
            <span class="ag-card-ref" id="agCardRef">C001</span>
            <span class="ag-card-footprint" id="agCardFp">0603</span>
          </div>
          <div class="ag-card-value" id="agCardValue">0603 SMD Capacitor</div>
          <div class="ag-card-solder-from" id="agCardSolderFrom">Solder from: Top side</div>
        </div>

        <!-- Camera Occlusion Alert Banner -->
        <div class="ag-occlusion-banner" id="agCardOcclusionBanner" style="display: none;">
          <div class="ag-occlusion-info">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            <span id="agCardOcclusionMsg">This part is on the bottom side — use Bottom view</span>
          </div>
          <button id="agCardCamPresetBtn" class="ag-btn-cam-switch" type="button">Switch View</button>
        </div>

        <!-- Card Scrollable Content -->
        <div class="ag-card-scroll">
          <!-- Before You Start -->
          <div class="ag-card-section">
            <div class="ag-section-header">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 14 14"/></svg>
              <span>Before You Start</span>
            </div>
            <ul class="ag-card-list" id="agCardBeforeStart">
              <!-- Populated dynamically -->
            </ul>
          </div>

          <!-- Soldering Steps -->
          <div class="ag-card-section">
            <div class="ag-section-header">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              <span>Soldering Steps</span>
            </div>
            <div class="ag-solder-steps-list" id="agCardSteps">
              <!-- Populated dynamically -->
            </div>
          </div>

          <!-- Recommended Tools -->
          <div class="ag-card-section">
            <div class="ag-section-header">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
              <span>Tools</span>
            </div>
            <div class="ag-card-tools-text" id="agCardTools">
              <!-- Populated dynamically -->
            </div>
          </div>

          <!-- Connector Pinout (only shown when part.pin_names is present) -->
          <div class="ag-card-section" id="agCardPinsSection" style="display: none;">
            <div class="ag-section-header">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
              <span>Pinout</span>
            </div>
            <ul class="ag-card-list" id="agCardPinsList"></ul>
          </div>

          <!-- Quality Inspection -->
          <div class="ag-card-section">
            <div class="ag-section-header">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
              <span>Quality Inspection</span>
            </div>
            <ul class="ag-card-list inspect" id="agCardInspect">
              <!-- Populated dynamically -->
            </ul>
          </div>
        </div>

        <!-- Card Footer Actions -->
        <div class="ag-card-footer">
          <button id="agCardReplayBtn" class="ag-btn-card-replay" type="button" title="Replay Solder Animation [R]">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            <span>Replay</span>
          </button>
          <button id="agCardDownloadPdfBtn" class="ag-btn-card-pdf" type="button" title="Download 1-page Solder Guide PDF">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="M9.5 15.5 12 18l2.5-2.5"/></svg>
            <span>Download PDF</span>
          </button>
          <div class="ag-card-nav-btns">
            <button id="agCardPrevPartBtn" class="ag-btn-card-nav" type="button" title="Previous Part [Left Arrow]">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
              <span>Prev</span>
            </button>
            <button id="agCardNextPartBtn" class="ag-btn-card-nav" type="button" title="Next Part [Right Arrow]">
              <span>Next</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          </div>
        </div>
      </div>
    `;

    // Bind Table Collapse
    document.getElementById('agTableCollapseBtn')?.addEventListener('click', () => {
      this.isTableCollapsed = !this.isTableCollapsed;
      const scrollEl = document.getElementById('agTableScroll');
      if (scrollEl) scrollEl.style.display = this.isTableCollapsed ? 'none' : 'block';
      const btn = document.getElementById('agTableCollapseBtn');
      if (btn) btn.style.transform = this.isTableCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)';
    });

    // Bind Card Buttons
    document.getElementById('agCardBackBtn')?.addEventListener('click', () => {
      this.guide.stopPartSolderDemo();
    });

    document.getElementById('agCardReplayBtn')?.addEventListener('click', () => {
      this.guide.replayPartSolderDemo();
    });

    document.getElementById('agCardDownloadPdfBtn')?.addEventListener('click', async () => {
      const partMeta = this.currentCardPartMeta || this.dataManager.getPartByCompId(this.currentCardCompId);
      if (!partMeta) return;
      try {
        const { exportPartSolderGuidePDF } = await import('../pdf/PdfExportService.js');
        await exportPartSolderGuidePDF(this.dataManager, partMeta, {
          captureSnapshot: window.captureDAQ3DSnapshot
        });
        if (this.showToast) {
          this.showToast(`Downloaded solder guide PDF${partMeta.reference ? ` (${partMeta.reference})` : ''}`, 'success');
        }
      } catch (err) {
        console.error('Part solder guide PDF error:', err);
        if (this.showToast) this.showToast('PDF export failed', 'error');
      }
    });

    document.getElementById('agCardPrevPartBtn')?.addEventListener('click', () => {
      this.prevPart();
    });

    document.getElementById('agCardNextPartBtn')?.addEventListener('click', () => {
      this.nextPart();
    });

    document.getElementById('agCardCamPresetBtn')?.addEventListener('click', () => {
      if (this.pendingCamPreset) {
        this.guide.animateCameraToPreset(this.pendingCamPreset);
        const banner = document.getElementById('agCardOcclusionBanner');
        if (banner) banner.style.display = 'none';
      }
    });
  }

  updateRightTable(step, stepData) {
    const titleEl = document.getElementById('agTableTitle');
    const tbody = document.getElementById('agTableBody');
    if (!tbody) return;

    if (step === 0 || !stepData) {
      this.currentStepParts = [];
      if (titleEl) titleEl.textContent = 'Bare Board (0 parts)';
      tbody.innerHTML = `
        <tr>
          <td colspan="3" style="text-align: center; color: var(--text-muted); padding: 18px 8px;">
            Bare board with all pads prepared. Click Next to begin soldering sequence.
          </td>
        </tr>
      `;
      return;
    }

    if (step === 9 || (stepData && stepData.count === 0)) {
      this.currentStepParts = this.dataManager.parts || [];
      if (titleEl) titleEl.textContent = `Assembled Board Parts (${this.currentStepParts.length})`;
    } else {
      this.currentStepParts = stepData?.parts || [];
      if (titleEl) {
        titleEl.textContent = `${stepData.label} Parts (${stepData.count})`;
      }
    }

    let rowsHtml = '';
    this.currentStepParts.forEach((p, idx) => {
      const refRaw = p.reference || '-';
      const valRaw = p.value || p.mpn || '-';
      const typeRaw = p.type || p.footprint || '-';
      const refText = escHtml(refRaw);
      const valText = escHtml(valRaw);
      const typeText = escHtml(typeRaw);
      const fullTip = p.display_name || [refRaw, valRaw, p.footprint, p.description].filter(Boolean).join(' · ');
      const rowTip = p.reference ? `Click to view solder demo for ${p.reference} — ${fullTip}` : 'Click to view solder demo';
      rowsHtml += `
        <tr class="ag-table-row" data-comp-id="${escHtml(p.id)}" data-index="${idx}" title="${escHtml(rowTip)}">
          <td class="ag-col-ref" title="${escHtml(fullTip)}"><strong>${refText}</strong></td>
          <td class="ag-col-val" title="${valText}">${valText}</td>
          <td class="ag-col-type" title="${escHtml(p.footprint || typeRaw)}">${typeText}</td>
        </tr>
      `;
    });

    tbody.innerHTML = rowsHtml;

    // Click row -> starts part solder demo and opens Solder Guide Card
    tbody.querySelectorAll('.ag-table-row').forEach((row) => {
      row.addEventListener('click', () => {
        const compId = row.getAttribute('data-comp-id');
        const idx = parseInt(row.getAttribute('data-index'), 10);
        if (compId) {
          tbody.querySelectorAll('.ag-table-row').forEach((r) => r.classList.remove('selected'));
          row.classList.add('selected');
          this.currentPartIndex = idx;
          this.guide.startPartSolderDemo(compId);
        }
      });
    });
  }

  showAssembledPartsList() {
    this.currentStepParts = this.dataManager.parts || [];
    this.currentMode = 'list';
    this.currentPartIndex = -1;

    if (this.leftPopupEl) this.leftPopupEl.style.display = 'none';
    if (this.rightTableEl) this.rightTableEl.style.display = 'block';

    const tableView = document.getElementById('agTableView');
    const cardView = document.getElementById('agCardView');
    if (cardView) cardView.style.display = 'none';
    if (tableView) tableView.style.display = 'block';

    const titleEl = document.getElementById('agTableTitle');
    const tbody = document.getElementById('agTableBody');
    if (titleEl) titleEl.textContent = `Assembled Board Parts (${this.currentStepParts.length})`;
    if (!tbody) return;

    let rowsHtml = '';
    this.currentStepParts.forEach((p, idx) => {
      const refRaw = p.reference || '-';
      const valRaw = p.value || p.mpn || '-';
      const typeRaw = p.type || p.footprint || '-';
      const refText = escHtml(refRaw);
      const valText = escHtml(valRaw);
      const typeText = escHtml(typeRaw);
      const fullTip = p.display_name || [refRaw, valRaw, p.footprint, p.description].filter(Boolean).join(' · ');
      const rowTip = p.reference ? `Click to locate ${p.reference} — ${fullTip}` : 'Click to locate part';
      rowsHtml += `
        <tr class="ag-table-row" data-comp-id="${escHtml(p.id)}" data-index="${idx}" title="${escHtml(rowTip)}">
          <td class="ag-col-ref" title="${escHtml(fullTip)}"><strong>${refText}</strong></td>
          <td class="ag-col-val" title="${valText}">${valText}</td>
          <td class="ag-col-type" title="${escHtml(p.footprint || typeRaw)}">${typeText}</td>
        </tr>
      `;
    });
    tbody.innerHTML = rowsHtml;

    tbody.querySelectorAll('.ag-table-row').forEach((row) => {
      row.addEventListener('click', () => {
        const compId = row.getAttribute('data-comp-id');
        const idx = parseInt(row.getAttribute('data-index'), 10);
        if (compId) {
          tbody.querySelectorAll('.ag-table-row').forEach((r) => r.classList.remove('selected'));
          row.classList.add('selected');
          this.currentPartIndex = idx;
          const p = this.currentStepParts[idx];
          const ref = p ? p.reference : compId;
          // In Assembled View mode, focus and highlight the part instead of solder demo
          if (window.focusAndHighlightPart) {
            window.focusAndHighlightPart(ref, compId);
          } else if (this.guide) {
            this.guide.pulsePart(compId);
          }
        }
      });
    });
  }

  // ─── 3. SOLDER GUIDE CARD LOGIC ────────────────────────────────────────────
  showSolderGuideCard(compId, partMeta, isOccluded, targetPreset) {
    this.currentMode = 'card';
    this.currentCardCompId = compId;
    this.pendingCamPreset = targetPreset;

    const tableView = document.getElementById('agTableView');
    const cardView = document.getElementById('agCardView');
    if (tableView) tableView.style.display = 'none';
    if (cardView) cardView.style.display = 'flex';

    if (!partMeta) {
      partMeta = this.dataManager.getPartByCompId(compId) || {};
    }
    this.currentCardPartMeta = partMeta;

    // Find index in currentStepParts
    if (this.currentStepParts && this.currentStepParts.length > 0) {
      const idx = this.currentStepParts.findIndex((p) => p.id === compId);
      if (idx !== -1) this.currentPartIndex = idx;
    }

    // Populate Guide Content & Pad Geometry first so badge shows real pad count and pitch
    const guideData = this.dataManager.getSolderGuideForPart(partMeta);
    const guide = guideData?.guide;
    const padInfo = guideData?.padInfo;

    // Update Header Badges
    const isBottom = partMeta.side === 'bottom';
    const isTH = partMeta.mount_type === 'through_hole';
    const pinCount = padInfo?.pad_count ?? this.calculatePinCount(partMeta);
    const pitchLabel = padInfo?.pitch_mm ? `, ${padInfo.pitch_mm} mm pitch` : '';

    const sideBadge = document.getElementById('agCardSideBadge');
    const mountBadge = document.getElementById('agCardMountBadge');
    const pinsBadge = document.getElementById('agCardPinsBadge');
    const refEl = document.getElementById('agCardRef');
    const fpEl = document.getElementById('agCardFp');
    const valEl = document.getElementById('agCardValue');

    if (sideBadge) sideBadge.textContent = isBottom ? 'Bottom Side' : 'Top Side';
    if (mountBadge) mountBadge.textContent = isTH ? 'Through-Hole' : 'SMD';
    if (pinsBadge) pinsBadge.textContent = `${pinCount} ${pinCount === 1 ? 'pad' : 'pads'}${pitchLabel}`;
    if (refEl) refEl.textContent = partMeta.reference || '-';
    if (fpEl) fpEl.textContent = partMeta.footprint || partMeta.type || '-';
    if (valEl) {
      const valMain = partMeta.value || partMeta.mpn || '';
      const descText = partMeta.description && partMeta.description !== valMain ? partMeta.description : '';
      valEl.textContent = partMeta.display_name || [valMain, descText].filter(Boolean).join(' · ') || '-';
      valEl.title = [partMeta.value, partMeta.mpn, partMeta.manufacturer, partMeta.description].filter(Boolean).join(' | ');
    }

    const solderFromEl = document.getElementById('agCardSolderFrom');
    if (solderFromEl) {
      const solderBottom = isTH || isBottom || !!padInfo?.solder_from_opposite_side;
      solderFromEl.textContent = solderBottom
        ? (isTH ? 'Solder from: Bottom side (inserted from Top)' : 'Solder from: Bottom side')
        : 'Solder from: Top side';
    }

    const pinsSection = document.getElementById('agCardPinsSection');
    const pinsList = document.getElementById('agCardPinsList');
    if (pinsSection && pinsList) {
      if (Array.isArray(partMeta.pin_names) && partMeta.pin_names.length > 0) {
        pinsList.innerHTML = partMeta.pin_names.map((pin) => `<li>${escHtml(pin)}</li>`).join('');
        pinsSection.style.display = 'block';
      } else {
        pinsList.innerHTML = '';
        pinsSection.style.display = 'none';
      }
    }

    // Occlusion Banner
    const banner = document.getElementById('agCardOcclusionBanner');
    const msgEl = document.getElementById('agCardOcclusionMsg');
    if (banner) {
      if (isOccluded) {
        banner.style.display = 'flex';
        if (msgEl) {
          msgEl.textContent = isBottom
            ? 'This part is on the bottom side — use Bottom view'
            : 'This part is on the top side — use Top view';
        }
      } else {
        banner.style.display = 'none';
      }
    }

    // 1. Before You Start
    const beforeList = document.getElementById('agCardBeforeStart');
    if (beforeList && guide?.before_start) {
      beforeList.innerHTML = guide.before_start.map((item) => `<li>${escHtml(item)}</li>`).join('');
    }

    // 2. Steps
    const stepsList = document.getElementById('agCardSteps');
    if (stepsList && guide?.steps) {
      stepsList.innerHTML = guide.steps.map((st, i) => `
        <div class="ag-solder-step-item ${i === 0 ? 'active' : ''}" data-step-num="${escHtml(st.step)}">
          <div class="ag-step-num-badge">${escHtml(st.step)}</div>
          <div class="ag-step-content">
            <span class="ag-step-title">${escHtml(st.title)}</span>
            <span class="ag-step-desc">${escHtml(st.description)}</span>
          </div>
        </div>
      `).join('');
    }

    // 3. Tools (no temperatures if process profile is empty)
    const toolsEl = document.getElementById('agCardTools');
    if (toolsEl && guide?.tools) {
      toolsEl.textContent = guide.tools;
    }

    // 4. Quality Inspection
    const inspectList = document.getElementById('agCardInspect');
    if (inspectList && guide?.inspect) {
      inspectList.innerHTML = guide.inspect.map((item) => `<li>${escHtml(item)}</li>`).join('');
    }

    // Update Prev / Next Buttons
    this.updateCardNavButtonStates();
  }

  updateCardStepProgress(stepIdx, total) {
    const stepsList = document.getElementById('agCardSteps');
    if (!stepsList) return;
    const items = stepsList.querySelectorAll('.ag-solder-step-item');
    items.forEach((item, idx) => {
      if (idx + 1 === stepIdx) {
        item.classList.add('active');
      } else {
        item.classList.remove('active');
      }
    });
  }

  closeSolderCard(restoreTable = true) {
    this.currentMode = 'list';
    this.currentCardCompId = null;
    const tableView = document.getElementById('agTableView');
    const cardView = document.getElementById('agCardView');
    if (cardView) cardView.style.display = 'none';
    if (tableView && restoreTable) tableView.style.display = 'block';
  }

  prevPart() {
    if (this.currentPartIndex > 0 && this.currentStepParts.length > 0) {
      this.currentPartIndex--;
      const targetPart = this.currentStepParts[this.currentPartIndex];
      if (targetPart) {
        this.guide.startPartSolderDemo(targetPart.id);
      }
    }
  }

  nextPart() {
    if (this.currentPartIndex < this.currentStepParts.length - 1 && this.currentStepParts.length > 0) {
      this.currentPartIndex++;
      const targetPart = this.currentStepParts[this.currentPartIndex];
      if (targetPart) {
        this.guide.startPartSolderDemo(targetPart.id);
      }
    }
  }

  updateCardNavButtonStates() {
    const prevBtn = document.getElementById('agCardPrevPartBtn');
    const nextBtn = document.getElementById('agCardNextPartBtn');
    if (prevBtn) prevBtn.disabled = this.currentPartIndex <= 0;
    if (nextBtn) nextBtn.disabled = this.currentPartIndex >= this.currentStepParts.length - 1;
  }

  calculatePinCount(partMeta) {
    const fp = (partMeta.footprint || '').toUpperCase();
    const cat = partMeta.category || '';
    if (partMeta.pin_count) return partMeta.pin_count;
    if (fp.includes('LQFP-100')) return 100;
    if (fp.includes('W5500')) return 48;
    if (fp.includes('LM76003')) return 30;
    if (fp.includes('HX711')) return 16;
    if (fp.includes('SOIC-8') || fp.includes('SOP-8') || fp.includes('TLV9062')) return 8;
    if (fp.includes('SOT-23-6')) return 6;
    if (fp.includes('S6B-PH')) return 6;
    if (fp.includes('S5B-PH')) return 5;
    if (fp.includes('S4B-PH')) return 4;
    if (fp.includes('SOT-223') || fp.includes('SOT-89')) return 4;
    if (fp.includes('3225') || fp.includes('CRYSTAL')) return 4;
    if (fp.includes('SOT-23') || fp.includes('S3B-PH') || fp.includes('SOCKET_1X03')) return 3;
    if (fp.includes('S2B-PH')) return 2;
    if (fp.includes('HEADER_1X01')) return 1;
    if (cat === 'Resistors' || cat === 'Capacitors' || cat === 'Diodes') return 2;
    return 2;
  }

  show() {
    this.populateStepDropdown();
    if (this.leftPopupEl) this.leftPopupEl.style.display = 'block';
    if (this.rightTableEl) this.rightTableEl.style.display = 'block';

    const playIcon = document.getElementById('agPlayIcon');
    const pauseIcon = document.getElementById('agPauseIcon');
    const playText = document.getElementById('agPlayText');
    const playBtn = document.getElementById('agPlayBtn');
    if (this.guide.isPlaying) {
      if (playIcon) playIcon.style.display = 'none';
      if (pauseIcon) pauseIcon.style.display = 'block';
      if (playText) playText.textContent = 'Pause';
      playBtn?.classList.add('playing');
    } else {
      if (playIcon) playIcon.style.display = 'block';
      if (pauseIcon) pauseIcon.style.display = 'none';
      if (playText) playText.textContent = 'Play';
      playBtn?.classList.remove('playing');
    }

    this.updateLeftPopup(this.guide.currentStep, this.guide.getStepData(this.guide.currentStep));
    this.updateRightTable(this.guide.currentStep, this.guide.getStepData(this.guide.currentStep));
  }

  hide() {
    if (this.leftPopupEl) this.leftPopupEl.style.display = 'none';
    if (this.rightTableEl) this.rightTableEl.style.display = 'none';
    if (this.currentMode === 'card') {
      this.closeSolderCard(false);
    }
  }

  exportCSV() {
    const steps = this.dataManager.assemblyData?.steps || [];
    const headers = ['Step', 'Step Label', 'Step Title', 'Side', 'Process', 'Reference', 'Value', 'MPN', 'Manufacturer', 'Footprint', 'Description'];
    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [];

    steps.forEach((s) => {
      (s.parts || []).forEach((p) => {
        rows.push([
          s.step,
          csvCell(s.label),
          csvCell(s.title),
          s.side,
          s.process,
          csvCell(p.reference),
          csvCell(p.value),
          csvCell(p.mpn),
          csvCell(p.manufacturer),
          csvCell(p.footprint),
          csvCell(p.description)
        ]);
      });
    });

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `20Kg_DAQ_V1_Assembly_Sequence_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);

    if (this.showToast) {
      this.showToast('Downloaded Assembly Sequence CSV', 'success');
    }
  }

  printChecklist() {
    setTimeout(() => {
      window.print();
    }, 200);
  }
}
