/**
 * PdfExportService.js
 *
 * Lazy-loaded vector PDF generator (jsPDF + jspdf-autotable) for:
 *  1. Production Manual PDF (Cover w/ overview photos, 10-stage overview, Prep & Tools,
 *     5-step procedure, per-stage BOM tables & checklists, Stage 03 test points, HOLD & conflicts,
 *     Inventory & Shortage summary, and Stage Sign-Off table)
 *  2. Current Stage PDF (selected stage 01..10)
 *  3. Parts List / BOM PDF (all 253 semantic parts grouped by value)
 *  4. Per-Part Solder Guide PDF (5-step procedure, landmarks, pinout, vector pad diagram, snapshot)
 *  5. Shortage List PDF (BOM ID, Item, Value, MPN, Need, On Hand, Short By, Supplier, Status)
 *
 * Rules:
 * - A4 portrait, real vector text & shapes.
 * - Strict data fidelity: ZERO cost, PO, payment, or reimbursement fields anywhere.
 * - If process-profile.json has no alloy/temp, none appears.
 */

let _cachedPdfDeps = null;

async function loadPdfDeps() {
  if (_cachedPdfDeps) return _cachedPdfDeps;
  const [jspdfMod, autoTableMod] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable')
  ]);
  const jsPDF = jspdfMod.jsPDF || jspdfMod.default;
  const autoTable = autoTableMod.default || autoTableMod.autoTable;
  _cachedPdfDeps = { jsPDF, autoTable };
  return _cachedPdfDeps;
}

function pdfSafe(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/[\u03A9\u2126]/g, ' ohm')
    .replace(/\s+ohm\b/g, ' ohm')
    .replace(/[\u00B5\u03BC]/g, 'u')
    .replace(/\u2713|\u2714/g, '[OK]')
    .replace(/\u25D0/g, '[PART]')
    .replace(/\u2715/g, '[X]')
    .replace(/\u2192|\u2794/g, '->')
    .replace(/\u2014|\u2013/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\xFF]/g, '');
}

function getBoardTitle(dataManager) {
  return pdfSafe(
    dataManager?.stagesData?.metadata?.board
    || dataManager?.assemblyData?.metadata?.board
    || '20Kg_DAQ_V1'
  );
}

function formatToday() {
  return new Date().toISOString().slice(0, 10);
}

async function fetchImageDataUrl(url) {
  try {
    if (typeof fetch !== 'function' || typeof window === 'undefined') return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) return null;
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function renderCoverPage(doc, { boardName, docTitle, partCount, bomCount, contents = [], topPhoto = null, btmPhoto = null }) {
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const dateStr = formatToday();

  doc.setFillColor(249, 115, 22);
  doc.rect(14, 24, 6, 42, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(234, 88, 12);
  doc.text('REUDE TECHNOLOGIES  |  PRODUCTION ASSEMBLY DOCUMENTATION', 24, 30);

  doc.setFontSize(21);
  doc.setTextColor(17, 24, 39);
  doc.text(pdfSafe(docTitle), 24, 42);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);
  doc.setTextColor(75, 85, 99);
  doc.text(`Board: ${boardName}`, 24, 52);
  doc.text(`Placed Parts: ${partCount}   |   BOM Lines: ${bomCount || 105}   |   Date: ${dateStr}`, 24, 60);

  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.line(14, 73, pageW - 14, 73);

  let cy = 83;
  if (contents.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(17, 24, 39);
    doc.text('Contents', 14, cy);
    cy += 7;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(55, 65, 81);
    contents.forEach((line, idx) => {
      doc.text(`${idx + 1}.  ${pdfSafe(line)}`, 18, cy);
      cy += 5.5;
    });
  }

  // Optional overview photos extracted from reference manual Page 1
  if ((topPhoto || btmPhoto) && cy < pageH - 76) {
    const imgY = Math.max(cy + 6, pageH - 95);
    const imgW = 86;
    const imgH = 58;
    try {
      if (topPhoto) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(75, 85, 99);
        doc.text('Board Top Overview (Reference Manual)', 14, imgY - 2);
        doc.addImage(topPhoto, 'JPEG', 14, imgY, imgW, imgH);
      }
      if (btmPhoto) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(75, 85, 99);
        doc.text('Board Bottom Overview (Reference Manual)', 110, imgY - 2);
        doc.addImage(btmPhoto, 'JPEG', 110, imgY, imgW, imgH);
      }
    } catch {
      // Skip overview images gracefully if JPEG decode fails
    }
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(107, 114, 128);
  doc.text('Data sourced strictly from DAQ_board_BOM.csv, Inventory.csv, DAQ ASSEMBLY GUIDE.pdf, DAQ_schematic.pdf & STEP/GLB.', 14, pageH - 20);
}

function applyHeadersAndFooters(doc, boardName, subtitle, { hasCover = false } = {}) {
  const pageCount = doc.getNumberOfPages();
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const dateStr = formatToday();

  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    if (!(hasCover && i === 1)) {
      doc.setDrawColor(229, 231, 235);
      doc.setLineWidth(0.3);
      doc.line(14, 16, pageW - 14, 16);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(31, 41, 55);
      doc.text(pdfSafe(boardName), 14, 11);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(107, 114, 128);
      doc.text(pdfSafe(subtitle), 14, 14.5);
      doc.text(`Date: ${dateStr}`, pageW - 14, 11, { align: 'right' });
    }

    doc.setDrawColor(229, 231, 235);
    doc.line(14, pageH - 13, pageW - 14, pageH - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(107, 114, 128);
    doc.text(`Page ${i} of ${pageCount}`, pageW - 14, pageH - 8, { align: 'right' });
  }
}

function drawStagePlacementDiagram(doc, stageObj, dataManager, boxX, boxY, boxW, boxH) {
  const parts = dataManager?.parts || [];
  if (!parts.length) return;
  const b = dataManager?.padsData?.metadata?.pcb_bounds_mm;
  let minX = -50, maxX = 50, minY = -40, maxY = 40;
  if (b && Array.isArray(b.x) && Array.isArray(b.y)) {
    const cx = (b.x[0] + b.x[1]) / 2;
    const cy = (b.y[0] + b.y[1]) / 2;
    minX = b.x[0] - cx; maxX = b.x[1] - cx;
    minY = b.y[0] - cy; maxY = b.y[1] - cy;
  }
  const boardW = Math.max(maxX - minX, 20);
  const boardH = Math.max(maxY - minY, 20);
  const pad = 7;
  const scale = Math.min((boxW - pad * 2) / boardW, (boxH - pad * 2 - 5) / boardH);
  const midX = boxX + boxW / 2;
  const midY = boxY + (boxH - 4) / 2;
  const cX = (minX + maxX) / 2;
  const cY = (minY + maxY) / 2;

  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(boxX, boxY, boxW, boxH, 2, 2, 'FD');

  // PCB board silhouette
  const pcbW = boardW * scale;
  const pcbH = boardH * scale;
  doc.setFillColor(30, 86, 49);
  doc.setDrawColor(20, 60, 34);
  doc.roundedRect(midX - pcbW / 2, midY - pcbH / 2, pcbW, pcbH, 1.5, 1.5, 'FD');

  const stNum = stageObj.stage;
  parts.forEach((p) => {
    const px = midX + (Number(p.x) - cX) * scale;
    const py = midY - (Number(p.y) - cY) * scale;
    const pst = Number(p.stage || 99);
    if (pst < stNum) {
      doc.setFillColor(148, 163, 184);
      doc.circle(px, py, 0.75, 'F');
    }
  });

  if (stNum === 3 && Array.isArray(stageObj.test_points)) {
    stageObj.test_points.forEach((tp) => {
      const px = midX + (Number(tp.pos_mm?.x || 0) - cX) * scale;
      const py = midY - (Number(tp.pos_mm?.y || 0) - cY) * scale;
      doc.setFillColor(tp.label === 'GND' ? 14 : 245, tp.label === 'GND' ? 165 : 158, tp.label === 'GND' ? 233 : 11);
      doc.circle(px, py, 2.0, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(255, 255, 255);
      doc.text(pdfSafe(tp.label), px + 2.4, py + 0.8);
    });
  } else {
    let labelCount = 0;
    parts.filter((p) => Number(p.stage) === stNum).forEach((p) => {
      const px = midX + (Number(p.x) - cX) * scale;
      const py = midY - (Number(p.y) - cY) * scale;
      const isBtm = p.side === 'bottom';
      doc.setFillColor(isBtm ? 56 : 249, isBtm ? 189 : 115, isBtm ? 248 : 22);
      doc.setDrawColor(255, 255, 255);
      doc.setLineWidth(0.2);
      const r = ['IC', 'Power IC', 'Connector', 'Inductor', 'MOSFET', 'Buzzer'].includes(p.type) ? 1.85 : 1.05;
      doc.circle(px, py, r, 'FD');
      if ((r > 1.5 || labelCount < 14) && p.reference) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.5);
        doc.setTextColor(255, 255, 255);
        doc.text(pdfSafe(p.reference), px + r + 0.6, py + 0.6);
        labelCount++;
      }
    });
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    pdfSafe(`PCB Placement Map — Stage ${stageObj.code} (Orange = Top, Blue = Bottom, Grey = Already Placed)`),
    boxX + 3,
    boxY + boxH - 1.8
  );
}

function renderStageSection(doc, autoTable, stageObj, stepObj, startY, pageW, dataManager) {
  const pageH = doc.internal.pageSize.getHeight();
  let y = startY;
  if (y > pageH - 55) {
    doc.addPage();
    y = 22;
  }

  const code = stageObj.code || String(stageObj.stage).padStart(2, '0');
  const title = stageObj.title || stepObj?.short_title || `Stage ${code}`;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(234, 88, 12);
  doc.text(pdfSafe(`Stage ${code}: ${title}`), 14, y);
  y += 5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(75, 85, 99);
  doc.text(pdfSafe(`Process: ${stageObj.process_word || ''}  |  Side: ${stageObj.side || ''}  |  3D Parts: ${stageObj.part_count ?? 0}`), 14, y);
  y += 4;

  if (stageObj.description) {
    const dLines = doc.splitTextToSize(pdfSafe(stageObj.description), pageW - 28);
    doc.text(dLines, 14, y);
    y += dLines.length * 3.6 + 2;
  }

  // Stage 01: Prep tools + checklist + bare PCB stock
  if (stageObj.stage === 1) {
    if (stageObj.bare_pcb_stock) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(31, 41, 55);
      doc.text(pdfSafe(`Bare PCB Stock: ${stageObj.bare_pcb_stock.item} — On hand: ${stageObj.bare_pcb_stock.on_hand_text}`), 14, y);
      y += 5;
    }
    if (Array.isArray(stageObj.tools)) {
      autoTable(doc, {
        startY: y,
        margin: { top: 21, bottom: 18, left: 14, right: 14 },
        showHead: 'everyPage',
        head: [['Required Workstation Tools (Production Manual Section 2)']],
        body: stageObj.tools.map((t) => [pdfSafe(t)]),
        styles: { fontSize: 7.8, cellPadding: 1.6 },
        headStyles: { fillColor: [55, 65, 81], textColor: [255, 255, 255] }
      });
      y = (doc.lastAutoTable?.finalY || y) + 4;
    }
    if (Array.isArray(stageObj.checklist)) {
      autoTable(doc, {
        startY: y,
        margin: { top: 21, bottom: 18, left: 14, right: 14 },
        showHead: 'everyPage',
        head: [['Prep Check', 'Verification Item', 'Status']],
        body: stageObj.checklist.map((c, idx) => [`1.${idx + 1}`, pdfSafe(c), '[  ]']),
        styles: { fontSize: 7.8, cellPadding: 1.6 },
        headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255] },
        columnStyles: { 0: { cellWidth: 16 }, 1: { cellWidth: 148 }, 2: { cellWidth: 18, halign: 'center' } }
      });
      y = (doc.lastAutoTable?.finalY || y) + 6;
    }
    return y;
  }

  const stagePlacedParts = (dataManager.parts || []).filter((p) => Number(p.stage) === stageObj.stage);

  // Visual PCB placement map for Stage 02..09
  if (stageObj.stage >= 2 && stageObj.stage <= 9) {
    if (y > pageH - 64) {
      doc.addPage();
      y = 22;
    }
    drawStagePlacementDiagram(doc, stageObj, dataManager, 14, y, pageW - 28, 42);
    y += 46;
  }

  // Stage 03: Test points verification + stop rule
  if (stageObj.stage === 3) {
    if (stageObj.stop_rule) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(185, 28, 28);
      const stopLines = doc.splitTextToSize(pdfSafe(stageObj.stop_rule), pageW - 28);
      doc.text(stopLines, 14, y);
      y += stopLines.length * 3.6 + 3;
    }
    if (Array.isArray(stageObj.checklist)) {
      autoTable(doc, {
        startY: y,
        margin: { top: 21, bottom: 18, left: 14, right: 14 },
        showHead: 'everyPage',
        head: [['#', 'Pre-Power & Bench Supply Check', 'Done']],
        body: stageObj.checklist.map((c, i) => [String(i + 1), pdfSafe(c), '[  ]']),
        styles: { fontSize: 7.6, cellPadding: 1.5 },
        headStyles: { fillColor: [55, 65, 81], textColor: [255, 255, 255] },
        columnStyles: { 0: { cellWidth: 10 }, 1: { cellWidth: 154 }, 2: { cellWidth: 18, halign: 'center' } }
      });
      y = (doc.lastAutoTable?.finalY || y) + 4;
    }
    if (Array.isArray(stageObj.test_points)) {
      autoTable(doc, {
        startY: y,
        margin: { top: 21, bottom: 18, left: 14, right: 14 },
        showHead: 'everyPage',
        head: [['BOM ID', 'Test Point', 'Net', 'Expected', 'Location / Landmark', 'Meas V', 'mA']],
        body: stageObj.test_points.map((tp) => {
          const m = dataManager.getStage3Measurement(tp.bom_id);
          return [
            pdfSafe(tp.bom_id),
            pdfSafe(tp.label),
            pdfSafe(tp.net),
            pdfSafe(tp.expected_v),
            pdfSafe(tp.landmark),
            pdfSafe(m?.v || '_____'),
            pdfSafe(m?.ma || '____')
          ];
        }),
        styles: { fontSize: 7.5, cellPadding: 1.6 },
        headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255] },
        columnStyles: { 0: { cellWidth: 18 }, 1: { cellWidth: 18, fontStyle: 'bold' }, 2: { cellWidth: 18 }, 3: { cellWidth: 22 }, 4: { cellWidth: 66 }, 5: { cellWidth: 20 }, 6: { cellWidth: 20 } }
      });
      y = (doc.lastAutoTable?.finalY || y) + 6;
    }
    return y;
  }

  // Stage 10: Final Inspection Checklist
  if (stageObj.stage === 10 && Array.isArray(stageObj.checklist)) {
    autoTable(doc, {
      startY: y,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      showHead: 'everyPage',
      head: [['#', 'Final Inspection & Functional Test Item', 'Pass']],
      body: stageObj.checklist.map((c, idx) => [String(idx + 1), pdfSafe(c), '[  ]']),
      styles: { fontSize: 7.8, cellPadding: 1.6 },
      headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255] },
      columnStyles: { 0: { cellWidth: 12 }, 1: { cellWidth: 152 }, 2: { cellWidth: 18, halign: 'center' } }
    });
    return (doc.lastAutoTable?.finalY || y) + 6;
  }

  // Assembly Stages 02, 04..09 -> BOM-Line tables in PDF order
  const bomIds = stageObj.bom_ids || [];
  if (bomIds.length > 0) {
    const bodyRows = bomIds.map((bid) => {
      const b = dataManager.bomById?.[bid] || { id: bid };
      const stageRefs = stagePlacedParts.filter((p) => p.bom_id === bid).map((p) => p.reference);
      const refsList = stageRefs.length > 0 ? stageRefs : (b.mapped_refs || []);
      const sampleMpn = b.mpn || stagePlacedParts.find((p) => p.bom_id === bid)?.mpn || '-';
      const pkgShort = (b.package || '').split(':').pop() || '-';
      const holdTag = b.hold ? '[HOLD] ' : (b.procurement_verify ? '[Verify] ' : '');
      return [
        pdfSafe(bid),
        pdfSafe(`${holdTag}${b.component || '-'}`),
        pdfSafe(b.value || '-'),
        pdfSafe(sampleMpn),
        pdfSafe(pkgShort),
        String(stageRefs.length || b.qty || 0),
        pdfSafe(refsList.join(', ') || '-')
      ];
    });

    autoTable(doc, {
      startY: y,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      showHead: 'everyPage',
      head: [['BOM ID', 'Component / Function', 'Value', 'MPN', 'Package', 'Qty', 'References']],
      body: bodyRows,
      styles: { fontSize: 7.0, cellPadding: 1.4, overflow: 'linebreak', textColor: [31, 41, 55] },
      headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [249, 250, 251] },
      columnStyles: {
        0: { cellWidth: 17, fontStyle: 'bold' },
        1: { cellWidth: 36 },
        2: { cellWidth: 23 },
        3: { cellWidth: 31 },
        4: { cellWidth: 29 },
        5: { cellWidth: 9, halign: 'center' },
        6: { cellWidth: 37 }
      }
    });
    return (doc.lastAutoTable?.finalY || y) + 7;
  }

  return y + 4;
}

export async function exportAssemblyGuidePDF(dataManager, opts = {}) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  const stages = dataManager.stagesData?.stages || [];
  const steps = dataManager.assemblyData?.steps || [];
  const totalParts = dataManager.parts?.length || 253;

  const [fetchedTop, fetchedBtm] = await Promise.all([
    opts.topPhoto ? Promise.resolve(opts.topPhoto) : fetchImageDataUrl('/data/overview_top.jpg'),
    opts.btmPhoto ? Promise.resolve(opts.btmPhoto) : fetchImageDataUrl('/data/overview_bottom.jpg')
  ]);
  const liveIso = typeof opts.captureBoardIso === 'function' ? opts.captureBoardIso() : null;

  renderCoverPage(doc, {
    boardName,
    docTitle: 'Step-by-Step PCB Assembly Manual',
    partCount: totalParts,
    bomCount: dataManager.bomLines?.length || 105,
    topPhoto: fetchedTop,
    btmPhoto: fetchedBtm,
    contents: [
      'Board Visual Overviews (Top, Bottom & 3D Assembly)',
      '10-Stage Production Sequence & Interactive 9-Step 3D Solder Order',
      '5-Step Standard Component Procedure (Identify, Locate, Orient, Solder, Inspect)',
      ...stages.map((s) => `Stage ${s.code}: ${s.title} (${s.part_count} parts)`),
      'HOLD Items, Verification Warnings & Cross-Source Conflicts',
      'Inventory Coverage, Shortage Summary & Stage Sign-Off Sheet'
    ]
  });

  // Page 2: Optional live 3D board snapshot + Stage Overview + 9-step summary + 5-step procedure
  doc.addPage();
  let y = 22;
  if (liveIso) {
    try {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(17, 24, 39);
      doc.text('3D PCB Board Reference View', 14, y);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, y + 2, pageW - 28, 52, 2, 2, 'S');
      doc.addImage(liveIso, 'PNG', 15, y + 3, pageW - 30, 50);
      y += 59;
    } catch {
      // Skip snapshot if canvas capture fails
    }
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(17, 24, 39);
  doc.text('10-Stage Assembly Sequence Overview', 14, y);
  y += 4;

  autoTable(doc, {
    startY: y,
    margin: { top: 21, bottom: 18, left: 14, right: 14 },
    showHead: 'everyPage',
    head: [['Stage', 'Title', 'Process', 'Side', '3D Parts']],
    body: stages.map((s) => [
      pdfSafe(s.code),
      pdfSafe(s.title),
      pdfSafe(s.process_word || ''),
      pdfSafe(s.side || ''),
      String(s.part_count ?? 0)
    ]),
    styles: { fontSize: 7.8, cellPadding: 1.6 },
    headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255] },
    columnStyles: { 0: { cellWidth: 14, fontStyle: 'bold' }, 1: { cellWidth: 66 }, 2: { cellWidth: 40 }, 3: { cellWidth: 38 }, 4: { cellWidth: 24, halign: 'center' } }
  });
  y = (doc.lastAutoTable?.finalY || y) + 7;

  const stdProc = dataManager.stagesData?.metadata?.standard_procedure || {};
  const procEntries = Object.entries(stdProc);
  if (procEntries.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(234, 88, 12);
    doc.text('5-Step Standard Component Procedure', 14, y);
    y += 4;
    autoTable(doc, {
      startY: y,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      showHead: 'everyPage',
      head: [['Step', 'Requirement']],
      body: procEntries.map(([k, v], i) => [`${i + 1}. ${pdfSafe(k)}`, pdfSafe(v)]),
      styles: { fontSize: 8, cellPadding: 1.8 },
      headStyles: { fillColor: [55, 65, 81], textColor: [255, 255, 255] },
      columnStyles: { 0: { cellWidth: 32, fontStyle: 'bold' }, 1: { cellWidth: 150 } }
    });
  }

  // Sections for each of the 10 stages (each with PCB Placement Map)
  doc.addPage();
  y = 22;
  stages.forEach((st) => {
    y = renderStageSection(doc, autoTable, st, null, y, pageW, dataManager);
  });

  // HOLD List & Cross-Source Conflicts
  doc.addPage();
  y = 22;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(185, 28, 28);
  doc.text('HOLD Items & Engineering Conflicts', 14, y);
  y += 5;

  const holds = dataManager.holdsData || {};
  const holdRows = [
    ...(holds.blocking || []).map((h) => ['BLOCKING HOLD', pdfSafe(h.bom_id), `Stage ${h.stage}`, pdfSafe(h.reason)]),
    ...(holds.procurement_verify || []).map((h) => ['VERIFY REEL', pdfSafe(h.bom_id), `Stage ${h.stage}`, pdfSafe(h.reason)])
  ];
  autoTable(doc, {
    startY: y,
    margin: { top: 21, bottom: 18, left: 14, right: 14 },
    showHead: 'everyPage',
    head: [['Type', 'BOM ID', 'Stage', 'Reason / Action Required']],
    body: holdRows,
    styles: { fontSize: 7.5, cellPadding: 1.6 },
    headStyles: { fillColor: [185, 28, 28], textColor: [255, 255, 255] },
    columnStyles: { 0: { cellWidth: 28, fontStyle: 'bold' }, 1: { cellWidth: 20 }, 2: { cellWidth: 18 }, 3: { cellWidth: 116 } }
  });
  y = (doc.lastAutoTable?.finalY || y) + 7;

  if (Array.isArray(holds.conflicts) && holds.conflicts.length > 0) {
    autoTable(doc, {
      startY: y,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      showHead: 'everyPage',
      head: [['Conflict ID', 'Topic', 'Documented Evidence (Unresolved)']],
      body: holds.conflicts.map((c) => [pdfSafe(c.id), pdfSafe(c.topic), pdfSafe(c.details)]),
      styles: { fontSize: 7.5, cellPadding: 1.6 },
      headStyles: { fillColor: [55, 65, 81], textColor: [255, 255, 255] },
      columnStyles: { 0: { cellWidth: 34, fontStyle: 'bold' }, 1: { cellWidth: 46 }, 2: { cellWidth: 102 } }
    });
  }

  // Inventory & Shortage Summary + Blank Sign-Off Page
  doc.addPage();
  y = 22;
  const cov = dataManager.getPartCoverageMap();
  const shortages = dataManager.getShortageRows();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(17, 24, 39);
  doc.text('Inventory & Shortage Summary', 14, y);
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(75, 85, 99);
  doc.text(`Placed Parts Covered: ${cov.coveredCount} / ${cov.totalParts}   |   Missing Parts: ${cov.missingCount}   |   Short BOM Lines: ${shortages.length}`, 14, y);
  y += 5;

  if (shortages.length > 0) {
    autoTable(doc, {
      startY: y,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      showHead: 'everyPage',
      head: [['BOM ID', 'Item', 'MPN', 'Need', 'On Hand', 'Short By', 'Supplier']],
      body: shortages.map((r) => [
        pdfSafe(r.bom_id),
        pdfSafe(r.item),
        pdfSafe(r.mpn || '-'),
        String(r.need),
        String(r.on_hand),
        String(r.short_by),
        pdfSafe(r.supplier || '-')
      ]),
      styles: { fontSize: 7.2, cellPadding: 1.5 },
      headStyles: { fillColor: [198, 40, 40], textColor: [255, 255, 255] },
      columnStyles: { 0: { cellWidth: 18, fontStyle: 'bold' }, 1: { cellWidth: 48 }, 2: { cellWidth: 36 }, 3: { cellWidth: 14, halign: 'center' }, 4: { cellWidth: 16, halign: 'center' }, 5: { cellWidth: 16, halign: 'center' }, 6: { cellWidth: 34 } }
    });
    y = (doc.lastAutoTable?.finalY || y) + 8;
  }

  if (y > pageH - 75) {
    doc.addPage();
    y = 22;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(17, 24, 39);
  doc.text('Stage Sign-Off Sheet', 14, y);
  y += 4;
  autoTable(doc, {
    startY: y,
    margin: { top: 21, bottom: 18, left: 14, right: 14 },
    showHead: 'everyPage',
    head: [['Stage', 'Title', 'Operator', 'Date', 'Signature']],
    body: stages.map((s) => [pdfSafe(s.code), pdfSafe(s.title), '', '', '']),
    styles: { fontSize: 8, cellPadding: 3.2, minCellHeight: 8 },
    headStyles: { fillColor: [31, 41, 55], textColor: [255, 255, 255] },
    columnStyles: { 0: { cellWidth: 16, fontStyle: 'bold' }, 1: { cellWidth: 66 }, 2: { cellWidth: 38 }, 3: { cellWidth: 26 }, 4: { cellWidth: 36 } }
  });

  applyHeadersAndFooters(doc, boardName, 'Production & Assembly Manual', { hasCover: true });
  doc.save(`20Kg_DAQ_V1_Production_Manual_${formatToday()}.pdf`);
}

export async function exportCurrentStepPDF(dataManager, stepNum) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const pageW = doc.internal.pageSize.getWidth();

  const stepObj = (dataManager.assemblyData?.steps || []).find((s) => s.step === stepNum);
  const stageObj = dataManager.getStageData?.(stepNum);

  if (stepObj && Array.isArray(stepObj.parts) && stepObj.parts.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(234, 88, 12);
    doc.text(pdfSafe(`${stepObj.label || `Step ${stepNum}`}: ${stepObj.title || ''}`), 14, 24);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(75, 85, 99);
    doc.text(pdfSafe(`Process: ${stepObj.process || ''}  |  Side: ${stepObj.side || ''}  |  Parts: ${stepObj.count ?? stepObj.parts.length}`), 14, 29.5);

    autoTable(doc, {
      startY: 34,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      showHead: 'everyPage',
      head: [['Reference', 'Value', 'MPN', 'Footprint', 'Description']],
      body: stepObj.parts.map((sp) => {
        const full = (sp.id ? dataManager?.getPartByCompId?.(sp.id) : null) || sp;
        return [
          pdfSafe(full.reference || '-'),
          pdfSafe(full.value || full.mpn || '-'),
          pdfSafe(full.mpn || '-'),
          pdfSafe(full.footprint || '-'),
          pdfSafe(full.description || full.function || '-')
        ];
      }),
      styles: { fontSize: 7.4, cellPadding: 1.5, overflow: 'linebreak', textColor: [31, 41, 55] },
      headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [249, 250, 251] },
      columnStyles: { 0: { cellWidth: 20, fontStyle: 'bold' }, 1: { cellWidth: 32 }, 2: { cellWidth: 36 }, 3: { cellWidth: 34 }, 4: { cellWidth: 60 } }
    });
  } else if (stageObj) {
    renderStageSection(doc, autoTable, stageObj, stepObj, 24, pageW, dataManager);
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('No assembly step selected (Bare Board).', 14, 24);
  }

  applyHeadersAndFooters(doc, boardName, stepObj ? `${stepObj.label || `Step ${stepNum}`}: ${stepObj.title || ''}` : 'Step Sheet');
  doc.save(`20Kg_DAQ_V1_Step_${String(stepNum || 0).padStart(2, '0')}_${formatToday()}.pdf`);
}

export async function exportBOMPartsListPDF(dataManager) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const parts = dataManager.parts || [];

  const groups = new Map();
  parts.forEach((p) => {
    const key = [p.value || '', p.type || '', p.mpn || '', p.manufacturer || '', p.footprint || '', p.description || ''].join('||');
    if (!groups.has(key)) {
      groups.set(key, {
        value: p.value || '-',
        type: p.type || '-',
        mpn: p.mpn || '-',
        manufacturer: p.manufacturer || '-',
        footprint: p.footprint || '-',
        description: p.description || p.function || '-',
        qty: 0,
        refs: []
      });
    }
    const g = groups.get(key);
    g.qty += 1;
    if (p.reference) g.refs.push(p.reference);
  });

  const rows = Array.from(groups.values()).sort((a, b) => b.qty - a.qty);
  rows.forEach((g) => g.refs.sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true })));

  renderCoverPage(doc, {
    boardName,
    docTitle: 'Bill of Materials (Grouped by Value)',
    partCount: parts.length,
    bomCount: dataManager.bomLines?.length || 105,
    contents: [
      `Grouped Semantic BOM (${rows.length} unique value groups, ${parts.length} total parts)`,
      'Reference designators matched 1-to-1 with 3D PCB geometry'
    ]
  });

  doc.addPage();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(17, 24, 39);
  doc.text('Grouped Bill of Materials (All 253 Placed Parts)', 14, 24);

  autoTable(doc, {
    startY: 30,
    margin: { top: 21, bottom: 18, left: 14, right: 14 },
    showHead: 'everyPage',
    head: [['Qty', 'Type', 'Value', 'MPN', 'Manufacturer', 'Footprint', 'Description', 'References']],
    body: rows.map((g) => [
      String(g.qty),
      pdfSafe(g.type),
      pdfSafe(g.value),
      pdfSafe(g.mpn),
      pdfSafe(g.manufacturer),
      pdfSafe(g.footprint),
      pdfSafe(g.description),
      pdfSafe(g.refs.join(', '))
    ]),
    styles: { fontSize: 6.8, cellPadding: 1.4, overflow: 'linebreak', textColor: [31, 41, 55] },
    headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [249, 250, 251] },
    columnStyles: {
      0: { cellWidth: 9, halign: 'center', fontStyle: 'bold' },
      1: { cellWidth: 18 },
      2: { cellWidth: 22 },
      3: { cellWidth: 26 },
      4: { cellWidth: 21 },
      5: { cellWidth: 25 },
      6: { cellWidth: 30 },
      7: { cellWidth: 31 }
    }
  });

  applyHeadersAndFooters(doc, boardName, 'Bill of Materials (BOM)', { hasCover: true });
  doc.save(`20Kg_DAQ_V1_BOM_Parts_List_${formatToday()}.pdf`);
}

function drawFootprintVectorBox(doc, padInfo, solderFromText, boxX, boxY, boxW, boxH) {
  doc.setDrawColor(209, 213, 219);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(boxX, boxY, boxW, boxH, 2, 2, 'FD');

  const pads = padInfo?.pads || [];
  if (pads.length === 0) {
    doc.setFontSize(8);
    doc.setTextColor(107, 114, 128);
    doc.text('No pad geometry available.', boxX + boxW / 2, boxY + boxH / 2, { align: 'center' });
    return;
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  pads.forEach((p) => {
    const hw = (p.width_mm || 0.8) / 2;
    const hh = (p.height_mm || 0.8) / 2;
    minX = Math.min(minX, p.x_mm - hw);
    maxX = Math.max(maxX, p.x_mm + hw);
    minY = Math.min(minY, p.y_mm - hh);
    maxY = Math.max(maxY, p.y_mm + hh);
  });

  const spanX = Math.max(maxX - minX, 1);
  const spanY = Math.max(maxY - minY, 1);
  const innerPad = 12;
  const scale = Math.min((boxW - innerPad * 2) / spanX, (boxH - innerPad * 2) / spanY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const midBoxX = boxX + boxW / 2;
  const midBoxY = boxY + boxH / 2 - 2;

  pads.forEach((p) => {
    const px = midBoxX + (p.x_mm - cx) * scale;
    const py = midBoxY - (p.y_mm - cy) * scale;
    const pw = Math.max((p.width_mm || 0.6) * scale, 1.2);
    const ph = Math.max((p.height_mm || 0.6) * scale, 1.2);

    if (p.is_thermal) {
      doc.setFillColor(192, 132, 252);
      doc.setDrawColor(126, 34, 206);
    } else if (p.is_mechanical) {
      doc.setFillColor(251, 191, 36);
      doc.setDrawColor(180, 83, 9);
    } else if (String(p.number) === '1') {
      doc.setFillColor(249, 115, 22);
      doc.setDrawColor(194, 65, 12);
    } else {
      doc.setFillColor(253, 186, 116);
      doc.setDrawColor(234, 88, 12);
    }
    doc.setLineWidth(0.25);

    if (p.shape === 'circle') {
      doc.circle(px, py, Math.max(pw, ph) / 2, 'FD');
    } else {
      doc.rect(px - pw / 2, py - ph / 2, pw, ph, 'FD');
    }

    const isPin1 = String(p.number) === '1';
    if (isPin1 || pads.length <= 32) {
      doc.setFont('helvetica', isPin1 ? 'bold' : 'normal');
      doc.setFontSize(isPin1 ? 7 : 5.5);
      doc.setTextColor(17, 24, 39);
      doc.text(String(p.number), px, py + 0.8, { align: 'center' });
    }
    if (isPin1) {
      doc.setFillColor(234, 88, 12);
      doc.circle(px - pw / 2 - 1.8, py - ph / 2 - 1.5, 1.1, 'F');
    }
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.8);
  doc.setTextColor(75, 85, 99);
  const legend = pdfSafe(
    `${padInfo.pad_count} pads${padInfo.pitch_mm ? ` · ${padInfo.pitch_mm} mm pitch` : ''}${solderFromText ? ` · ${solderFromText}` : ''}${padInfo.approximate ? ' · Approx (STEP/GLB)' : ''}`
  );
  doc.text(legend, boxX + 3.5, boxY + boxH - 2.2);
}

export async function exportPartSolderGuidePDF(arg1, arg2, arg3 = {}) {
  // Normalize arguments whether called as (dataManager, partMeta, opts) or (partMeta, dataManager, captureFn)
  let dataManager = arg1;
  let partMeta = arg2;
  let opts = arg3;
  if (arg1 && !arg1.parts && arg2 && arg2.parts) {
    partMeta = arg1;
    dataManager = arg2;
    opts = typeof arg3 === 'function' ? { captureSnapshot: arg3 } : (arg3 || {});
  } else if (typeof arg3 === 'function') {
    opts = { captureSnapshot: arg3 };
  }

  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  const guideData = dataManager.getSolderGuideForPart(partMeta);
  const guide = guideData?.guide || {};
  const padInfo = guideData?.padInfo;
  const holdSt = dataManager.getPartHoldStatus?.(partMeta) || {};

  const isTH = partMeta.mount_type === 'through_hole';
  const isBottom = partMeta.side === 'bottom';
  const solderFromBottom = isTH || isBottom || !!padInfo?.solder_from_opposite_side;
  const solderFromText = solderFromBottom
    ? (isTH ? 'Bottom side (insert from Top)' : 'Bottom side')
    : 'Top side';

  let y = 23;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(17, 24, 39);
  const heading = partMeta.display_name
    || [partMeta.reference, partMeta.value || partMeta.mpn, partMeta.footprint].filter(Boolean).join(' · ');
  doc.text(doc.splitTextToSize(pdfSafe(heading), pageW - 28), 14, y);
  y += 8;

  if (holdSt.blocked) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(185, 28, 28);
    const holdLines = doc.splitTextToSize(pdfSafe(`HOLD BLOCKED: ${holdSt.reason}`), pageW - 28);
    doc.text(holdLines, 14, y);
    y += holdLines.length * 3.6 + 3;
  }

  const lms = Array.isArray(partMeta.landmarks) ? partMeta.landmarks.join('; ') : '-';
  const detailsRows = [
    ['BOM ID / Ref', pdfSafe(`${partMeta.bom_id || '-'} / ${partMeta.reference || '-'}`)],
    ['Type / Value', pdfSafe(`${partMeta.type || '-'} / ${partMeta.value || '-'}`)],
    ['MPN / Mfr', pdfSafe([partMeta.mpn, partMeta.manufacturer].filter(Boolean).join(' / ') || '-')],
    ['Footprint', pdfSafe(partMeta.footprint || '-')],
    ['Side / Mount', pdfSafe(`${isBottom ? 'Bottom' : 'Top'} / ${isTH ? 'Through-Hole' : 'SMD'}`)],
    ['Solder From', pdfSafe(solderFromText)],
    ['Locate Landmarks', pdfSafe(lms)],
    ['Pads / Pitch', padInfo ? pdfSafe(`${padInfo.pad_count} pads${padInfo.pitch_mm ? `, ${padInfo.pitch_mm} mm pitch` : ''}`) : '-']
  ];

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 104 },
    tableWidth: 92,
    body: detailsRows,
    styles: { fontSize: 7.0, cellPadding: 1.25, overflow: 'linebreak', textColor: [31, 41, 55] },
    columnStyles: {
      0: { cellWidth: 27, fontStyle: 'bold', fillColor: [243, 244, 246] },
      1: { cellWidth: 65 }
    },
    theme: 'grid'
  });

  drawFootprintVectorBox(doc, padInfo, `Solder: ${solderFromText}`, 112, y, pageW - 126, 56);

  try {
    const snapUrl = typeof opts.captureSnapshot === 'function' ? opts.captureSnapshot() : null;
    if (snapUrl) {
      doc.setDrawColor(209, 213, 219);
      doc.roundedRect(112, y + 58, pageW - 126, 26, 1.5, 1.5, 'S');
      doc.addImage(snapUrl, 'PNG', 113, y + 59, pageW - 128, 24);
    }
  } catch {
    // Graceful skip if 3D snapshot unavailable
  }

  y = Math.max(doc.lastAutoTable?.finalY || y, y + 86) + 4;

  if (Array.isArray(partMeta.pin_names) && partMeta.pin_names.length > 0 && y < pageH - 65) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(31, 41, 55);
    doc.text('Connector Pinout', 14, y);
    y += 3.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    const pinLines = doc.splitTextToSize(pdfSafe(partMeta.pin_names.join('   |   ')), pageW - 28);
    doc.text(pinLines, 14, y);
    y += pinLines.length * 3.4 + 3;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(234, 88, 12);
  doc.text('5-Step Standard Procedure (Identify, Locate, Orient, Solder, Inspect)', 14, y);
  y += 3;

  const procRows = [
    ['1. Identify', `Compare BOM ID (${partMeta.bom_id || '-'}), value, and MPN with reel/bag label.`],
    ['2. Locate', `${partMeta.reference || '-'} (${isBottom ? 'Bottom' : 'Top'}) — ${lms}`],
    ['3. Orient', 'Align Pin 1 dot, polarity mark, or connector key with PCB pads before heating.'],
    ...(guide.steps || []).map((st) => [`4.${st.step} Solder`, `${st.title}: ${st.description}`]),
    ['5. Inspect', (guide.inspect || []).join('; ') || 'Verify fillet wetting, alignment, and absence of bridges or tombstones.']
  ];

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14 },
    showHead: 'everyPage',
    tableWidth: 182,
    head: [['Stage', 'Procedure Details']],
    body: procRows.map(([k, v]) => [pdfSafe(k), pdfSafe(v)]),
    styles: { fontSize: 7.2, cellPadding: 1.4, overflow: 'linebreak' },
    headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255] },
    columnStyles: { 0: { cellWidth: 32, fontStyle: 'bold' }, 1: { cellWidth: 150 } }
  });

  const label = pdfSafe(partMeta.reference || partMeta.id || 'Part');
  applyHeadersAndFooters(doc, boardName, `Part Solder Guide: ${label}`);
  doc.save(`Solder_Guide_${label}_${formatToday()}.pdf`);
}

export async function exportShortageListPDF(dataManager) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const rows = dataManager.getShortageRows?.() || [];

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(185, 28, 28);
  doc.text('Material Shortage List', 14, 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(75, 85, 99);
  doc.text(`Board: ${boardName}   |   BOM Lines Short: ${rows.length}   |   Generated: ${formatToday()}`, 14, 30);

  if (rows.length === 0) {
    doc.setFontSize(10);
    doc.setTextColor(21, 128, 61);
    doc.text('All BOM requirements are fully covered by current on-hand / confirmed stock.', 14, 42);
  } else {
    autoTable(doc, {
      startY: 35,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      showHead: 'everyPage',
      head: [['BOM ID', 'Item', 'Value', 'MPN', 'Need', 'On Hand', 'Short By', 'Supplier', 'Status']],
      body: rows.map((r) => [
        pdfSafe(r.bom_id),
        pdfSafe(r.item),
        pdfSafe(r.value || '-'),
        pdfSafe(r.mpn || '-'),
        String(r.need),
        String(r.on_hand),
        String(r.short_by),
        pdfSafe(r.supplier || '-'),
        pdfSafe(r.procurement_status || '-')
      ]),
      styles: { fontSize: 6.9, cellPadding: 1.4, overflow: 'linebreak', textColor: [31, 41, 55] },
      headStyles: { fillColor: [198, 40, 40], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [254, 242, 242] },
      columnStyles: {
        0: { cellWidth: 16, fontStyle: 'bold' },
        1: { cellWidth: 34 },
        2: { cellWidth: 18 },
        3: { cellWidth: 30 },
        4: { cellWidth: 12, halign: 'center' },
        5: { cellWidth: 15, halign: 'center' },
        6: { cellWidth: 15, halign: 'center', fontStyle: 'bold' },
        7: { cellWidth: 22 },
        8: { cellWidth: 20 }
      }
    });
  }

  applyHeadersAndFooters(doc, boardName, 'Material Shortage List');
  doc.save(`20Kg_DAQ_V1_Shortage_List_${formatToday()}.pdf`);
  return { ok: true, count: rows.length };
}

export const PdfExportService = {
  exportAssemblyGuidePDF,
  exportCurrentStepPDF,
  exportBOMPartsListPDF,
  exportPartSolderGuidePDF,
  exportShortageListPDF
};
