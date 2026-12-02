/**
 * PdfExportService.js
 *
 * Lazy-loaded vector PDF generator (jsPDF + jspdf-autotable) for:
 *  1. Full Assembly Guide PDF (all steps + parts tables + soldering guide per part group)
 *  2. Current Step PDF (selected step only)
 *  3. Parts List / BOM PDF (semantic records grouped by value with quantity & references)
 *  4. Single-page Part Solder Guide PDF (details + vector pad drawing with Pin 1 + steps + tools + inspection)
 *
 * Rules:
 * - A4 portrait, real vector text & shapes (no screenshots).
 * - Consistent header (board name from data + date) and page numbers on every page.
 * - Uses only data from the files; if process-profile.json is empty, no solder alloy or temperature appears.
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

function getBoardTitle(dataManager) {
  return dataManager?.assemblyData?.metadata?.board
    || dataManager?.assemblyData?.metadata?.title
    || '20Kg_DAQ_V1';
}

function formatToday() {
  return new Date().toISOString().slice(0, 10);
}

function applyHeadersAndFooters(doc, boardName, subtitle) {
  const pageCount = doc.getNumberOfPages();
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const dateStr = formatToday();

  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    // Header line
    doc.setDrawColor(229, 231, 235);
    doc.setLineWidth(0.3);
    doc.line(14, 16, pageW - 14, 16);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(31, 41, 55);
    doc.text(boardName, 14, 11);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(107, 114, 128);
    doc.text(subtitle, 14, 14.5);
    doc.text(`Date: ${dateStr}`, pageW - 14, 11, { align: 'right' });

    // Footer line + page number
    doc.setDrawColor(229, 231, 235);
    doc.line(14, pageH - 13, pageW - 14, pageH - 13);
    doc.setFontSize(8);
    doc.setTextColor(107, 114, 128);
    doc.text(`Page ${i} of ${pageCount}`, pageW - 14, pageH - 8, { align: 'right' });
  }
}

function renderStepSection(doc, autoTable, step, startY, pageW) {
  const pageH = doc.internal.pageSize.getHeight();
  let y = startY;
  if (y > pageH - 42) {
    doc.addPage();
    y = 22;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(234, 88, 12);
  doc.text(`${step.label}: ${step.title}`, 14, y);
  y += 5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(75, 85, 99);
  const metaLine = `Process: ${step.process || ''}   |   Side: ${step.side || ''}   |   Part count: ${step.count ?? (step.parts?.length || 0)}`;
  doc.text(metaLine, 14, y);
  y += 4;

  if (step.note) {
    const noteLines = doc.splitTextToSize(step.note, pageW - 28);
    doc.text(noteLines, 14, y);
    y += noteLines.length * 3.8 + 2;
  }

  const parts = step.parts || [];
  if (parts.length > 0) {
    autoTable(doc, {
      startY: y,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      head: [['Reference', 'Value', 'MPN', 'Footprint']],
      body: parts.map((p) => [
        p.reference || '',
        p.value || '',
        p.mpn || '',
        p.footprint || ''
      ]),
      styles: { fontSize: 8, cellPadding: 2, textColor: [31, 41, 55] },
      headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [249, 250, 251] },
      columnStyles: {
        0: { cellWidth: 26, fontStyle: 'bold' },
        1: { cellWidth: 46 },
        2: { cellWidth: 50 },
        3: { cellWidth: 60 }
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

  let y = 24;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(17, 24, 39);
  doc.text(dataManager.assemblyData?.metadata?.title || 'PCB Assembly Guide', 14, y);
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(75, 85, 99);
  doc.text(`Total Steps: ${dataManager.assemblyData?.steps?.length || 0}   |   Total Components: ${dataManager.parts?.length || 0}`, 14, y);
  y += 8;

  const steps = dataManager.assemblyData?.steps || [];
  for (const step of steps) {
    y = renderStepSection(doc, autoTable, step, y, pageW);
  }

  // Soldering guide section per part group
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
      doc.text(grp.name || grp.id || '', 14, y);
      y += 4.5;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(75, 85, 99);
      if (grp.description) {
        const descLines = doc.splitTextToSize(grp.description, pageW - 28);
        doc.text(descLines, 14, y);
        y += descLines.length * 3.6 + 1.5;
      }
      if (grp.tools) {
        const toolLines = doc.splitTextToSize(`Tools: ${grp.tools}`, pageW - 28);
        doc.text(toolLines, 14, y);
        y += toolLines.length * 3.6 + 2;
      }

      if (Array.isArray(grp.steps) && grp.steps.length > 0) {
        autoTable(doc, {
          startY: y,
          margin: { top: 21, bottom: 18, left: 14, right: 14 },
          head: [['Step', 'Action', 'Details']],
          body: grp.steps.map((st) => [String(st.step), st.title || '', st.description || '']),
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
          const lines = doc.splitTextToSize(`• ${ins}`, pageW - 32);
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

  applyHeadersAndFooters(doc, boardName, 'Full PCB Assembly & Soldering Guide');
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
    renderStepSection(doc, autoTable, step, y, pageW);
  }

  applyHeadersAndFooters(doc, boardName, step ? `Assembly Step ${step.step}` : 'Assembly Step');
  doc.save(`20Kg_DAQ_V1_Step_${stepNum || 0}_${formatToday()}.pdf`);
}

export async function exportBOMPartsListPDF(dataManager) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);

  const bomRows = Array.isArray(dataManager.atombergBom) && dataManager.atombergBom.length > 0
    ? dataManager.atombergBom
    : null;

  if (bomRows) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(17, 24, 39);
    doc.text('Bill of Materials (Atomberg DAQ Board BOM)', 14, 24);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(75, 85, 99);
    const totalQty = bomRows.reduce((acc, r) => acc + (Number(r.qty) || 0), 0);
    doc.text(`Source: Atomberg - TBD-20KG-R1.xlsx (DAQ board BOM)   |   Lines: ${bomRows.length}   |   Total Qty: ${totalQty}`, 14, 29);

    autoTable(doc, {
      startY: 33,
      margin: { top: 21, bottom: 18, left: 14, right: 14 },
      head: [['ID', 'Qty', 'Value', 'MPN', 'Manufacturer', 'Package / Footprint', 'Description', 'Refs']],
      body: bomRows.map((b) => [
        b.item_id || '',
        b.qty !== '' && b.qty !== undefined ? String(b.qty) : '',
        b.value || '',
        b.mpn || '',
        b.manufacturer || '',
        b.footprint || (b.package_name ? b.package_name.split(':').pop() : ''),
        b.component || '',
        Array.isArray(b.mapped_references) && b.mapped_references.length > 0
          ? b.mapped_references.join(', ')
          : (b.pcb_designation || '')
      ]),
      styles: { fontSize: 7.0, cellPadding: 1.5, overflow: 'linebreak', textColor: [31, 41, 55] },
      headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [249, 250, 251] },
      columnStyles: {
        0: { cellWidth: 16, fontStyle: 'bold' },
        1: { cellWidth: 10, halign: 'center' },
        2: { cellWidth: 25 },
        3: { cellWidth: 26 },
        4: { cellWidth: 22 },
        5: { cellWidth: 28 },
        6: { cellWidth: 33 },
        7: { cellWidth: 22 }
      }
    });

    applyHeadersAndFooters(doc, boardName, 'Atomberg DAQ Board BOM (Strictly from Excel)');
    doc.save(`20Kg_DAQ_V1_BOM_Parts_List_${formatToday()}.pdf`);
    return;
  }

  const parts = dataManager.parts || [];
  // Fallback grouping if atomberg-bom.json is unavailable
  const groups = new Map();
  parts.forEach((p) => {
    const key = [
      p.value || '',
      p.mpn || '',
      p.manufacturer || '',
      p.footprint || '',
      p.description || ''
    ].join('||');
    if (!groups.has(key)) {
      groups.set(key, {
        value: p.value || '',
        mpn: p.mpn || '',
        manufacturer: p.manufacturer || '',
        footprint: p.footprint || '',
        description: p.description || '',
        qty: 0,
        refs: []
      });
    }
    const g = groups.get(key);
    g.qty += 1;
    if (p.reference) g.refs.push(p.reference);
  });

  const rows = Array.from(groups.values()).sort((a, b) => b.qty - a.qty);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(17, 24, 39);
  doc.text('Parts List / Bill of Materials (Grouped by Value)', 14, 24);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(75, 85, 99);
  doc.text(`Total components: ${parts.length}   |   Distinct groups: ${rows.length}`, 14, 29);

  autoTable(doc, {
    startY: 33,
    margin: { top: 21, bottom: 18, left: 14, right: 14 },
    head: [['Qty', 'Value', 'MPN', 'Manufacturer', 'Footprint', 'Description', 'References']],
    body: rows.map((g) => [
      String(g.qty),
      g.value,
      g.mpn,
      g.manufacturer,
      g.footprint,
      g.description,
      g.refs.length > 0 ? g.refs.join(', ') : ''
    ]),
    styles: { fontSize: 7.5, cellPadding: 1.8, overflow: 'linebreak', textColor: [31, 41, 55] },
    headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [249, 250, 251] },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center', fontStyle: 'bold' },
      1: { cellWidth: 26 },
      2: { cellWidth: 28 },
      3: { cellWidth: 24 },
      4: { cellWidth: 28 },
      5: { cellWidth: 32 },
      6: { cellWidth: 34 }
    }
  });

  applyHeadersAndFooters(doc, boardName, 'Corrected Semantic Parts List / BOM');
  doc.save(`20Kg_DAQ_V1_BOM_Parts_List_${formatToday()}.pdf`);
}

function drawFootprintVectorBox(doc, padInfo, boxX, boxY, boxW, boxH) {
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
  const midBoxY = boxY + boxH / 2;

  // Draw pads
  pads.forEach((p) => {
    const px = midBoxX + (p.x_mm - cx) * scale;
    const py = midBoxY - (p.y_mm - cy) * scale; // flip Y so +Y up matches board top view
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

    // Label Pin 1 and non-dense pad numbers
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

  // Caption inside box bottom
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(75, 85, 99);
  const legend = `${padInfo.pad_count} pads${padInfo.pitch_mm ? ` · ${padInfo.pitch_mm} mm pitch` : ''}${padInfo.approximate ? ' · Approximate (STEP/GLB)' : ''}`;
  doc.text(legend, boxX + 4, boxY + boxH - 2.5);
}

export async function exportPartSolderGuidePDF(dataManager, partMeta) {
  const { jsPDF, autoTable } = await loadPdfDeps();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const boardName = getBoardTitle(dataManager);
  const pageW = doc.internal.pageSize.getWidth();

  const guideData = dataManager.getSolderGuideForPart(partMeta);
  const guide = guideData?.guide || {};
  const padInfo = guideData?.padInfo;

  let y = 23;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(17, 24, 39);
  const titleParts = [partMeta.reference, partMeta.value || partMeta.mpn, partMeta.footprint].filter(Boolean);
  if (titleParts.length > 0) {
    doc.text(titleParts.join(' — '), 14, y);
  }
  y += 6;

  // Part details table (left) + Vector footprint drawing (right)
  const detailsRows = [
    ['Reference', partMeta.reference || ''],
    ['Value', partMeta.value || ''],
    ['MPN', partMeta.mpn || ''],
    ['Manufacturer', partMeta.manufacturer || ''],
    ['Description', partMeta.description || ''],
    ['Footprint', partMeta.footprint || ''],
    ['Side / Mount', `${partMeta.side || ''} / ${partMeta.mount_type === 'through_hole' ? 'Through-Hole' : (partMeta.mount_type || '')}`],
    ['Pads / Pitch', padInfo ? `${padInfo.pad_count} pads${padInfo.pitch_mm ? `, ${padInfo.pitch_mm} mm pitch` : ''}` : ''],
    ['Schematic Sheet', partMeta.sheet || '']
  ];

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 104 },
    tableWidth: 92,
    body: detailsRows,
    styles: { fontSize: 7.4, cellPadding: 1.4, overflow: 'linebreak', textColor: [31, 41, 55] },
    columnStyles: {
      0: { cellWidth: 26, fontStyle: 'bold', fillColor: [243, 244, 246] },
      1: { cellWidth: 66 }
    },
    theme: 'grid'
  });

  // Vector pad drawing box on right half of the single page
  drawFootprintVectorBox(doc, padInfo, 112, y, pageW - 126, 62);

  y = Math.max(doc.lastAutoTable?.finalY || y, y + 62) + 6;

  // Soldering Steps
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(234, 88, 12);
  doc.text('Soldering Steps (Matches Animation Order)', 14, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14 },
    tableWidth: 182,
    head: [['Step', 'Title', 'Instructions']],
    body: (guide.steps || []).map((st) => [
      String(st.step),
      st.title || '',
      st.description || ''
    ]),
    styles: { fontSize: 7.8, cellPadding: 1.8, overflow: 'linebreak' },
    headStyles: { fillColor: [249, 115, 22], textColor: [255, 255, 255] },
    columnStyles: { 0: { cellWidth: 14 }, 1: { cellWidth: 48, fontStyle: 'bold' }, 2: { cellWidth: 120 } }
  });
  y = (doc.lastAutoTable?.finalY || y) + 6;

  // Tools
  if (guide.tools) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(31, 41, 55);
    doc.text('Tools', 14, y);
    y += 4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    const toolLines = doc.splitTextToSize(guide.tools, pageW - 28);
    doc.text(toolLines, 14, y);
    y += toolLines.length * 3.8 + 4;
  }

  // Inspection list
  if (Array.isArray(guide.inspect) && guide.inspect.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(31, 41, 55);
    doc.text('Quality Inspection', 14, y);
    y += 4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    guide.inspect.forEach((item) => {
      const lines = doc.splitTextToSize(`✓ ${item}`, pageW - 30);
      doc.text(lines, 16, y);
      y += lines.length * 3.8 + 1;
    });
  }

  const label = partMeta.reference || partMeta.id || 'Part';
  applyHeadersAndFooters(doc, boardName, `Part Solder Guide: ${label}`);
  doc.save(`Solder_Guide_${label}_${formatToday()}.pdf`);
}
