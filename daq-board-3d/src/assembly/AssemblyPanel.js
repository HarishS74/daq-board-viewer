/**
 * AssemblyPanel.js
 *
 * UI for the 10-Stage Production Manual & Solder Guide:
 * 1. LEFT POPUP (~300px):
 *    - 10-Stage selector (01 Preparation .. 10 Final inspection & testing)
 *    - Prev | Play/Pause | Next
 *    - Stage summary ("44 parts · Top (main) · POWER RAIL BUILD") + "Ready N / M"
 *    - Progress bar ("44 / 253")
 *    - Export menu (CSV Schedule, Print Checklist, Production manual PDF, Current stage PDF, Parts list/BOM PDF, Shortage list PDF)
 * 2. RIGHT PANEL (~340px):
 *    - Stage 01: Preparation checklist, PDF tools, Bare PCB stock info
 *    - Stage 03: Power rail verification checklist, Stop Rule, Test Point measurements (5V, 3.3vM, 3.3vS, 3.3VA, GND)
 *    - Stage 10: Final inspection & testing checklist
 *    - Assembly Stages (02, 04..09): Stage BOM lines (expandable to refs) with Inventory icons & HOLD/Verify badges
 *    - 5-Step Part Card (Identify, Locate w/ landmarks & k-of-N stepper, Orient, Solder w/ HOLD gating, Inspect w/ OK tick)
 */
import { dataManager as globalDM } from '../dataManager.js';

function escHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class AssemblyPanel {
  constructor({ guide, dataManager, showToast, requestRender }) {
    this.guide = guide;
    this.dataManager = dataManager || globalDM;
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
    this.expandedBomIds = new Set();

    this._unsubscribeData = null;
    this._onDocClickCloseExport = null;
    this._onKeyDownHandler = null;

    this.init();
  }

  init() {
    this.createLeftPopupDOM();
    this.createRightPanelDOM();
    this.bindEvents();

    this.guide.onStepChange((step, stepData) => {
      this.currentStepNum = step;
      this.currentStepParts = stepData?.parts || [];
      if (this.currentMode === 'card') {
        this.closeSolderCard(false);
      }
      this.updateLeftPopup(step, stepData);
      this.updateRightTable(step, stepData);
    });

    this._unsubscribeData = this.dataManager.onChange(() => {
      if (this.guide?.isActive) {
        const sData = this.guide.getStepData(this.guide.currentStep);
        this.updateLeftPopup(this.guide.currentStep, sData);
        if (this.currentMode === 'card' && this.currentCardCompId) {
          this.showSolderGuideCard(this.currentCardCompId, this.currentCardPartMeta, false, this.pendingCamPreset);
        } else {
          this.updateRightTable(this.guide.currentStep, sData);
        }
      } else if (this.rightTableEl && this.rightTableEl.style.display === 'block' && this.currentMode === 'list') {
        this.showAssembledPartsList();
      }
    });
  }

  bindEvents() {
    window.addEventListener('assembly-solder-demo-started', (e) => {
      const { compId, partMeta, isOccluded, targetPreset } = e.detail;
      this.showSolderGuideCard(compId, partMeta, isOccluded, targetPreset);
    });

    window.addEventListener('assembly-part-hold-blocked', (e) => {
      const { partMeta, reason } = e.detail || {};
      if (this.showToast && partMeta) {
        this.showToast(`${partMeta.reference} blocked: ${reason}`, 'error');
      }
    });

    window.addEventListener('assembly-solder-step-progress', (e) => {
      const { stepIdx, total } = e.detail;
      this.updateCardStepProgress(stepIdx, total);
    });

    window.addEventListener('assembly-solder-demo-stopped', () => {
      this.closeSolderCard(true);
    });

    this._onKeyDownHandler = (e) => {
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
    };
    document.addEventListener('keydown', this._onKeyDownHandler);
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
      <div class="ag-popup-header">
        <div class="ag-title-row">
          <svg class="ag-title-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
          </svg>
          <span class="ag-title">Assembly Guide</span>
        </div>
        <button id="agCloseBtn" class="ag-close-btn" type="button" title="Close Assembly Guide [Esc]">×</button>
      </div>

      <div class="ag-dropdown-wrap">
        <select id="agStepSelect" class="ag-step-select" title="Jump directly to any production stage"></select>
      </div>

      <div class="ag-nav-row">
        <button id="agPrevBtn" class="ag-btn-nav" type="button" title="Previous Stage [Left Arrow]">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
          <span>Prev</span>
        </button>
        <button id="agPlayBtn" class="ag-btn-nav primary" type="button" title="Play / Pause Autoplay [Space]">
          <svg id="agPlayIcon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
          <svg id="agPauseIcon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" style="display:none;"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
          <span id="agPlayText">Play</span>
        </button>
        <button id="agNextBtn" class="ag-btn-nav" type="button" title="Next Stage [Right Arrow]">
          <span>Next</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>

      <div class="ag-step-meta" id="agStepMeta">Stage 01 · Preparation</div>

      <div class="ag-progress-box">
        <div class="ag-progress-track">
          <div class="ag-progress-fill" id="agProgressFill" style="width: 0%;"></div>
        </div>
        <div class="ag-progress-labels">
          <span class="ag-progress-count" id="agProgressCount">0 / 253</span>
          <span class="ag-progress-pct" id="agProgressPct">0%</span>
        </div>
      </div>

      <div class="ag-export-wrap">
        <button id="agExportTriggerBtn" class="ag-btn-export-trigger" type="button" aria-haspopup="true" aria-expanded="false" title="Export manual, BOM, or checklist">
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
            <span>Production manual (PDF)</span>
          </button>
          <button id="agExportStepPdfBtn" class="ag-export-menu-item" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="M9.5 15.5 12 18l2.5-2.5"/></svg>
            <span>Current stage (PDF)</span>
          </button>
          <button id="agExportBomPdfBtn" class="ag-export-menu-item" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="M9.5 15.5 12 18l2.5-2.5"/></svg>
            <span>Parts list / BOM (PDF)</span>
          </button>
          <button id="agExportShortPdfBtn" class="ag-export-menu-item" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="M9.5 15.5 12 18l2.5-2.5"/></svg>
            <span>Shortage list (PDF)</span>
          </button>
        </div>
      </div>
    `;

    document.getElementById('agCloseBtn')?.addEventListener('click', () => this.guide.deactivate());
    document.getElementById('agPrevBtn')?.addEventListener('click', () => this.guide.prevStep());
    document.getElementById('agNextBtn')?.addEventListener('click', () => this.guide.nextStep());
    document.getElementById('agPlayBtn')?.addEventListener('click', () => this.togglePlayUI());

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
      exportTrigger.setAttribute('aria-expanded', String(!isVisible));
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
        this.showToast?.('Downloaded Production Manual PDF', 'success');
      } catch (err) {
        console.error('Production manual PDF error:', err);
        this.showToast?.('PDF export failed', 'error');
      }
    });

    document.getElementById('agExportStepPdfBtn')?.addEventListener('click', async () => {
      closeExportMenu();
      try {
        const { exportCurrentStepPDF } = await import('../pdf/PdfExportService.js');
        const stepNum = this.guide?.currentStep ?? this.currentStepNum ?? 1;
        await exportCurrentStepPDF(this.dataManager, stepNum);
        this.showToast?.(`Downloaded Stage ${String(stepNum).padStart(2, '0')} PDF`, 'success');
      } catch (err) {
        console.error('Current stage PDF error:', err);
        this.showToast?.('PDF export failed', 'error');
      }
    });

    document.getElementById('agExportBomPdfBtn')?.addEventListener('click', async () => {
      closeExportMenu();
      try {
        const { exportBOMPartsListPDF } = await import('../pdf/PdfExportService.js');
        await exportBOMPartsListPDF(this.dataManager);
        this.showToast?.('Downloaded Parts list / BOM PDF', 'success');
      } catch (err) {
        console.error('BOM PDF export error:', err);
        this.showToast?.('PDF export failed', 'error');
      }
    });

    document.getElementById('agExportShortPdfBtn')?.addEventListener('click', async () => {
      closeExportMenu();
      try {
        const { exportShortageListPDF } = await import('../pdf/PdfExportService.js');
        const res = await exportShortageListPDF(this.dataManager);
        this.showToast?.(`Downloaded Shortage List PDF (${res?.count ?? 0} lines)`, 'success');
      } catch (err) {
        console.error('Shortage PDF error:', err);
        this.showToast?.('Shortage PDF export failed', 'error');
      }
    });

    this._onDocClickCloseExport = (e) => {
      if (exportMenu && !exportMenu.contains(e.target) && e.target !== exportTrigger) {
        exportMenu.style.display = 'none';
        exportTrigger?.setAttribute('aria-expanded', 'false');
      }
    };
    document.addEventListener('click', this._onDocClickCloseExport);

    document.getElementById('agStepSelect')?.addEventListener('change', (e) => {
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
    sel.innerHTML = steps.map((s) => {
      const lbl = s.label || `Step ${s.step} / ${steps.length}`;
      const cnt = s.count ?? (s.parts || []).length;
      return `<option value="${s.step}">${escHtml(lbl)} · ${escHtml(s.title || '')} (${cnt} parts)</option>`;
    }).join('');
  }

  togglePlayUI() {
    if (this.guide.isPlaying) this.guide.pause();
    else this.guide.play();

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
    if (sel && step > 0) sel.value = String(step);

    const metaEl = document.getElementById('agStepMeta');
    if (metaEl) {
      if (step === 0 || !stepData) {
        metaEl.textContent = 'Bare Board · No components placed';
      } else {
        const cnt = stepData.count ?? (stepData.parts || []).length;
        const proc = stepData.process || stepData.process_word || '';
        metaEl.textContent = stepData.summary || `${cnt} parts · ${stepData.side || ''} · ${proc}`;
      }
    }

    const totalParts = this.dataManager.parts?.length || 253;
    let placed = 0;
    (this.dataManager.assemblyData?.steps || []).forEach((s) => {
      if (s.step <= step && step > 0) {
        placed += (s.count ?? (s.parts || []).length);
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

  // ─── 2. RIGHT PANEL DOM (Stage View / Table + 5-Step Part Card) ──────────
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
      <!-- A. STAGE / TABLE VIEW CONTAINER -->
      <div id="agTableView" class="ag-panel-view">
        <div class="ag-table-header" id="agTableHeader">
          <div class="ag-table-title-group">
            <span class="ag-table-title" id="agTableTitle">Stage Parts</span>
            <span class="ag-table-hint" id="agTableHint">Click row to inspect or run solder demo</span>
          </div>
          <span class="ag-stage-ready-pill" id="agStageReadyPill" style="display:none;">Ready 0 / 0</span>
          <button id="agTableCollapseBtn" class="ag-btn-collapse" type="button" title="Collapse / Expand panel">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
        </div>
        <div class="ag-missing-banner" id="agStageMissingBanner" style="display:none;"></div>
        <div class="ag-stage-extra" id="agStageExtraArea" style="display:none;"></div>
        <div class="ag-table-scroll" id="agTableScroll">
          <table class="ag-parts-table" id="agPartsTable">
            <thead>
              <tr>
                <th style="width: 30%;">Reference</th>
                <th style="width: 38%;">Value / MPN</th>
                <th style="width: 32%;">Type</th>
              </tr>
            </thead>
            <tbody id="agTableBody"></tbody>
          </table>
        </div>
      </div>

      <!-- B. 5-STEP SOLDER GUIDE CARD VIEW -->
      <div id="agCardView" class="ag-panel-view" style="display: none;">
        <div class="ag-card-header">
          <div class="ag-card-topbar">
            <button id="agCardBackBtn" class="ag-btn-card-back" type="button" title="Back to list [Esc]">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 18 9 12 15 6"/></svg>
              <span>Back to list</span>
            </button>
            <div class="ag-card-badges">
              <span class="ag-card-badge" id="agCardSideBadge">Top</span>
              <span class="ag-card-badge" id="agCardMountBadge">SMD</span>
              <span class="ag-card-badge" id="agCardPinsBadge">2 pads</span>
            </div>
          </div>
          <div class="ag-card-title-row">
            <span class="ag-card-ref" id="agCardRef">C001</span>
            <span class="ag-card-bom-pill" id="agCardBomPill">PCB-004</span>
            <span class="ag-card-footprint" id="agCardFp">0603</span>
          </div>
          <div class="ag-card-value" id="agCardValue">Display Name</div>
          <div class="ag-card-solder-from" id="agCardSolderFrom">Solder from: Top side</div>
          <div class="ag-card-hold-box" id="agCardHoldBox" style="display: none;"></div>
        </div>

        <div class="ag-occlusion-banner" id="agCardOcclusionBanner" style="display: none;">
          <div class="ag-occlusion-info">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            <span id="agCardOcclusionMsg">This part is on the bottom side</span>
          </div>
          <button id="agCardCamPresetBtn" class="ag-btn-cam-switch" type="button">Switch View</button>
        </div>

        <div class="ag-card-scroll">
          <!-- 1. IDENTIFY -->
          <div class="ag-card-section">
            <div class="ag-section-header"><span>1. Identify</span></div>
            <div class="ag-card-kv-grid" id="agCardIdentifyBox"></div>
            <div class="ag-card-media-box" id="agCardMediaBox" style="display:none;"></div>
          </div>

          <!-- 2. LOCATE -->
          <div class="ag-card-section">
            <div class="ag-section-header">
              <span>2. Locate</span>
              <span class="ag-fp-stepper" id="agCardFpStepper" style="display:none;"></span>
            </div>
            <div class="ag-card-locate-box" id="agCardLocateBox"></div>
          </div>

          <!-- 3. ORIENT -->
          <div class="ag-card-section">
            <div class="ag-section-header"><span>3. Orient</span></div>
            <div class="ag-card-orient-box" id="agCardOrientBox"></div>
          </div>

          <!-- 4. SOLDER -->
          <div class="ag-card-section">
            <div class="ag-section-header"><span>4. Solder Procedure</span></div>
            <ul class="ag-card-list" id="agCardBeforeStart"></ul>
            <div class="ag-solder-steps-list" id="agCardSteps"></div>
            <div class="ag-card-tools-text" id="agCardTools"></div>
          </div>

          <!-- Connector Pinout -->
          <div class="ag-card-section" id="agCardPinsSection" style="display: none;">
            <div class="ag-section-header"><span>Pinout</span></div>
            <ul class="ag-card-list" id="agCardPinsList"></ul>
          </div>

          <!-- 5. INSPECT -->
          <div class="ag-card-section">
            <div class="ag-section-header"><span>5. Inspect &amp; Sign-Off</span></div>
            <ul class="ag-card-list inspect" id="agCardInspect"></ul>
            <div class="ag-inspect-Signoff" id="agCardInspectSignoff"></div>
          </div>
        </div>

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

    document.getElementById('agTableCollapseBtn')?.addEventListener('click', () => {
      this.isTableCollapsed = !this.isTableCollapsed;
      const scrollEl = document.getElementById('agTableScroll');
      const extraEl = document.getElementById('agStageExtraArea');
      if (scrollEl) scrollEl.style.display = this.isTableCollapsed ? 'none' : '';
      if (extraEl && extraEl.dataset.hasContent === '1') extraEl.style.display = this.isTableCollapsed ? 'none' : 'block';
      const btn = document.getElementById('agTableCollapseBtn');
      if (btn) btn.style.transform = this.isTableCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)';
    });

    document.getElementById('agCardBackBtn')?.addEventListener('click', () => this.guide.stopPartSolderDemo());
    document.getElementById('agCardReplayBtn')?.addEventListener('click', () => this.guide.replayPartSolderDemo());
    document.getElementById('agCardDownloadPdfBtn')?.addEventListener('click', async () => {
      const partMeta = this.currentCardPartMeta || this.dataManager.getPartByCompId(this.currentCardCompId);
      if (!partMeta) return;
      try {
        const { exportPartSolderGuidePDF } = await import('../pdf/PdfExportService.js');
        await exportPartSolderGuidePDF(partMeta, this.dataManager, window.captureDAQ3DSnapshot || null);
        this.showToast?.(`Downloaded Solder Guide PDF (${partMeta.reference})`, 'success');
      } catch (err) {
        console.error('Part solder guide PDF error:', err);
        this.showToast?.('PDF export failed', 'error');
      }
    });
    document.getElementById('agCardPrevPartBtn')?.addEventListener('click', () => this.prevPart());
    document.getElementById('agCardNextPartBtn')?.addEventListener('click', () => this.nextPart());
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
    const hintEl = document.getElementById('agTableHint');
    const readyPill = document.getElementById('agStageReadyPill');
    const missingBanner = document.getElementById('agStageMissingBanner');
    const extraEl = document.getElementById('agStageExtraArea');
    const tableScroll = document.getElementById('agTableScroll');
    const tbody = document.getElementById('agTableBody');
    if (!tbody) return;

    if (extraEl) {
      extraEl.innerHTML = '';
      extraEl.style.display = 'none';
      extraEl.dataset.hasContent = '0';
    }
    if (missingBanner) missingBanner.style.display = 'none';
    if (readyPill) readyPill.style.display = 'none';
    if (tableScroll && !this.isTableCollapsed) tableScroll.style.display = 'block';

    if (step === 0 || !stepData) {
      this.currentStepParts = [];
      if (titleEl) titleEl.textContent = 'Bare Board (0 parts)';
      if (hintEl) hintEl.textContent = 'Click Next to begin bottom-side SMD assembly';
      tbody.innerHTML = `
        <tr>
          <td colspan="3" style="text-align: center; color: var(--text-muted); padding: 18px 8px;">
            Bare board with all pads prepared. Click Next to begin soldering sequence.
          </td>
        </tr>
      `;
      return;
    }

    if (step === 9 || (stepData.count === 0 && (stepData.parts || []).length === 0)) {
      this.currentStepParts = this.dataManager.parts || [];
      if (titleEl) titleEl.textContent = `Assembled Board Parts (${this.currentStepParts.length})`;
      if (hintEl) hintEl.textContent = 'Click any part row to view solder demo';
    } else {
      this.currentStepParts = stepData.parts || [];
      const lbl = stepData.label || `Step ${step}`;
      const cnt = stepData.count ?? this.currentStepParts.length;
      if (titleEl) titleEl.textContent = `${lbl} Parts (${cnt})`;
      if (hintEl) hintEl.textContent = 'Click part row to focus camera & view solder demo';
    }

    this._renderFlatPartsTable(tbody, this.currentStepParts, false);
  }

  _bindStageCheckboxes(container) {
    container.querySelectorAll('.ag-stage-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        this.dataManager.setStageChecklist(parseInt(chk.dataset.stage, 10), parseInt(chk.dataset.idx, 10), chk.checked);
      });
    });
  }

  _renderStageBomTable(tbody, bomIds, stageParts) {
    const partsById = new Map((stageParts || []).map((p) => [p.id, p]));
    const partsByBom = new Map();
    (stageParts || []).forEach((p) => {
      const k = p.bom_id || p.id;
      if (!partsByBom.has(k)) partsByBom.set(k, []);
      partsByBom.get(k).push(p);
    });

    const cov = this.dataManager.getPartCoverageMap();
    let html = '';

    bomIds.forEach((bid) => {
      const bom = this.dataManager.bomById[bid];
      if (!bom) return;
      const bomParts = partsByBom.get(bid) || [];
      const lineSt = this.dataManager.getBomLineStatus(bid);
      const holdSt = this.dataManager.isBomHoldActive(bid);
      const stIcon = lineSt?.status === 'available' ? '✓' : (lineSt?.status === 'partial' ? '◐' : '✕');
      const stCls = lineSt?.status || 'missing';

      if (bomParts.length === 1) {
        const p = bomParts[0];
        const idx = (this.currentStepParts || []).findIndex((x) => x.id === p.id);
        const refText = escHtml(p.reference || '-');
        const valText = escHtml(p.value || p.mpn || bom.value || '-');
        const typeText = escHtml(p.type || p.footprint || '-');
        const insp = this.dataManager.getInspectionState(p.reference);
        const badges = [
          `<span class="ag-inv-ico ${stCls}" title="Inventory: ${stCls}">${stIcon}</span>`,
          holdSt ? `<span class="ag-hold-mini" title="${escHtml(bom.hold_reason)}">HOLD</span>` : '',
          bom.procurement_verify && !holdSt ? `<span class="ag-ver-mini" title="${escHtml(bom.procurement_verify_reason)}">Verify</span>` : '',
          insp.ok ? `<span class="ag-insp-mini" title="Inspection OK">✓Insp</span>` : ''
        ].filter(Boolean).join(' ');

        html += `
          <tr class="ag-table-row ${holdSt ? 'is-hold' : ''}" data-comp-id="${escHtml(p.id)}" data-index="${idx}" title="${escHtml(p.display_name || '')}">
            <td class="ag-col-ref">${badges} <strong>${refText}</strong> <span class="ag-sub-bid">${escHtml(bid)}</span></td>
            <td class="ag-col-val" title="${valText}">${valText}</td>
            <td class="ag-col-type" title="${escHtml(p.footprint || typeText)}">${typeText}</td>
          </tr>
        `;
      } else if (bomParts.length > 1) {
        const isExp = this.expandedBomIds.has(bid);
        const valText = escHtml(bom.value || bom.mpn || '-');
        const typeText = escHtml(bomParts[0]?.type || bom.component || '-');
        const badges = [
          `<span class="ag-inv-ico ${stCls}" title="Inventory: ${stCls}">${stIcon}</span>`,
          holdSt ? `<span class="ag-hold-mini">HOLD</span>` : '',
          bom.procurement_verify ? `<span class="ag-ver-mini">Verify</span>` : ''
        ].filter(Boolean).join(' ');

        html += `
          <tr class="ag-table-bom-row" data-toggle-bom="${escHtml(bid)}" title="Click to expand ${bomParts.length} footprints (${escHtml(bomParts.map((x) => x.reference).join(', '))})">
            <td class="ag-col-ref"><span class="ag-exp-caret">${isExp ? '▾' : '▸'}</span> ${badges} <strong>${escHtml(bid)}</strong> <span class="ag-cnt-pill">×${bomParts.length}</span></td>
            <td class="ag-col-val" title="${valText}">${valText}</td>
            <td class="ag-col-type" title="${escHtml(bom.package || typeText)}">${typeText}</td>
          </tr>
        `;
        if (isExp) {
          bomParts.forEach((p) => {
            const idx = (this.currentStepParts || []).findIndex((x) => x.id === p.id);
            const pCov = cov.byId[p.id];
            const pIco = pCov?.status === 'covered' ? '✓' : '✕';
            const pCls = pCov?.status === 'covered' ? 'available' : 'missing';
            const insp = this.dataManager.getInspectionState(p.reference);
            html += `
              <tr class="ag-table-row ag-sub-ref-row" data-comp-id="${escHtml(p.id)}" data-index="${idx}" title="${escHtml(p.display_name || '')}">
                <td class="ag-col-ref">&nbsp;&nbsp;↳ <span class="ag-inv-ico ${pCls}">${pIco}</span> <strong>${escHtml(p.reference)}</strong> ${insp.ok ? '<span class="ag-insp-mini">✓</span>' : ''}</td>
                <td class="ag-col-val">${escHtml(p.value || p.mpn || '-')}</td>
                <td class="ag-col-type">${escHtml(p.side === 'bottom' ? 'Bottom' : 'Top')} · ${escHtml(p.footprint || '-')}</td>
              </tr>
            `;
          });
        }
      } else {
        // BOM-only item (e.g. PCB-105 or PCB-022 HOLD absent from GLB)
        const valText = escHtml(bom.value || bom.mpn || bom.component || '-');
        html += `
          <tr class="ag-table-row ag-bom-only-row" title="${escHtml(bom.hold_reason || 'Not placed on 3D PCB')}">
            <td class="ag-col-ref"><span class="ag-inv-ico ${stCls}">${stIcon}</span> ${holdSt ? '<span class="ag-hold-mini">HOLD</span>' : ''} <strong>${escHtml(bid)}</strong></td>
            <td class="ag-col-val" title="${valText}">${valText}</td>
            <td class="ag-col-type">BOM-only (${holdSt ? 'Blocked' : 'N/A'})</td>
          </tr>
        `;
      }
    });

    tbody.innerHTML = html || `<tr><td colspan="3" style="text-align:center;color:var(--text-muted);padding:16px;">No parts in this stage.</td></tr>`;

    tbody.querySelectorAll('[data-toggle-bom]').forEach((row) => {
      row.addEventListener('click', () => {
        const bid = row.dataset.toggleBom;
        if (this.expandedBomIds.has(bid)) this.expandedBomIds.delete(bid);
        else this.expandedBomIds.add(bid);
        this.updateRightTable(this.guide.currentStep, this.guide.getStepData(this.guide.currentStep));
      });
    });

    tbody.querySelectorAll('.ag-table-row[data-comp-id]').forEach((row) => {
      row.addEventListener('click', () => {
        const compId = row.getAttribute('data-comp-id');
        const idx = parseInt(row.getAttribute('data-index'), 10);
        if (compId && partsById.has(compId)) {
          tbody.querySelectorAll('.ag-table-row').forEach((r) => r.classList.remove('selected'));
          row.classList.add('selected');
          this.currentPartIndex = idx;
          this.guide.startPartSolderDemo(compId);
        }
      });
    });
  }

  _renderFlatPartsTable(tbody, partsList, locateOnlyInAssembled = false) {
    const cov = this.dataManager.getPartCoverageMap();
    let rowsHtml = '';
    partsList.forEach((p, idx) => {
      const full = this.dataManager.getPartByCompId(p.id) || p;
      const refRaw = full.reference || '-';
      const valRaw = full.value || full.mpn || '-';
      const typeRaw = full.type || full.footprint || '-';
      const pCov = cov.byId[full.id];
      const ico = pCov ? `<span class="ag-inv-ico ${pCov.status === 'covered' ? 'available' : 'missing'}" title="${pCov.status === 'covered' ? 'In Kit' : 'Needed'}">${pCov.status === 'covered' ? '✓' : '○'}</span>` : '';
      const hold = this.dataManager.getPartHoldStatus(full);
      const holdBadge = hold.blocked ? `<span class="ag-hold-mini" title="${escHtml(hold.reason)}">HOLD</span>` : '';
      rowsHtml += `
        <tr class="ag-table-row" data-comp-id="${escHtml(full.id)}" data-index="${idx}" title="${escHtml(full.display_name || '')}">
          <td class="ag-col-ref">${ico} ${holdBadge} <strong>${escHtml(refRaw)}</strong></td>
          <td class="ag-col-val" title="${escHtml(valRaw)}">${escHtml(valRaw)}</td>
          <td class="ag-col-type" title="${escHtml(full.footprint || typeRaw)}">${escHtml(typeRaw)}</td>
        </tr>
      `;
    });
    tbody.innerHTML = rowsHtml;

    tbody.querySelectorAll('.ag-table-row').forEach((row) => {
      row.addEventListener('click', () => {
        const compId = row.getAttribute('data-comp-id');
        const idx = parseInt(row.getAttribute('data-index'), 10);
        if (!compId) return;
        tbody.querySelectorAll('.ag-table-row').forEach((r) => r.classList.remove('selected'));
        row.classList.add('selected');
        this.currentPartIndex = idx;
        if (locateOnlyInAssembled && !this.guide.isActive && window.focusAndHighlightPart) {
          const p = partsList[idx];
          window.focusAndHighlightPart(p ? p.reference : compId, compId);
        } else {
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
    const extraEl = document.getElementById('agStageExtraArea');
    const missingBanner = document.getElementById('agStageMissingBanner');
    const readyPill = document.getElementById('agStageReadyPill');
    const tableScroll = document.getElementById('agTableScroll');
    if (cardView) cardView.style.display = 'none';
    if (tableView) tableView.style.display = 'block';
    if (extraEl) extraEl.style.display = 'none';
    if (missingBanner) missingBanner.style.display = 'none';
    if (readyPill) readyPill.style.display = 'none';
    if (tableScroll) tableScroll.style.display = 'block';

    const titleEl = document.getElementById('agTableTitle');
    const hintEl = document.getElementById('agTableHint');
    const tbody = document.getElementById('agTableBody');
    if (titleEl) titleEl.textContent = `Assembled Board Parts (${this.currentStepParts.length})`;
    if (hintEl) hintEl.textContent = 'Click part row to focus and inspect';
    if (tbody) this._renderFlatPartsTable(tbody, this.currentStepParts, true);
  }

  // ─── 3. 5-STEP SOLDER GUIDE CARD LOGIC ───────────────────────────────────
  showSolderGuideCard(compId, partMeta, isOccluded, targetPreset) {
    this.currentMode = 'card';
    this.currentCardCompId = compId;
    this.pendingCamPreset = targetPreset;

    const tableView = document.getElementById('agTableView');
    const cardView = document.getElementById('agCardView');
    if (tableView) tableView.style.display = 'none';
    if (cardView) cardView.style.display = 'flex';

    if (!partMeta || !partMeta.reference) {
      partMeta = this.dataManager.getPartByCompId(compId) || partMeta || {};
    }
    this.currentCardPartMeta = partMeta;

    if (this.currentStepParts && this.currentStepParts.length > 0) {
      const idx = this.currentStepParts.findIndex((p) => p.id === compId);
      if (idx !== -1) this.currentPartIndex = idx;
    }

    const guideData = this.dataManager.getSolderGuideForPart(partMeta);
    const guide = guideData?.guide;
    const padInfo = guideData?.padInfo;
    const bom = partMeta.bom_id ? this.dataManager.bomById[partMeta.bom_id] : null;
    const holdSt = this.dataManager.getPartHoldStatus(partMeta);

    const isBottom = partMeta.side === 'bottom';
    const isTH = partMeta.mount_type === 'through_hole';
    const pinCount = padInfo?.pad_count ?? this.calculatePinCount(partMeta);
    const pitchLabel = padInfo?.pitch_mm ? `, ${padInfo.pitch_mm} mm pitch` : '';

    document.getElementById('agCardSideBadge').textContent = isBottom ? 'Bottom Side' : 'Top Side';
    document.getElementById('agCardMountBadge').textContent = isTH ? 'Through-Hole' : 'SMD';
    document.getElementById('agCardPinsBadge').textContent = `${pinCount} ${pinCount === 1 ? 'pad' : 'pads'}${pitchLabel}`;
    document.getElementById('agCardRef').textContent = partMeta.reference || '-';
    document.getElementById('agCardBomPill').textContent = partMeta.bom_id || '-';
    document.getElementById('agCardFp').textContent = partMeta.footprint || partMeta.type || '-';
    const valEl = document.getElementById('agCardValue');
    if (valEl) {
      valEl.textContent = partMeta.display_name || partMeta.value || '-';
      valEl.title = [partMeta.value, partMeta.mpn, partMeta.manufacturer, partMeta.description].filter(Boolean).join(' | ');
    }

    const solderFromEl = document.getElementById('agCardSolderFrom');
    if (solderFromEl) {
      const solderBottom = isTH || isBottom || !!padInfo?.solder_from_opposite_side;
      solderFromEl.textContent = solderBottom
        ? (isTH ? 'Solder from: Bottom side (inserted from Top)' : 'Solder from: Bottom side')
        : 'Solder from: Top side';
    }

    // HOLD & Procurement-Verify gating UI
    const holdBox = document.getElementById('agCardHoldBox');
    const replayBtn = document.getElementById('agCardReplayBtn');
    if (holdBox) {
      if (holdSt.blocked) {
        holdBox.style.display = 'block';
        holdBox.className = 'ag-card-hold-box blocking';
        holdBox.innerHTML = `
          <div class="ag-hold-title">⏸ Blocked: ${escHtml(holdSt.reason)}</div>
          <div class="ag-hold-resolve-row">
            <input type="text" id="agHoldNoteInput" class="ag-hold-note-inp" placeholder="Enter engineering resolution note…">
            <button type="button" id="agResolveHoldBtn" class="ag-btn-resolve-hold">Resolve hold</button>
          </div>
        `;
        holdBox.querySelector('#agResolveHoldBtn')?.addEventListener('click', () => {
          const note = holdBox.querySelector('#agHoldNoteInput')?.value || '';
          if (!note.trim()) {
            this.showToast?.('Enter a typed resolution note before unlocking a HOLD.', 'error');
            return;
          }
          this.dataManager.resolveHold(holdSt.bomId, note);
          this.showToast?.(`HOLD resolved for ${holdSt.bomId}`, 'success');
          this.guide.startPartSolderDemo(compId);
        });
        if (replayBtn) replayBtn.disabled = true;
      } else if (holdSt.procurementVerify) {
        holdBox.style.display = 'block';
        holdBox.className = 'ag-card-hold-box warn';
        holdBox.innerHTML = `<div class="ag-hold-title">⚠ Verify reel before soldering: ${escHtml(holdSt.procurementVerifyReason)}</div>`;
        if (replayBtn) replayBtn.disabled = false;
      } else if (holdSt.hadHold && holdSt.resolution) {
        holdBox.style.display = 'block';
        holdBox.className = 'ag-card-hold-box resolved';
        holdBox.innerHTML = `<div class="ag-hold-title">✓ Hold resolved: ${escHtml(holdSt.resolution.note)}</div>`;
        if (replayBtn) replayBtn.disabled = false;
      } else {
        holdBox.style.display = 'none';
        if (replayBtn) replayBtn.disabled = false;
      }
    }

    // 1. Identify
    const idBox = document.getElementById('agCardIdentifyBox');
    if (idBox) {
      const supUrl = bom?.supplier_link ? `<a href="${escHtml(bom.supplier_link)}" target="_blank" rel="noopener noreferrer">Open link ↗</a>` : escHtml(bom?.supplier || '-');
      idBox.innerHTML = `
        <div><span>BOM ID</span><strong>${escHtml(partMeta.bom_id || '-')}</strong></div>
        <div><span>Qty</span><strong>${escHtml(bom?.qty ?? '-')}</strong></div>
        <div><span>Value</span><strong>${escHtml(partMeta.value || '-')}</strong></div>
        <div><span>MPN</span><strong>${escHtml(partMeta.mpn || '-')}</strong></div>
        <div><span>Manufacturer</span><strong>${escHtml(partMeta.manufacturer || '-')}</strong></div>
        <div><span>Supplier</span><strong>${supUrl}</strong></div>
        <div class="ag-id-note">Compare against labelled packaging; unmarked passives must be verified from reel label or measurement.</div>
      `;
    }

    // Optional part-media check (renders ONLY if file exists in /data/part-media/)
    const mediaBox = document.getElementById('agCardMediaBox');
    if (mediaBox) {
      mediaBox.style.display = 'none';
      mediaBox.innerHTML = '';
      if (partMeta.bom_id) {
        this.dataManager.checkPartMediaExists(partMeta.bom_id).then((url) => {
          if (url && this.currentCardCompId === compId) {
            mediaBox.innerHTML = `<img src="${escHtml(url)}" alt="Approved marking for ${escHtml(partMeta.bom_id)}" class="ag-part-media-img">`;
            mediaBox.style.display = 'block';
          }
        });
      }
    }

    // 2. Locate (landmarks + "k of N" stepper across footprints of same BOM line)
    const locBox = document.getElementById('agCardLocateBox');
    const fpStepper = document.getElementById('agCardFpStepper');
    const siblingParts = (this.dataManager.parts || [])
      .filter((p) => partMeta.bom_id && p.bom_id === partMeta.bom_id)
      .sort((a, b) => (a.reference || '').localeCompare(b.reference || ''));
    if (fpStepper) {
      if (siblingParts.length > 1) {
        const sIdx = siblingParts.findIndex((p) => p.id === compId);
        fpStepper.style.display = 'inline-flex';
        fpStepper.innerHTML = `
          <button type="button" id="agBomPrevFp" ${sIdx <= 0 ? 'disabled' : ''}>‹</button>
          <span>${sIdx + 1} of ${siblingParts.length}</span>
          <button type="button" id="agBomNextFp" ${sIdx >= siblingParts.length - 1 ? 'disabled' : ''}>›</button>
        `;
        fpStepper.querySelector('#agBomPrevFp')?.addEventListener('click', () => {
          if (sIdx > 0) this.guide.startPartSolderDemo(siblingParts[sIdx - 1].id);
        });
        fpStepper.querySelector('#agBomNextFp')?.addEventListener('click', () => {
          if (sIdx < siblingParts.length - 1) this.guide.startPartSolderDemo(siblingParts[sIdx + 1].id);
        });
      } else {
        fpStepper.style.display = 'none';
      }
    }
    if (locBox) {
      const lms = Array.isArray(partMeta.landmarks) && partMeta.landmarks.length
        ? partMeta.landmarks.map((l) => `<li>${escHtml(l)}</li>`).join('')
        : '<li>Centered on PCB silkscreen outline</li>';
      locBox.innerHTML = `
        <div class="ag-loc-meta">Side: <strong>${isBottom ? 'Bottom' : 'Top'}</strong> · Ref: <strong>${escHtml(partMeta.reference)}</strong></div>
        <ul class="ag-card-list">${lms}</ul>
      `;
    }

    // 3. Orient
    const orientBox = document.getElementById('agCardOrientBox');
    if (orientBox) {
      let orientText = 'Align both terminations symmetrically across pads before reflowing.';
      if (partMeta.type === 'Connector') {
        orientText = 'Align connector housing opening toward board edge/keying silkscreen and verify Pin 1 square pad before tacking mechanical tabs.';
      } else if (partMeta.type === 'Crystal') {
        orientText = 'Align 3225 4-pin crystal over pads; verify GND on pins 2 and 4 per BOM/schematic before soldering.';
      } else if (['IC', 'Power IC', 'LED', 'Diode', 'MOSFET', 'Transistor'].includes(partMeta.type)) {
        orientText = `Verify Pin 1 dot / chamfer or cathode stripe on ${partMeta.reference} matches the PCB silkscreen outline (marked Pad 1 in amber/cyan).`;
      }
      orientBox.innerHTML = `<div class="ag-orient-text">${escHtml(orientText)}</div><div class="ag-orient-pads">${pinCount} pads${pitchLabel}${padInfo?.has_thermal_pad ? ' · Exposed thermal center pad (paste + hot air)' : ''}</div>`;
    }

    // 4. Solder
    const beforeList = document.getElementById('agCardBeforeStart');
    if (beforeList && guide?.before_start) {
      beforeList.innerHTML = guide.before_start.map((item) => `<li>${escHtml(item)}</li>`).join('');
    }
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
    const toolsEl = document.getElementById('agCardTools');
    if (toolsEl && guide?.tools) {
      toolsEl.textContent = `${guide.tools} (Use approved alloy/profile from process-profile.json.)`;
    }

    // Connector Pinout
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

    // 5. Inspect & Sign-off
    const inspectList = document.getElementById('agCardInspect');
    if (inspectList) {
      const pdfChecks = [
        ...(guide?.inspect || []),
        'No solder bridges, lifted leads, tombstones, or damaged pads',
        'Verify unpowered continuity where circuit permits; hidden underside joints require approved inspection'
      ];
      inspectList.innerHTML = pdfChecks.map((item) => `<li>${escHtml(item)}</li>`).join('');
    }
    const signOffBox = document.getElementById('agCardInspectSignoff');
    if (signOffBox) {
      const ref = partMeta.reference || '';
      const inspState = this.dataManager.getInspectionState(ref);
      signOffBox.innerHTML = `
        <label class="ag-insp-ok-label ${holdSt.blocked ? 'disabled' : ''}">
          <input type="checkbox" id="agCardInspOkChk" ${inspState.ok ? 'checked' : ''} ${holdSt.blocked ? 'disabled' : ''}>
          <span>Inspection OK (${escHtml(ref)})</span>
        </label>
        <input type="text" id="agCardReworkNote" class="ag-rework-note-inp" placeholder="Rework / inspection note (optional)…" value="${escHtml(inspState.reworkNote || '')}">
      `;
      signOffBox.querySelector('#agCardInspOkChk')?.addEventListener('change', (e) => {
        const note = signOffBox.querySelector('#agCardReworkNote')?.value || '';
        this.dataManager.setInspectionState(ref, e.target.checked, note);
      });
      signOffBox.querySelector('#agCardReworkNote')?.addEventListener('change', (e) => {
        const ok = signOffBox.querySelector('#agCardInspOkChk')?.checked || false;
        this.dataManager.setInspectionState(ref, ok, e.target.value);
      });
    }

    const banner = document.getElementById('agCardOcclusionBanner');
    const msgEl = document.getElementById('agCardOcclusionMsg');
    if (banner) {
      banner.style.display = isOccluded ? 'flex' : 'none';
      if (isOccluded && msgEl) {
        msgEl.textContent = isBottom
          ? 'This part is on the bottom side — use Bottom view'
          : 'This part is on the top side — use Top view';
      }
    }

    this.updateCardNavButtonStates();
  }

  updateCardStepProgress(stepIdx) {
    const stepsList = document.getElementById('agCardSteps');
    if (!stepsList) return;
    stepsList.querySelectorAll('.ag-solder-step-item').forEach((item, idx) => {
      item.classList.toggle('active', idx + 1 === stepIdx);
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
      if (targetPart) this.guide.startPartSolderDemo(targetPart.id);
    }
  }

  nextPart() {
    if (this.currentPartIndex < this.currentStepParts.length - 1 && this.currentStepParts.length > 0) {
      this.currentPartIndex++;
      const targetPart = this.currentStepParts[this.currentPartIndex];
      if (targetPart) this.guide.startPartSolderDemo(targetPart.id);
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
    if (fp.includes('SOT-223') || fp.includes('SOT-89') || fp.includes('3225') || fp.includes('CRYSTAL')) return 4;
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
    const headers = ['Stage', 'Title', 'Side', 'Process', 'BOM ID', 'Reference', 'Value', 'MPN', 'Manufacturer', 'Footprint', 'Description'];
    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [];

    steps.forEach((s) => {
      (s.parts || []).forEach((p) => {
        rows.push([
          s.code || s.step,
          csvCell(s.short_title || s.title),
          csvCell(s.side),
          csvCell(s.process_word || s.process),
          csvCell(p.bom_id || ''),
          csvCell(p.reference),
          csvCell(p.value),
          csvCell(p.mpn),
          csvCell(p.manufacturer),
          csvCell(p.footprint),
          csvCell(p.description)
        ]);
      });
    });

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `20Kg_DAQ_V1_Production_Schedule_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    this.showToast?.('Downloaded Production Schedule CSV', 'success');
  }

  printChecklist() {
    setTimeout(() => window.print(), 200);
  }

  dispose() {
    if (this._unsubscribeData) {
      this._unsubscribeData();
      this._unsubscribeData = null;
    }
    if (this._onDocClickCloseExport) {
      document.removeEventListener('click', this._onDocClickCloseExport);
    }
    if (this._onKeyDownHandler) {
      document.removeEventListener('keydown', this._onKeyDownHandler);
    }
  }
}
