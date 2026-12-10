import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { InboxWeeklyAnalytics } from '@autoapply/shared';
import {
  buildSuccessReportModel,
  generateSuccessReportPdfBytes,
} from './exportSuccessReportPdf';

const SAMPLE_ANALYTICS: InboxWeeklyAnalytics = {
  totalApplications: 18,
  thisWeekApplications: 3,
  activePipelineCount: 6,
  responseCount: 11,
  responseRate: 61.1,
  interviewCount: 9,
  interviewRate: 50,
  offerCount: 3,
  rejectionCount: 4,
  ghostedCount: 2,
  bySource: [
    { source: 'greenhouse', count: 10, responses: 6, interviews: 5, responseRate: 60 },
    { source: 'lever', count: 8, responses: 5, interviews: 4, responseRate: 62.5 },
  ],
  byRole: [],
  byResumeVariant: [],
  weeklySeries: [
    { weekLabel: 'Nov 6', applied: 5, responses: 3, interviews: 2, offers: 0 },
    { weekLabel: 'Nov 13', applied: 6, responses: 4, interviews: 3, offers: 1 },
    { weekLabel: 'Nov 20', applied: 4, responses: 2, interviews: 2, offers: 1 },
    { weekLabel: 'Nov 27', applied: 3, responses: 2, interviews: 2, offers: 1 },
  ],
};

test('buildSuccessReportModel computes accurate totals, rates, and date-stamped PDF filename', () => {
  const fixedDate = new Date('2026-11-27T18:30:00.000Z');
  const model = buildSuccessReportModel({
    analytics: SAMPLE_ANALYTICS,
    windowWeeks: 8,
    accountName: 'Govind Tripathi',
    accountEmail: 'govindtripathi662@gmail.com',
    now: fixedDate,
  });

  assert.equal(model.fileName, 'autoapply-success-report-2026-11-27.pdf');
  assert.equal(model.periodLabel, 'Last 8 Weeks');
  assert.equal(model.totals.applied, 18);
  assert.equal(model.totals.interviewed, 9);
  assert.equal(model.totals.offered, 3);
  assert.equal(model.totals.interviewRatePct, 50);
  assert.equal(model.totals.offerRatePct, 16.7);
  assert.equal(model.totals.responseRatePct, 61.1);
  assert.equal(model.hasData, true);
  assert.equal(model.sourceRows.length, 2);
});

test('generateSuccessReportPdfBytes renders a valid binary PDF document via jsPDF', () => {
  const { fileName, bytes } = generateSuccessReportPdfBytes({
    analytics: SAMPLE_ANALYTICS,
    windowWeeks: 8,
    accountName: 'Govind Tripathi',
    accountEmail: 'govindtripathi662@gmail.com',
    now: new Date('2026-11-27T18:30:00.000Z'),
  });

  assert.equal(fileName, 'autoapply-success-report-2026-11-27.pdf');
  assert.ok(bytes.byteLength > 1500, 'PDF binary should be non-trivial');
  const header = Buffer.from(bytes.slice(0, 5)).toString('ascii');
  assert.equal(header, '%PDF-');
});

test('handles empty analytics gracefully without NaN or crashing PDF generation', () => {
  const { bytes, model } = generateSuccessReportPdfBytes({
    analytics: null,
    windowWeeks: 4,
    now: new Date('2026-11-27T18:30:00.000Z'),
  });

  assert.equal(model.hasData, false);
  assert.equal(model.totals.applied, 0);
  assert.equal(model.totals.interviewRatePct, 0);
  assert.equal(model.totals.offerRatePct, 0);
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString('ascii'), '%PDF-');
});
