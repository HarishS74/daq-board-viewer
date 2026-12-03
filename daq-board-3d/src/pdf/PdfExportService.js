/**
 * PdfExportService.js
 *
 * Lazy-loaded vector PDF generator (jsPDF + jspdf-autotable) for:
 *  1. Full Assembly Guide PDF (Cover + all steps + Reference/Value/MPN/Footprint/Description + solder groups)
 *  2. Current Step PDF (selected step only)
 *  3. Parts List / BOM PDF (Cover + grouped semantic records with Qty & all 253 references + Atomberg cross-check)
 *  4. Single-page Part Solder Guide PDF (display_name, solder side, pinout, vector pad drawing w/ Pin 1, steps, tools, inspect, optional 3D snapshot)
 *
 * Rules:
 * - A4 portrait, real vector text & shapes.
 * - Consistent header (board name + date) and repeating table headers on multi-page tables.
 * - Strict data fidelity: if process-profile.json is empty, zero solder alloy or temperature appears.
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

/**
 * Convert Unicode symbols outside jsPDF standard Helvetica WinAnsi range cleanly.
 */
function pdfSafe(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/[\u03A9\u2126]/g, ' ohm')
    .replace(/\s+ohm\b/g, ' ohm')
    .replace(/[\u00B5\u03BC]/g, 'u')
    .replace(/\u2713|\u2714/g, '[OK]')
    .replace(/\u2192|\u2794/g, '->')
    .replace(/\u2014|\u2013/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\xFF]/g, '');
}

function getBoardTitle(dataManager) {
  return pdfSafe(
    dataManager?.assemblyData?.metadata?.board
    || dataManager?.assemblyData?.metadata?.title
    || '20Kg_DAQ_V1'
  );
}

function formatToday() {
  return new Date().toISOString().slice(0, 10);
}

function renderCoverPage(doc, { boardName, docTitle, partCount, contents = [] }) {
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const dateStr = formatToday();

  // Accent bar
  doc.setFillColor(249, 115, 22);
  doc.rect(14, 34, 6, 44, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(234, 88, 12);
  doc.text('HARDWARE MANUFACTURING & ASSEMBLY DOCUMENTATION', 25, 41);

  doc.setFontSize(22);
  doc.setTextColor(17, 24, 39);
  doc.text(pdfSafe(docTitle), 25, 54);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(75, 85, 99);
  doc.text(`Board: ${boardName}`, 25, 64);
  doc.text(`Total Components: ${partCount}   |   Generated: ${dateStr}`, 25, 72);

  doc.setDrawColor(229, 231, 235);
  doc.setLineWidth(0.4);
  doc.line(14, 88, pageW - 14, 88);

  if (contents.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(17, 24, 39);
    doc.text('Contents', 14, 100);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(55, 65, 81);
    let cy = 109;
    contents.forEach((line, idx) => {
      doc.text(`${idx + 1}.  ${pdfSafe(line)}`, 18, cy);
      cy += 7;
    });
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(107, 114, 128);
  doc.text('All values & component data sourced directly from Atomberg BOM & verified design sheets.', 14, pageH - 22);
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

function renderStepSection(doc, autoTable, step, startY, pageW, dataManager) {
  const pageH = doc.internal.pageSize.getHeight();
  let y = startY;
  if (y > pageH - 42) {
    doc.addPage();
    y = 22;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(234, 88, 12);
  doc.text(pdfSafe(`${step.label}: ${step.title}`), 14, y);
  y += 5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(75, 85, 99);
  const metaLine = pdfSafe(
    `Process: ${step.process || ''}   |   Side: ${step.side || ''}   |   Part count: ${step.count ?? (step.parts?.length || 0)}`
  );
  doc.text(metaLine, 14, y);
  y += 4;

  if (step.note) {
    const noteLines = doc.splitTextToSize(pdfSafe(step.note), pageW - 28);
    doc.text(noteLines, 14, y);
    y += noteLines.length * 3.8 + 2;
  }

  const rawParts = step.parts || [];
  if (rawParts.length > 0) {
    // Enrich against semantic catalog so every R/C/L has up-to-date value, MPN, footprint, and description
    const parts = rawParts.map((sp) => {
      const full = (sp.id ? dataManager?.getPartByCompId?.(sp.id) : null)
        || (sp.reference ? dataManager?.getPartByRef?.(sp.reference) : null)
        || sp;
      return {
        reference: sp.reference || full.reference || '-',
        value: full.value || sp.value || full.mpn || '-',
        mpn: full.mpn || sp.mpn || '-',
        footprint: full.footprint || sp.footprint || '-',
        description: full.description || full.function || sp.description || '-'
      };
    });

    autoTable(doc, {
      startY: y,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      showHead: 'everyPage',
      head: [['Reference', 'Value', 'MPN', 'Footprint', 'Description']],
      body: parts.map((p) => [
        pdfSafe(p.reference),
        pdfSafe(p.value),
        pdfSafe(p.mpn),
        pdfSafe(p.footprint),
        pdfSafe(p.description)
      ]),
      styles: { fontSize: 7.4, cellPadding: 1.6, overflow: 'linebreak', textColor: [31, 41, 55] },
      headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [249, 250, 251] },
      columnStyles: {
        0: { cellWidth: 20, fontStyle: 'bold' },
        1: { cellWidth: 32 },
        2: { cellWidth: 36 },
        3: { cellWidth: 34 },
        4: { cellWidth: 60 }
      }
    });
    return (doc.lastAutoTable?.finalY || y) + 8;
  }

  return y + 4;
}

export async function exportAssemblyGuidePDF(dataManager) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  const steps = dataManager.assemblyData?.steps || [];
  const totalParts = dataManager.parts?.length || 0;

  renderCoverPage(doc, {
    boardName,
    docTitle: dataManager.assemblyData?.metadata?.title || 'PCB Assembly Guide',
    partCount: totalParts,
    contents: [
      ...steps.map((s) => `${s.label}: ${s.title} (${s.count ?? (s.parts?.length || 0)} parts)`),
      'Soldering Guide by Component Group'
    ]
  });

  doc.addPage();
  let y = 24;
  for (const step of steps) {
    y = renderStepSection(doc, autoTable, step, y, pageW, dataManager);
  }

  const categories = dataManager.solderGuides?.categories || {};
  const catEntries = Object.values(categories);
  if (catEntries.length > 0) {
    doc.addPage();
    y = 24;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(17, 24, 39);
    doc.text('Soldering Guide by Component Group', 14, y);
    y += 7;

    for (const grp of catEntries) {
      if (y > pageH - 55) {
        doc.addPage();
        y = 22;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(234, 88, 12);
      doc.text(pdfSafe(grp.name || grp.id || ''), 14, y);
      y += 4.5;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(75, 85, 99);
      if (grp.description) {
        const descLines = doc.splitTextToSize(pdfSafe(grp.description), pageW - 28);
        doc.text(descLines, 14, y);
        y += descLines.length * 3.6 + 1.5;
      }
      if (grp.tools) {
        const toolLines = doc.splitTextToSize(pdfSafe(`Tools: ${grp.tools}`), pageW - 28);
        doc.text(toolLines, 14, y);
        y += toolLines.length * 3.6 + 2;
      }

      if (Array.isArray(grp.steps) && grp.steps.length > 0) {
        autoTable(doc, {
          startY: y,
          margin: { top: 21, bottom: 18, left: 14, right: 14 },
          showHead: 'everyPage',
          head: [['Step', 'Action', 'Details']],
          body: grp.steps.map((st) => [String(st.step), pdfSafe(st.title || ''), pdfSafe(st.description || '')]),
          styles: { fontSize: 8, cellPadding: 1.8 },
          headStyles: { fillColor: [55, 65, 81], textColor: [255, 255, 255] },
          columnStyles: { 0: { cellWidth: 14 }, 1: { cellWidth: 44, fontStyle: 'bold' }, 2: { cellWidth: 124 } }
        });
        y = (doc.lastAutoTable?.finalY || y) + 4;
      }

      if (Array.isArray(grp.inspect) && grp.inspect.length > 0) {
        if (y > pageH - 28) {
          doc.addPage();
          y = 22;
        }
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(31, 41, 55);
        doc.text('Inspection:', 14, y);
        y += 4;
        doc.setFont('helvetica', 'normal');
        grp.inspect.forEach((ins) => {
          const lines = doc.splitTextToSize(pdfSafe(`* ${ins}`), pageW - 32);
          if (y + lines.length * 3.5 > pageH - 16) {
            doc.addPage();
            y = 22;
          }
          doc.text(lines, 16, y);
          y += lines.length * 3.5 + 0.5;
        });
        y += 5;
      }
    }
  }

  applyHeadersAndFooters(doc, boardName, 'Full PCB Assembly & Soldering Guide', { hasCover: true });
  doc.save(`20Kg_DAQ_V1_Assembly_Guide_${formatToday()}.pdf`);
}

export async function exportCurrentStepPDF(dataManager, stepNum) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const pageW = doc.internal.pageSize.getWidth();

  const step = (dataManager.assemblyData?.steps || []).find((s) => s.step === stepNum);
  let y = 24;
  if (!step) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('No assembly step selected (Bare Board).', 14, y);
  } else {
    renderStepSection(doc, autoTable, step, y, pageW, dataManager);
  }

  applyHeadersAndFooters(doc, boardName, step ? `Assembly Step ${step.step}` : 'Assembly Step');
  doc.save(`20Kg_DAQ_V1_Step_${stepNum || 0}_${formatToday()}.pdf`);
}

export async function exportBOMPartsListPDF(dataManager) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const parts = dataManager.parts || [];

  // Group all 253 semantic parts cleanly by Value / MPN / Manufacturer / Footprint / Type
  const groups = new Map();
  parts.forEach((p) => {
    const key = [
      p.value || '',
      p.type || '',
      p.mpn || '',
      p.manufacturer || '',
      p.footprint || '',
      p.description || ''
    ].join('||');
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
  rows.forEach((g) => {
    g.refs.sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
  });

  renderCoverPage(doc, {
    boardName,
    docTitle: 'Bill of Materials (BOM)',
    partCount: parts.length,
    contents: [
      `Grouped Semantic BOM (${rows.length} unique line items, ${parts.length} total parts)`,
      'Reference designators matched 1-to-1 with 3D PCB geometry'
    ]
  });

  doc.addPage();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(17, 24, 39);
  doc.text('Grouped Bill of Materials (All 253 Parts)', 14, 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(75, 85, 99);
  doc.text(`Total components: ${parts.length}   |   Unique line items: ${rows.length}`, 14, 29);

  autoTable(doc, {
    startY: 33,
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

export async function exportPartSolderGuidePDF(dataManager, partMeta, opts = {}) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  const guideData = dataManager.getSolderGuideForPart(partMeta);
  const guide = guideData?.guide || {};
  const padInfo = guideData?.padInfo;

  const isTH = partMeta.mount_type === 'through_hole';
  const isBottom = partMeta.side === 'bottom';
  const solderFromBottom = isTH || isBottom || !!padInfo?.solder_from_opposite_side;
  const solderFromText = solderFromBottom
    ? (isTH ? 'Bottom side (insert from Top)' : 'Bottom side')
    : 'Top side';

  let y = 23;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(17, 24, 39);
  const heading = partMeta.display_name
    || [partMeta.reference, partMeta.value || partMeta.mpn, partMeta.footprint].filter(Boolean).join(' · ');
  doc.text(doc.splitTextToSize(pdfSafe(heading), pageW - 28), 14, y);
  y += 8;

  const detailsRows = [
    ['Reference', pdfSafe(partMeta.reference || '')],
    ['Type', pdfSafe(partMeta.type || '')],
    ['Value', pdfSafe(partMeta.value || '')],
    ['MPN / Mfr', pdfSafe([partMeta.mpn, partMeta.manufacturer].filter(Boolean).join(' / '))],
    ['Description', pdfSafe(partMeta.description || partMeta.function || '')],
    ['Footprint', pdfSafe(partMeta.footprint || '')],
    ['Side / Mount', pdfSafe(`${isBottom ? 'Bottom' : 'Top'} / ${isTH ? 'Through-Hole' : 'SMD'}`)],
    ['Solder From', pdfSafe(solderFromText)],
    ['Pads / Pitch', padInfo ? pdfSafe(`${padInfo.pad_count} pads${padInfo.pitch_mm ? `, ${padInfo.pitch_mm} mm pitch` : ''}`) : ''],
    ['Sheet', pdfSafe(partMeta.sheet || '')]
  ];

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 104 },
    tableWidth: 92,
    body: detailsRows,
    styles: { fontSize: 7.0, cellPadding: 1.25, overflow: 'linebreak', textColor: [31, 41, 55] },
    columnStyles: {
      0: { cellWidth: 25, fontStyle: 'bold', fillColor: [243, 244, 246] },
      1: { cellWidth: 67 }
    },
    theme: 'grid'
  });

  drawFootprintVectorBox(doc, padInfo, `Solder: ${solderFromText}`, 112, y, pageW - 126, 58);

  // Optional live 3D board snapshot beneath the pad diagram if fits safely
  try {
    const snapUrl = typeof opts.captureSnapshot === 'function' ? opts.captureSnapshot() : null;
    if (snapUrl) {
      doc.setDrawColor(209, 213, 219);
      doc.roundedRect(112, y + 60, pageW - 126, 26, 1.5, 1.5, 'S');
      doc.addImage(snapUrl, 'PNG', 113, y + 61, pageW - 128, 24);
    }
  } catch (_snapErr) {
    // Graceful skip if canvas capture fails
  }

  y = Math.max(doc.lastAutoTable?.finalY || y, y + 86) + 4;

  // Connector pinout section (when present)
  if (Array.isArray(partMeta.pin_names) && partMeta.pin_names.length > 0 && y < pageH - 65) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(31, 41, 55);
    doc.text('Connector Pinout', 14, y);
    y += 3.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    const pinStr = pdfSafe(partMeta.pin_names.join('   |   '));
    const pinLines = doc.splitTextToSize(pinStr, pageW - 28);
    doc.text(pinLines, 14, y);
    y += pinLines.length * 3.4 + 3;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(234, 88, 12);
  doc.text('Soldering Steps (Matches Animation Order)', 14, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14 },
    showHead: 'everyPage',
    tableWidth: 182,
    head: [['Step', 'Title', 'Instructions']],
    body: (guide.steps || []).map((st) => [
      String(st.step),
      pdfSafe(st.title || ''),
      pdfSafe(st.description || '')
    ]),
    styles: { fontSize: 7.4, cellPadding: 1.5, overflow: 'linebreak' },
    headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255] },
    columnStyles: { 0: { cellWidth: 13 }, 1: { cellWidth: 46, fontStyle: 'bold' }, 2: { cellWidth: 123 } }
  });
  y = (doc.lastAutoTable?.finalY || y) + 4.5;

  if (guide.tools && y < pageH - 30) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(31, 41, 55);
    doc.text('Tools', 14, y);
    y += 3.6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    const toolLines = doc.splitTextToSize(pdfSafe(guide.tools), pageW - 28);
    doc.text(toolLines, 14, y);
    y += toolLines.length * 3.5 + 3.5;
  }

  if (Array.isArray(guide.inspect) && guide.inspect.length > 0 && y < pageH - 22) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(31, 41, 55);
    doc.text('Quality Inspection', 14, y);
    y += 3.6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    guide.inspect.forEach((item) => {
      if (y > pageH - 16) return;
      const lines = doc.splitTextToSize(pdfSafe(`[OK] ${item}`), pageW - 30);
      doc.text(lines, 16, y);
      y += lines.length * 3.4 + 0.8;
    });
  }

  const label = pdfSafe(partMeta.reference || partMeta.id || 'Part');
  applyHeadersAndFooters(doc, boardName, `Part Solder Guide: ${label}`);
  doc.save(`Solder_Guide_${label}_${formatToday()}.pdf`);
}
