import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_COUNTRIES,
  POPULAR_REGION_OPTIONS,
  explainApplyFailure,
  getCountrySearchLabel,
  matchesCountryOrRegion,
  type ApplyStrategyResult,
  type CandidateProfile,
} from '@autoapply/shared';
import {
  ApplyEngineService,
  createCoreRuntime,
  type ApplyStrategy,
  type ApplyStrategyContext,
} from '../index';
import { normalizeFieldAnswerForInputType } from '../apply/playwrightRunner';
import { inferAnswerFromProfile } from '../apply/screeningQa';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('All-Countries Filter, Plain-English Failure Reasons & Auto-Apply Root-Cause Fixes', () => {
  it('includes 190+ countries including India and USA with clean search labels', () => {
    expect(ALL_COUNTRIES.length).toBeGreaterThanOrEqual(190);

    const codes = new Set(ALL_COUNTRIES.map((c) => c.code));
    for (const required of ['IN', 'US', 'GB', 'CA', 'DE', 'AU', 'SG', 'JP', 'BR', 'FR', 'NG', 'ZW']) {
      expect(codes.has(required)).toBe(true);
    }

    const popularCodes = new Set(POPULAR_REGION_OPTIONS.map((r) => r.code));
    expect(popularCodes.has('IN')).toBe(true);
    expect(popularCodes.has('US')).toBe(true);
    expect(popularCodes.has('WORLDWIDE')).toBe(true);

    expect(getCountrySearchLabel('IN')).toBe('India');
    expect(getCountrySearchLabel('US')).toBe('United States');
    expect(getCountrySearchLabel('all')).toBe('');
  });

  it('matchesCountryOrRegion accurately filters India, USA, Germany, Japan and avoids false positives', () => {
    // India matches Indian cities, India, and worldwide remote
    expect(matchesCountryOrRegion('Bengaluru, India', false, 'IN')).toBe(true);
    expect(matchesCountryOrRegion('Bangalore', false, 'India')).toBe(true);
    expect(matchesCountryOrRegion('Mumbai, Maharashtra', false, 'IN')).toBe(true);
    expect(matchesCountryOrRegion('Hyderabad, IN', false, 'IN')).toBe(true);
    expect(matchesCountryOrRegion('Remote (Worldwide)', true, 'IN')).toBe(true);
    expect(matchesCountryOrRegion('Remote', true, 'IN')).toBe(true);
    // India rejects non-India locations and avoids matching English preposition "in"
    expect(matchesCountryOrRegion('San Francisco, CA', false, 'IN')).toBe(false);
    expect(matchesCountryOrRegion('London, UK', false, 'IN')).toBe(false);
    expect(matchesCountryOrRegion('London (Southwark), in person preferred', false, 'IN')).toBe(false);
    expect(matchesCountryOrRegion('Remote (US Only)', true, 'IN')).toBe(false);
    expect(matchesCountryOrRegion('Remote in Europe', true, 'IN')).toBe(false);
    expect(matchesCountryOrRegion('Austin, TX', false, 'IN')).toBe(false);

    // USA matches states, cities, US/USA, and worldwide remote
    expect(matchesCountryOrRegion('San Francisco, CA', false, 'US')).toBe(true);
    expect(matchesCountryOrRegion('Austin, TX', false, 'US')).toBe(true);
    expect(matchesCountryOrRegion('Remote (US)', true, 'USA')).toBe(true);
    expect(matchesCountryOrRegion('New York City', false, 'United States')).toBe(true);
    expect(matchesCountryOrRegion('Worldwide', true, 'US')).toBe(true);
    // USA rejects India / UK / Germany
    expect(matchesCountryOrRegion('Bengaluru, India', false, 'US')).toBe(false);
    expect(matchesCountryOrRegion('Berlin, Germany', false, 'US')).toBe(false);
    expect(matchesCountryOrRegion('London, United Kingdom', false, 'US')).toBe(false);

    // Other countries
    expect(matchesCountryOrRegion('Berlin, Germany', false, 'DE')).toBe(true);
    expect(matchesCountryOrRegion('Munich', false, 'Germany')).toBe(true);
    expect(matchesCountryOrRegion('Tokyo, Japan', false, 'JP')).toBe(true);
    expect(matchesCountryOrRegion('Toronto, Canada', false, 'JP')).toBe(false);
  });

  it('translates technical Playwright, SMTP, upload, and ATS errors into simple everyday English', () => {
    const smtp = explainApplyFailure(
      'SMTP host, user, and encrypted SMTP password must be configured in Settings before sending.',
      { company: 'Springshare' }
    );
    expect(smtp.category).toBe('email_setup');
    expect(smtp.title).toMatch(/email/i);
    expect(smtp.simpleReason).toContain('Springshare');
    expect(smtp.simpleReason).not.toMatch(/encrypted SMTP password/i);

    const nav = explainApplyFailure(
      'frame.evaluate: Execution context was destroyed, most likely because of a navigation',
      { company: 'Stripe' }
    );
    expect(nav.category).toBe('browser_navigation');
    expect(nav.simpleReason).toMatch(/redirect|jumped/i);
    expect(nav.simpleReason).not.toMatch(/frame\.evaluate/i);

    const upload = explainApplyFailure(
      'Resume upload failed or could not be verified (file input remained empty). Please attach your resume manually before submitting.',
      { company: 'Anthropic' }
    );
    expect(upload.category).toBe('resume_upload');
    expect(upload.simpleReason).toMatch(/resume/i);

    const phoneField = explainApplyFailure(
      'Required field "Phone" could not be filled or verified (locator.fill: Timeout 4000ms exceeded.\nCall log:\n  - waiting for locator(\'[data-autoapply-idx="4"]\').first()). Please complete it manually.',
      { company: 'Anthropic' }
    );
    expect(phoneField.category).toBe('form_field');
    expect(phoneField.title).toContain('Phone');
    expect(phoneField.simpleReason).not.toMatch(/Call log:|data-autoapply-idx|locator\.fill/i);

    const closed = explainApplyFailure(
      'Pre-apply freshness check detected closed posting: Posting is closed (HTTP 404).',
      { company: 'Mastra' }
    );
    expect(closed.category).toBe('closed_job');
    expect(closed.title).toMatch(/closed/i);
  });

  it('normalizes date/month/number input answers and infers Graduation Date from profile', () => {
    expect(normalizeFieldAnswerForInputType('2027', 'date')).toBe('2027-05-01');
    expect(normalizeFieldAnswerForInputType('2027-06', 'date')).toBe('2027-06-01');
    expect(normalizeFieldAnswerForInputType('2027-06-15', 'date')).toBe('2027-06-15');
    expect(normalizeFieldAnswerForInputType('2027', 'month')).toBe('2027-05');
    expect(normalizeFieldAnswerForInputType('$120,000 USD', 'number')).toBe('120000');
    expect(normalizeFieldAnswerForInputType('+91 9876543210', 'tel')).toBe('+91 9876543210');

    const profile = {
      fullName: 'Govind Tripathi',
      headline: 'Software Engineer',
      email: 'govind@example.com',
      phone: '+91 9876543210',
      location: 'Bengaluru, India',
      linkedinUrl: '',
      githubUrl: '',
      portfolioUrl: '',
      summary: '',
      education: [
        {
          id: 'edu-1',
          school: 'IIT Delhi',
          degree: 'B.Tech',
          field: 'Computer Science',
          startDate: '2023',
          endDate: '2027',
          gpa: '8.5',
        },
      ],
      experience: [],
      preferences: {
        targetRoles: ['Software Engineer'],
        preferredLocations: ['Remote'],
        remotePreference: 'remote',
        salaryFloor: null,
        currency: 'USD',
        workAuthorization: 'Authorized in India',
        noticePeriod: 'Immediate',
        currentCtc: '',
        expectedCtc: '',
        relocation: true,
        blacklistCompanies: [],
        blacklistKeywords: [],
      },
    } as unknown as CandidateProfile;

    expect(inferAnswerFromProfile('Graduation Date', profile, [])).toBe('2027');
    expect(inferAnswerFromProfile('Expected Graduation Date', profile, [])).toBe('2027');
  });

  it('skips mailto-only jobs cleanly when SMTP is unconfigured and falls back to web strategy when https applyUrl exists', async () => {
    const dir = makeTempDir('autoapply-email-fallback-');
    const runtime = createCoreRuntime({
      dbPath: path.join(dir, 'email-fallback.db'),
      logPath: path.join(dir, 'email-fallback.log'),
      fetchFn: (async () => new Response('<html><body>Open Role</body></html>', { status: 200 })) as typeof fetch,
      getPlatformInfo: () => ({
        runtime: 'web',
        platform: 'linux',
        traySupported: false,
        safeStorageAvailable: false,
      }),
    });

    runtime.settingsStore.updateSettings({
      applyDryRun: false,
      applyWorkHoursEnabled: false,
      applyKillSwitch: false,
      smtpHost: '',
      smtpUser: '',
      maxExternalActionsPerMinute: 20,
      maxExternalActionsPerDay: 200,
    });

    runtime.profileVault.saveProfile({
      fullName: 'Priya Sharma',
      headline: 'Full-Stack Engineer',
      email: 'priya@example.com',
      phone: '+91 9999999999',
      location: 'Bengaluru, India',
      linkedinUrl: 'https://linkedin.com/in/priya',
      githubUrl: 'https://github.com/priya',
      portfolioUrl: '',
      summary: 'Builds TypeScript and React products.',
      education: [
        {
          id: 'edu-1',
          school: 'State University',
          degree: 'B.Tech',
          field: 'Computer Science',
          startDate: '2021',
          endDate: '2025',
        },
      ],
      experience: [],
      preferences: {
        targetRoles: ['Full-Stack Engineer'],
        preferredLocations: ['Remote', 'India'],
        remotePreference: 'remote',
        salaryFloor: null,
        currency: 'USD',
        workAuthorization: 'Authorized in India',
        noticePeriod: 'Immediate',
        currentCtc: '',
        expectedCtc: '',
        relocation: true,
        blacklistCompanies: [],
        blacklistKeywords: [],
      },
    });
    await runtime.profileVault.upsertSkill({ name: 'TypeScript', category: 'Language', years: 3 });
    await runtime.profileVault.upsertSkill({ name: 'React', category: 'Framework', years: 3 });

    // Job 1: Has BOTH an https career URL AND an email mentioned in JD (like HN Who Is Hiring posts)
    const webAndEmailJob = await runtime.discoveryService.createManualJob({
      title: 'Full-Stack Engineer',
      company: 'Starbridge',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'https://starbridge.ai/careers',
      description: 'TypeScript React role. Email jobs@starbridge.ai or apply at https://starbridge.ai/careers',
    });

    // Job 2: Pure mailto-only job with NO web URL
    const mailtoOnlyJob = await runtime.discoveryService.createManualJob({
      title: 'AI/ML Developer',
      company: 'Springshare',
      location: 'Remote',
      remoteFlag: true,
      applyUrl: 'mailto:jobs@springshare.com',
      description: 'Send resume to jobs@springshare.com for TypeScript React AI role.',
    });

    runtime.discoveryService.setJobStatus(webAndEmailJob.id, 'eligible');
    runtime.discoveryService.setJobStatus(mailtoOnlyJob.id, 'eligible');

    const webAppliedUrls: string[] = [];
    const fakeEmailStrategy: ApplyStrategy = {
      id: 'email_apply',
      name: 'Fake Email',
      canHandle: (job, src) => src === 'email' || job.applyMethod === 'email' || Boolean(job.applyEmail),
      apply: async () => {
        throw new Error('SMTP host, user, and encrypted SMTP password must be configured in Settings before sending.');
      },
    };
    const fakeWebStrategy: ApplyStrategy = {
      id: 'fallback_assisted',
      name: 'Fake Web',
      canHandle: () => true,
      apply: async (ctx: ApplyStrategyContext): Promise<ApplyStrategyResult> => {
        webAppliedUrls.push(ctx.job.applyUrl);
        return {
          status: 'success',
          strategyId: 'fallback_assisted',
          message: 'Submitted via web form.',
          screenshots: [],
          answeredQuestions: [],
          filledFields: { email: ctx.profile.email },
        };
      },
    };

    const applyEngine = new ApplyEngineService({
      db: runtime.dbCtx.db,
      settingsStore: runtime.settingsStore,
      profileVault: runtime.profileVault,
      projectVault: runtime.projectVault,
      discoveryService: runtime.discoveryService,
      documentGenerator: runtime.documentGenerator,
      rateLimiter: runtime.rateLimiter,
      screenshotsDir: path.join(dir, 'shots'),
      strategies: [fakeEmailStrategy, fakeWebStrategy],
      delayFn: async () => {},
    });

    applyEngine.startAutonomous({ dryRun: false, pacingMs: 0 });
    for (let i = 0; i < 400; i++) {
      const st = applyEngine.getAutonomousStatus();
      if (!st.running && st.processedCount >= 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const finalStatus = applyEngine.getAutonomousStatus();
    expect(finalStatus.running).toBe(false);
    expect(finalStatus.failedCount).toBe(0);
    expect(finalStatus.appliedCount).toBe(1);
    expect(finalStatus.skippedCount).toBe(1);
    expect(webAppliedUrls).toEqual(['https://starbridge.ai/careers']);
  });
});
