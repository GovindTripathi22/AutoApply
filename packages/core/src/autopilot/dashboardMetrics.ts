import fs from 'fs';
import path from 'path';
import type {
  ApplySourceKey,
  AppSettings,
  AuditLogRecord,
  AutopilotStatusSummary,
  AutopilotTaskRecord,
  ConnectorStatusRecord,
  DashboardActivityItem,
  DashboardAttentionItem,
  DashboardFunnelStage,
  DashboardPlatformHealthItem,
  DashboardSnapshot,
  LogEntry,
  SecretStatus,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import {
  applicationsTable,
  applyQueueTable,
  documentVersionsTable,
  inboxEmailsTable,
  jobsTable,
  platformConnectionsTable,
} from '../db/schema';
import { getDailyCapUsageList } from '../apply/safetyRails';

const PLATFORM_LABELS: Record<ApplySourceKey, string> = {
  linkedin: 'LinkedIn',
  naukri: 'Naukri',
  foundit: 'Foundit',
  instahyre: 'Instahyre',
  wellfound: 'Wellfound',
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workable: 'Workable',
  email: 'Email Apply',
  fallback: 'Company Career Form',
};

const SOURCE_CONNECTOR_MAP: Record<ApplySourceKey, string> = {
  linkedin: 'playwright_linkedin',
  naukri: 'playwright_naukri',
  foundit: 'playwright_foundit',
  instahyre: 'playwright_instahyre',
  wellfound: 'playwright_wellfound',
  greenhouse: 'greenhouse',
  lever: 'lever',
  ashby: 'ashby',
  workable: 'workable',
  email: 'email_apply',
  fallback: 'career_watchers',
};

function isSameUtcDay(iso: string | null | undefined, todayPrefix: string): boolean {
  return Boolean(iso && iso.slice(0, 10) === todayPrefix);
}

function hasBrowserSessionData(playwrightProfileDir: string): boolean {
  try {
    const resolved = path.resolve(process.cwd(), playwrightProfileDir);
    if (!fs.existsSync(resolved)) return false;
    const files = fs.readdirSync(resolved);
    return files.length > 0;
  } catch {
    return false;
  }
}

export function buildDashboardSnapshot(params: {
  db: AutoApplyDb;
  settings: AppSettings;
  secrets: SecretStatus;
  autopilot: AutopilotStatusSummary;
  autopilotTasks: AutopilotTaskRecord[];
  connectors: ConnectorStatusRecord[];
  logs: LogEntry[];
  auditLogs: AuditLogRecord[];
  now?: Date;
}): DashboardSnapshot {
  const {
    db,
    settings,
    secrets,
    autopilot,
    autopilotTasks,
    connectors,
    logs,
    auditLogs,
  } = params;
  const now = params.now ?? new Date();
  const todayPrefix = now.toISOString().slice(0, 10);

  const jobs = db.select().from(jobsTable).all();
  const docs = db.select().from(documentVersionsTable).all();
  const apps = db.select().from(applicationsTable).all();
  const queueRows = db.select().from(applyQueueTable).all();
  const emails = db.select().from(inboxEmailsTable).all();

  const jobsById = new Map(jobs.map((j) => [j.id, j]));

  // Today's Stats
  const jobsDiscoveredToday = jobs.filter(
    (j) => j.status !== 'closed' && isSameUtcDay(j.discoveredAt, todayPrefix)
  ).length;
  const tailoredToday = docs.filter((d) => isSameUtcDay(d.createdAt, todayPrefix)).length;
  const appliedToday = apps.filter(
    (a) =>
      isSameUtcDay(a.submittedAt, todayPrefix) &&
      ['applied', 'submitted', 'acknowledged', 'screening', 'interview', 'offer', 'rejected'].includes(
        a.status
      )
  ).length;
  const responsesToday = emails.filter(
    (e) =>
      e.applicationId !== null &&
      e.classification !== 'other' &&
      isSameUtcDay(e.receivedAt, todayPrefix)
  ).length;
  const interviewsTotal = apps.filter((a) => a.status === 'interview' || a.status === 'offer').length;

  // Response Funnel
  const discoveredCount = jobs.filter((j) => j.status !== 'closed').length;
  const eligibleCount = jobs.filter(
    (j) => j.hardFilterPassed === 1 && (j.status === 'eligible' || j.status === 'applied')
  ).length;
  const tailoredJobIds = new Set(docs.map((d) => d.jobId));
  const tailoredCount = tailoredJobIds.size;
  const appliedApps = apps.filter((a) =>
    ['applied', 'submitted', 'acknowledged', 'screening', 'interview', 'offer', 'rejected', 'ghosted'].includes(
      a.status
    )
  );
  const appliedCount = appliedApps.length;
  const responseCount = apps.filter((a) =>
    ['acknowledged', 'screening', 'interview', 'offer', 'rejected'].includes(a.status)
  ).length;
  const interviewCount = apps.filter((a) => ['interview', 'offer'].includes(a.status)).length;
  const offerCount = apps.filter((a) => a.status === 'offer').length;

  const pct = (count: number, base: number): number =>
    base > 0 ? Math.round((count / base) * 1000) / 10 : 0;

  const responseFunnel: DashboardFunnelStage[] = [
    { key: 'discovered', label: 'Discovered', count: discoveredCount, conversionPct: 100 },
    {
      key: 'eligible',
      label: 'Eligible',
      count: eligibleCount,
      conversionPct: pct(eligibleCount, discoveredCount),
    },
    {
      key: 'tailored',
      label: 'Tailored',
      count: tailoredCount,
      conversionPct: pct(tailoredCount, Math.max(eligibleCount, discoveredCount)),
    },
    {
      key: 'applied',
      label: 'Applied',
      count: appliedCount,
      conversionPct: pct(appliedCount, Math.max(tailoredCount, 1)),
    },
    {
      key: 'responded',
      label: 'Responses',
      count: responseCount,
      conversionPct: pct(responseCount, Math.max(appliedCount, 1)),
    },
    {
      key: 'interview',
      label: 'Interviews',
      count: interviewCount,
      conversionPct: pct(interviewCount, Math.max(appliedCount, 1)),
    },
    {
      key: 'offer',
      label: 'Offers',
      count: offerCount,
      conversionPct: pct(offerCount, Math.max(interviewCount, appliedCount, 1)),
    },
  ];

  // Needs Attention Items
  const needsAttention: DashboardAttentionItem[] = [];

  for (const q of queueRows) {
    const job = jobsById.get(q.jobId);
    const title = job ? `${job.company} — ${job.title}` : `Job #${q.jobId}`;
    if (q.status === 'needs_human') {
      needsAttention.push({
        id: `q-human-${q.id}`,
        kind: 'needs_human',
        severity: 'high',
        title: `Action Needed: ${title}`,
        subtitle: q.humanPrompt ?? q.lastError ?? 'Captcha, login, or screening question requires input.',
        actionLabel: 'Resolve Now',
        targetSection: 'applications',
        jobId: q.jobId,
        queueItemId: q.id,
        taskId: null,
      });
    } else if (q.status === 'review_pending') {
      needsAttention.push({
        id: `q-review-${q.id}`,
        kind: 'review_pending',
        severity: 'medium',
        title: `Final Submit Approval: ${title}`,
        subtitle: q.humanPrompt ?? 'Form filled in review-first mode; approve submission.',
        actionLabel: 'Review & Submit',
        targetSection: 'review-queue',
        jobId: q.jobId,
        queueItemId: q.id,
        taskId: null,
      });
    } else if (q.status === 'failed') {
      needsAttention.push({
        id: `q-failed-${q.id}`,
        kind: 'apply_failed',
        severity: 'high',
        title: `Apply Failed: ${title}`,
        subtitle: q.lastError ?? 'Apply execution failed and needs retry or manual check.',
        actionLabel: 'Inspect Failure',
        targetSection: 'applications',
        jobId: q.jobId,
        queueItemId: q.id,
        taskId: null,
      });
    }
  }

  // Borderline matches
  for (const j of jobs.filter((j) => j.status === 'review_queue')) {
    needsAttention.push({
      id: `job-borderline-${j.id}`,
      kind: 'borderline_match',
      severity: 'medium',
      title: `Borderline Match (${Math.round(j.matchScore ?? 0)}/100): ${j.company} — ${j.title}`,
      subtitle: 'Score falls inside human review band before tailoring/apply.',
      actionLabel: 'Open Review Queue',
      targetSection: 'review-queue',
      jobId: j.id,
      queueItemId: null,
      taskId: null,
    });
  }

  // Low ATS docs needing review
  const latestDocByJob = new Map<number, (typeof docs)[number]>();
  for (const d of docs) {
    const prev = latestDocByJob.get(d.jobId);
    if (!prev || d.versionNumber > prev.versionNumber) {
      latestDocByJob.set(d.jobId, d);
    }
  }
  for (const doc of latestDocByJob.values()) {
    const job = jobsById.get(doc.jobId);
    if (!job || job.status === 'closed' || job.status === 'skipped' || job.status === 'applied') continue;
    if (!doc.approved && doc.atsScore < settings.autopilotMinAtsScore) {
      needsAttention.push({
        id: `doc-low-ats-${doc.id}`,
        kind: 'low_ats',
        severity: 'medium',
        title: `Low ATS Score (${Math.round(doc.atsScore)}): ${job.company} — ${job.title}`,
        subtitle: `Below autopilot ATS floor (${settings.autopilotMinAtsScore}). Edit keywords or approve manually.`,
        actionLabel: 'Edit & Approve',
        targetSection: 'review-queue',
        jobId: doc.jobId,
        queueItemId: null,
        taskId: null,
      });
    }
  }

  for (const t of autopilotTasks.filter((t) => t.status === 'failed')) {
    needsAttention.push({
      id: `ap-task-${t.id}`,
      kind: 'autopilot_failed',
      severity: 'high',
      title: `Autopilot ${t.stage} Failed${t.jobCompany ? `: ${t.jobCompany}` : ''}`,
      subtitle: t.lastError ?? 'Task exhausted configured retry attempts.',
      actionLabel: 'View Logs',
      targetSection: 'logs',
      jobId: t.jobId,
      queueItemId: null,
      taskId: t.id,
    });
  }

  // Platform Health
  const capUsages = getDailyCapUsageList(db, settings, now);
  const capBySource = new Map(capUsages.map((c) => [c.sourceKey, c]));
  const connectorById = new Map(connectors.map((c) => [c.id, c]));
  const browserProfilePresent = hasBrowserSessionData(settings.playwrightProfileDir);
  const platformConnRows = db.select().from(platformConnectionsTable).all();
  const platformConnMap = new Map(platformConnRows.map((r) => [r.platform, r]));

  const platformHealth: DashboardPlatformHealthItem[] = (
    Object.keys(PLATFORM_LABELS) as ApplySourceKey[]
  ).map((sourceKey) => {
    const cap = capBySource.get(sourceKey) ?? { sourceKey, usedToday: 0, cap: 20 };
    const conn = connectorById.get(SOURCE_CONNECTOR_MAP[sourceKey]);
    const mode = settings.applyModeBySource[sourceKey] ?? 'review_first';
    const isBrowserBoard = ['linkedin', 'naukri', 'foundit', 'instahyre', 'wellfound'].includes(
      sourceKey
    );

    let authStatus: DashboardPlatformHealthItem['authStatus'] = 'api_ready';
    let authDetail = 'Public ATS API accessible (no login required)';

    if (sourceKey === 'email') {
      const emailReady =
        (settings.emailTransport === 'smtp' && Boolean(settings.smtpHost) && secrets.smtpPasswordConfigured) ||
        (settings.emailTransport === 'gmail_api' && secrets.gmailTokenConfigured);
      authStatus = emailReady ? 'connected' : 'unconfigured';
      authDetail = emailReady
        ? `${settings.emailTransport === 'gmail_api' ? 'Gmail OAuth' : 'SMTP'} ready`
        : 'Configure SMTP or Gmail token in Settings';
    } else if (isBrowserBoard) {
      const pConn = platformConnMap.get(sourceKey);
      if (pConn?.connected) {
        authStatus = 'connected';
        authDetail = pConn.accountHint || `Signed in on ${PLATFORM_LABELS[sourceKey]}`;
      } else {
        authStatus = browserProfilePresent ? 'session_ready' : 'needs_login';
        authDetail = browserProfilePresent
          ? 'Browser profile initialized · click Login to verify'
          : `Click Login to connect ${PLATFORM_LABELS[sourceKey]}`;
      }
    } else if (sourceKey === 'fallback') {
      authStatus = 'session_ready';
      authDetail = 'Playwright DOM autofill + human assist';
    }

    const lastStatus = conn?.lastStatus ?? (authStatus === 'unconfigured' ? 'idle' : 'ok');
    const lastMessage = conn?.lastMessage || authDetail;
    const capRatio = cap.usedToday / Math.max(cap.cap, 1);

    let health: DashboardPlatformHealthItem['health'] = 'healthy';
    if (lastStatus === 'error' || authStatus === 'unconfigured') {
      health = 'degraded';
    } else if (capRatio >= 0.85 || authStatus === 'needs_login' || String(lastStatus) === 'rate_limited') {
      health = 'warning';
    }

    return {
      sourceKey,
      label: PLATFORM_LABELS[sourceKey],
      mode,
      authStatus,
      authDetail,
      usedToday: cap.usedToday,
      capToday: cap.cap,
      lastSyncStatus: lastStatus,
      lastSyncMessage: lastMessage,
      lastRunAt: conn?.lastRunAt ?? null,
      health,
    };
  });

  // Live Activity Feed (merge recent logs & audit records)
  const activityFeed: DashboardActivityItem[] = [
    ...logs.slice(0, 20).map((entry): DashboardActivityItem => {
      const cat: DashboardActivityItem['category'] =
        entry.scope === 'apply'
          ? 'apply'
          : entry.scope === 'inbox'
            ? 'inbox'
            : entry.scope === 'autopilot' || entry.scope === 'discovery' || entry.scope === 'matching' || entry.scope === 'documents'
              ? 'pipeline'
              : 'system';
      const targetSection =
        cat === 'apply'
          ? 'applications'
          : cat === 'inbox'
            ? 'inbox'
            : entry.scope === 'discovery'
              ? 'jobs'
              : 'logs';
      return {
        id: `log-${entry.id}`,
        timestamp: entry.timestamp,
        level: entry.level,
        category: cat,
        title: `[${entry.scope}] ${entry.message}`,
        detail: entry.meta ? JSON.stringify(entry.meta) : '',
        targetSection,
      };
    }),
    ...auditLogs.slice(0, 10).map((a): DashboardActivityItem => ({
      id: `audit-${a.id}`,
      timestamp: a.createdAt,
      level: a.status === 'failed' || a.status === 'rate_limited' ? 'warn' : 'info',
      category: 'audit',
      title: `Audit: ${a.actionType} → ${a.status}`,
      detail: a.target,
      targetSection: 'logs',
    })),
  ]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 25);

  return {
    autopilot,
    todayStats: {
      jobsDiscoveredToday,
      tailoredToday,
      appliedToday,
      responsesToday,
      interviewsTotal,
    },
    activityFeed,
    needsAttention: needsAttention.slice(0, 30),
    responseFunnel,
    platformHealth,
  };
}
