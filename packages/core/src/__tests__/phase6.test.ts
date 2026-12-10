import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applicationsTable,
  buildIcsCalendarEvent,
  classifyEmailDeterministic,
  createCoreRuntime,
  dispatchIpc,
  linkEmailToApplication,
  parseBoardNotificationEmail,
  shouldAdvanceStatus,
  targetStatusForClassification,
  type EmailSendPayload,
} from '@autoapply/core';
import { eq } from 'drizzle-orm';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autoapply-p6-'));
}

function encodeBase64Url(text: string): string {
  return Buffer.from(text, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

describe('Phase 6 Inbox Tracker, Kanban, Timeline & Analytics', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    for (const dir of dirsToClean) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    dirsToClean.length = 0;
  });

  it('classifies LinkedIn/Naukri notifications, interview invites, dates, links, ICS, and monotonic transitions', () => {
    expect(
      parseBoardNotificationEmail({
        fromEmail: 'jobs-noreply@linkedin.com',
        subject: 'Your application to Linear was viewed',
        bodyText: 'Your application was viewed by the hiring team at Linear.',
      }).platformNotice
    ).toBe('linkedin_viewed');

    expect(
      parseBoardNotificationEmail({
        fromEmail: 'jobs-noreply@linkedin.com',
        subject: 'Update on your application',
        bodyText: 'Unfortunately, your application was not selected for Senior Engineer.',
      }).platformNotice
    ).toBe('linkedin_not_selected');

    expect(
      parseBoardNotificationEmail({
        fromEmail: 'alerts@naukri.com',
        subject: 'Application status: Shortlisted',
        bodyText: 'Congratulations! You have been shortlisted for the backend role.',
      }).platformNotice
    ).toBe('naukri_shortlisted');

    expect(
      parseBoardNotificationEmail({
        fromEmail: 'alerts@naukri.com',
        subject: 'Status update from Naukri',
        bodyText: 'You were not shortlisted for this requirement.',
      }).platformNotice
    ).toBe('naukri_not_shortlisted');

    const interviewParsed = classifyEmailDeterministic({
      fromName: 'Maya Lin',
      fromEmail: 'maya@linear.app',
      subject: 'Interview Invitation: Senior TypeScript Engineer at Linear',
      bodyText:
        'Hi Ada, we would love to schedule your interview on 2026-06-15T15:00:00Z with Alex Rivera via https://meet.google.com/abc-defg-hij. Please confirm your availability before 2026-06-12.',
    });
    expect(interviewParsed.classification).toBe('interview_invite');
    expect(interviewParsed.extractedDetails.startIso).toBe('2026-06-15T15:00:00.000Z');
    expect(interviewParsed.extractedDetails.links).toContain('https://meet.google.com/abc-defg-hij');
    expect(interviewParsed.extractedDetails.interviewer).toContain('Alex Rivera');
    expect(interviewParsed.extractedDetails.deadlines.length).toBeGreaterThan(0);

    const ics = buildIcsCalendarEvent({
      uid: 'evt-1',
      title: 'Interview: Linear — Senior TypeScript Engineer',
      startIso: '2026-06-15T15:00:00Z',
      endIso: '2026-06-15T15:45:00Z',
      location: 'https://meet.google.com/abc-defg-hij',
    });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('DTSTART:20260615T150000Z');
    expect(ics).toContain('SUMMARY:Interview: Linear');

    expect(targetStatusForClassification('acknowledgment')).toBe('acknowledged');
    expect(targetStatusForClassification('assessment')).toBe('screening');
    expect(targetStatusForClassification('interview_invite')).toBe('interview');
    expect(targetStatusForClassification('offer')).toBe('offer');
    expect(targetStatusForClassification('rejection')).toBe('rejected');

    // Monotonic progression + ghosted resurrection
    expect(shouldAdvanceStatus('submitted', 'acknowledged')).toBe(true);
    expect(shouldAdvanceStatus('interview', 'screening')).toBe(false);
    expect(shouldAdvanceStatus('offer', 'rejected')).toBe(false);
    expect(shouldAdvanceStatus('ghosted', 'interview')).toBe(true);
  });

  it('links emails to applications by thread ID, sender domain, company name, and LLM fallback', async () => {
    const candidates = [
      {
        applicationId: 10,
        jobId: 100,
        company: 'Linear',
        title: 'Senior TypeScript Engineer',
        applyUrl: 'https://linear.app/careers/ts',
        canonicalUrl: 'https://linear.app/careers/ts',
        applyEmail: 'jobs@linear.app',
        externalThreadId: 'thread-linear-99',
      },
      {
        applicationId: 20,
        jobId: 200,
        company: 'Vercel',
        title: 'Staff Frontend Engineer',
        applyUrl: 'https://vercel.com/careers/fe',
        canonicalUrl: 'https://vercel.com/careers/fe',
        applyEmail: '',
        externalThreadId: null,
      },
    ];

    const byThread = await linkEmailToApplication({
      fromEmail: 'noreply@ashbyhq.com',
      threadId: 'thread-linear-99',
      subject: 'Update',
      bodyText: 'Hello',
      candidates,
    });
    expect(byThread.applicationId).toBe(10);
    expect(byThread.confidence).toBe(1);

    const byDomain = await linkEmailToApplication({
      fromEmail: 'recruiter@vercel.com',
      subject: 'Next steps for your application',
      bodyText: 'Thank you for applying!',
      candidates,
    });
    expect(byDomain.applicationId).toBe(20);

    const byCompanyRole = await linkEmailToApplication({
      fromEmail: 'alerts@linkedin.com',
      subject: 'Update from Linear',
      bodyText: 'Your application for Senior TypeScript Engineer at Linear was viewed.',
      candidates,
    });
    expect(byCompanyRole.applicationId).toBe(10);
  });

  it('syncs Gmail OAuth, fires notifications, creates Calendar events, guards auto-reply, ghosts stale apps, and computes weekly analytics', async () => {
    const dir = makeTempDir();
    dirsToClean.push(dir);
    const dbPath = path.join(dir, 'phase6.db');
    const logPath = path.join(dir, 'phase6.log');

    const sentEmails: EmailSendPayload[] = [];
    const alerts: Array<{ title: string; classification: string }> = [];
    const calendarPayloads: Array<Record<string, unknown>> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages?')) {
        return new Response(
          JSON.stringify({
            messages: [
              { id: 'gm-1', threadId: 'thr-1' },
              { id: 'gm-2', threadId: 'thr-2' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('gmail/v1/users/me/messages/gm-1')) {
        return new Response(
          JSON.stringify({
            id: 'gm-1',
            threadId: 'thr-1',
            snippet: 'Technical interview invitation',
            payload: {
              headers: [
                { name: 'From', value: 'Maya <maya@linear.app>' },
                { name: 'To', value: 'ada@example.com' },
                { name: 'Subject', value: 'Interview Invite: Senior TypeScript Engineer' },
                { name: 'Date', value: new Date().toUTCString() },
              ],
              mimeType: 'text/plain',
              body: {
                data: encodeBase64Url(
                  'Hi Ada, we invite you to a technical interview on 2026-07-01T14:00:00Z via https://meet.google.com/xyz-1234-abc with Hiring Manager.'
                ),
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('gmail/v1/users/me/messages/gm-2')) {
        return new Response(
          JSON.stringify({
            id: 'gm-2',
            threadId: 'thr-2',
            snippet: 'Scheduling confirmation',
            payload: {
              headers: [
                { name: 'From', value: 'Sam <sam@acme-ai.io>' },
                { name: 'To', value: 'ada@example.com' },
                { name: 'Subject', value: 'Please confirm your availability for Staff AI Engineer' },
                { name: 'Date', value: new Date().toUTCString() },
              ],
              mimeType: 'text/plain',
              body: {
                data: encodeBase64Url(
                  'Hi Ada, thanks for your reply! Please confirm your availability for the coding assessment tomorrow at 10am via https://hackerrank.com/test/99.'
                ),
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('gmail.googleapis.com/gmail/v1/users/me/messages/send')) {
        return new Response(JSON.stringify({ id: 'gmail-sent-1', threadId: 'thr-1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('calendar/v3/calendars/primary/events')) {
        calendarPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response(
          JSON.stringify({
            id: 'gcal-evt-42',
            htmlLink: 'https://calendar.google.com/event?eid=gcal-evt-42',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const runtime = createCoreRuntime({
      dbPath,
      logPath,
      fetchFn: mockFetch,
      sendEmailFn: async (payload) => {
        sentEmails.push(payload);
        return { messageId: 'smtp-mock-1', transport: 'smtp' };
      },
      onNativeNotification: (alert) => {
        alerts.push({ title: alert.title, classification: alert.classification });
      },
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.profileVault.saveProfile({
      fullName: 'Ada Lovelace',
      email: 'ada@example.com',
      location: 'San Francisco, CA',
      skills: [],
      experience: [
        {
          id: 'e1',
          company: 'Analytical Systems',
          title: 'Senior Engineer',
          location: 'SF',
          startDate: '2022-01',
          endDate: '2025-12',
          current: false,
          bullets: ['Built TypeScript distributed backend systems.'],
        },
      ],
    });

    const job1 = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Senior TypeScript Engineer',
      company: 'Linear',
      url: 'https://linear.app/careers/ts',
      applyUrl: 'https://linear.app/careers/ts',
      description: 'TypeScript React Playwright GraphQL role.',
    });
    const job2 = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Staff AI Engineer',
      company: 'Acme AI',
      url: 'https://acme-ai.io/careers/staff',
      applyUrl: 'https://acme-ai.io/careers/staff',
      applyEmail: 'sam@acme-ai.io',
      description: 'TypeScript LLM engineering role.',
    });
    const job3 = await dispatchIpc(runtime, 'jobs:createManual', {
      title: 'Old Backend Role',
      company: 'LegacyCorp',
      url: 'https://legacycorp.example.com/jobs/1',
      applyUrl: 'https://legacycorp.example.com/jobs/1',
      description: 'Backend API role.',
    });

    const doc1 = await dispatchIpc(runtime, 'documents:generate', {
      jobId: job1.id,
      templateId: 'classic-ats',
      useLlm: false,
    });

    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const existingApp1 = runtime.dbCtx.db
      .select()
      .from(applicationsTable)
      .where(eq(applicationsTable.jobId, job1.id))
      .get();
    const app1 = existingApp1
      ? runtime.dbCtx.db
          .update(applicationsTable)
          .set({
            status: 'submitted',
            tailoredResumePath: doc1.resumePdfPath,
            submittedAt: nowIso,
            updatedAt: nowIso,
          })
          .where(eq(applicationsTable.id, existingApp1.id))
          .returning()
          .get()
      : runtime.dbCtx.db
          .insert(applicationsTable)
          .values({
            jobId: job1.id,
            status: 'submitted',
            tailoredResumePath: doc1.resumePdfPath,
            submittedAt: nowIso,
            updatedAt: nowIso,
          })
          .returning()
          .get();
    const app2 = runtime.dbCtx.db
      .insert(applicationsTable)
      .values({
        jobId: job2.id,
        status: 'submitted',
        submittedAt: nowIso,
        updatedAt: nowIso,
      })
      .returning()
      .get();
    const app3 = runtime.dbCtx.db
      .insert(applicationsTable)
      .values({
        jobId: job3.id,
        status: 'submitted',
        submittedAt: staleIso,
        updatedAt: staleIso,
      })
      .returning()
      .get();

    // Sync Gmail with default inboxAutoSendSchedulingReplies = false
    const syncRes = await dispatchIpc(runtime, 'inbox:syncNow', {
      provider: 'gmail_oauth',
      accessToken: 'test-oauth-token',
      triggerAutoGhost: true,
    });

    expect(syncRes.syncedCount).toBe(2);
    expect(syncRes.linkedCount).toBe(2);
    expect(syncRes.ghostedCount).toBe(1);
    expect(alerts.length).toBe(2);

    const emailsList = await dispatchIpc(runtime, 'inbox:listEmails');
    expect(emailsList.emails.length).toBe(2);
    const gm1 = emailsList.emails.find((e) => e.externalMessageId === 'gmail:gm-1')!;
    const gm2 = emailsList.emails.find((e) => e.externalMessageId === 'gmail:gm-2')!;

    expect(gm1.classification).toBe('interview_invite');
    expect(gm1.icsContent).toContain('BEGIN:VCALENDAR');
    // Strict guard: never auto-send when setting is false
    expect(gm2.replyStatus).toBe('drafted');
    expect(sentEmails.length).toBe(0);

    // Board stages reflect monotonic transitions + auto-ghost
    const board = await dispatchIpc(runtime, 'applications:listBoard');
    expect(board.applications.find((a) => a.id === app1.id)?.status).toBe('interview');
    expect(board.applications.find((a) => a.id === app2.id)?.status).toBe('screening');
    expect(board.applications.find((a) => a.id === app3.id)?.status).toBe('ghosted');

    // Create Google Calendar event + audit trail
    const calRes = await dispatchIpc(runtime, 'inbox:createCalendarEvent', {
      emailId: gm1.id,
      applicationId: app1.id,
      title: 'Linear Technical Interview',
      startIso: '2026-07-01T14:00:00Z',
      endIso: '2026-07-01T14:45:00Z',
      location: 'https://meet.google.com/xyz-1234-abc',
      accessToken: 'test-oauth-token',
    });
    expect(calRes.googleEventId).toBe('gcal-evt-42');
    expect(calendarPayloads.length).toBe(1);

    // Send manual reply & add note -> check timeline
    const replyRes = await dispatchIpc(runtime, 'inbox:sendReply', {
      emailId: gm1.id,
      subject: 'Re: Interview Invite: Senior TypeScript Engineer',
      body: 'Thank you, 2026-07-01 at 14:00 UTC works great!',
    });
    expect(replyRes.email.replyStatus).toBe('sent');
    expect(sentEmails.length).toBe(1);

    await dispatchIpc(runtime, 'applications:addNote', {
      applicationId: app1.id,
      title: 'Prep Checklist',
      description: 'Review Linear sync engine architecture before interview.',
    });

    const timeline = await dispatchIpc(runtime, 'applications:getTimeline', {
      applicationId: app1.id,
    });
    expect(timeline.events.some((ev) => ev.type === 'email_received')).toBe(true);
    expect(timeline.events.some((ev) => ev.type === 'email_sent')).toBe(true);
    expect(timeline.events.some((ev) => ev.type === 'calendar_created')).toBe(true);
    expect(timeline.events.some((ev) => ev.type === 'status_change')).toBe(true);
    expect(timeline.events.some((ev) => ev.type === 'manual_note')).toBe(true);
    expect(timeline.documents.length).toBe(1);

    // Weekly Analytics aggregation
    const analytics = await dispatchIpc(runtime, 'analytics:getWeekly', { weeks: 8 });
    expect(analytics.totalApplications).toBe(3);
    expect(analytics.ghostedCount).toBe(1);
    expect(analytics.interviewCount).toBe(1);
    expect(analytics.bySource.length).toBeGreaterThan(0);
    expect(analytics.byResumeVariant.some((v) => v.variant === 'classic-ats')).toBe(true);
    expect(analytics.weeklySeries.length).toBe(8);

    // Auto-send scheduling reply works ONLY when explicitly enabled
    await dispatchIpc(runtime, 'settings:update', { inboxAutoSendSchedulingReplies: true });
    const ingestedAuto = await runtime.inboxTracker.ingestMessage({
      externalMessageId: 'auto-sched-1',
      fromEmail: 'sam@acme-ai.io',
      subject: 'Please confirm your availability for Friday',
      bodyText: 'Hi Ada, please confirm your availability for a quick call on Friday.',
      provider: 'manual',
    });
    expect(ingestedAuto.email.replyStatus).toBe('auto_sent');
    expect(sentEmails.length).toBe(2);

    const stats = await dispatchIpc(runtime, 'db:stats');
    expect(stats.schemaVersion).toBe('0009_outreach_sequences');

    // Also verify manual status transition works cleanly
    const moved = await dispatchIpc(runtime, 'applications:updateStatus', {
      applicationId: app1.id,
      status: 'offer',
      note: 'Received verbal offer!',
    });
    expect(moved.status).toBe('offer');
    expect(
      runtime.dbCtx.db.select().from(applicationsTable).where(eq(applicationsTable.id, app1.id)).get()
        ?.status
    ).toBe('offer');

    const analyticsAfterOffer = await dispatchIpc(runtime, 'analytics:getWeekly', { weeks: 8 });
    expect(analyticsAfterOffer.offerCount).toBe(1);
    expect(analyticsAfterOffer.weeklySeries.reduce((sum, w) => sum + w.offers, 0)).toBe(1);

    runtime.dbCtx.close();
  });
});
