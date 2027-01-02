import { describe, expect, it } from 'vitest';
import type {
  ApplyQueueItemRecord,
  CandidateProfile,
  FounderOutreachRecord,
  NormalizedJobRecord,
  PlatformConnectionRecord,
} from '@autoapply/shared';
import {
  buildActionCenterSummary,
  buildGroundedHeadlineSuggestion,
} from './actionCenter';

function makeProfile(overrides: Partial<CandidateProfile> = {}): CandidateProfile {
  return {
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '+14155550199',
    location: 'Bengaluru, India',
    headline: 'Engineer',
    summary: 'Backend developer.',
    linkedinUrl: 'https://linkedin.com/in/adalovelace',
    githubUrl: 'https://github.com/adalovelace',
    portfolioUrl: '',
    otherLinks: [],
    education: [],
    experience: [
      {
        id: 'exp-1',
        company: 'Analytical Systems',
        title: 'Senior Backend Engineer',
        location: 'Bengaluru',
        startDate: '2022-01',
        endDate: '',
        current: true,
        bullets: ['Built reliable Node.js APIs.'],
      },
    ],
    certifications: [],
    achievements: [],
    languages: [],
    preferences: {
      workAuthorization: 'Authorized',
      noticePeriod: '30 days',
      currentCtc: '',
      expectedCtc: '',
      salaryFloor: null,
      currency: 'INR',
      preferredLocations: ['Bengaluru'],
      relocation: false,
      remotePreference: 'hybrid',
      targetRoles: ['Backend Engineer', 'Platform Engineer'],
      blacklistCompanies: [],
      blacklistKeywords: [],
    },
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('actionCenter builder', () => {
  it('returns honest onboarding tasks without fabricating candidate data on an empty workspace', () => {
    const summary = buildActionCenterSummary({
      profile: null,
      setup: null,
      jobs: [],
      docSummaries: [],
      queueItems: [],
      connections: [],
      outreachItems: [],
      mailConfigured: false,
    });

    expect(summary.totalCount).toBeGreaterThan(0);
    expect(summary.completedCount).toBe(0);
    expect(summary.progressPct).toBe(0);
    expect(summary.tasks.some((t) => t.id === 'profile-headline' && t.actionLabel === 'Open Resume')).toBe(true);
    expect(summary.tasks.some((t) => t.id === 'tailor-roles' && t.actionLabel === 'Find Jobs')).toBe(true);
    expect(buildGroundedHeadlineSuggestion(null)).toBeNull();
  });

  it('builds grounded headline and summary strictly from real profile fields', () => {
    const suggestion = buildGroundedHeadlineSuggestion(makeProfile());
    expect(suggestion).not.toBeNull();
    expect(suggestion!.headline).toContain('Backend Engineer');
    expect(suggestion!.headline).toContain('Platform Engineer');
    expect(suggestion!.headline).toContain('Analytical Systems');
    expect(suggestion!.summary).toContain('Senior Backend Engineer');
    expect(suggestion!.summary).toContain('Bengaluru, India');
    expect(suggestion!.summary).toContain('30 days');
  });

  it('surfaces real un-tailored jobs, held questions, disconnected boards, and outreach drafts', () => {
    const job = {
      id: 42,
      source: 'greenhouse',
      title: 'Staff Backend Engineer',
      company: 'Acme Cloud',
      location: 'Remote',
      remoteType: 'remote',
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/42',
      applyMethod: 'external_form',
      matchScore: 91,
      hardFilterPassed: true,
      status: 'eligible',
    } as unknown as NormalizedJobRecord;

    const held = {
      id: 7,
      jobId: 42,
      jobTitle: 'Staff Backend Engineer',
      jobCompany: 'Acme Cloud',
      status: 'needs_human',
      lastError: 'Waiting on notice period',
      humanPrompt: 'Answer required question',
      pendingQuestion: {
        id: 'notice_period',
        question: 'What is your notice period?',
        fieldType: 'text',
        reason: 'Required field',
      },
    } as unknown as ApplyQueueItemRecord;

    const conn: PlatformConnectionRecord = {
      platform: 'linkedin',
      label: 'LinkedIn',
      loginUrl: 'https://www.linkedin.com/login',
      status: 'needs_login',
      connected: false,
      accountHint: '',
      lastConnectedAt: null,
      lastCheckedAt: '2027-01-01T00:00:00.000Z',
    };

    const draft = {
      id: 9,
      jobId: 42,
      company: 'Acme Cloud',
      roleTitle: 'Staff Backend Engineer',
      founderName: 'Grace Hopper',
      founderEmail: 'grace@acme.test',
      emailSubject: 'Re: Staff Backend Engineer',
      emailBody: 'Hi Grace, excited about the role.',
      status: 'draft',
    } as unknown as FounderOutreachRecord;

    const summary = buildActionCenterSummary({
      profile: makeProfile(),
      setup: null,
      jobs: [job],
      docSummaries: [],
      queueItems: [held],
      connections: [conn],
      outreachItems: [draft],
      mailConfigured: true,
    });

    expect(summary.tasks.find((t) => t.id === 'profile-headline')?.actionKind).toBe('approve');
    expect(summary.tasks.find((t) => t.id === 'profile-readiness')?.status).toBe('done');
    expect(summary.tasks.find((t) => t.id === 'tailor-job-42')?.actionKind).toBe('approve');
    expect(summary.tasks.find((t) => t.id === 'sync-platforms')?.status).toBe('pending');
    expect(summary.tasks.find((t) => t.id === 'held-7')?.actionKind).toBe('answer');
    expect(summary.tasks.find((t) => t.id === 'outreach-9')?.actionKind).toBe('send');
    expect(summary.completedCount).toBe(1);
    expect(summary.totalCount).toBe(6);
    expect(summary.progressPct).toBe(17);
  });

  it('reports 100% progress when all items are complete', () => {
    const profile = makeProfile({
      headline: 'Senior Backend Engineer | Platform Engineer · Analytical Systems',
      summary:
        'Senior Backend Engineer at Analytical Systems focused on distributed systems, TypeScript APIs, and scalable cloud infrastructure across Bengaluru and remote teams.',
    });
    const summary = buildActionCenterSummary({
      profile,
      setup: null,
      jobs: [],
      docSummaries: [{ job: { id: 1 } } as never],
      queueItems: [],
      connections: [
        {
          platform: 'linkedin',
          label: 'LinkedIn',
          loginUrl: 'https://www.linkedin.com/login',
          status: 'connected',
          connected: true,
          accountHint: 'ada',
          lastConnectedAt: '2027-01-01T00:00:00.000Z',
          lastCheckedAt: '2027-01-01T00:00:00.000Z',
        },
      ],
      outreachItems: [
        {
          id: 1,
          status: 'sent_email',
        } as unknown as FounderOutreachRecord,
      ],
      mailConfigured: true,
    });

    expect(summary.completedCount).toBe(summary.totalCount);
    expect(summary.progressPct).toBe(100);
  });
});
