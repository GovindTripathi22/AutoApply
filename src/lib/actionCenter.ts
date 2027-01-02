import type {
  ApplyQueueItemRecord,
  CandidateProfile,
  DocumentJobSummary,
  FounderOutreachRecord,
  NavSection,
  NormalizedJobRecord,
  PlatformConnectionRecord,
  SetupReadiness,
} from '@autoapply/shared';

export type ActionTaskCategory =
  | 'profile'
  | 'tailoring'
  | 'boards'
  | 'held'
  | 'outreach';

export type ActionTaskStatus = 'pending' | 'done';

export type ActionTaskKind = 'approve' | 'answer' | 'send' | 'review';

export interface ActionCenterTask {
  id: string;
  category: ActionTaskCategory;
  title: string;
  subtitle: string;
  reason: string;
  status: ActionTaskStatus;
  actionKind: ActionTaskKind;
  actionLabel: string;
  navigateTo?: NavSection;
  suggestedHeadline?: string;
  suggestedSummary?: string;
  missingFields?: string[];
  targetJob?: NormalizedJobRecord;
  unTailoredCount?: number;
  queueItem?: ApplyQueueItemRecord;
  outreachItem?: FounderOutreachRecord;
  disconnectedPlatforms?: PlatformConnectionRecord[];
  connectedCount?: number;
  totalPlatforms?: number;
  followUpJobId?: number;
}

export interface ActionCenterSummary {
  tasks: ActionCenterTask[];
  completedCount: number;
  totalCount: number;
  pendingCount: number;
  progressPct: number;
}

export interface ActionCenterInput {
  profile: CandidateProfile | null;
  setup: SetupReadiness | null;
  jobs: NormalizedJobRecord[];
  docSummaries: DocumentJobSummary[];
  queueItems: ApplyQueueItemRecord[];
  connections: PlatformConnectionRecord[];
  outreachItems: FounderOutreachRecord[];
  mailConfigured: boolean;
}

export const ACTION_CATEGORY_LABELS: Record<ActionTaskCategory, string> = {
  profile: 'Profile & Headline',
  tailoring: 'Resume Tailoring',
  boards: 'Job Boards',
  held: 'Held Applications',
  outreach: 'Follow-ups',
};

function cleanRoleList(roles: string[]): string[] {
  return roles.map((r) => r.trim()).filter(Boolean).slice(0, 3);
}

/**
 * Generates a grounded headline and short About summary strictly from
 * real candidate profile records. Returns null if there isn't enough real data yet.
 */
export function buildGroundedHeadlineSuggestion(
  profile: CandidateProfile | null
): { headline: string; summary: string } | null {
  if (!profile) return null;
  const targetRoles = cleanRoleList(profile.preferences?.targetRoles ?? []);
  const latestExp = profile.experience?.[0];
  const primaryRole = targetRoles[0] || latestExp?.title?.trim() || '';
  if (!primaryRole) return null;

  const secondaryRole = targetRoles[1] || '';
  const companyNote = latestExp?.company?.trim() ? ` · ${latestExp.company.trim()}` : '';
  const locationNote = profile.location?.trim() ? ` · ${profile.location.trim()}` : '';

  const headlineParts = [primaryRole];
  if (secondaryRole && secondaryRole.toLowerCase() !== primaryRole.toLowerCase()) {
    headlineParts.push(secondaryRole);
  }
  const headline = `${headlineParts.join(' | ')}${companyNote || locationNote}`.slice(0, 140);

  const existingSummary = (profile.summary ?? '').trim();
  if (existingSummary.length >= 90) {
    return { headline, summary: existingSummary };
  }

  const experienceClause =
    latestExp?.title && latestExp?.company
      ? `Currently focused on ${latestExp.title} work at ${latestExp.company}`
      : `Focused on ${primaryRole} roles`;
  const targetClause =
    targetRoles.length > 0
      ? `, targeting ${targetRoles.join(', ')} opportunities`
      : '';
  const locationClause = profile.location?.trim()
    ? ` based in ${profile.location.trim()}`
    : '';
  const noticeClause = profile.preferences?.noticePeriod?.trim()
    ? ` Availability: ${profile.preferences.noticePeriod.trim()}.`
    : '';

  const summary = `${experienceClause}${targetClause}${locationClause}.${noticeClause}`.trim();
  return { headline, summary };
}

export function buildActionCenterSummary(input: ActionCenterInput): ActionCenterSummary {
  const tasks: ActionCenterTask[] = [];
  const profile = input.profile;

  // 1. LinkedIn headline & About optimization (grounded strictly in real profile data)
  const suggestion = buildGroundedHeadlineSuggestion(profile);
  const currentHeadline = (profile?.headline ?? '').trim();
  const currentSummary = (profile?.summary ?? '').trim();
  const headlineStrong = currentHeadline.length >= 24 && currentSummary.length >= 90;

  if (profile && (currentHeadline || currentSummary || profile.experience.length > 0 || (profile.preferences?.targetRoles?.length ?? 0) > 0)) {
    tasks.push({
      id: 'profile-headline',
      category: 'profile',
      title: 'Improve your LinkedIn headline and About section',
      subtitle: headlineStrong
        ? currentHeadline
        : suggestion
          ? `Suggested: ${suggestion.headline}`
          : 'Add your target role and experience so we can draft a sharp headline.',
      reason: headlineStrong
        ? 'Your headline and summary already match your target roles.'
        : 'Recruiters scan your headline first; aligning it with your target role boosts shortlisting.',
      status: headlineStrong ? 'done' : 'pending',
      actionKind: suggestion ? 'approve' : 'review',
      actionLabel: headlineStrong ? 'Done' : suggestion ? 'Approve' : 'Update',
      navigateTo: 'profile',
      suggestedHeadline: suggestion?.headline,
      suggestedSummary: suggestion?.summary,
    });
  } else {
    tasks.push({
      id: 'profile-headline',
      category: 'profile',
      title: 'Upload your Universal Resume to unlock profile checks',
      subtitle: 'Once imported, we will align your headline, summary, and application answers.',
      reason: 'Every suggestion traces strictly to your real resume and preferences.',
      status: 'pending',
      actionKind: 'review',
      actionLabel: 'Open Resume',
      navigateTo: 'profile',
    });
  }

  // 2. Core profile readiness (fields required by real ATS forms)
  const missingFields: string[] = [];
  if (!profile?.fullName?.trim()) missingFields.push('Full name');
  if (!profile?.email?.trim()) missingFields.push('Email');
  if (!profile?.phone?.trim()) missingFields.push('Phone number');
  if (!profile?.location?.trim()) missingFields.push('Location');
  if ((profile?.preferences?.targetRoles?.length ?? 0) === 0) missingFields.push('Target roles');
  if (!profile?.preferences?.noticePeriod?.trim()) missingFields.push('Notice period');
  if (!profile?.preferences?.workAuthorization?.trim()) missingFields.push('Work authorization');

  tasks.push({
    id: 'profile-readiness',
    category: 'profile',
    title:
      missingFields.length === 0
        ? 'Core ATS profile fields are complete'
        : `Complete ${missingFields.length} missing application field${missingFields.length === 1 ? '' : 's'}`,
    subtitle:
      missingFields.length === 0
        ? 'Name, contact details, target roles, notice period, and work authorization saved.'
        : `Missing: ${missingFields.join(', ')}`,
    reason: 'Auto-Apply refuses to guess required fields like notice period or work authorization.',
    status: missingFields.length === 0 ? 'done' : 'pending',
    actionKind: 'review',
    actionLabel: missingFields.length === 0 ? 'Done' : 'Fix',
    navigateTo: 'profile',
    missingFields,
  });

  // 3. Resume tailoring for top matched eligible role
  const eligibleJobs = input.jobs
    .filter((j) => j.hardFilterPassed && j.status !== 'skipped' && j.status !== 'applied')
    .sort((a, b) => (b.matchScore ?? 0) - (a.matchScore ?? 0));

  const tailoredJobIds = new Set(
    input.docSummaries
      .filter((d) => (d.latestVersion?.atsScore ?? 0) > 0 && d.latestVersion?.approved)
      .map((d) => d.job.id)
  );
  const unTailored = eligibleJobs.filter((j) => !tailoredJobIds.has(j.id));

  if (eligibleJobs.length === 0) {
    tasks.push({
      id: 'tailor-roles',
      category: 'tailoring',
      title: 'Discover eligible roles to tailor your résumé',
      subtitle: 'Search live job boards to populate matched openings.',
      reason: 'Custom ATS resumes are generated per job description so keywords align cleanly.',
      status: input.docSummaries.length > 0 ? 'done' : 'pending',
      actionKind: 'review',
      actionLabel: input.docSummaries.length > 0 ? 'Done' : 'Find Jobs',
      navigateTo: 'jobs',
    });
  } else if (unTailored.length === 0) {
    tasks.push({
      id: 'tailor-roles',
      category: 'tailoring',
      title: `Tailored résumés ready for all ${eligibleJobs.length} eligible role${eligibleJobs.length === 1 ? '' : 's'}`,
      subtitle: 'All matched openings have an approved tailored document.',
      reason: 'Ready for direct submission via Auto-Apply.',
      status: 'done',
      actionKind: 'approve',
      actionLabel: 'Done',
      navigateTo: 'applications',
    });
  } else {
    const topJob = unTailored[0];
    tasks.push({
      id: `tailor-job-${topJob.id}`,
      category: 'tailoring',
      title: `Tailor your résumé for ${topJob.title} at ${topJob.company}`,
      subtitle: `${unTailored.length} eligible role${unTailored.length === 1 ? '' : 's'} waiting for a custom resume${topJob.matchScore ? ` · ${Math.round(topJob.matchScore)}% match` : ''}`,
      reason: 'Tailoring aligns keywords strictly from your real experience to improve ATS screening.',
      status: 'pending',
      actionKind: 'approve',
      actionLabel: 'Approve',
      navigateTo: 'applications',
      targetJob: topJob,
      unTailoredCount: unTailored.length,
    });
  }

  // 4. Platform / job board connection sync
  const connections = input.connections ?? [];
  const connectedCount = connections.filter((c) => c.status === 'connected').length;
  const disconnectedPlatforms = connections.filter((c) => c.status !== 'connected');
  if (connections.length > 0) {
    const allConnected = disconnectedPlatforms.length === 0;
    tasks.push({
      id: 'sync-platforms',
      category: 'boards',
      title: allConnected
        ? `All ${connections.length} connected job board sessions are active`
        : 'Sync your profile across connected job boards',
      subtitle: allConnected
        ? 'Connected sessions are ready for auto-apply and freshness checks.'
        : `${connectedCount} of ${connections.length} connected · ${disconnectedPlatforms.map((p) => p.label).join(', ')} need login`,
      reason: 'Keeping board sessions active lets Auto-Apply run smoothly without login walls.',
      status: allConnected ? 'done' : 'pending',
      actionKind: 'review',
      actionLabel: allConnected ? 'Done' : 'Connect',
      navigateTo: 'dashboard',
      disconnectedPlatforms,
      connectedCount,
      totalPlatforms: connections.length,
    });
  }

  // 5. Real held applications / screening questions
  const heldItems = input.queueItems
    .filter((q) => q.status === 'needs_human' || q.status === 'review_pending')
    .slice(0, 4);

  for (const item of heldItems) {
    const hasQuestion =
      Boolean(item.pendingQuestion?.question) &&
      item.pendingQuestion?.fieldType !== 'confirm_submit';
    tasks.push({
      id: `held-${item.id}`,
      category: 'held',
      title: hasQuestion
        ? `Answer "${item.pendingQuestion!.question}"`
        : `Review held application for ${item.jobTitle}`,
      subtitle: `${item.jobCompany}${item.lastError ? ` · ${item.lastError}` : item.humanPrompt ? ` · ${item.humanPrompt}` : ''}`,
      reason: hasQuestion
        ? 'Your answer is saved once in your Answer Bank and reused on future applications.'
        : 'Auto-Apply paused here so nothing incorrect or unverified is submitted.',
      status: 'pending',
      actionKind: hasQuestion ? 'answer' : 'review',
      actionLabel: hasQuestion ? 'Answer' : 'Review',
      navigateTo: 'review-queue',
      queueItem: item,
    });
  }

  // 6. Real hiring-manager / founder follow-up outreach drafts
  const draftOutreach = input.outreachItems
    .filter((o) => o.status === 'draft')
    .slice(0, 3);
  const sentOutreachCount = input.outreachItems.filter(
    (o) =>
      o.status === 'sent_email' ||
      o.status === 'opened_linkedin' ||
      o.status === 'copied'
  ).length;

  if (draftOutreach.length > 0) {
    for (const draft of draftOutreach) {
      tasks.push({
        id: `outreach-${draft.id}`,
        category: 'outreach',
        title: `Follow up with ${draft.founderName || 'the hiring manager'} at ${draft.company}`,
        subtitle: draft.emailSubject
          ? `${draft.roleTitle} · ${draft.emailSubject}`
          : `${draft.roleTitle} · Draft ready`,
        reason: input.mailConfigured
          ? 'Review and approve to send directly via your configured mail transport.'
          : 'Connect Gmail or SMTP in Settings to send, or copy the draft from Founder & HR Mail.',
        status: 'pending',
        actionKind: 'send',
        actionLabel: 'Send',
        navigateTo: 'outreach',
        outreachItem: draft,
      });
    }
  } else {
    const newestAppliedJob = input.jobs.find((j) => j.status === 'applied');
    tasks.push({
      id: 'outreach-summary',
      category: 'outreach',
      title:
        sentOutreachCount > 0
          ? `${sentOutreachCount} hiring-manager follow-up${sentOutreachCount === 1 ? '' : 's'} sent`
          : 'Follow up with hiring managers on applied roles',
      subtitle:
        sentOutreachCount > 0
          ? 'Direct outreach is active for your target companies.'
          : newestAppliedJob
            ? `Draft a follow-up note for ${newestAppliedJob.company} (${newestAppliedJob.title}).`
            : 'Once you apply to roles, draft personalized follow-ups here.',
      reason: 'A brief, truthful note to the hiring team helps applications stand out.',
      status: sentOutreachCount > 0 ? 'done' : 'pending',
      actionKind: newestAppliedJob && sentOutreachCount === 0 ? 'approve' : 'review',
      actionLabel:
        sentOutreachCount > 0
          ? 'Done'
          : newestAppliedJob
            ? 'Draft'
            : 'Open Mail',
      navigateTo: 'outreach',
      followUpJobId: newestAppliedJob?.id,
    });
  }

  const completedCount = tasks.filter((t) => t.status === 'done').length;
  const totalCount = tasks.length;
  const pendingCount = totalCount - completedCount;
  const progressPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return {
    tasks,
    completedCount,
    totalCount,
    pendingCount,
    progressPct,
  };
}
