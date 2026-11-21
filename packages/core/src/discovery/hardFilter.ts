import type { CandidateProfile, SkillRecord } from '@autoapply/shared';
import type { NormalizedJobPayload } from '@autoapply/connectors';

export interface HardFilterResult {
  passed: boolean;
  reasons: string[];
}

const SCAM_OR_SPAM_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\b(registration\s+fee|training\s+fee|security\s+deposit|pay\s+to\s+apply|pay\s+for\s+training|processing\s+fee|joining\s+fee|equipment\s+deposit)\b/i,
    reason: 'Suspicious posting requests upfront fee or deposit',
  },
  {
    pattern:
      /\b(whatsapp\s+(?:us|only|me|number)|message\s+(?:on|via)\s+whatsapp|dm\s+(?:us|me)\s+on\s+telegram|telegram\s*:\s*@|kindly\s+contact\s+(?:on\s+)?whatsapp)\b/i,
    reason: 'Suspicious messaging-app-only hiring channel',
  },
  {
    pattern:
      /\b(mlm|multi[-\s]?level\s+marketing|pyramid\s+scheme|network\s+marketing|100%\s+commission|commission[-\s]?only|unlimited\s+earning\s+potential|earn\s+\$?\d{3,5}\s*(?:per|a|\/)\s*(?:day|week))\b/i,
    reason: 'Non-genuine / commission-only / unrealistic income claim',
  },
];

const PLACEHOLDER_COMPANY_NAMES = new Set([
  'unknown',
  'confidential',
  'undisclosed',
  'n/a',
  'na',
  'none',
  'tbd',
  'test',
  'test company',
  'stealth company',
  'anonymous',
]);

interface UnrelatedRoleFamily {
  label: string;
  titlePattern: RegExp;
  candidateAllowedPattern: RegExp;
}

const UNRELATED_ROLE_FAMILIES: UnrelatedRoleFamily[] = [
  {
    label: 'Sales / Account Executive',
    titlePattern:
      /\b(account\s+executive|account\s+manager|sales\s+(?:rep|representative|development|associate|director|lead|manager)|business\s+development|bdr|sdr|inside\s+sales|enterprise\s+sales)\b/i,
    candidateAllowedPattern: /\b(sales|account\s+executive|business\s+development|bdr|sdr|revenue|gtm)\b/i,
  },
  {
    label: 'Customer Support / Helpdesk',
    titlePattern:
      /\b(customer\s+(?:support|service|success|care)|technical\s+support\s+specialist|support\s+specialist|help\s*desk|call\s+center)\b/i,
    candidateAllowedPattern: /\b(support|customer\s+success|helpdesk|service\s+desk)\b/i,
  },
  {
    label: 'Recruiting / HR / People Ops',
    titlePattern:
      /\b(recruiter|recruiting|talent\s+acquisition|people\s+(?:ops|operations|partner)|hr\s+(?:manager|generalist|business\s+partner)|sourcer)\b/i,
    candidateAllowedPattern: /\b(recruit|talent|human\s+resources|people\s+ops|hr)\b/i,
  },
  {
    label: 'Finance / Accounting / Legal',
    titlePattern:
      /\b(accountant|bookkeeper|controller|payroll|tax\s+(?:manager|associate)|financial\s+analyst|general\s+counsel|paralegal|attorney|legal\s+counsel)\b/i,
    candidateAllowedPattern: /\b(accountant|finance|cpa|payroll|tax|legal|counsel|attorney)\b/i,
  },
  {
    label: 'Marketing / Content / Social Media',
    titlePattern:
      /\b(social\s+media|content\s+(?:writer|marketing|strategist)|copywriter|seo\s+specialist|brand\s+manager|growth\s+marketer|digital\s+marketing)\b/i,
    candidateAllowedPattern: /\b(marketing|seo|copywriter|content|brand|growth)\b/i,
  },
  {
    label: 'Operations / Admin / Warehouse / Healthcare / Field Technician',
    titlePattern:
      /\b(executive\s+assistant|office\s+manager|receptionist|warehouse|delivery\s+driver|truck\s+driver|forklift|registered\s+nurse|nurse|pharmacist|physical\s+therapist|patient\s+engagement|clinical\s+coordinator|medical\s+assistant|(?:robot\s+)?delivery\s+technician|field\s+technician|service\s+technician|maintenance\s+technician|repair\s+technician)\b/i,
    candidateAllowedPattern: /\b(assistant|office|warehouse|driver|nurse|clinical|medical|logistics|patient|health|technician|robotics)\b/i,
  },
  {
    label: 'Civil / Transport / Urban Planning',
    titlePattern:
      /\b(transport\s+planner|urban\s+planner|town\s+planner|structural\s+engineer|civil\s+engineer|architectural\s+technician)\b/i,
    candidateAllowedPattern: /\b(transport|urban|civil|structural|architecture|cad)\b/i,
  },
  {
    label: 'Product / Partner / Project Admin Operations',
    titlePattern:
      /\b(director\s+of\s+product\s+management|product\s+manager|produktmanager|projektassistenz|projektleiter|partner\s+operations|marketing\s+automation|agentic\s+marketing)\b/i,
    candidateAllowedPattern: /\b(product\s+manag|partner\s+ops|partner\s+operations|pm|marketing\s+automation)\b/i,
  },
  {
    label: 'Non-English Regional / Vocational / Electrical Trade Role',
    titlePattern:
      /(?:\(\s*[mwfdx]\s*\/\s*[mwfdx]\s*\/\s*[mwfdx]\s*\)|\b(werkstudent\*?in?|ausbildung|elektroniker|elektrotechnik|energietechnik|maschinenbau|ingenieur|schwerpunkt|entwickler|vertrieb|anlagenbau|technischer\s+zeichner|praktikum|kaufmann)\b)/i,
    candidateAllowedPattern: /\b(germany|berlin|munich|deutsch|german|werkstudent|electrical|mechanical)\b/i,
  },
  {
    label: 'Sales / Account Executive / PreSales',
    titlePattern:
      /\b(account\s+executive|junior\s+ae\b|sales\s+representative|sdr\b|bdr\b|presales\s+solutions|pre-sales)\b/i,
    candidateAllowedPattern: /\b(account\s+executive|sales|presales|sdr|bdr)\b/i,
  },
  {
    label: 'Legal / Counsel',
    titlePattern: /\b(legal\s+(?:engineering\s+)?counsel|general\s+counsel|attorney|paralegal)\b/i,
    candidateAllowedPattern: /\b(legal|counsel|attorney|law|paralegal)\b/i,
  },
];

export function evaluateJobGenuineness(
  job: Partial<
    Pick<
      NormalizedJobPayload,
      'title' | 'company' | 'description' | 'applyUrl' | 'applyEmail' | 'postedAt' | 'source'
    >
  >
): HardFilterResult {
  const reasons: string[] = [];
  const title = (job.title ?? '').trim();
  const company = (job.company ?? '').trim();
  const description = (job.description ?? '').trim();
  const combined = `${title}\n${description}`;

  if (!title || title.length < 2) {
    reasons.push('Missing job title');
  }

  const companyLower = company.toLowerCase();
  if (!company || company.length < 2 || PLACEHOLDER_COMPANY_NAMES.has(companyLower)) {
    reasons.push('Missing or unverified company name');
  }

  if (description.length < 15) {
    reasons.push('Job description is empty or incomplete');
  }

  for (const rule of SCAM_OR_SPAM_PATTERNS) {
    if (rule.pattern.test(combined)) {
      reasons.push(rule.reason);
    }
  }

  // Validate application target when provided by external discovery feeds
  if (job.applyUrl !== undefined || job.applyEmail !== undefined) {
    const applyUrl = (job.applyUrl ?? '').trim();
    const applyEmail = (job.applyEmail ?? '').trim();
    const hasHttpTarget = /^https?:\/\/[^/\s]+\.[^/\s]+/i.test(applyUrl);
    const hasMailtoTarget = /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+/i.test(applyUrl);
    const hasEmailTarget = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(applyEmail);
    if (!hasHttpTarget && !hasMailtoTarget && !hasEmailTarget) {
      reasons.push('No valid application link or verified contact email');
    }
  }

  // Reject stale postings older than 60 days when a valid postedAt date exists
  if (job.postedAt) {
    const postedMs = Date.parse(job.postedAt);
    if (Number.isFinite(postedMs)) {
      const ageDays = (Date.now() - postedMs) / (1000 * 60 * 60 * 24);
      if (ageDays > 60) {
        reasons.push(`Posting appears expired (posted ${Math.round(ageDays)} days ago)`);
      }
    }
  }

  return {
    passed: reasons.length === 0,
    reasons,
  };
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

export interface CandidateLevelInfo {
  candidateYears: number;
  hasFutureGraduation: boolean;
  graduationYear: number | null;
  isFresherOrEntry: boolean;
}

export function detectCandidateLevel(
  profile: CandidateProfile,
  skills: SkillRecord[]
): CandidateLevelInfo {
  const currentYear = new Date().getFullYear();
  let graduationYear: number | null = null;
  let hasFutureGraduation = false;

  for (const edu of profile.education) {
    const endMatch = (edu.endDate || '').match(/(20\d{2})/);
    if (endMatch) {
      const y = Number(endMatch[1]);
      if (graduationYear === null || y > graduationYear) {
        graduationYear = y;
      }
      if (y >= currentYear) {
        hasFutureGraduation = true;
      }
    }
  }

  const rawYears = estimateCandidateYears(profile, skills);
  const effectiveYears =
    profile.experience.length === 0 && hasFutureGraduation ? 0 : rawYears;

  const profileCues = [
    profile.headline,
    profile.summary,
    ...profile.preferences.targetRoles,
    ...profile.education.map((e) => `${e.degree} ${e.field} ${e.endDate}`),
  ]
    .join(' ')
    .toLowerCase();

  const hasFresherCue =
    /\b(fresher|student|undergrad|undergraduate|b\.?tech|b\.?e\.?|graduating|new\s*grad|intern|internship|entry[\s-]level|campus)\b/i.test(
      profileCues
    );

  const hasSeniorTargetCue =
    /\b(senior|sr\.?|staff|principal|lead|architect|engineering\s+manager)\b/i.test(
      [profile.headline, ...profile.preferences.targetRoles].join(' ')
    );

  const hasExplicitYearsSignal = profile.experience.length > 0 || skills.length > 0;

  const isFresherOrEntry =
    hasFutureGraduation ||
    hasFresherCue ||
    (hasExplicitYearsSignal && effectiveYears <= 1.5 && !hasSeniorTargetCue);

  return {
    candidateYears: effectiveYears,
    hasFutureGraduation,
    graduationYear,
    isFresherOrEntry,
  };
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
  > &
    Partial<Pick<NormalizedJobPayload, 'applyUrl' | 'applyEmail' | 'postedAt' | 'source'>>;
  profile: CandidateProfile;
  skills: SkillRecord[];
}): HardFilterResult {
  const { job, profile, skills } = params;
  const reasons: string[] = [];
  const prefs = profile.preferences;

  // 0. Genuine posting check (spam, scam, placeholder, missing apply target, expired)
  const genuineCheck = evaluateJobGenuineness(job);
  if (!genuineCheck.passed) {
    reasons.push(...genuineCheck.reasons);
  }

  const companyLower = job.company.toLowerCase();
  const titleLower = job.title.toLowerCase();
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
  if (prefs.remotePreference === 'remote' && !job.remoteFlag) {
    if (job.remoteType === 'onsite') {
      reasons.push('Onsite role conflicts with your Remote Only preference');
    } else if (job.remoteType === 'hybrid') {
      reasons.push('Hybrid role conflicts with your Remote Only preference');
    }
  } else if (
    prefs.remotePreference === 'onsite' &&
    job.remoteType === 'remote' &&
    !prefs.relocation
  ) {
    reasons.push('Remote-only role conflicts with your On-site preference');
  }

  if (
    prefs.preferredLocations.length > 0 &&
    !job.remoteFlag &&
    job.remoteType !== 'remote' &&
    locLower !== 'unspecified'
  ) {
    const matchesLoc = prefs.preferredLocations.some((prefLoc) => {
      const token = prefLoc.trim().toLowerCase();
      return token && (locLower.includes(token) || token.includes(locLower));
    });
    if (!matchesLoc) {
      if (!prefs.relocation) {
        reasons.push(`Location "${job.location}" is outside your preferred locations`);
      } else if (job.remoteType === 'onsite') {
        const prefCorpus = `${prefs.preferredLocations.join(' ')} ${prefs.workAuthorization} ${profile.location}`.toLowerCase();
        const isEuropeOnsite =
          /\b(germany|deutschland|berlin|munich|münchen|frankfurt|hamburg|stuttgart|cologne|köln|düsseldorf|gutach|breisgau|europe|eu|uk|london|france|paris|netherlands|amsterdam|switzerland|zürich|zurich|austria|vienna|spain|madrid|poland|italy|sweden)\b/i.test(
            locLower
          );
        const candidateAllowsEurope =
          /\b(germany|berlin|munich|europe|eu|uk|london|france|netherlands|switzerland|austria|spain|poland|italy|sweden|global|worldwide|anywhere)\b/i.test(
            prefCorpus
          );
        if (isEuropeOnsite && !candidateAllowsEurope) {
          reasons.push(`Onsite location "${job.location}" is outside your preferred countries/locations`);
        }
      }
    }
  }

  // Mandatory relocation conflict
  if (
    !prefs.relocation &&
    !job.remoteFlag &&
    job.remoteType !== 'remote' &&
    /\b(relocation\s+required|must\s+relocate)\b/i.test(textLower)
  ) {
    reasons.push('Role requires relocation');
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
      reasons.push('Requires security clearance not listed in your work authorization');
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

  // 5. Salary floor & unpaid check
  if (
    prefs.salaryFloor !== null &&
    prefs.salaryFloor > 0 &&
    /\bunpaid\b/i.test(textLower) &&
    !/\bpaid\b/i.test(titleLower)
  ) {
    reasons.push('Unpaid role conflicts with your salary requirement');
  }

  if (
    prefs.salaryFloor !== null &&
    prefs.salaryFloor > 0 &&
    job.salaryMax !== null &&
    job.salaryMax > 1000 && // ignore hourly rates misparsed as annual
    job.salaryCurrency === prefs.currency &&
    job.salaryMax < prefs.salaryFloor
  ) {
    reasons.push(
      `Pay ceiling (${job.salaryCurrency} ${job.salaryMax.toLocaleString()}) is below your minimum (${prefs.currency} ${prefs.salaryFloor.toLocaleString()})`
    );
  }

  // 6. Experience range & Seniority guard
  const level = detectCandidateLevel(profile, skills);
  const { minYears } = extractYearsRangeFromText(`${job.title}\n${job.description}`);
  const hasExplicitEntryTitle = /\b(intern|internship|junior|jr\.?|entry|fresher|new\s*grad|graduate|trainee|apprentice)\b/i.test(
    titleLower
  );

  if (level.isFresherOrEntry) {
    const seniorTitleMatch = titleLower.match(
      /\b(senior|sr\.?|staff|principal|lead|tech\s+lead|team\s+lead|architect|engineering\s+manager|manager|director|head\s+of|vp|vice\s+president|chief|iii|iv|v|sde\s*[-–]?\s*(?:2|3|ii|iii)|engineer\s+(?:ii|iii))\b/i
    );
    if (seniorTitleMatch && !hasExplicitEntryTitle) {
      reasons.push(
        `Senior/Lead role ("${seniorTitleMatch[0]}") is above your fresher/student experience level`
      );
    } else if (minYears !== null && minYears >= 2 && !hasExplicitEntryTitle) {
      reasons.push(
        `Requires ${minYears}+ years experience (your profile shows fresher / ${level.graduationYear ? `Class of ${level.graduationYear}` : `${level.candidateYears} yrs`})`
      );
    }
  } else if (level.candidateYears > 0 && minYears !== null && minYears >= level.candidateYears + 4) {
    reasons.push(
      `Requires ${minYears}+ years experience (your profile shows ~${level.candidateYears} yrs)`
    );
  } else if (
    level.candidateYears <= 1.5 &&
    /\b(director|vp\s+of|vice\s+president|chief\s+\w+\s+officer)\b/i.test(titleLower)
  ) {
    reasons.push('Executive/Director seniority exceeds your current experience level');
  }

  // 7. Target role relevance guard: filter out completely unrelated job families
  const candidateTargetCorpus = [
    ...prefs.targetRoles,
    profile.headline,
    ...skills.map((s) => s.name),
  ]
    .filter(Boolean)
    .join(' ');

  if (candidateTargetCorpus.trim().length > 0) {
    const targetSummary =
      prefs.targetRoles.length > 0 ? prefs.targetRoles.slice(0, 2).join(', ') : profile.headline || 'your skills';
    for (const family of UNRELATED_ROLE_FAMILIES) {
      if (family.titlePattern.test(job.title) && !family.candidateAllowedPattern.test(candidateTargetCorpus)) {
        reasons.push(
          `Outside your target roles (${family.label} role does not match ${targetSummary})`
        );
        break;
      }
    }
  }

  // 8. Explicit region-locked posting check (e.g. "US Only", "U.S. Based", "Europe Only", "Canada Only")
  const candidateLocCorpus = [profile.location, ...prefs.preferredLocations, prefs.workAuthorization]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const jobLocAndTitle = `${job.title} ${job.location}`.toLowerCase();
  if (candidateLocCorpus.trim().length > 0) {
    const regionLocks: Array<{ label: string; jobRegex: RegExp; candidateRegex: RegExp }> = [
      {
        label: 'US-only',
        jobRegex: /\b(u\.?s\.?\s*only|u\.?s\.?a\.?\s*only|u\.?s\.?\s*based|united\s+states\s+only)\b/i,
        candidateRegex: /\b(usa|us|u\.s\.|united\s+states|california|new\s+york|texas|san\s+francisco|seattle)\b/i,
      },
      {
        label: 'Canada-only',
        jobRegex: /\b(canada\s+only|canadian\s+only|canada\s+based)\b/i,
        candidateRegex: /\b(canada|toronto|vancouver|montreal)\b/i,
      },
      {
        label: 'Europe-only',
        jobRegex: /\b(europe\s+only|eu\s+only|emea\s+only|uk\s+only)\b/i,
        candidateRegex: /\b(europe|eu|uk|united\s+kingdom|london|germany|france|netherlands|spain)\b/i,
      },
    ];
    for (const lock of regionLocks) {
      if (lock.jobRegex.test(jobLocAndTitle) && !lock.candidateRegex.test(candidateLocCorpus)) {
        reasons.push(`Restricted to ${lock.label} candidates (outside your preferred locations)`);
        break;
      }
    }
  }

  return {
    passed: reasons.length === 0,
    reasons,
  };
}

