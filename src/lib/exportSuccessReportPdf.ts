import { jsPDF } from 'jspdf';
import type { DashboardSnapshot, InboxWeeklyAnalytics } from '@autoapply/shared';
import {
  buildApplicationSuccessSeries,
  summarizeApplicationSuccess,
  type ApplicationSuccessPoint,
} from './applicationMetrics';

export interface SuccessReportSourceRow {
  source: string;
  count: number;
  responses: number;
  interviews: number;
  responseRate: number;
}

export interface SuccessReportFunnelRow {
  label: string;
  count: number;
  conversionPct: number;
}

export interface SuccessReportModel {
  fileName: string;
  title: string;
  periodLabel: string;
  generatedAtIso: string;
  generatedAtDisplay: string;
  accountLabel: string;
  totals: {
    applied: number;
    interviewed: number;
    offered: number;
    interviewRatePct: number;
    offerRatePct: number;
    responseRatePct: number;
    activePipelineCount: number;
  };
  weeklyRows: ApplicationSuccessPoint[];
  funnelRows: SuccessReportFunnelRow[];
  sourceRows: SuccessReportSourceRow[];
  hasData: boolean;
}

export interface BuildSuccessReportParams {
  analytics: InboxWeeklyAnalytics | null;
  snapshot?: DashboardSnapshot | null;
  windowWeeks: number;
  accountName?: string;
  accountEmail?: string;
  now?: Date;
}

export function buildSuccessReportModel(params: BuildSuccessReportParams): SuccessReportModel {
  const now = params.now ?? new Date();
  const dateStamp = now.toISOString().slice(0, 10);
  const weeks = Math.max(1, Math.round(params.windowWeeks || 8));

  const weeklyRows = buildApplicationSuccessSeries(params.analytics?.weeklySeries ?? []);
  const summary = summarizeApplicationSuccess(weeklyRows);

  const responseRatePct =
    typeof params.analytics?.responseRate === 'number' && Number.isFinite(params.analytics.responseRate)
      ? Math.round(params.analytics.responseRate * 10) / 10
      : 0;

  const activePipelineCount =
    typeof params.analytics?.activePipelineCount === 'number' &&
    Number.isFinite(params.analytics.activePipelineCount)
      ? Math.max(0, Math.round(params.analytics.activePipelineCount))
      : 0;

  const funnelRows: SuccessReportFunnelRow[] = (params.snapshot?.responseFunnel ?? []).map((s) => ({
    label: s.label,
    count: Math.max(0, Math.round(s.count)),
    conversionPct: Math.max(0, Math.round(s.conversionPct * 10) / 10),
  }));

  const sourceRows: SuccessReportSourceRow[] = (params.analytics?.bySource ?? [])
    .slice(0, 8)
    .map((s) => ({
      source: s.source,
      count: Math.max(0, Math.round(s.count)),
      responses: Math.max(0, Math.round(s.responses)),
      interviews: Math.max(0, Math.round(s.interviews)),
      responseRate: Math.max(0, Math.round(s.responseRate * 10) / 10),
    }));

  const cleanName = (params.accountName ?? '').trim();
  const cleanEmail = (params.accountEmail ?? '').trim();
  const accountLabel = cleanName && cleanEmail
    ? `${cleanName} (${cleanEmail})`
    : cleanName || cleanEmail || 'AutoApply Workspace';

  return {
    fileName: `autoapply-success-report-${dateStamp}.pdf`,
    title: 'Application Success Summary Report',
    periodLabel: `Last ${weeks} Weeks`,
    generatedAtIso: now.toISOString(),
    generatedAtDisplay: now.toLocaleString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
    accountLabel,
    totals: {
      applied: summary.totalApplied,
      interviewed: summary.totalInterviewed,
      offered: summary.totalOffered,
      interviewRatePct: summary.interviewRatePct,
      offerRatePct: summary.offerRatePct,
      responseRatePct,
      activePipelineCount,
    },
    weeklyRows,
    funnelRows,
    sourceRows,
    hasData: summary.hasData,
  };
}

function createSuccessReportDocument(model: SuccessReportModel): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 42;
  const contentWidth = pageWidth - marginX * 2;
  let y = 0;

  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight > pageHeight - 54) {
      doc.addPage();
      y = 44;
    }
  };

  // Top Header Band
  doc.setFillColor(15, 23, 42); // Slate 900
  doc.rect(0, 0, pageWidth, 88, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('AutoApply', marginX, 34);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(12);
  doc.setTextColor(203, 213, 225);
  doc.text(model.title, marginX, 54);

  doc.setFontSize(9);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `${model.periodLabel}  |  Generated ${model.generatedAtDisplay}  |  ${model.accountLabel}`,
    marginX,
    72
  );

  y = 108;

  // 4 KPI Summary Cards
  const kpis = [
    {
      label: 'Total Applied',
      value: String(model.totals.applied),
      sub: `${model.totals.activePipelineCount} in active pipeline`,
      accent: [37, 99, 235] as [number, number, number],
    },
    {
      label: 'Interviewed',
      value: String(model.totals.interviewed),
      sub: `${model.totals.interviewRatePct}% interview rate`,
      accent: [22, 163, 74] as [number, number, number],
    },
    {
      label: 'Offered',
      value: String(model.totals.offered),
      sub: `${model.totals.offerRatePct}% offer rate`,
      accent: [217, 119, 6] as [number, number, number],
    },
    {
      label: 'Overall Response',
      value: `${model.totals.responseRatePct}%`,
      sub: model.periodLabel,
      accent: [13, 148, 136] as [number, number, number],
    },
  ];

  const cardGap = 10;
  const cardW = (contentWidth - cardGap * 3) / 4;
  const cardH = 68;

  kpis.forEach((kpi, idx) => {
    const x = marginX + idx * (cardW + cardGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(x, y, cardW, cardH, 6, 6, 'FD');

    doc.setFillColor(kpi.accent[0], kpi.accent[1], kpi.accent[2]);
    doc.rect(x + 10, y + 12, 8, 8, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(kpi.label, x + 23, y + 19);

    doc.setFont('courier', 'bold');
    doc.setFontSize(18);
    doc.setTextColor(15, 23, 42);
    doc.text(kpi.value, x + 10, y + 43);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.sub, x + 10, y + 57);
  });

  y += cardH + 24;

  // Vector Weekly Status Breakdown Chart
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text('Weekly Status Breakdown', marginX, y);

  // Legend right-aligned on same baseline
  const legendItems: Array<{ label: string; color: [number, number, number] }> = [
    { label: 'Applied', color: [37, 99, 235] },
    { label: 'Interviewed', color: [22, 163, 74] },
    { label: 'Offered', color: [217, 119, 6] },
  ];
  let lx = pageWidth - marginX - 185;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  for (const item of legendItems) {
    doc.setFillColor(item.color[0], item.color[1], item.color[2]);
    doc.rect(lx, y - 7, 8, 8, 'F');
    doc.setTextColor(71, 85, 105);
    doc.text(item.label, lx + 12, y);
    lx += 64;
  }

  y += 12;

  const chartBoxH = 148;
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(marginX, y, contentWidth, chartBoxH, 6, 6, 'FD');

  if (!model.hasData || model.weeklyRows.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `No submitted applications recorded in the ${model.periodLabel.toLowerCase()}.`,
      pageWidth / 2,
      y + chartBoxH / 2 + 4,
      { align: 'center' }
    );
  } else {
    const plotLeft = marginX + 34;
    const plotRight = marginX + contentWidth - 16;
    const plotTop = y + 18;
    const plotBottom = y + chartBoxH - 28;
    const plotW = plotRight - plotLeft;
    const plotH = plotBottom - plotTop;

    const maxCount = Math.max(
      1,
      ...model.weeklyRows.map((r) => Math.max(r.applied, r.interviewed, r.offered))
    );

    // Horizontal grid lines (0, 50%, 100%)
    doc.setDrawColor(226, 232, 240);
    doc.setFont('courier', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    for (let step = 0; step <= 2; step++) {
      const ratio = step / 2;
      const gy = plotBottom - ratio * plotH;
      doc.line(plotLeft, gy, plotRight, gy);
      const tickVal = Math.round(maxCount * ratio);
      doc.text(String(tickVal), plotLeft - 8, gy + 2.5, { align: 'right' });
    }

    const bucketW = plotW / model.weeklyRows.length;
    const barW = Math.max(4, Math.min(12, (bucketW - 10) / 3));

    model.weeklyRows.forEach((row, idx) => {
      const center = plotLeft + bucketW * idx + bucketW / 2;
      const groupW = barW * 3 + 4;
      const startX = center - groupW / 2;

      const bars: Array<{ val: number; color: [number, number, number] }> = [
        { val: row.applied, color: [37, 99, 235] },
        { val: row.interviewed, color: [22, 163, 74] },
        { val: row.offered, color: [217, 119, 6] },
      ];

      bars.forEach((b, bIdx) => {
        if (b.val <= 0) return;
        const bh = Math.max(2, (b.val / maxCount) * plotH);
        const bx = startX + bIdx * (barW + 2);
        doc.setFillColor(b.color[0], b.color[1], b.color[2]);
        doc.rect(bx, plotBottom - bh, barW, bh, 'F');
      });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(row.weekLabel, center, plotBottom + 14, { align: 'center' });
    });
  }

  y += chartBoxH + 24;

  // Weekly Breakdown Table
  ensureSpace(90);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text('Weekly Conversion Metrics', marginX, y);
  y += 12;

  const colPositions = [
    marginX + 10,
    marginX + 150,
    marginX + 225,
    marginX + 315,
    marginX + 395,
    marginX + contentWidth - 10,
  ];

  // Table header
  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(226, 232, 240);
  doc.rect(marginX, y, contentWidth, 24, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text('Week Ending', colPositions[0], y + 15);
  doc.text('Applied', colPositions[1], y + 15, { align: 'right' });
  doc.text('Interviewed', colPositions[2], y + 15, { align: 'right' });
  doc.text('Interview Rate', colPositions[3], y + 15, { align: 'right' });
  doc.text('Offered', colPositions[4], y + 15, { align: 'right' });
  doc.text('Offer Rate', colPositions[5], y + 15, { align: 'right' });
  y += 24;

  if (model.weeklyRows.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('No weekly records available.', marginX + 10, y + 16);
    y += 24;
  } else {
    model.weeklyRows.forEach((row, idx) => {
      ensureSpace(22);
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(marginX, y, contentWidth, 20, 'F');
      }
      doc.setDrawColor(241, 245, 249);
      doc.line(marginX, y + 20, marginX + contentWidth, y + 20);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text(row.weekLabel, colPositions[0], y + 13);

      doc.setFont('courier', 'normal');
      doc.text(String(row.applied), colPositions[1], y + 13, { align: 'right' });
      doc.text(String(row.interviewed), colPositions[2], y + 13, { align: 'right' });
      doc.text(`${row.interviewRatePct}%`, colPositions[3], y + 13, { align: 'right' });
      doc.text(String(row.offered), colPositions[4], y + 13, { align: 'right' });
      doc.text(`${row.offerRatePct}%`, colPositions[5], y + 13, { align: 'right' });
      y += 20;
    });

    // Totals footer row
    ensureSpace(24);
    doc.setFillColor(241, 245, 249);
    doc.rect(marginX, y, contentWidth, 22, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Total / Overall Rate', colPositions[0], y + 14);
    doc.setFont('courier', 'bold');
    doc.text(String(model.totals.applied), colPositions[1], y + 14, { align: 'right' });
    doc.text(String(model.totals.interviewed), colPositions[2], y + 14, { align: 'right' });
    doc.text(`${model.totals.interviewRatePct}%`, colPositions[3], y + 14, { align: 'right' });
    doc.text(String(model.totals.offered), colPositions[4], y + 14, { align: 'right' });
    doc.text(`${model.totals.offerRatePct}%`, colPositions[5], y + 14, { align: 'right' });
    y += 30;
  }

  // Optional Funnel Summary
  if (model.funnelRows.length > 0) {
    ensureSpace(80);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Pipeline Funnel Progression', marginX, y);
    y += 14;

    model.funnelRows.forEach((stage) => {
      ensureSpace(18);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(51, 65, 85);
      doc.text(stage.label, marginX + 6, y + 10);

      doc.setFont('courier', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(`${stage.count} (${stage.conversionPct}%)`, marginX + contentWidth - 6, y + 10, {
        align: 'right',
      });
      y += 16;
    });
    y += 10;
  }

  // Optional Top Sources Breakdown
  if (model.sourceRows.length > 0) {
    ensureSpace(80);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Performance by Source', marginX, y);
    y += 12;

    doc.setFillColor(241, 245, 249);
    doc.rect(marginX, y, contentWidth, 22, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 65, 85);
    doc.text('Source', marginX + 10, y + 14);
    doc.text('Applied', marginX + 260, y + 14, { align: 'right' });
    doc.text('Interviews', marginX + 365, y + 14, { align: 'right' });
    doc.text('Response Rate', marginX + contentWidth - 10, y + 14, { align: 'right' });
    y += 22;

    model.sourceRows.forEach((src) => {
      ensureSpace(20);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text(src.source, marginX + 10, y + 13);
      doc.setFont('courier', 'normal');
      doc.text(String(src.count), marginX + 260, y + 13, { align: 'right' });
      doc.text(String(src.interviews), marginX + 365, y + 13, { align: 'right' });
      doc.text(`${src.responseRate}%`, marginX + contentWidth - 10, y + 13, { align: 'right' });
      doc.setDrawColor(241, 245, 249);
      doc.line(marginX, y + 18, marginX + contentWidth, y + 18);
      y += 18;
    });
  }

  // Footers across all pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX, pageHeight - 36, pageWidth - marginX, pageHeight - 36);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text('AutoApply Analytics Summary', marginX, pageHeight - 22);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 22, { align: 'right' });
  }

  return doc;
}

export function generateSuccessReportPdfBytes(params: BuildSuccessReportParams): {
  fileName: string;
  bytes: Uint8Array;
  model: SuccessReportModel;
} {
  const model = buildSuccessReportModel(params);
  const doc = createSuccessReportDocument(model);
  const arrayBuffer = doc.output('arraybuffer');
  return {
    fileName: model.fileName,
    bytes: new Uint8Array(arrayBuffer),
    model,
  };
}

export function downloadSuccessReportPdf(params: BuildSuccessReportParams): {
  fileName: string;
  sizeBytes: number;
} {
  const { fileName, bytes } = generateSuccessReportPdfBytes(params);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { fileName, sizeBytes: bytes.byteLength };
}
