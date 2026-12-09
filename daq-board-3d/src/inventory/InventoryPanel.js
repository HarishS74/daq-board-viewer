/**
 * InventoryPanel.js
 *
 * Left dockable (~340px) Inventory panel matching the Light Studio theme.
 * Supports BOM line allocation, per-reference overrides, "Link stock" queue,
 * "Other items" read-only group, keyboard navigation (Up/Down/Space/N),
 * shortage exports (CSV & PDF), and JSON import/export.
 */
function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class InventoryPanel {
  constructor({ dataManager, inventoryMode, onHighlightBomParts, onClose, showToast }) {
    this.dataManager = dataManager;
    this.inventoryMode = inventoryMode;
    this.onHighlightBomParts = onHighlightBomParts || (() => {});
    this.onClose = onClose || (() => {});
    this.showToast = showToast || (() => {});

    this.isVisible = false;
    this.filterStatus = 'all'; // all | missing | partial | available
    this.groupBy = 'stage'; // stage | type
    this.searchQuery = '';
    this.expandedBomIds = new Set();
    this.showLinkQueue = false;
    this.showOtherItems = false;
    this.focusedBomId = null;

    this.el = null;
    this._unsubscribeData = null;
    this._onKeyDown = (e) => this._handleKeyDown(e);
    this._buildDom();
  }

  _buildDom() {
    this.el = document.createElement('aside');
    this.el.id = 'inventoryPanel';
    this.el.className = 'inv-panel';
    this.el.style.display = 'none';
    this.el.tabIndex = 0;

    this.el.innerHTML = `
      <div class="inv-header">
        <div>
          <div class="inv-kicker">INVENTORY &amp; KITTING</div>
          <h3 class="inv-title">Stock Allocation</h3>
        </div>
        <button class="inv-close-btn" id="invCloseBtn" type="button" title="Exit Inventory Mode">✕</button>
      </div>

      <div class="inv-summary-bar" id="invSummaryBar"></div>

      <div class="inv-controls">
        <input type="text" id="invSearchInput" class="inv-search" placeholder="Search BOM ID, MPN, value, ref…" autocomplete="off" spellcheck="false">
        <div class="inv-chips" id="invFilterChips"></div>
        <div class="inv-toggles-row">
          <div class="inv-group-toggle" role="group" aria-label="Group by">
            <button type="button" class="inv-seg-btn active" data-inv-grp="stage">Stage</button>
            <button type="button" class="inv-seg-btn" data-inv-grp="type">Type</button>
          </div>
          <label class="inv-check-inline" title="Dim covered parts in 3D so missing parts stand out">
            <input type="checkbox" id="invOnlyMissingChk">
            <span>Show only missing</span>
          </label>
        </div>
      </div>

      <div class="inv-body" id="invBodyList"></div>

      <div class="inv-footer">
        <div class="inv-footer-actions">
          <button type="button" class="inv-btn-sm primary" id="invBtnMarkGroup" title="Mark visible filtered BOM lines as In Kit">✓ Mark visible in kit</button>
          <button type="button" class="inv-btn-sm" id="invBtnShortCsv" title="Download shortage list CSV">Shortage CSV</button>
          <button type="button" class="inv-btn-sm" id="invBtnShortPdf" title="Download shortage list PDF">Shortage PDF</button>
          <button type="button" class="inv-btn-sm" id="invBtnExportJson" title="Export inventory &amp; inspection JSON">Export JSON</button>
          <button type="button" class="inv-btn-sm" id="invBtnImportJson" title="Import inventory JSON">Import JSON</button>
          <button type="button" class="inv-btn-sm warn" id="invBtnReset" title="Clear all checks and reset to sheet quantities">Uncheck all</button>
        </div>
        <input type="file" id="invImportFile" accept=".json,application/json" style="display:none;">
        <div class="inv-save-note" id="invSaveNote">Saved on this device · Keys: ↑/↓ select · Space toggle · N next</div>
      </div>
    `;

    document.body.appendChild(this.el);

    this.el.querySelector('#invCloseBtn').addEventListener('click', () => this.onClose());
    this.el.querySelector('#invSearchInput').addEventListener('input', (e) => {
      this.searchQuery = (e.target.value || '').trim().toLowerCase();
      this.render();
    });
    this.el.querySelectorAll('[data-inv-grp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.groupBy = btn.dataset.invGrp;
        this.el.querySelectorAll('[data-inv-grp]').forEach((b) => b.classList.toggle('active', b === btn));
        this.render();
      });
    });
    this.el.querySelector('#invOnlyMissingChk').addEventListener('change', (e) => {
      this.inventoryMode?.setShowOnlyMissing(e.target.checked);
    });

    this.el.querySelector('#invBtnMarkGroup').addEventListener('click', () => {
      const visibleIds = this._getFilteredBomLines().map((x) => x.bomId);
      if (!visibleIds.length) return;
      this.dataManager.markGroupAvailable(visibleIds);
      this.showToast(`Marked ${visibleIds.length} BOM lines as Available.`, 'success');
    });

    this.el.querySelector('#invBtnShortCsv').addEventListener('click', () => {
      const n = this.dataManager.exportShortageCSV();
      this.showToast(`Exported Shortage CSV (${n} lines short).`, 'success');
    });

    this.el.querySelector('#invBtnShortPdf').addEventListener('click', async () => {
      const { exportShortageListPDF } = await import('../pdf/PdfExportService.js');
      const res = await exportShortageListPDF(this.dataManager);
      if (res?.ok) {
        this.showToast(`Downloaded Shortage PDF (${res.count} lines short).`, 'success');
      } else {
        this.showToast(res?.error || 'Shortage PDF export failed.', 'error');
      }
    });

    this.el.querySelector('#invBtnExportJson').addEventListener('click', () => {
      this.dataManager.exportInventoryJSON();
      this.showToast('Inventory JSON exported.', 'success');
    });

    const fileInput = this.el.querySelector('#invImportFile');
    this.el.querySelector('#invBtnImportJson').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (this.dataManager.importInventoryJSON(parsed)) {
          this.showToast('Inventory state imported and applied.', 'success');
        } else {
          this.showToast('Invalid inventory JSON structure.', 'error');
        }
      } catch {
        this.showToast('Failed to read inventory JSON file.', 'error');
      } finally {
        fileInput.value = '';
      }
    });

    this.el.querySelector('#invBtnReset').addEventListener('click', () => {
      this.dataManager.resetInventoryToSheet();
      this.showToast('Reset inventory quantities to Inventory.csv values.', 'info');
    });

    this.el.addEventListener('keydown', this._onKeyDown);
  }

  show() {
    this.isVisible = true;
    this.el.style.display = 'flex';
    if (!this._unsubscribeData) {
      this._unsubscribeData = this.dataManager.onChange(() => {
        if (this.isVisible) this.render();
      });
    }
    this.render();
  }

  hide() {
    this.isVisible = false;
    this.el.style.display = 'none';
    if (this._unsubscribeData) {
      this._unsubscribeData();
      this._unsubscribeData = null;
    }
  }

  _getBomTypeLabel(bom) {
    const c = (bom.component || '').toLowerCase();
    const pkg = (bom.package || '').toLowerCase();
    if (c.includes('resistor')) return 'Resistors';
    if (c.includes('capacitor')) return 'Capacitors';
    if (pkg.includes('jst') || pkg.includes('header') || c.includes('usb') || c.includes('rj45') || c.includes('jack') || c.includes('xt60') || c.includes('connector')) return 'Connectors & Headers';
    if (pkg.includes('testpoint') || c.includes('test point')) return 'Test Points';
    if (c.includes('led') || c.includes('buzzer')) return 'LEDs & Buzzer';
    if (c.includes('diode') || c.includes('tvs') || c.includes('esd') || c.includes('mosfet') || c.includes('transistor')) return 'Discretes & Protection';
    if (c.includes('crystal')) return 'Crystals';
    return 'ICs, Regulators & Passives';
  }

  _getAllLineStatuses() {
    return (this.dataManager.bomLines || []).map((b) => this.dataManager.getBomLineStatus(b.id)).filter(Boolean);
  }

  _getFilteredBomLines() {
    const q = this.searchQuery;
    return this._getAllLineStatuses().filter((st) => {
      if (this.filterStatus === 'missing' && st.confirmed) return false;
      if (this.filterStatus === 'available' && !st.confirmed) return false;
      if (!q) return true;
      const b = st.bom;
      const hay = `${b.id} ${b.component} ${b.value} ${b.mpn} ${b.package} ${(b.mapped_refs || []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }

  render() {
    if (!this.isVisible) return;
    const cov = this.dataManager.getPartCoverageMap();
    const allStatuses = this._getAllLineStatuses();
    const counts = {
      all: allStatuses.length,
      missing: allStatuses.filter((s) => !s.confirmed).length,
      available: allStatuses.filter((s) => s.confirmed).length
    };

    const summaryEl = this.el.querySelector('#invSummaryBar');
    summaryEl.innerHTML = `
      <div class="inv-sum-main">
        <span class="inv-dot covered"></span>
        <strong>In Kit ${cov.coveredCount} / ${cov.totalParts} parts</strong>
        <span class="inv-sep">·</span>
        <span class="inv-dot missing"></span>
        <strong class="inv-missing-txt">Needed ${cov.missingCount}</strong>
      </div>
      ${cov.unlinkedCount > 0 ? `<div class="inv-sum-sub">Unlinked parts: ${cov.unlinkedCount}</div>` : ''}
    `;

    const chipsEl = this.el.querySelector('#invFilterChips');
    chipsEl.innerHTML = [
      ['all', `All (${counts.all})`],
      ['missing', `Needed (${counts.missing})`],
      ['available', `In Kit (${counts.available})`]
    ].map(([key, label]) => `
      <button type="button" class="inv-chip ${key} ${this.filterStatus === key ? 'active' : ''}" data-filter="${key}">${label}</button>
    `).join('');
    chipsEl.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filterStatus = btn.dataset.filter;
        this.render();
      });
    });

    const bodyEl = this.el.querySelector('#invBodyList');
    const filtered = this._getFilteredBomLines();

    // Group rows by stage or type
    const groups = new Map();
    filtered.forEach((st) => {
      const gKey = this.groupBy === 'stage'
        ? `Stage ${String(st.bom.stage).padStart(2, '0')} · ${(this.dataManager.getStageData(st.bom.stage)?.title || '')}`
        : this._getBomTypeLabel(st.bom);
      if (!groups.has(gKey)) groups.set(gKey, []);
      groups.get(gKey).push(st);
    });

    const sortedGroupEntries = Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));

    let html = '';
    if (sortedGroupEntries.length === 0) {
      html += '<div class="inv-empty">No matching BOM lines found.</div>';
    } else {
      sortedGroupEntries.forEach(([groupName, rows]) => {
        html += `<div class="inv-group-hdr">${escHtml(groupName)} <span class="inv-group-cnt">${rows.length}</span></div>`;
        rows.forEach((st) => {
          html += this._renderBomRowHtml(st);
        });
      });
    }

    // "Link stock" queue section
    const queue = this.dataManager.inventoryData?.link_stock_queue || [];
    const unresolvedQueue = queue.filter((q) => !this.dataManager.invState.linkedStock?.[q.inv_id]);
    html += `
      <div class="inv-section-collapse">
        <button type="button" class="inv-collapse-hdr" id="invToggleQueue">
          <span>${this.showLinkQueue ? '▾' : '▸'} Link stock queue</span>
          <span class="inv-q-badge">${unresolvedQueue.length} unlinked / ${queue.length}</span>
        </button>
        ${this.showLinkQueue ? this._renderLinkQueueHtml(queue) : ''}
      </div>
    `;

    // "Other items" read-only section
    const others = this.dataManager.inventoryData?.other_items || [];
    html += `
      <div class="inv-section-collapse">
        <button type="button" class="inv-collapse-hdr" id="invToggleOthers">
          <span>${this.showOtherItems ? '▾' : '▸'} Other items (Sensors / Misc / Bare PCB)</span>
          <span class="inv-q-badge neutral">${others.length}</span>
        </button>
        ${this.showOtherItems ? this._renderOtherItemsHtml(others) : ''}
      </div>
    `;

    bodyEl.innerHTML = html;

    // Bind events inside bodyEl
    this._bindBodyEvents(bodyEl, cov);

    const saveNote = this.el.querySelector('#invSaveNote');
    if (saveNote) {
      saveNote.textContent = this.dataManager.lastSaveFailed
        ? 'Storage blocked (in-memory only) · Keys: ↑/↓ · Space · N'
        : 'Saved on this device · Keys: ↑/↓ select · Space toggle · N next';
    }
  }

  _renderBomRowHtml(st) {
    const b = st.bom;
    const isExp = this.expandedBomIds.has(b.id);
    const isFocus = this.focusedBomId === b.id;
    const statusMeta = st.confirmed
      ? { icon: '✓', label: 'Marked', cls: 'available' }
      : { icon: '○', label: 'Needed', cls: 'missing' };

    const cov = this.dataManager.getPartCoverageMap();
    const titleLine = [b.component, b.value].filter(Boolean).join(' · ') || b.id;
    const pkgShort = (b.package || '').split(':').pop() || '-';

    let refsHtml = '';
    if (isExp) {
      const mrefs = b.mapped_refs || [];
      if (mrefs.length === 0) {
        refsHtml = '<div class="inv-ref-empty">No 3D footprint placed (BOM-only / Test Point)</div>';
      } else {
        refsHtml = `<div class="inv-ref-list">` + mrefs.map((ref) => {
          const rc = cov.byRef[ref];
          const isCov = Boolean(rc?.covered);
          return `
            <label class="inv-ref-chip ${isCov ? 'covered' : 'missing'}" data-ref-chip="${escHtml(ref)}" data-bom-id="${escHtml(b.id)}">
              <input type="checkbox" class="inv-ref-chk" data-ref="${escHtml(ref)}" ${isCov ? 'checked' : ''}>
              <span class="inv-ref-ico">${isCov ? '✓' : '✕'}</span>
              <span class="inv-ref-name">${escHtml(ref)}</span>
            </label>
          `;
        }).join('') + `</div>`;
      }
    }

    return `
      <div class="inv-row ${statusMeta.cls} ${isFocus ? 'focused' : ''}" data-bom-row="${escHtml(b.id)}">
        <div class="inv-row-top">
          <button type="button" class="inv-exp-btn" data-expand-bom="${escHtml(b.id)}" title="Expand references">${isExp ? '▾' : '▸'}</button>
          <span class="inv-st-pill ${statusMeta.cls}" title="${statusMeta.label}">
            <span>${statusMeta.icon}</span>
            <span>${statusMeta.label}</span>
          </span>
          <span class="inv-bom-id">${escHtml(b.id)}</span>
          ${st.holdActive ? `<span class="inv-hold-badge" title="${escHtml(b.hold_reason)}">HOLD</span>` : ''}
          ${st.substituteConfirm ? `<span class="inv-sub-badge" title="BOM allows AP2114 or AMS1117; stock has AMS1117">Substitute: confirm</span>` : ''}
        </div>
        <div class="inv-row-desc" title="${escHtml(titleLine)} (${escHtml(pkgShort)})">
          ${escHtml(titleLine)} · <span class="inv-pkg">${escHtml(pkgShort)}</span>
        </div>
        <div class="inv-row-inputs">
          <span class="inv-need">Need <strong>${st.required}</strong></span>
          <label class="inv-oh-label">On hand
            <input type="number" min="0" class="inv-oh-input" data-oh-bom="${escHtml(b.id)}" value="${st.onHand}">
          </label>
          <label class="inv-avail-label">
            <input type="checkbox" class="inv-avail-chk" data-avail-bom="${escHtml(b.id)}" ${st.confirmed ? 'checked' : ''}>
            <span>In Kit</span>
          </label>
        </div>
        ${refsHtml}
      </div>
    `;
  }

  _renderLinkQueueHtml(queue) {
    const boms = this.dataManager.bomLines || [];
    return `<div class="inv-q-list">` + queue.map((q) => {
      const currentLink = this.dataManager.invState.linkedStock?.[q.inv_id] || '';
      const opts = [`<option value="">— Link to BOM line —</option>`];
      const cands = new Set(q.candidate_bom_ids || []);
      const ordered = [
        ...boms.filter((b) => cands.has(b.id)),
        ...boms.filter((b) => !cands.has(b.id))
      ];
      ordered.forEach((b) => {
        const star = cands.has(b.id) ? '★ ' : '';
        opts.push(`<option value="${escHtml(b.id)}" ${currentLink === b.id ? 'selected' : ''}>${star}${escHtml(b.id)} · ${escHtml(b.value || b.component || b.mpn)}</option>`);
      });
      return `
        <div class="inv-q-row">
          <div class="inv-q-title">${escHtml(q.item)} <span class="inv-q-qty">(On hand: ${escHtml(q.on_hand_text)})</span></div>
          <div class="inv-q-reason">${escHtml(q.queue_reason || '')}</div>
          <select class="inv-q-select" data-link-inv="${escHtml(q.inv_id)}">${opts.join('')}</select>
        </div>
      `;
    }).join('') + `</div>`;
  }

  _renderOtherItemsHtml(others) {
    return `<div class="inv-other-list">` + others.map((o) => `
      <div class="inv-other-row">
        <span class="inv-other-sec">${escHtml(o.section)}</span>
        <span class="inv-other-item">${escHtml(o.item)}</span>
        <span class="inv-other-qty">${escHtml(o.on_hand_text)}</span>
      </div>
    `).join('') + `</div>`;
  }

  _bindBodyEvents(bodyEl) {
    bodyEl.querySelectorAll('[data-expand-bom]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const bid = btn.dataset.expandBom;
        if (this.expandedBomIds.has(bid)) this.expandedBomIds.delete(bid);
        else this.expandedBomIds.add(bid);
        this.render();
      });
    });

    bodyEl.querySelectorAll('[data-bom-row]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'BUTTON' || e.target.tagName === 'LABEL') return;
        const bid = row.dataset.bomRow;
        this.focusedBomId = bid;
        this.inventoryMode?.setSelectedHighlight(bid, null);
        this.onHighlightBomParts(bid);
        this.render();
      });
    });

    bodyEl.querySelectorAll('[data-oh-bom]').forEach((inp) => {
      inp.addEventListener('change', (e) => {
        e.stopPropagation();
        this.dataManager.setBomLineOnHand(inp.dataset.ohBom, inp.value);
      });
    });

    bodyEl.querySelectorAll('[data-avail-bom]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        e.stopPropagation();
        this.dataManager.setBomLineConfirmed(chk.dataset.availBom, chk.checked);
      });
    });

    bodyEl.querySelectorAll('.inv-ref-chk').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        e.stopPropagation();
        this.dataManager.setRefCoverageOverride(chk.dataset.ref, chk.checked);
      });
    });

    bodyEl.querySelectorAll('[data-ref-chip]').forEach((chip) => {
      chip.addEventListener('click', (e) => {
        if (e.target.tagName === 'INPUT') return;
        const ref = chip.dataset.refChip;
        const bid = chip.dataset.bomId;
        this.inventoryMode?.setSelectedHighlight(bid, ref);
        this.onHighlightBomParts(bid, ref);
      });
    });

    bodyEl.querySelector('#invToggleQueue')?.addEventListener('click', () => {
      this.showLinkQueue = !this.showLinkQueue;
      this.render();
    });

    bodyEl.querySelector('#invToggleOthers')?.addEventListener('click', () => {
      this.showOtherItems = !this.showOtherItems;
      this.render();
    });

    bodyEl.querySelectorAll('[data-link-inv]').forEach((sel) => {
      sel.addEventListener('change', () => {
        this.dataManager.linkStockRow(sel.dataset.linkInv, sel.value);
        this.showToast(sel.value ? `Linked stock row to ${sel.value}` : 'Unlinked stock row', 'info');
      });
    });
  }

  _handleKeyDown(e) {
    if (!this.isVisible) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) {
      return;
    }
    const visible = this._getFilteredBomLines();
    if (!visible.length) return;
    const curIdx = visible.findIndex((x) => x.bomId === this.focusedBomId);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = visible[Math.min(visible.length - 1, curIdx + 1)];
      this.focusedBomId = next.bomId;
      this.inventoryMode?.setSelectedHighlight(next.bomId, null);
      this.onHighlightBomParts(next.bomId);
      this.render();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = visible[Math.max(0, curIdx <= 0 ? 0 : curIdx - 1)];
      this.focusedBomId = prev.bomId;
      this.inventoryMode?.setSelectedHighlight(prev.bomId, null);
      this.onHighlightBomParts(prev.bomId);
      this.render();
    } else if (e.key === ' ') {
      if (curIdx >= 0) {
        e.preventDefault();
        const cur = visible[curIdx];
        this.dataManager.setBomLineConfirmed(cur.bomId, !cur.confirmed);
      }
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      const targetIdx = curIdx >= 0 ? curIdx : 0;
      const cur = visible[targetIdx];
      this.dataManager.setBomLineConfirmed(cur.bomId, true);
      const next = visible[Math.min(visible.length - 1, targetIdx + 1)];
      this.focusedBomId = next.bomId;
      this.inventoryMode?.setSelectedHighlight(next.bomId, null);
      this.onHighlightBomParts(next.bomId);
      this.render();
    }
  }

  dispose() {
    this.hide();
    if (this.el) {
      this.el.removeEventListener('keydown', this._onKeyDown);
      this.el.remove();
      this.el = null;
    }
  }
}
