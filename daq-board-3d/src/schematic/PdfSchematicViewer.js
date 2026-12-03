/**
 * PdfSchematicViewer.js
 *
 * Lazy-loaded zoomable PDF.js schematic viewer for DAQ_schematic.pdf.
 * - Worker hosted locally at ./pdf.worker.min.mjs (zero CDN calls).
 * - HiDPI canvas rendering at devicePixelRatio with page cache & crisp zoom-stop re-render.
 * - Mouse wheel zoom around cursor, drag pan, touch pan & pinch zoom, double-click zoom.
 * - Corner controls: Zoom In, Zoom Out, Fit to Width, Reset, Download PDF.
 * - Per-sheet zoom memory across sheets 1..4.
 * - PDF text layer click detection for reference designators (U1, J6, R45...) -> locatePart(ref).
 */

const PDF_URL = './schematics/DAQ_schematic.pdf';
const WORKER_URL = './pdf.worker.min.mjs';
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 5.0;
const MAX_CANVAS_DIM = 4096;
const REF_DESIGNATOR_RE = /\b(IC\d+|BZ\d+|FB\d+|TP\d+|[UJQDYLRFC]\d+)\b/g;

export class PdfSchematicViewer {
  constructor({
    viewportEl,
    toolbarTitleEl,
    zoomTextEl,
    loadingBarEl,
    onLocatePart,
    onSheetTitlesLoaded,
    showToast
  }) {
    this.viewportEl = viewportEl;
    this.toolbarTitleEl = toolbarTitleEl;
    this.zoomTextEl = zoomTextEl;
    this.loadingBarEl = loadingBarEl;
    this.onLocatePart = onLocatePart;
    this.onSheetTitlesLoaded = onSheetTitlesLoaded;
    this.showToast = showToast;

    this.pdfjsLib = null;
    this.pdfDoc = null;
    this.numPages = 4;
    this.currentPage = 1;
    this.isLoading = false;
    this.isInitialized = false;

    // Per-sheet view state: pageNum -> { zoom, panX, panY, fitWidthZoom, baseWidth, baseHeight }
    this.sheetState = new Map();
    // Rendered offscreen canvas cache: `${pageNum}@${scale.toFixed(2)}@${dpr.toFixed(2)}` -> { canvas, cssW, cssH, textItems, viewport }
    this.pageCache = new Map();

    // DOM elements inside viewportEl
    this.stageEl = null;
    this.canvasEl = null;
    this.textLayerEl = null;

    // Interaction state
    this.isDragging = false;
    this.dragMoved = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.panStartX = 0;
    this.panStartY = 0;

    this.pinchActive = false;
    this.pinchStartDist = 0;
    this.pinchStartZoom = 1.0;
    this.pinchMidX = 0;
    this.pinchMidY = 0;

    this.rerenderTimer = null;
    this.renderSerial = 0;
    this.activeRenderedScale = null;
    this.activeRenderedPage = null;

    this.defaultSheetTitles = {
      1: 'Sheet 1: Root / MCU + Connectors + LDOs',
      2: 'Sheet 2: Sensors / HX711 x3 + TLV9062 Op-Amps',
      3: 'Sheet 3: Ethernet (W5500) + CAN (TJA1051T)',
      4: 'Sheet 4: Buck Converter (LM76003 12V->5V)'
    };

    this._setupDOM();
    this._bindEvents();
  }

  _setupDOM() {
    if (!this.viewportEl) return;
    this.viewportEl.innerHTML = '';

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'pdf-schematic-stage';

    this.canvasEl = document.createElement('canvas');
    this.canvasEl.className = 'pdf-schematic-canvas';
    this.stageEl.appendChild(this.canvasEl);

    this.textLayerEl = document.createElement('div');
    this.textLayerEl.className = 'pdf-text-layer';
    this.stageEl.appendChild(this.textLayerEl);

    this.viewportEl.appendChild(this.stageEl);

    // Small corner controls inside the viewer
    const corner = document.createElement('div');
    corner.className = 'pdf-corner-controls';
    corner.innerHTML = `
      <button class="pdf-ctrl-btn" data-action="zoom-in" type="button" title="Zoom In (+)">+</button>
      <button class="pdf-ctrl-btn" data-action="zoom-out" type="button" title="Zoom Out (−)">−</button>
      <button class="pdf-ctrl-btn text" data-action="fit-width" type="button" title="Fit to Width">Fit</button>
      <button class="pdf-ctrl-btn text" data-action="reset" type="button" title="Reset View">Reset</button>
      <button class="pdf-ctrl-btn text primary" data-action="download" type="button" title="Download original schematic PDF">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        <span>Download PDF</span>
      </button>
    `;
    corner.addEventListener('mousedown', (e) => e.stopPropagation());
    corner.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    corner.addEventListener('dblclick', (e) => e.stopPropagation());

    corner.querySelectorAll('.pdf-ctrl-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = btn.getAttribute('data-action');
        if (act === 'zoom-in') this.zoomBy(1.25);
        else if (act === 'zoom-out') this.zoomBy(0.8);
        else if (act === 'fit-width') this.fitToWidth();
        else if (act === 'reset') this.resetView();
        else if (act === 'download') this.downloadOriginalPdf();
      });
    });

    this.viewportEl.appendChild(corner);
  }

  _setLoadingProgress(visible, pct = 30) {
    if (!this.loadingBarEl) return;
    const fill = this.loadingBarEl.querySelector('.pdf-loading-fill');
    if (visible) {
      this.loadingBarEl.style.display = 'block';
      if (fill) fill.style.width = `${Math.min(100, Math.max(8, pct))}%`;
    } else {
      if (fill) fill.style.width = '100%';
      setTimeout(() => {
        if (!this.isLoading && this.loadingBarEl) {
          this.loadingBarEl.style.display = 'none';
        }
      }, 180);
    }
  }

  async ensureLoaded() {
    if (this.isInitialized && this.pdfDoc) return;
    if (this.isLoading) return;

    this.isLoading = true;
    this._setLoadingProgress(true, 18);

    try {
      const pdfjsLib = await import('pdfjs-dist');
      pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER_URL;
      this.pdfjsLib = pdfjsLib;
      this._setLoadingProgress(true, 45);

      const loadingTask = pdfjsLib.getDocument({
        url: PDF_URL,
        disableAutoFetch: false,
        disableStream: false
      });

      loadingTask.onProgress = (prog) => {
        if (prog.total > 0) {
          const pct = 45 + Math.round((prog.loaded / prog.total) * 45);
          this._setLoadingProgress(true, pct);
        }
      };

      this.pdfDoc = await loadingTask.promise;
      this.numPages = this.pdfDoc.numPages || 4;

      // Try reading PDF outline / page labels if present
      try {
        const outline = await this.pdfDoc.getOutline();
        if (outline && outline.length > 0 && this.onSheetTitlesLoaded) {
          const titles = {};
          outline.forEach((item, idx) => {
            if (item.title && idx < this.numPages) {
              titles[idx + 1] = item.title;
            }
          });
          if (Object.keys(titles).length > 0) {
            this.onSheetTitlesLoaded(titles);
          }
        }
      } catch {
        // No outline in PDF; keep default sheet labels
      }

      this.isInitialized = true;
      this.isLoading = false;
      this._setLoadingProgress(false, 100);
      await this.showPage(this.currentPage);
    } catch (err) {
      this.isLoading = false;
      this._setLoadingProgress(false, 0);
      console.error('Failed to load DAQ_schematic.pdf:', err);
      if (this.showToast) {
        this.showToast('Unable to load DAQ_schematic.pdf', 'warning');
      }
    }
  }

  async showPage(pageNum) {
    const p = Math.max(1, Math.min(this.numPages, Number(pageNum) || 1));
    this.currentPage = p;

    if (this.toolbarTitleEl) {
      this.toolbarTitleEl.textContent = this.defaultSheetTitles[p] || `Sheet ${p}`;
    }

    if (!this.pdfDoc) {
      await this.ensureLoaded();
      return;
    }

    // Initialize or restore sheet zoom state
    let st = this.sheetState.get(p);
    if (!st) {
      const page = await this.pdfDoc.getPage(p);
      const vp1 = page.getViewport({ scale: 1.0 });
      const rect = this.viewportEl.getBoundingClientRect();
      const vw = Math.max(rect.width || 460, 200);
      const vh = Math.max(rect.height || 280, 160);
      const fitW = vw / vp1.width;
      const fitContain = Math.min(vw / vp1.width, vh / vp1.height);
      const initialZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fitContain));
      const panX = (vw - vp1.width * initialZoom) / 2;
      const panY = (vh - vp1.height * initialZoom) / 2;
      st = {
        zoom: initialZoom,
        panX,
        panY,
        fitWidthZoom: fitW,
        fitContainZoom: fitContain,
        baseWidth: vp1.width,
        baseHeight: vp1.height
      };
      this.sheetState.set(p, st);
    }

    await this._renderCurrentPageCrisp();
  }

  _getCurrentState() {
    return this.sheetState.get(this.currentPage) || {
      zoom: 1.0,
      panX: 0,
      panY: 0,
      fitWidthZoom: 1.0,
      fitContainZoom: 1.0,
      baseWidth: 800,
      baseHeight: 560
    };
  }

  _applyStageTransform() {
    const st = this._getCurrentState();
    if (!this.stageEl) return;

    const renderedZoom = (this.activeRenderedPage === this.currentPage && this.activeRenderedScale)
      ? this.activeRenderedScale
      : st.zoom;
    const cssScale = st.zoom / renderedZoom;

    this.stageEl.style.transform = `translate(${st.panX}px, ${st.panY}px) scale(${cssScale})`;
    if (this.zoomTextEl) {
      this.zoomTextEl.textContent = `${Math.round(st.zoom * 100)}%`;
    }
  }

  _scheduleCrispRerender() {
    if (this.rerenderTimer) clearTimeout(this.rerenderTimer);
    this.rerenderTimer = setTimeout(() => {
      this.rerenderTimer = null;
      this._renderCurrentPageCrisp();
    }, 140);
  }

  async _renderCurrentPageCrisp() {
    if (!this.pdfDoc || !this.canvasEl) return;
    const pageNum = this.currentPage;
    const st = this._getCurrentState();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const serial = ++this.renderSerial;

    // Cap pixel scale so canvas never exceeds MAX_CANVAS_DIM
    const maxScaleForDim = Math.min(
      MAX_CANVAS_DIM / Math.max(st.baseWidth, 1),
      MAX_CANVAS_DIM / Math.max(st.baseHeight, 1)
    ) / dpr;
    const targetScale = Math.max(MIN_ZOOM, Math.min(st.zoom, maxScaleForDim));
    const cacheKey = `${pageNum}@${targetScale.toFixed(2)}@${dpr.toFixed(2)}`;

    let cached = this.pageCache.get(cacheKey);
    if (!cached) {
      this._setLoadingProgress(true, 65);
      const page = await this.pdfDoc.getPage(pageNum);
      if (serial !== this.renderSerial) return;

      const cssViewport = page.getViewport({ scale: targetScale });
      const pxViewport = page.getViewport({ scale: targetScale * dpr });

      const offCanvas = document.createElement('canvas');
      offCanvas.width = Math.max(1, Math.floor(pxViewport.width));
      offCanvas.height = Math.max(1, Math.floor(pxViewport.height));
      const ctx = offCanvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, offCanvas.width, offCanvas.height);

      await page.render({ canvasContext: ctx, viewport: pxViewport }).promise;
      if (serial !== this.renderSerial) return;

      let textItems = [];
      try {
        const textContent = await page.getTextContent();
        textItems = textContent.items || [];
      } catch {
        textItems = [];
      }

      cached = {
        canvas: offCanvas,
        cssW: cssViewport.width,
        cssH: cssViewport.height,
        viewport: cssViewport,
        textItems
      };

      // Bound cache size to 12 rendered pages
      if (this.pageCache.size >= 12) {
        const oldestKey = this.pageCache.keys().next().value;
        this.pageCache.delete(oldestKey);
      }
      this.pageCache.set(cacheKey, cached);
      this._setLoadingProgress(false, 100);
    }

    if (serial !== this.renderSerial) return;

    this.canvasEl.width = cached.canvas.width;
    this.canvasEl.height = cached.canvas.height;
    this.canvasEl.style.width = `${cached.cssW}px`;
    this.canvasEl.style.height = `${cached.cssH}px`;
    const dstCtx = this.canvasEl.getContext('2d', { alpha: false });
    dstCtx.drawImage(cached.canvas, 0, 0);

    this.stageEl.style.width = `${cached.cssW}px`;
    this.stageEl.style.height = `${cached.cssH}px`;
    this.activeRenderedPage = pageNum;
    this.activeRenderedScale = targetScale;

    this._renderTextLayer(cached);
    this._applyStageTransform();
  }

  _renderTextLayer(cached) {
    if (!this.textLayerEl || !this.pdfjsLib) return;
    this.textLayerEl.innerHTML = '';
    this.textLayerEl.style.width = `${cached.cssW}px`;
    this.textLayerEl.style.height = `${cached.cssH}px`;

    const items = cached.textItems || [];
    if (items.length === 0) return;

    const Util = this.pdfjsLib.Util;
    const vp = cached.viewport;

    items.forEach((item) => {
      const str = (item.str || '').trim();
      if (!str) return;

      const tx = Util.transform(vp.transform, item.transform);
      const fontHeight = Math.hypot(tx[2], tx[3]) || 10;
      const angle = Math.atan2(tx[1], tx[0]);
      const span = document.createElement('span');
      span.className = 'pdf-text-span';
      span.textContent = item.str;
      span.style.left = `${tx[4]}px`;
      span.style.top = `${tx[5] - fontHeight}px`;
      span.style.fontSize = `${fontHeight}px`;
      if (item.width) {
        span.style.width = `${item.width * vp.scale}px`;
      }
      if (Math.abs(angle) > 0.01) {
        span.style.transform = `rotate(${angle}rad)`;
      }

      const matches = str.match(REF_DESIGNATOR_RE);
      if (matches && matches.length > 0) {
        span.classList.add('clickable-ref');
        span.dataset.ref = matches[0].toUpperCase();
        span.title = `Locate ${matches[0].toUpperCase()} in 3D`;
      }

      this.textLayerEl.appendChild(span);
    });
  }

  zoomAroundPoint(targetZoom, clientX, clientY) {
    if (!this.viewportEl) return;
    const st = this._getCurrentState();
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, targetZoom));
    if (Math.abs(clamped - st.zoom) < 0.0001) return;

    const rect = this.viewportEl.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;

    const ratio = clamped / st.zoom;
    st.panX = mx - (mx - st.panX) * ratio;
    st.panY = my - (my - st.panY) * ratio;
    st.zoom = clamped;

    this._applyStageTransform();
    this._scheduleCrispRerender();
  }

  zoomBy(factor) {
    if (!this.viewportEl) return;
    const rect = this.viewportEl.getBoundingClientRect();
    const st = this._getCurrentState();
    this.zoomAroundPoint(st.zoom * factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  fitToWidth() {
    if (!this.viewportEl) return;
    const st = this._getCurrentState();
    const rect = this.viewportEl.getBoundingClientRect();
    const vw = Math.max(rect.width || 460, 200);
    const fitW = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, vw / Math.max(st.baseWidth, 1)));
    st.fitWidthZoom = fitW;
    st.zoom = fitW;
    st.panX = 0;
    st.panY = Math.max(0, (rect.height - st.baseHeight * fitW) / 2);
    this._applyStageTransform();
    this._renderCurrentPageCrisp();
  }

  resetView() {
    if (!this.viewportEl) return;
    const st = this._getCurrentState();
    const rect = this.viewportEl.getBoundingClientRect();
    const vw = Math.max(rect.width || 460, 200);
    const vh = Math.max(rect.height || 280, 160);
    const fitContain = Math.min(vw / Math.max(st.baseWidth, 1), vh / Math.max(st.baseHeight, 1));
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, fitContain));
    st.zoom = z;
    st.panX = (vw - st.baseWidth * z) / 2;
    st.panY = (vh - st.baseHeight * z) / 2;
    this._applyStageTransform();
    this._renderCurrentPageCrisp();
  }

  downloadOriginalPdf() {
    const a = document.createElement('a');
    a.href = PDF_URL;
    a.download = 'DAQ_schematic.pdf';
    a.click();
    if (this.showToast) {
      this.showToast('Downloading DAQ_schematic.pdf', 'success');
    }
  }

  _bindEvents() {
    if (!this.viewportEl) return;

    // Drag to pan
    this._onMouseDown = (e) => {
      if (e.button !== 0) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      const st = this._getCurrentState();
      this.panStartX = st.panX;
      this.panStartY = st.panY;
      this.viewportEl.classList.add('grabbing');
    };
    this.viewportEl.addEventListener('mousedown', this._onMouseDown);

    this._onMouseMove = (e) => {
      if (!this.isDragging) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      if (Math.hypot(dx, dy) > 4) this.dragMoved = true;
      const st = this._getCurrentState();
      st.panX = this.panStartX + dx;
      st.panY = this.panStartY + dy;
      this._applyStageTransform();
    };
    window.addEventListener('mousemove', this._onMouseMove);

    this._onMouseUp = () => {
      if (!this.isDragging) return;
      this.isDragging = false;
      this.viewportEl.classList.remove('grabbing');
    };
    window.addEventListener('mouseup', this._onMouseUp);

    // Click on text-layer reference designator -> locate part in 3D
    this.viewportEl.addEventListener('click', (e) => {
      if (this.dragMoved) return;
      const target = e.target;
      if (target && target.classList?.contains('clickable-ref')) {
        const ref = target.dataset.ref;
        if (ref && this.onLocatePart) {
          this.onLocatePart(ref);
        }
      }
    });

    // Double-click to zoom in around cursor
    this.viewportEl.addEventListener('dblclick', (e) => {
      e.preventDefault();
      const st = this._getCurrentState();
      this.zoomAroundPoint(st.zoom * 1.5, e.clientX, e.clientY);
    });

    // Mouse wheel zoom around cursor
    this.viewportEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      const st = this._getCurrentState();
      this.zoomAroundPoint(st.zoom * factor, e.clientX, e.clientY);
    }, { passive: false });

    // Touch pan & pinch zoom
    this.viewportEl.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        this.pinchActive = false;
        this.isDragging = true;
        this.dragMoved = false;
        this.dragStartX = e.touches[0].clientX;
        this.dragStartY = e.touches[0].clientY;
        const st = this._getCurrentState();
        this.panStartX = st.panX;
        this.panStartY = st.panY;
      } else if (e.touches.length === 2) {
        this.isDragging = false;
        this.pinchActive = true;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        this.pinchStartDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
        this.pinchStartZoom = this._getCurrentState().zoom;
        this.pinchMidX = (t1.clientX + t2.clientX) / 2;
        this.pinchMidY = (t1.clientY + t2.clientY) / 2;
      }
    }, { passive: true });

    this.viewportEl.addEventListener('touchmove', (e) => {
      if (this.pinchActive && e.touches.length === 2) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY) || 1;
        const midX = (t1.clientX + t2.clientX) / 2;
        const midY = (t1.clientY + t2.clientY) / 2;
        const targetZoom = this.pinchStartZoom * (dist / this.pinchStartDist);
        this.zoomAroundPoint(targetZoom, midX, midY);
      } else if (this.isDragging && e.touches.length === 1) {
        e.preventDefault();
        const dx = e.touches[0].clientX - this.dragStartX;
        const dy = e.touches[0].clientY - this.dragStartY;
        if (Math.hypot(dx, dy) > 4) this.dragMoved = true;
        const st = this._getCurrentState();
        st.panX = this.panStartX + dx;
        st.panY = this.panStartY + dy;
        this._applyStageTransform();
      }
    }, { passive: false });

    this.viewportEl.addEventListener('touchend', (e) => {
      if (e.touches.length < 2 && this.pinchActive) {
        this.pinchActive = false;
        this._scheduleCrispRerender();
      }
      if (e.touches.length === 0) {
        this.isDragging = false;
      }
    }, { passive: true });
  }

  destroy() {
    if (this._rerenderTimer) {
      clearTimeout(this._rerenderTimer);
      this._rerenderTimer = null;
    }
    if (this._onMouseMove) window.removeEventListener('mousemove', this._onMouseMove);
    if (this._onMouseUp) window.removeEventListener('mouseup', this._onMouseUp);
    if (this.viewportEl && this._onMouseDown) {
      this.viewportEl.removeEventListener('mousedown', this._onMouseDown);
    }
    this.pageCache?.clear?.();
  }
}
