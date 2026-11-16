import type { CandidateProfile, SkillRecord } from '@autoapply/shared';
import type { NormalizedJobPayload } from '@autoapply/connectors';

export interface HardFilterResult {
  passed: boolean;
  reasons: string[];
}

export function estimateCandidateYears(
  profile: CandidateProfile,
  skills: SkillRecord[]
): number {
  let maxSkillYears = 0;
  for (const s of skills) {
    if (s.years > maxSkillYears) maxSkillYears = s.years;
  }

  let expYears = 0;
  const currentYear = new Date().getFullYear();
  for (const exp of profile.experience) {
    const startMatch = exp.startDate.match(/(19|20)\d{2}/);
    const endMatch = exp.endDate.match(/(19|20)\d{2}/);
    const startY = startMatch ? Number(startMatch[0]) : NaN;
    const endY = exp.current
      ? currentYear
      : endMatch
        ? Number(endMatch[0])
        : NaN;
    if (Number.isFinite(startY) && Number.isFinite(endY) && endY >= startY) {
      expYears += Math.max(0.5, endY - startY);
    } else if (exp.title || exp.company) {
      expYears += 1;
    }
  }

  return Math.max(maxSkillYears, Math.round(expYears * 10) / 10);
}

export function extractYearsRangeFromText(text: string): {
  minYears: number | null;
  maxYears: number | null;
} {
  const rangeMatch = text.match(/\b(\d{1,2})\s*(?:-|to|–)\s*(\d{1,2})\s*\+?\s*years?\b/i);
  if (rangeMatch) {
    const min = Number(rangeMatch[1]);
    const max = Number(rangeMatch[2]);
    if (min <= 30 && max <= 40 && max >= min) {
      return { minYears: min, maxYears: max };
    }
  }

  const singleMatches = Array.from(
    text.matchAll(/\b(\d{1,2})\s*\+?\s*years?\s+(?:of\s+)?(?:experience|exp|software|engineering|professional)/gi)
  );
  if (singleMatches.length > 0) {
    const mins = singleMatches
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n) && n >= 0 && n <= 25);
    if (mins.length > 0) {
      return { minYears: Math.min(...mins), maxYears: null };
    }
  }

  return { minYears: null, maxYears: null };
}

export function evaluateHardFilters(params: {
  job: Pick<
    NormalizedJobPayload,
    | 'title'
    | 'company'
    | 'location'
    | 'remoteFlag'
    | 'remoteType'
    | 'description'
    | 'salaryMin'
    | 'salaryMax'
    | 'salaryCurrency'
  >;
  profile: CandidateProfile;
  skills: SkillRecord[];
}): HardFilterResult {
  const { job, profile, skills } = params;
  const reasons: string[] = [];
  const prefs = profile.preferences;

  const companyLower = job.company.toLowerCase();
  const textLower = `${job.title}\n${job.description}`.toLowerCase();
  const locLower = job.location.toLowerCase();

  // 1. Company blacklist
  for (const blocked of prefs.blacklistCompanies) {
    const term = blocked.trim().toLowerCase();
    if (term && companyLower.includes(term)) {
      reasons.push(`Company matches blacklist: "${blocked}"`);
    }
  }

  // 2. Keyword blacklist
  for (const kw of prefs.blacklistKeywords) {
    const term = kw.trim().toLowerCase();
    if (term && textLower.includes(term)) {
      reasons.push(`Job contains blacklisted keyword: "${kw}"`);
    }
  }

  // 3. Remote & Location preference
  if (prefs.remotePreference === 'remote' && job.remoteType === 'onsite' && !job.remoteFlag) {
    reasons.push('Onsite role conflicts with remote-only preference');
  }

  if (
    prefs.preferredLocations.length > 0 &&
    !job.remoteFlag &&
    job.remoteType !== 'remote' &&
    !prefs.relocation &&
    locLower !== 'unspecified'
  ) {
    const matchesLoc = prefs.preferredLocations.some((prefLoc) => {
      const token = prefLoc.trim().toLowerCase();
      return token && (locLower.includes(token) || token.includes(locLower));
    });
    if (!matchesLoc) {
      reasons.push(`Location "${job.location}" is outside preferred locations`);
    }
  }

  // 4. Work authorization checks
  const authLower = prefs.workAuthorization.trim().toLowerCase();
  if (authLower) {
    if (
      /\b(requires?\s+(?:active\s+)?(?:security\s+)?clearance|ts\/sci|top\s+secret)\b/i.test(
        textLower
      ) &&
      !/clearance|citizen/i.test(authLower)
    ) {
      reasons.push('Requires security clearance not listed in work authorization');
    }
    if (
      /\b(u\.?s\.?\s+citizens?\s+only|us\s+citizenship\s+required)\b/i.test(textLower) &&
      !/citizen/i.test(authLower)
    ) {
      reasons.push('Requires US citizenship');
    }
    if (
      /\b(no\s+(?:visa\s+)?sponsorship|unable\s+to\s+sponsor|without\s+sponsorship)\b/i.test(
        textLower
      ) &&
      /\b(need\s+sponsorship|require\s+sponsorship|h1b|opt|f1)\b/i.test(authLower)
    ) {
      reasons.push('Role states no visa sponsorship available');
    }
  }

  // 5. Salary floor
  if (
    prefs.salaryFloor !== null &&
    prefs.salaryFloor > 0 &&
    job.salaryMax !== null &&
    job.salaryMax > 1000 && // ignore hourly rates misparsed as annual
    job.salaryCurrency === prefs.currency &&
    job.salaryMax < prefs.salaryFloor
  ) {
    reasons.push(
      `Compensation ceiling (${job.salaryCurrency} ${job.salaryMax.toLocaleString()}) below salary floor (${prefs.currency} ${prefs.salaryFloor.toLocaleString()})`
    );
  }

  // 6. Experience range guard (hard fail only if JD strictly requires far more experience than candidate)
  const candidateYears = estimateCandidateYears(profile, skills);
  const { minYears } = extractYearsRangeFromText(job.description);
  if (candidateYears > 0 && minYears !== null && minYears >= candidateYears + 4) {
    reasons.push(
      `Requires ${minYears}+ years experience (profile reflects ~${candidateYears} yrs)`
    );
  }

  return {
    passed: reasons.length === 0,
    reasons,
  };
}
