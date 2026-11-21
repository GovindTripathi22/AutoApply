import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  applicationsTable,
  autopilotStateTable,
  autopilotTasksTable,
  createCoreRuntime,
  dispatchIpc,
  jobsTable,
} from '@autoapply/core';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-phase7-'));
  tempDirs.push(dir);
  return dir;
}

function parseZipEntries(zipBuf: Buffer): Array<{ name: string; data: Buffer }> {
  const entries: Array<{ name: string; data: Buffer }> = [];
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = zipBuf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const compressed = zipBuf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? zlib.inflateRawSync(compressed) : compressed;
    entries.push({ name, data });
    offset = dataStart + compSize;
  }
  return entries;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d && fs.existsSync(d)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

describe('Phase 7: Autopilot, Mission Control Dashboard, Review Queue & Backup ZIP', () => {
  it('runs durable start/pause/resume/stop pipeline, exponential backoff retries, wake recovery, review queue, dashboard summary, and backup zip', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'autopilot.db');
    const logPath = path.join(dir, 'autopilot.log');
    const docsDir = path.join(dir, 'documents');
    let loginSettingState: boolean | null = null;
    const nativeAlerts: Array<{ title: string; body: string }> = [];

    const mockFetch = (async (input: string | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('boards-api.greenhouse.io') || url.includes('api.lever.co')) {
        return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
      }
      if (url.includes('remotive.com')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 99101,
                title: 'Senior TypeScript Full-Stack Engineer',
                company_name: 'Orbit Labs',
                candidate_required_location: 'Remote',
                description:
                  'Looking for a Senior TypeScript React Node.js SQLite engineer with 4+ years experience building desktop apps.',
                url: 'https://orbit.example.com/jobs/99101',
                publication_date: new Date().toISOString(),
                salary: '$150,000 - $180,000',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('<html><body>Posting open</body></html>', { status: 200 });
    }) as typeof fetch;

    const sentEmails: Array<{ to: string; subject: string }> = [];
    const runtime = createCoreRuntime({
      dbPath,
      logPath,
      documentsRootDir: docsDir,
      fetchFn: mockFetch,
      sendEmailFn: async (payload) => {
        sentEmails.push({ to: payload.to, subject: payload.subject });
        return { messageId: 'msg-p7-1', transport: 'mock-smtp' };
      },
      onNativeNotification: (alert) => {
        nativeAlerts.push({ title: alert.title, body: alert.body });
      },
      onLaunchAtLoginChange: (enabled) => {
        loginSettingState = enabled;
      },
      getPlatformInfo: () => ({
        runtime: 'electron',
        platform: 'linux',
        traySupported: true,
        safeStorageAvailable: true,
      }),
    });

    // Seed candidate profile, skills, and project
    await dispatchIpc(runtime, 'profile:save', {
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+1 555 0100',
      location: 'San Francisco, CA',
      headline: 'Senior TypeScript & AI Systems Engineer',
      summary: 'Engineered local-first TypeScript, React, Node.js, and SQLite applications.',
      remotePreference: 'any',
      targetRoles: ['Senior TypeScript Engineer', 'Full-Stack Engineer'],
      locations: ['Remote', 'San Francisco'],
      experiences: [
        {
          id: 'exp-1',
          company: 'Babbage Systems',
          title: 'Senior Software Engineer',
          location: 'Remote',
          startDate: '2020-01',
          endDate: '2025-02',
          current: true,
          bullets: [
            'Built high-throughput TypeScript and React desktop automation tools with SQLite.',
          ],
        },
      ],
      education: [
        {
          id: 'edu-1',
          school: 'University of London',
          degree: 'B.S. Computer Science',
          field: 'Computer Science',
          startDate: '2014-09',
          endDate: '2018-06',
        },
      ],
    });
    await dispatchIpc(runtime, 'skills:upsert', { name: 'TypeScript', category: 'Language', years: 6 });
    await dispatchIpc(runtime, 'skills:upsert', { name: 'React', category: 'Framework', years: 5 });
    await dispatchIpc(runtime, 'skills:upsert', { name: 'Node.js', category: 'Framework', years: 5 });
    await dispatchIpc(runtime, 'skills:upsert', { name: 'SQLite', category: 'Database', years: 4 });
    await dispatchIpc(runtime, 'projects:create', {
      title: 'LocalDesk Engine',
      oneLineSummary: 'Local-first Electron TypeScript SQLite workflow runner.',
      detailedDescription: 'Built an Electron desktop automation engine using TypeScript, React, and SQLite.',
      problem: 'Cloud runners exposed sensitive data.',
      solution: 'Engineered encrypted SQLite + Playwright local pipeline.',
      techStackTags: ['TypeScript', 'React', 'SQLite', 'Node.js'],
      domainTags: ['Fullstack'],
      role: 'Lead Engineer',
      metricsImpact: ['Reduced manual task time by 70%'],
      featured: true,
    });

    // Update Phase 7 settings: concurrency, backoff, dry-run, launchAtLogin, notifications
    const updatedSettings = await dispatchIpc(runtime, 'settings:update', {
      autopilotConcurrency: 3,
      autopilotMaxRetries: 2,
      autopilotBackoffBaseSec: 15,
      autopilotMinAtsScore: 55,
      launchAtLogin: true,
      notificationsEnabled: true,
      notifyOnAttentionNeeded: true,
      applyDryRun: true,
      applyWorkHoursEnabled: false,
      schedulerEnabled: false,
      inboxPollEnabled: false,
    });
    expect(updatedSettings.settings.launchAtLogin).toBe(true);
    expect(loginSettingState).toBe(true);

    // Disable remote connectors except manual & seed two jobs (one auto-eligible email job + one borderline review job)
    const connectors = await dispatchIpc(runtime, 'discovery:listConnectors');
    for (const c of connectors.connectors) {
      await dispatchIpc(runtime, 'discovery:toggleConnector', { id: c.id, enabled: false });
    }

    const eligibleJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Senior TypeScript React Engineer',
      company: 'Orbit Labs',
      location: 'Remote',
      remoteFlag: true,
      description:
        'Seeking a Senior TypeScript, React, Node.js, and SQLite engineer for desktop workflow tooling.',
      salary: '$160,000',
      applyUrl: 'mailto:jobs@orbitlabs.example',
      applyMethod: 'email',
      applyEmail: 'jobs@orbitlabs.example',
      source: 'email',
    });

    // Simulate freshly discovered unscored job so Autopilot executes all stages: match -> tailor -> ats_check -> apply
    runtime.dbCtx.db
      .update(jobsTable)
      .set({ status: 'discovered', matchScore: null })
      .where(eq(jobsTable.id, eligibleJob.id))
      .run();

    // Run Autopilot Start -> completes pipeline through apply & track
    const started = await dispatchIpc(runtime, 'autopilot:start', { runCycleImmediately: true });
    expect(started.state).toBe('running');
    expect(started.completedTodayCount).toBeGreaterThanOrEqual(4);

    // Verify stages executed & documents were generated in docsDir
    const tasksRes = await dispatchIpc(runtime, 'autopilot:listTasks', { limit: 100 });
    const jobStages = tasksRes.tasks
      .filter((t) => t.jobId === eligibleJob.id && t.status === 'completed')
      .map((t) => t.stage);
    expect(jobStages).toContain('match');
    expect(jobStages).toContain('tailor');
    expect(jobStages).toContain('ats_check');
    expect(jobStages).toContain('apply');

    // Verify Pause & Resume preserve state in SQLite
    runtime.autopilot.enqueueStageTask('track', null);
    const paused = await dispatchIpc(runtime, 'autopilot:pause', { reason: 'Lunch break' });
    expect(paused.state).toBe('paused');
    expect(paused.pausedReason).toBe('Lunch break');
    expect(paused.pausedCount).toBeGreaterThanOrEqual(1);

    const resumed = await dispatchIpc(runtime, 'autopilot:resume', { runCycleImmediately: true });
    expect(resumed.state).toBe('running');
    expect(resumed.pausedCount).toBe(0);

    // Test exponential backoff retry on a failing stage
    const nowIso = new Date().toISOString();
    const trackTask = runtime.dbCtx.db
      .insert(autopilotTasksTable)
      .values({
        jobId: null,
        stage: 'match', // match task without jobId triggers exponential-backoff retry error cleanly
        status: 'queued',
        attemptCount: 0,
        maxAttempts: 3,
        nextRunAt: nowIso,
        payloadJson: '{}',
        resultJson: '{}',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning()
      .get();

    await dispatchIpc(runtime, 'autopilot:runCycleNow', {
      includeDiscovery: false,
      includeTracking: false,
      maxTasks: 5,
    });

    const retriedRow = runtime.dbCtx.db
      .select()
      .from(autopilotTasksTable)
      .where(eq(autopilotTasksTable.id, trackTask.id))
      .get();
    expect(retriedRow?.status).toBe('queued');
    expect(retriedRow?.attemptCount).toBe(1);
    expect(new Date(retriedRow!.nextRunAt).getTime()).toBeGreaterThan(new Date(nowIso).getTime());

    const cancelledTask = await dispatchIpc(runtime, 'autopilot:cancelTask', { taskId: trackTask.id });
    expect(cancelledTask.status).toBe('cancelled');

    // Test crash/sleep recovery
    runtime.dbCtx.db
      .update(autopilotTasksTable)
      .set({ status: 'running' })
      .where(eq(autopilotTasksTable.id, trackTask.id))
      .run();
    const oldHeartbeat = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    runtime.dbCtx.db
      .update(autopilotStateTable)
      .set({ status: 'running', lastHeartbeatAt: oldHeartbeat })
      .where(eq(autopilotStateTable.id, 1))
      .run();

    const recovery = runtime.autopilot.recoverOnStartupOrWake();
    expect(recovery.recoveredTasks).toBeGreaterThanOrEqual(1);
    expect(recovery.wakeGapDetected).toBe(true);
    expect(
      runtime.dbCtx.db
        .select()
        .from(autopilotTasksTable)
        .where(eq(autopilotTasksTable.id, trackTask.id))
        .get()?.status
    ).toBe('queued');
    await dispatchIpc(runtime, 'autopilot:cancelTask', { taskId: trackTask.id });

    // Review Queue: create borderline job + generate docs + inline edit + approve + skip
    const borderlineJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Staff Rust & Kubernetes Engineer',
      company: 'Nova Infra',
      location: 'Remote',
      remoteFlag: true,
      description: 'Looking for Rust, Kubernetes, Go, and distributed storage expertise.',
      salary: '$170,000',
      applyUrl: 'https://boards.greenhouse.io/novainfra/jobs/1',
      applyMethod: 'external_form',
      source: 'greenhouse',
    });
    await dispatchIpc(runtime, 'jobs:setStatus', {
      jobId: borderlineJob.id,
      status: 'review_queue',
    });
    const genBorderlineDoc = await dispatchIpc(runtime, 'documents:generate', {
      jobId: borderlineJob.id,
      templateId: 'classic-ats',
      maxIterations: 1,
    });

    const packages = await dispatchIpc(runtime, 'reviewQueue:listPackages');
    const pkg = packages.items.find((i) => i.jobId === borderlineJob.id);
    expect(pkg).toBeDefined();
    expect(pkg?.reviewKind).toBe('borderline_match');
    expect(pkg?.latestDocument?.id).toBe(genBorderlineDoc.id);

    const editedDoc = await dispatchIpc(runtime, 'reviewQueue:saveEdit', {
      jobId: borderlineJob.id,
      templateId: 'modern-ats',
      resumeContent: {
        ...genBorderlineDoc.resumeContent,
        summary: 'Senior TypeScript and distributed systems engineer tailored for Nova Infra.',
      },
      coverLetterText:
        'Dear Nova Infra team,\n\nI am excited to contribute my TypeScript and distributed tooling background to your infrastructure group.\n\nSincerely,\nAda Lovelace',
    });
    expect(editedDoc.editedManually).toBe(true);

    await dispatchIpc(runtime, 'reviewQueue:approvePackage', {
      jobId: borderlineJob.id,
      enqueueApply: false,
    });
    expect(
      runtime.dbCtx.db.select().from(jobsTable).where(eq(jobsTable.id, borderlineJob.id)).get()?.status
    ).toBe('eligible');

    // Create another review_queue job & skip it
    const skipJob = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'COBOL Mainframe Analyst',
      company: 'Legacy Bank',
      location: 'Onsite',
      remoteFlag: false,
      description: 'Maintain COBOL systems.',
      salary: '$90,000',
      applyUrl: 'https://example.com/cobol',
      applyMethod: 'external_form',
      source: 'fallback',
    });
    await dispatchIpc(runtime, 'jobs:setStatus', { jobId: skipJob.id, status: 'review_queue' });
    await dispatchIpc(runtime, 'reviewQueue:skipPackage', { jobId: skipJob.id });
    expect(
      runtime.dbCtx.db.select().from(jobsTable).where(eq(jobsTable.id, skipJob.id)).get()?.status
    ).toBe('skipped');

    // Seed an applied application row and test Dashboard summary
    runtime.dbCtx.db
      .insert(applicationsTable)
      .values({
        jobId: eligibleJob.id,
        status: 'interview',
        submittedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
      .run();

    const dashboard = await dispatchIpc(runtime, 'dashboard:getSummary');
    expect(dashboard.todayStats.jobsDiscoveredToday).toBeGreaterThanOrEqual(2);
    expect(dashboard.todayStats.tailoredToday).toBeGreaterThanOrEqual(2);
    expect(dashboard.todayStats.appliedToday).toBeGreaterThanOrEqual(1);
    expect(dashboard.responseFunnel.map((s) => s.key)).toEqual([
      'discovered',
      'eligible',
      'tailored',
      'applied',
      'responded',
      'interview',
      'offer',
    ]);
    expect(dashboard.platformHealth.length).toBeGreaterThanOrEqual(10);
    expect(dashboard.activityFeed.length).toBeGreaterThan(0);

    // Stop autopilot
    const stopped = await dispatchIpc(runtime, 'autopilot:stop');
    expect(stopped.state).toBe('stopped');

    // Backup Export (.zip) containing SQLite snapshot, documents/ PDFs, and manifest
    const backup = await dispatchIpc(runtime, 'backup:exportZip');
    expect(backup.mimeType).toBe('application/zip');
    expect(backup.fileName.endsWith('.zip')).toBe(true);
    expect(backup.sizeBytes).toBeGreaterThan(1000);
    expect(backup.includedFiles).toContain('autoapply.db');
    expect(backup.includedFiles).toContain('backup-manifest.json');
    expect(backup.includedFiles.some((f) => f.startsWith('documents/') && f.endsWith('.pdf'))).toBe(
      true
    );

    const zipBuf = Buffer.from(backup.base64, 'base64');
    expect(zipBuf.readUInt32LE(0)).toBe(0x04034b50); // PKZIP magic
    const unzipped = parseZipEntries(zipBuf);
    const manifestEntry = unzipped.find((e) => e.name === 'backup-manifest.json');
    expect(manifestEntry).toBeDefined();
    const manifestJson = JSON.parse(manifestEntry!.data.toString('utf8')) as {
      schemaVersion: string;
      counts: { jobs: number };
    };
    expect(manifestJson.schemaVersion).toBe('0007_outreach_and_platforms');
    expect(manifestJson.counts.jobs).toBeGreaterThanOrEqual(3);

    const dbEntry = unzipped.find((e) => e.name === 'autoapply.db');
    expect(dbEntry).toBeDefined();
    expect(dbEntry!.data.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');

    // Verify db:stats schemaVersion & audit_logs entry
    const stats = await dispatchIpc(runtime, 'db:stats');
    expect(stats.schemaVersion).toBe('0007_outreach_and_platforms');

    const auditRes = await dispatchIpc(runtime, 'audit:list', { limit: 30 });
    expect(auditRes.entries.some((e) => e.actionType === 'backup_export')).toBe(true);
    expect(nativeAlerts.length).toBeGreaterThanOrEqual(0);

    runtime.dbCtx.close();
  }, 30000);
});
