import { jsPDF } from 'jspdf';
import type { PdfCompilationPayload } from '../types/classwork';
import { formatAcademicDate, formatIstTimestamp } from './academicDate';
import { computeA4ImagePlacement, normalizeRotation } from './notebookRules';

export interface GeneratedPdfResult {
  blob: Blob;
  previewUrl: string;
  pageCount: number;
  taskCount: number;
  missingPagesCount: number;
  warnings: string[];
  filename: string;
}

interface LoadedCanvasImage {
  dataUrl: string;
  width: number;
  height: number;
}

async function fetchAndOrientImage(
  signedUrl: string,
  rotation: number
): Promise<LoadedCanvasImage> {
  const isSameOrigin = signedUrl.startsWith('/') || signedUrl.startsWith(window.location.origin);
  const response = await fetch(signedUrl, {
    credentials: isSameOrigin ? 'include' : 'omit',
    mode: isSameOrigin ? 'same-origin' : 'cors',
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} loading image`);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl;
    });

    const rot = normalizeRotation(rotation);
    const natW = img.naturalWidth || 1200;
    const natH = img.naturalHeight || 1600;
    const swapped = rot === 90 || rot === 270;

    const canvas = document.createElement('canvas');
    canvas.width = swapped ? natH : natW;
    canvas.height = swapped ? natW : natH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(img, -natW / 2, -natH / 2, natW, natH);

    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.88),
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function drawHeaderAndFooter(
  doc: jsPDF,
  pageWidth: number,
  pageHeight: number,
  headerLeft: string,
  headerRight: string,
  footerLeft: string,
  pageNum: number,
  totalPages: number
): void {
  // Subtle top academic header
  doc.setDrawColor(215, 181, 109);
  doc.setLineWidth(0.35);
  doc.line(14, 15, pageWidth - 14, 15);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(96, 49, 50);
  doc.text(headerLeft.slice(0, 74), 14, 11.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 95, 90);
  doc.text(headerRight.slice(0, 48), pageWidth - 14, 11.5, { align: 'right' });

  // Subtle footer with attribution & page number
  doc.setDrawColor(232, 224, 213);
  doc.line(14, pageHeight - 13, pageWidth - 14, pageHeight - 13);
  doc.setFontSize(7.5);
  doc.setTextColor(100, 95, 90);
  doc.text(footerLeft.slice(0, 95), 14, pageHeight - 8);
  doc.text(`Page ${pageNum} of ${totalPages}`, pageWidth - 14, pageHeight - 8, { align: 'right' });
}

/**
 * Generates a real A4 PDF document from a compiled Classwork payload.
 * Preserves aspect ratio, supports portrait & landscape notebook pages without
 * stretching or splitting images, and includes a cover page + optional Table of Contents.
 */
export async function generateClassworkPdf(
  payload: PdfCompilationPayload,
  onProgress?: (statusText: string, percent: number) => void
): Promise<GeneratedPdfResult> {
  const warnings = [...payload.warnings];
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  // --------------------------------------------------------------------------
  // 1. Professional Academic Cover Page (Page 1)
  // --------------------------------------------------------------------------
  onProgress?.('Building A4 cover page...', 5);
  // Official KVS Deep Maroon banner (#603132) + Tricolour Accent Rule
  doc.setFillColor(96, 49, 50);
  doc.rect(0, 0, 210, 46, 'F');
  doc.setFillColor(255, 153, 57); // Saffron
  doc.rect(0, 46, 70, 2, 'F');
  doc.setFillColor(215, 181, 109); // Gold
  doc.rect(70, 46, 70, 2, 'F');
  doc.setFillColor(18, 136, 7); // India Green
  doc.rect(140, 46, 70, 2, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(215, 181, 109);
  doc.text('SANGRAH — CLASS 5E DIGITAL NOTEBOOK · KV NEW CANTT, PRAYAGRAJ (1ST SHIFT)', 20, 18);

  doc.setFontSize(21);
  doc.setTextColor(255, 255, 255);
  const titleLines = doc.splitTextToSize(payload.title, 170);
  doc.text(titleLines, 20, 30);

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(9);
  doc.setTextColor(246, 236, 216);
  doc.text('Class ka kaam, Sangrah ke naam! (Student-made archive — not an official KVS portal)', 20, 41.5);

  // Scope details card on cover
  doc.setFillColor(250, 248, 245);
  doc.setDrawColor(215, 181, 109);
  doc.roundedRect(20, 60, 170, 54, 3, 3, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(96, 49, 50);
  doc.text('Compilation Details', 28, 71);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(58, 49, 46);

  const scopeLabel =
    payload.pdfType === 'daily_combined'
      ? `Daily Combined Archive (${payload.academicDate ? formatAcademicDate(payload.academicDate, { includeWeekday: true }) : ''})`
      : payload.pdfType === 'subject_notebook'
        ? `Subject Notebook — ${payload.subjectName ?? ''}`
        : 'Complete Class 5E Notebook (All 6 Subjects)';

  const metaLines = [
    `Class: ${payload.className}`,
    `Scope: ${scopeLabel}`,
    `Version: v${payload.nextVersionNumber}`,
    `Compiled On: ${payload.generatedAtIst}`,
    `Included Tasks: ${payload.entries.length}   |   Selected Pages: ${payload.totalSelectedPages}   |   Missing Slots: ${payload.totalMissingPages}`,
  ];

  let yPos = 80;
  for (const line of metaLines) {
    doc.text(line, 28, yPos);
    yPos += 6.5;
  }

  // Disclaimer & verification notice
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8.5);
  doc.setTextColor(107, 94, 88);
  const noteLines = doc.splitTextToSize(
    'Compiled from student-contributed notebook photographs selected by the Class 5E Sangrah archive owner. Independently built by students of KV New Cantt, Prayagraj (1st Shift). Please cross-check written answers with your teacher and textbook where needed.',
    170
  );
  doc.text(noteLines, 20, 128);

  if (warnings.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(180, 83, 9);
    doc.text(`Compilation Notes (${warnings.length})`, 20, 146);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(71, 85, 105);
    let wy = 153;
    for (const w of warnings.slice(0, 12)) {
      const wrapped = doc.splitTextToSize(`• ${w}`, 168);
      doc.text(wrapped, 22, wy);
      wy += wrapped.length * 4.5 + 1.5;
      if (wy > 265) break;
    }
  }

  // --------------------------------------------------------------------------
  // 2. Table of Contents (for Subject & Complete Class 5 Notebooks or 3+ tasks)
  // --------------------------------------------------------------------------
  const includeToc =
    payload.pdfType !== 'daily_combined' || payload.entries.length >= 3;
  const tocStartPages: number[] = [];

  if (includeToc && payload.entries.length > 0) {
    // Pre-calculate starting page number for each task
    // Page 1 = Cover, Page 2 = TOC (1 page per ~28 entries)
    const tocPagesNeeded = Math.max(1, Math.ceil(payload.entries.length / 26));
    let runningPage = 1 + tocPagesNeeded + 1;
    for (const entry of payload.entries) {
      tocStartPages.push(runningPage);
      runningPage += entry.pages.length;
    }

    for (let tPage = 0; tPage < tocPagesNeeded; tPage++) {
      doc.addPage('a4', 'portrait');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.setTextColor(96, 49, 50);
      doc.text(
        tPage === 0 ? 'Table of Contents' : 'Table of Contents (Continued)',
        16,
        28
      );

      doc.setDrawColor(215, 181, 109);
      doc.line(16, 32, 194, 32);

      const slice = payload.entries.slice(tPage * 26, (tPage + 1) * 26);
      let rowY = 40;
      slice.forEach((entry, localIdx) => {
        const globalIdx = tPage * 26 + localIdx;
        const startPg = tocStartPages[globalIdx];
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9);
        doc.setTextColor(96, 49, 50);
        const label = `${entry.task.subject_short_name} · ${entry.task.title}`.slice(0, 74);
        doc.text(label, 16, rowY);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(107, 94, 88);
        const subLine = `${formatAcademicDate(entry.task.academic_date)} · ${entry.pages.length} selected page${entry.pages.length === 1 ? '' : 's'}${entry.task.chapter ? ` · ${entry.task.chapter}` : ''}`;
        doc.text(subLine.slice(0, 82), 16, rowY + 4);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9);
        doc.setTextColor(18, 136, 7);
        doc.text(`p. ${startPg}`, 194, rowY + 1, { align: 'right' });

        rowY += 9.2;
      });
    }
  }

  // --------------------------------------------------------------------------
  // 3. Render Every Selected Notebook Page (One Image per A4 Page, Correct Orientation)
  // --------------------------------------------------------------------------
  const totalImages = payload.entries.reduce((sum, e) => sum + e.pages.length, 0);
  let processedImages = 0;

  interface PageMetaRecord {
    pageIndex: number;
    widthMm: number;
    heightMm: number;
    headerLeft: string;
    headerRight: string;
    footerLeft: string;
  }
  const pageMetas: PageMetaRecord[] = [];

  for (const entry of payload.entries) {
    const t = entry.task;
    const taskMetaParts = [
      t.chapter ? `Ch: ${t.chapter}` : null,
      t.exercise ? `Ex: ${t.exercise}` : null,
      t.page_numbers ? `Book Pg: ${t.page_numbers}` : null,
      t.question_numbers ? `Qs: ${t.question_numbers}` : null,
    ].filter(Boolean);

    for (let pIdx = 0; pIdx < entry.pages.length; pIdx++) {
      const page = entry.pages[pIdx];
      processedImages += 1;
      const pct = Math.min(92, 10 + Math.round((processedImages / Math.max(1, totalImages)) * 80));
      onProgress?.(
        `Embedding ${t.subject_short_name} — Page ${page.slot_number} (${processedImages}/${totalImages})...`,
        pct
      );

      let loaded: LoadedCanvasImage | null = null;
      try {
        loaded = await fetchAndOrientImage(page.signed_url, page.rotation);
      } catch (err) {
        const msg = `Failed to load image for ${t.subject_short_name} · "${t.title}" (Page ${page.slot_number}): ${err instanceof Error ? err.message : 'fetch error'}`;
        warnings.push(msg);
      }

      const placement = computeA4ImagePlacement({
        naturalWidth: loaded?.width ?? page.width,
        naturalHeight: loaded?.height ?? page.height,
        rotationDegrees: 0, // Already oriented on canvas above
        marginMm: 14,
        headerReserveMm: pIdx === 0 ? 31 : 22,
        footerReserveMm: 16,
      });

      doc.addPage('a4', placement.orientation);
      const currentPageIndex = doc.getNumberOfPages();

      // Task banner on the first page of each task
      if (pIdx === 0) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        doc.setTextColor(96, 49, 50);
        doc.text(`${t.subject_name} — ${t.title}`.slice(0, 95), 14, 21.5);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.2);
        doc.setTextColor(71, 85, 105);
        const detailLine = [
          `Date: ${formatAcademicDate(t.academic_date)}`,
          ...taskMetaParts,
          `Notebook Page ${page.slot_number}`,
        ].join('  ·  ');
        doc.text(detailLine.slice(0, 120), 14, 26.8);
      } else {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.2);
        doc.setTextColor(71, 85, 105);
        doc.text(
          `${t.subject_short_name} · ${t.title} · Notebook Page ${page.slot_number}`.slice(0, 110),
          14,
          19.5
        );
      }

      if (loaded) {
        doc.addImage(
          loaded.dataUrl,
          'JPEG',
          placement.drawX,
          placement.drawY,
          placement.drawWidth,
          placement.drawHeight,
          undefined,
          'FAST'
        );
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.25);
        doc.rect(placement.drawX, placement.drawY, placement.drawWidth, placement.drawHeight);
      } else {
        // Explicit failure notice instead of broken/blank box
        doc.setFillColor(254, 242, 242);
        doc.setDrawColor(252, 165, 165);
        doc.roundedRect(24, 55, placement.pageWidthMm - 48, 36, 2, 2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.setTextColor(185, 28, 28);
        doc.text('Image unavailable during PDF generation', 30, 68);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(127, 29, 29);
        doc.text(
          `Slot Page ${page.slot_number} (${page.contributor_name}) could not be fetched. Re-open the Digital Notebook to verify.`,
          30,
          76
        );
      }

      pageMetas.push({
        pageIndex: currentPageIndex,
        widthMm: placement.pageWidthMm,
        heightMm: placement.pageHeightMm,
        headerLeft: `${payload.className} · ${t.subject_short_name} · ${formatAcademicDate(t.academic_date)}`,
        headerRight: `Page Slot ${page.slot_number} · v${payload.nextVersionNumber}`,
        footerLeft: `Photo by ${page.contributor_name}${page.contributor_roll ? ` (Roll ${page.contributor_roll})` : ''} · Uploaded ${formatIstTimestamp(page.submitted_at)}`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // 4. Stamp Consistent Page Numbers & Headers Across All Pages
  // --------------------------------------------------------------------------
  onProgress?.('Finalising A4 layout and page numbers...', 96);
  const totalPages = doc.getNumberOfPages();

  // Cover footer
  doc.setPage(1);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(107, 94, 88);
  doc.text(`Sangrah · ${payload.className} · KV New Cantt, Prayagraj (1st Shift)`, 20, 286);
  doc.text(`Page 1 of ${totalPages}`, 190, 286, { align: 'right' });

  // TOC footers
  const firstContentPage = pageMetas[0]?.pageIndex ?? totalPages + 1;
  for (let p = 2; p < firstContentPage; p++) {
    doc.setPage(p);
    drawHeaderAndFooter(
      doc,
      210,
      297,
      `${payload.className} · ${payload.title}`,
      `Version v${payload.nextVersionNumber}`,
      `Generated ${payload.generatedAtIst}`,
      p,
      totalPages
    );
  }

  // Content headers & footers
  for (const pm of pageMetas) {
    doc.setPage(pm.pageIndex);
    drawHeaderAndFooter(
      doc,
      pm.widthMm,
      pm.heightMm,
      pm.headerLeft,
      pm.headerRight,
      pm.footerLeft,
      pm.pageIndex,
      totalPages
    );
  }

  const blob = doc.output('blob');
  const previewUrl = URL.createObjectURL(blob);
  const safeName = payload.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  onProgress?.('PDF ready for preview', 100);

  return {
    blob,
    previewUrl,
    pageCount: totalPages,
    taskCount: payload.entries.length,
    missingPagesCount: payload.totalMissingPages,
    warnings,
    filename: `${safeName}-v${payload.nextVersionNumber}.pdf`,
  };
}
