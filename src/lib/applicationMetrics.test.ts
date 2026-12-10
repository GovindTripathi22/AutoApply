import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  buildApplicationSuccessSeries,
  summarizeApplicationSuccess,
} from './applicationMetrics';

test('buildApplicationSuccessSeries computes per-week breakdown and conversion rates', () => {
  const series = buildApplicationSuccessSeries([
    { weekLabel: 'Oct 9', applied: 10, responses: 5, interviews: 3, offers: 1 },
    { weekLabel: 'Oct 16', applied: 8, responses: 4, interviews: 2, offers: 0 },
    { weekLabel: 'Oct 23', applied: 0, responses: 0, interviews: 0, offers: 0 },
  ]);

  assert.equal(series.length, 3);
  assert.deepEqual(series[0], {
    weekLabel: 'Oct 9',
    applied: 10,
    interviewed: 3,
    offered: 1,
    interviewRatePct: 30,
    offerRatePct: 10,
  });
  assert.deepEqual(series[1], {
    weekLabel: 'Oct 16',
    applied: 8,
    interviewed: 2,
    offered: 0,
    interviewRatePct: 25,
    offerRatePct: 0,
  });
  assert.deepEqual(series[2], {
    weekLabel: 'Oct 23',
    applied: 0,
    interviewed: 0,
    offered: 0,
    interviewRatePct: 0,
    offerRatePct: 0,
  });
});

test('summarizeApplicationSuccess aggregates totals and rounds percentages to 1 decimal place', () => {
  const series = buildApplicationSuccessSeries([
    { weekLabel: 'W1', applied: 7, interviews: 2, offers: 1 },
    { weekLabel: 'W2', applied: 5, interviews: 1, offers: 0 },
  ]);

  const summary = summarizeApplicationSuccess(series);
  assert.equal(summary.totalApplied, 12);
  assert.equal(summary.totalInterviewed, 3);
  assert.equal(summary.totalOffered, 1);
  assert.equal(summary.interviewRatePct, 25);
  assert.equal(summary.offerRatePct, 8.3);
  assert.equal(summary.hasData, true);
});

test('handles empty buckets and malformed/negative inputs safely without NaN', () => {
  const emptySummary = summarizeApplicationSuccess(buildApplicationSuccessSeries([]));
  assert.equal(emptySummary.hasData, false);
  assert.equal(emptySummary.interviewRatePct, 0);
  assert.equal(emptySummary.offerRatePct, 0);

  const clamped = buildApplicationSuccessSeries([
    { weekLabel: 'Bad', applied: -4, interviews: -1, offers: undefined },
  ]);
  assert.deepEqual(clamped[0], {
    weekLabel: 'Bad',
    applied: 0,
    interviewed: 0,
    offered: 0,
    interviewRatePct: 0,
    offerRatePct: 0,
  });
});
