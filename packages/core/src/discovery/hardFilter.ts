import type { CandidateProfile, SkillRecord } from '@autoapply/shared';
import type { NormalizedJobPayload } from '@autoapply/connectors';

export interface HardFilterResult {
  passed: boolean;
  reasons: string[];
}

export function stripHtmlForFiltering(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
  {
    pattern:
      /\b(don['’]t\s+see\s+(?:the\s+right|your)\s+role|join\s+our\s+talent\s+(?:community|network|pool)|general\s+interest\s+application|speculative\s+application)\b/i,
    reason: 'Generic talent community / placeholder listing rather than an active opening',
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
    label: 'Sales / Account Executive / Solutions / Customer Engineering',
    titlePattern:
      /\b(account\s+executive|account\s+manager|account\s+development\s+representative|client\s+executive|sales\s+(?:rep|representative|development|associate|director|lead|manager|engineer)|business\s+development|bdr|sdr|adr\b|inside\s+sales|enterprise\s+sales|gtm\s+leader|go-to-market|customer\s+engineer(?:ing)?|solutions?\s+(?:engineer|consultant|architect)|commercial\s+solutions|presales|pre-sales|junior\s+ae\b)\b/i,
    candidateAllowedPattern:
      /\b(sales|account\s+executive|business\s+development|bdr|sdr|revenue|gtm|solutions\s+engineer|customer\s+engineer|presales)\b/i,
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
    label: 'Finance / Accounting / GRC / Compliance / Legal',
    titlePattern:
      /\b(accountant|accounting|revenue\s+accounting|financial\s+reporting|bookkeeper|controller|payroll|tax\s+(?:manager|associate)|financial\s+analyst|finance\s*(?:&|and)\s*billing|billing\s+(?:associate|specialist|coordinator)|grc\s+analyst|compliance\s+(?:officer|analyst|manager|specialist|lead|director)|mlro\b|anti-money\s+laundering|aml\s+(?:officer|analyst)|risk\s+analyst|royalty\s+operations|general\s+counsel|legal\s+(?:engineering\s+)?counsel|paralegal|attorney)\b/i,
    candidateAllowedPattern:
      /\b(accountant|accounting|finance|billing|cpa|payroll|tax|grc|compliance|mlro|aml|audit|legal|counsel|attorney|royalty)\b/i,
  },
  {
    label: 'Marketing / Content / Enablement / Creative Retouching',
    titlePattern:
      /\b(social\s+media|content\s+(?:writer|marketing|strategist|reviewer|moderator|enablement)|sales\s+enablement|copywriter|freelance\s+writer|seo\s+specialist|brand\s+manager|growth\s+marketer|digital\s+marketing|retoucher|photo\s+editor|video\s+editor)\b/i,
    candidateAllowedPattern: /\b(marketing|seo|copywriter|content|enablement|brand|growth|editorial|retouch|photo\s+edit|video\s+edit)\b/i,
  },
  {
    label: 'Data Annotation / AI Content Rater Gig',
    titlePattern:
      /\b(video\s+annotation|data\s+annotat(?:or|ion)|ai\s+trainer|search\s+quality\s+rater|ai\s+data\s+rater|audio\s+transcriber|transcriptionist)\b/i,
    candidateAllowedPattern: /\b(annotat|rater|transcrib|content\s+moderat)\b/i,
  },
  {
    label: 'Operations / Admin / Warehouse / Healthcare / Field & AV Technician',
    titlePattern:
      /\b(executive\s+assistant|office\s+(?:manager|assistant)|administrative\s+assistant|virtual\s+assistant|data\s+entry|receptionist|warehouse|delivery\s+driver|truck\s+driver|forklift|registered\s+nurse|nurse|pharmacist|physical\s+therapist|therapist|psychologist|counselor|clinician|physician|md\/do|per\s+diem.*(?:np|md|do|clinician)|patient\s+engagement|clinical\s+coordinator|medical\s+assistant|(?:robot\s+)?delivery\s+technician|field\s+technician|service\s+technician|maintenance\s+technician|repair\s+technician|av\s+engineer|audio\s*visual|broadcast\s+engineer|business\s+operations|revenue\s+operations|sales\s+operations)\b/i,
    candidateAllowedPattern:
      /\b(assistant|office|admin|warehouse|driver|nurse|clinical|clinician|physician|therapist|medical|logistics|patient|health|technician|robotics|audio\s*visual|av\s+engineer)\b/i,
  },
  {
    label: 'Civil / Construction / Transport / Urban Planning',
    titlePattern:
      /\b(transport\s+planner|urban\s+planner|town\s+planner|structural\s+engineer|civil\s+engineer|architectural\s+technician|draftsperson|construction\s+drawings|cad\s+drafter)\b/i,
    candidateAllowedPattern: /\b(transport|urban|civil|structural|architecture|cad|draftsperson|construction)\b/i,
  },
  {
    label: 'Product / Partner / Project Admin Operations',
    titlePattern:
      /\b(director\s+of\s+product\s+management|product\s+manager|produktmanager|projektassistenz|projektleiter|partner\s+operations|marketing\s+automation|agentic\s+marketing)\b/i,
    candidateAllowedPattern:
      /\b(product\s+manag|partner\s+ops|partner\s+operations|pm|marketing\s+automation)\b/i,
  },
  {
    label: 'Non-English Regional / Vocational / Electrical Trade Role',
    titlePattern:
      /(?:\(\s*[mwfdx]\s*\/\s*[mwfdx]\s*\/\s*[mwfdx]\s*\)|\(\s*mensch\s*\)|\b(werkstudent\*?in?|ausbildung|elektroniker|elektrotechnik|energietechnik|maschinenbau|ingenieur|schwerpunkt|entwickler|vertrieb|anlagenbau|technischer\s+zeichner|praktikum|kaufmann|speditionskaufmann|spezialist|qualifizierung|softwarevalidierung|sachbearbeiter|mitarbeiter|berater|steuerfachangestellte)\b)/i,
    candidateAllowedPattern:
      /\b(germany|berlin|munich|deutsch|german|werkstudent|electrical|mechanical)\b/i,
  },
  {
    label: 'Product / UX Design',
    titlePattern:
      /\b(product\s+designer|ux\s+designer|ui\/ux\s+designer|graphic\s+designer|brand\s+designer)\b/i,
    candidateAllowedPattern:
      /\b(designer|ux|ui\/ux|figma|product\s+design|graphic\s+design)\b/i,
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
  const description = stripHtmlForFiltering(job.description ?? '');
  const combined = `${title}\n${description}`;

  if (!title || title.length < 2) {
    reasons.push('Missing job title');
  }

  // Filter non-Latin script titles (Japanese, Chinese, Korean, Cyrillic, Arabic) for English-language job feeds
  if (/[\u3040-\u30ff\u4e00-\u9faf\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff]/.test(title)) {
    reasons.push('Non-English posting title outside primary language');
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

  // Reject stale postings older than 60 days (allow 180 days for rolling ATS campus/internship/fellowship programs)
  if (job.postedAt) {
    const postedMs = Date.parse(job.postedAt);
    if (Number.isFinite(postedMs)) {
      const ageDays = (Date.now() - postedMs) / (1000 * 60 * 60 * 24);
      const isRollingEntryBoard =
        ['greenhouse', 'lever', 'ashby'].includes((job.source ?? '').toLowerCase()) &&
        /\b(intern|internship|early\s+career|new\s*grad|graduate|fellows?\s+program|campus)\b/i.test(
          title
        );
      const maxAgeDays = isRollingEntryBoard ? 180 : 60;
      if (ageDays > maxAgeDays) {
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

const NON_EXPERIENCE_YEAR_CONTEXT_RE =
  /\b(?:founded|established|ago|consecutive|residency|lived\s+in|history|warranty|grant|cohort|last\s+\d|past\s+\d|within\s+the\s+(?:last|past)|under\s+\d|less\s+than\s+\d|age|old|retention|vesting|cliff|pto|vacation|leave|sabbatical)\b/i;

export function extractYearsRangeFromText(rawText: string): {
  minYears: number | null;
  maxYears: number | null;
} {
  const text = stripHtmlForFiltering(rawText);
  if (!text) return { minYears: null, maxYears: null };

  // 1. Explicit range e.g. "2-5 years", "3 to 5+ yrs", "3–6 years of experience"
  const rangeMatches = Array.from(
    text.matchAll(/\b(\d{1,2})\s*(?:-|to|–|—)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi)
  );
  for (const m of rangeMatches) {
    const idx = m.index ?? 0;
    const ctx = text.slice(Math.max(0, idx - 35), Math.min(text.length, idx + m[0].length + 45));
    if (NON_EXPERIENCE_YEAR_CONTEXT_RE.test(ctx)) continue;
    const min = Number(m[1]);
    const max = Number(m[2]);
    if (min >= 0 && min <= 25 && max <= 35 && max >= min) {
      return { minYears: min, maxYears: max };
    }
  }

  // 2. Single / minimum / bracketed phrasings:
  //    "4+ years in offensive security", "5+ years of engineering", "3+ years supporting/building/developing/working",
  //    "at least 3 years", "minimum of 2 years", "Experience: 4+ years", "[3yrs]", "(4+ yrs)"
  const patterns: RegExp[] = [
    /\b(?:at\s+least|minimum(?:\s+of)?|min\.?|requires?|with)\s+(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi,
    /\b(\d{1,2})\s*\+\s*(?:years?|yrs?)\s*(?:of\s+|in\s+|building\b|developing\b|working\b|supporting\b|leading\b|managing\b|designing\b|shipping\b|coding\b|programming\b|software\b|engineering\b|experience\b|exp\b|hands-on\b|industry\b|professional\b|relevant\b|production\b|commercial\b|technical\b|with\b)/gi,
    /\b(\d{1,2})\s*\+?\s*(?:years?|yrs?)(?:'s|’s)?\s+(?:of\s+)?(?:[a-z0-9/+#-]+\s+){0,3}(?:experience|exp\b|background|track\s+record)\b/gi,
    /\bexperience\s*[:\-–]\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/gi,
    /[\[(]\s*(\d{1,2})\s*\+?\s*yrs?\s*[\])]/gi,
  ];

  const foundMins: number[] = [];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? 0;
      const ctx = text.slice(Math.max(0, idx - 35), Math.min(text.length, idx + m[0].length + 35));
      if (NON_EXPERIENCE_YEAR_CONTEXT_RE.test(ctx)) continue;
      const num = Number(m[1]);
      if (Number.isFinite(num) && num >= 1 && num <= 25) {
        foundMins.push(num);
      }
    }
  }

  if (foundMins.length > 0) {
    return { minYears: Math.min(...foundMins), maxYears: null };
  }

  return { minYears: null, maxYears: null };
}

export interface JobSenioritySignals {
  level: 'intern' | 'junior' | 'mid' | 'senior' | 'staff' | 'lead' | 'unknown';
  explicitEntry: boolean;
  antiEntryInDescription: boolean;
  seniorCue: string | null;
}

export function detectJobSeniority(title: string, rawDescription: string): JobSenioritySignals {
  const titleClean = title.trim();
  const titleLower = titleClean.toLowerCase();
  const descPlain = stripHtmlForFiltering(rawDescription);
  const descLower = descPlain.toLowerCase();

  const explicitEntryTitle =
    /\b(intern|internship|co-?op|junior|jr\.?|entry[\s-]?level|fresher|new\s*grad|graduate|early\s+career|trainee|apprentice|fellows?\s+program|campus)\b/i.test(
      titleLower
    );

  const explicitEntryDesc =
    /\b(regardless\s+of\s+previous\s+experience|open\s+to\s+(?:students|new\s+grads?|recent\s+graduates?|entry[\s-]?level)|no\s+prior\s+(?:industry\s+)?experience\s+required)\b/i.test(
      descLower
    );

  const explicitEntry = explicitEntryTitle || explicitEntryDesc;

  // Explicit exclusion of entry-level / interns / new grads in description
  const antiEntryMatch = descPlain.match(
    /\b(not\s+intended\s+for\s+(?:internship|interns|new\s+grad|entry[\s-]?level)[^.\n]{0,60}|not\s+an?\s+(?:entry[\s-]?level|junior|intern(?:ship)?)\s+(?:role|position)|intended\s+for\s+experienced\s+engineers|demonstrated\s+industry\s+experience\s+(?:designing|building|deploying)|technical\s+founder\s+or\s+a\s+staff-?level\s+engineer|looking\s+for\s+a\s+(?:bold,\s+strategic,\s+and\s+execution-oriented\s+)?(?:senior|staff|principal|lead)\b[^.\n]{0,40}|senior\s+manager|senior\s+executive|seasoned\s+(?:software\s+)?engineer|proven\s+industry\s+experience|solid\s+experience\s+building\s+and\s+running\s+[^.\n]{0,45}in\s+production|built\s+and\s+operated\s+distributed[^.\n]{0,45}in\s+production|extensive\s+years\s+of\s+(?:hands-on\s+)?industry|recognized\s+as\s+a\s+thought\s+leader|extensive\s+experience\s+(?:building|architecting|leading|designing))\b/i
  );

  // Title-based seniority patterns (careful NOT to match "Fellows Program" as "Fellow")
  const isFellowsProgram = /\bfellows?\s+program\b/i.test(titleLower);
  const staffMatch = titleLower.match(
    /\b(staff|principal|distinguished|architect|member\s+of\s+technical\s+staff|mts\b)\b/i
  );
  const execLeadMatch = titleLower.match(
    /\b(director|vp\b|vice\s+president|chief\b|cto\b|head\s+of|engineering\s+manager|manager|tech\s+lead|team\s+lead|\blead\b|leader|founding)\b/i
  );
  const seniorMatch = titleLower.match(
    /\b(senior|sr\.?|mid[-\s]?senior|experienced|sde\s*[-–]?\s*(?:2|3|4|ii|iii|iv)|swe\s*[-–]?\s*(?:2|3|ii|iii)|engineer\s+(?:2|3|4|ii|iii|iv|v)|developer\s+(?:2|3|ii|iii)|level\s+[2-6]|l[4-7]\b|ic[3-6]\b|\biii\b|\biv\b)\b/i
  );
  const fellowExecMatch = !isFellowsProgram ? titleLower.match(/\b(fellow)\b/i) : null;
  const midMatch = titleLower.match(/\b(mid[-\s]?level|\bii\b)\b/i);

  if (/\b(intern|internship|co-?op)\b/i.test(titleLower)) {
    return { level: 'intern', explicitEntry: true, antiEntryInDescription: false, seniorCue: null };
  }

  if (staffMatch && !explicitEntryTitle) {
    return {
      level: 'staff',
      explicitEntry: false,
      antiEntryInDescription: Boolean(antiEntryMatch),
      seniorCue: staffMatch[0],
    };
  }
  if ((execLeadMatch || fellowExecMatch) && !explicitEntryTitle) {
    return {
      level: 'lead',
      explicitEntry: false,
      antiEntryInDescription: Boolean(antiEntryMatch),
      seniorCue: (execLeadMatch ?? fellowExecMatch)![0],
    };
  }
  if (seniorMatch && !explicitEntryTitle) {
    return {
      level: 'senior',
      explicitEntry: false,
      antiEntryInDescription: Boolean(antiEntryMatch),
      seniorCue: seniorMatch[0],
    };
  }
  if (antiEntryMatch && !explicitEntry) {
    return {
      level: 'senior',
      explicitEntry: false,
      antiEntryInDescription: true,
      seniorCue: antiEntryMatch[0].slice(0, 65),
    };
  }
  if (explicitEntry) {
    return { level: 'junior', explicitEntry: true, antiEntryInDescription: false, seniorCue: null };
  }
  if (midMatch) {
    return {
      level: 'mid',
      explicitEntry: false,
      antiEntryInDescription: false,
      seniorCue: midMatch[0],
    };
  }

  return { level: 'unknown', explicitEntry: false, antiEntryInDescription: false, seniorCue: null };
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
    (hasFresherCue && profile.experience.length === 0) ||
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

  const plainDesc = stripHtmlForFiltering(job.description);
  const companyLower = job.company.toLowerCase();
  const titleLower = job.title.toLowerCase();
  const textLower = `${job.title}\n${plainDesc}`.toLowerCase();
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
    !job.remoteFlag &&
    job.remoteType !== 'remote' &&
    locLower !== 'unspecified'
  ) {
    const matchesLoc =
      prefs.preferredLocations.length > 0 &&
      prefs.preferredLocations.some((prefLoc) => {
        const token = prefLoc.trim().toLowerCase();
        return token && (locLower.includes(token) || token.includes(locLower));
      });
    if (prefs.preferredLocations.length > 0 && !matchesLoc && !prefs.relocation) {
      reasons.push(`Location "${job.location}" is outside your preferred locations`);
    } else if (job.remoteType === 'onsite' && !matchesLoc) {
      const prefCorpus = `${prefs.preferredLocations.join(' ')} ${prefs.workAuthorization} ${profile.location}`.toLowerCase();
      const isEuropeOnsite =
        /\b(germany|deutschland|hessen|fulda|bergstraße|bergstrasse|berlin|munich|münchen|frankfurt|hamburg|stuttgart|cologne|köln|düsseldorf|gutach|breisgau|europe|eu|uk|london|france|paris|netherlands|amsterdam|switzerland|zürich|zurich|austria|vienna|spain|madrid|poland|italy|sweden)\b/i.test(
          locLower
        );
      const candidateAllowsEurope =
        /\b(germany|deutschland|berlin|munich|europe|eu|uk|london|france|netherlands|switzerland|austria|spain|poland|italy|sweden)\b/i.test(
          prefCorpus
        );
      if (isEuropeOnsite && !candidateAllowsEurope && prefCorpus.trim().length > 0) {
        reasons.push(`Onsite location "${job.location}" is outside your preferred countries/locations`);
      }
    }
  }

  // 3b. Country / Region-locked remote restriction guard (e.g. "Remote Eligible in Bulgaria", "USA Only", "Africa Only")
  const regionMismatch = detectRegionalRestrictionMismatch(job.title, job.location, profile);
  if (regionMismatch) {
    reasons.push(regionMismatch);
  }

  // 3c. Explicit single-ecosystem title mismatch (e.g., Ruby-only / PHP-only / Salesforce / SAP when candidate has none of those skills)
  const stackMismatch = detectPrimaryStackTitleMismatch(job.title, skills, profile);
  if (stackMismatch) {
    reasons.push(stackMismatch);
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

  // 4. Work authorization & security clearance checks
  const authLower = prefs.workAuthorization.trim().toLowerCase();
  const locProfileLower = `${profile.location} ${prefs.workAuthorization}`.toLowerCase();
  const requiresClearance =
    /\b(requires?\s+(?:active\s+)?(?:security\s+)?clearance|eligibility\s+for\s+a\s+u\.?s\.?\s+government\s+secret\s+clearance|secret\s+clearance\s+(?:is|are)\s+required|ts\/sci|top\s+secret\s+clearance)\b/i.test(
      textLower
    );
  const requiresUsCitizenship =
    /\b(u\.?s\.?\s+citizens?\s+only|u\.?s\.?\s+citizenship\s+(?:and\s+[^.\n]{0,60}\s+)?(?:is|are)\s+required|must\s+be\s+a\s+u\.?s\.?\s+citizen)\b/i.test(
      textLower
    );

  if (requiresClearance && !/clearance/i.test(authLower)) {
    reasons.push('Requires government security clearance not listed in your profile');
  }
  if (
    requiresUsCitizenship &&
    !/u\.?s\.?\s*citizen|us\s*citizen|united\s+states\s+citizen/i.test(authLower) &&
    (authLower.length > 0 || /\b(india|uk|canada|europe|germany|australia|singapore)\b/i.test(locProfileLower))
  ) {
    reasons.push('Requires US citizenship');
  }
  if (authLower) {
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

  // 6. Strict Experience-Tailored Seniority Guard (matches candidate's actual experience level)
  const level = detectCandidateLevel(profile, skills);
  const { minYears } = extractYearsRangeFromText(`${job.title}\n${plainDesc}`);
  const jobSeniority = detectJobSeniority(job.title, plainDesc);

  if (level.isFresherOrEntry) {
    const candidateHasPhd = profile.education.some((ed) =>
      /\b(ph\.?d|doctorate|doctoral)\b/i.test(`${ed.degree} ${ed.field}`)
    );
    if (/\b(ph\.?d|postdoc|post-doc|doctoral\s+researcher)\b/i.test(titleLower) && !candidateHasPhd) {
      reasons.push('PhD / Doctoral researcher role requires a doctorate degree');
    } else if (jobSeniority.antiEntryInDescription) {
      reasons.push(
        `Role requires experienced/senior background ("${jobSeniority.seniorCue || 'experienced-only'}") above your fresher/entry-level profile`
      );
    } else if (
      ['senior', 'staff', 'lead', 'mid'].includes(jobSeniority.level) &&
      !jobSeniority.explicitEntry
    ) {
      reasons.push(
        `Senior/Experienced role ("${jobSeniority.seniorCue || jobSeniority.level}") is above your fresher/student experience level`
      );
    } else if (minYears !== null && minYears >= 2 && !jobSeniority.explicitEntry) {
      reasons.push(
        `Requires ${minYears}+ years experience (your profile shows fresher / ${
          level.graduationYear ? `Class of ${level.graduationYear}` : `${level.candidateYears} yrs`
        })`
      );
    }
  } else {
    // Experienced candidates: prevent both wildly over-leveled roles and irrelevant campus/intern roles
    const wantsIntern = prefs.targetRoles.some((r) => /\b(intern|internship|fresher)\b/i.test(r));
    if (level.candidateYears >= 4 && jobSeniority.level === 'intern' && !wantsIntern) {
      reasons.push(
        `Internship role is below your ${level.candidateYears}+ years of experience`
      );
    } else if (
      level.candidateYears < 3 &&
      ['staff', 'lead'].includes(jobSeniority.level)
    ) {
      reasons.push(
        `Staff/Lead seniority ("${jobSeniority.seniorCue || jobSeniority.level}") exceeds your ~${level.candidateYears} yrs experience`
      );
    } else if (
      level.candidateYears > 0 &&
      minYears !== null &&
      minYears >= level.candidateYears + 3
    ) {
      reasons.push(
        `Requires ${minYears}+ years experience (your profile shows ~${level.candidateYears} yrs)`
      );
    } else if (
      level.candidateYears <= 2 &&
      /\b(director|vp\s+of|vice\s+president|chief\s+\w+\s+officer)\b/i.test(titleLower)
    ) {
      reasons.push('Executive/Director seniority exceeds your current experience level');
    }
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

export function detectRegionalRestrictionMismatch(
  title: string,
  location: string,
  profile: CandidateProfile
): string | null {
  const candidateLocCorpus = [
    profile.location,
    profile.preferences.workAuthorization,
    ...profile.preferences.preferredLocations,
  ]
    .join(' ')
    .toLowerCase()
    .trim();

  if (!candidateLocCorpus) return null;

  const jobHeader = `${title} ${location}`;

  // Explicit "Remote Eligible in <Country>" or "Remote (<Country>)" lock in title
  const remoteInCountry = title.match(
    /\bremote\s+(?:eligible\s+)?in\s+([A-Za-z][A-Za-z\s]{2,24}?)(?:\)|$|,|\s*[-–|])/i
  );
  if (remoteInCountry?.[1]) {
    const lockedCountry = remoteInCountry[1].trim().toLowerCase();
    if (
      lockedCountry &&
      !/^(?:the\s+world|anywhere|global|worldwide|all\s+regions)$/i.test(lockedCountry) &&
      !candidateLocCorpus.includes(lockedCountry)
    ) {
      return `Remote eligibility restricted to ${remoteInCountry[1].trim()} (outside your profile location)`;
    }
  }

  const extraLocks: Array<{ label: string; jobRegex: RegExp; candidateRegex: RegExp }> = [
    {
      label: 'Africa-only',
      jobRegex: /\b(africa\s+only|south\s+africa\s+only|south\s+africa\s*\|)\b/i,
      candidateRegex: /\b(africa|south\s+africa|nigeria|kenya|egypt)\b/i,
    },
    {
      label: 'LATAM-only',
      jobRegex: /\b(latam\s+only|latin\s+america\s+only|brazil\s+only|mexico\s+only)\b/i,
      candidateRegex: /\b(latam|latin\s+america|brazil|mexico|argentina|colombia)\b/i,
    },
    {
      label: 'Australia/NZ-only',
      jobRegex: /\b(australia\s+only|anz\s+only|new\s+zealand\s+only)\b/i,
      candidateRegex: /\b(australia|sydney|melbourne|new\s+zealand|anz)\b/i,
    },
    {
      label: 'Country-locked EU',
      jobRegex: /\b(bulgaria|poland|romania|spain|germany|france|netherlands|portugal|ireland)\s+(?:only|based)\b/i,
      candidateRegex: /\b(bulgaria|poland|romania|spain|germany|france|netherlands|portugal|ireland|europe|eu)\b/i,
    },
  ];

  for (const lock of extraLocks) {
    if (lock.jobRegex.test(jobHeader) && !lock.candidateRegex.test(candidateLocCorpus)) {
      return `Restricted to ${lock.label} candidates (outside your preferred locations)`;
    }
  }

  return null;
}

const EXCLUSIVE_TITLE_STACKS: Array<{
  label: string;
  titlePattern: RegExp;
  candidatePattern: RegExp;
}> = [
  {
    label: 'Ruby / Rails',
    titlePattern:
      /\(\s*ruby(?:\s+on\s+rails)?\s*\)|\bruby(?:\s+on\s+rails)?\s+(?:(?:web|backend|software|full[-\s]?stack)\s+)?(?:engineer|developer)\b/i,
    candidatePattern: /\b(ruby|rails)\b/i,
  },
  {
    label: 'PHP / Laravel / WordPress',
    titlePattern:
      /\(\s*php\s*\)|\b(?:php|laravel|wordpress|drupal|magento)\s+(?:(?:web|backend|software|full[-\s]?stack)\s+)?(?:engineer|developer)\b/i,
    candidatePattern: /\b(php|laravel|wordpress|drupal|magento)\b/i,
  },
  {
    label: 'Salesforce / SAP / ServiceNow',
    titlePattern:
      /\b(salesforce|apex|sap\s+abap|sap\s+fico|servicenow|workday|peoplesoft)\s+(?:(?:software|platform|cloud)\s+)?(?:engineer|developer|consultant|administrator)\b/i,
    candidatePattern: /\b(salesforce|apex|sap|servicenow|workday)\b/i,
  },
  {
    label: 'iOS / Swift Native',
    titlePattern:
      /\b(?:ios|swiftui|objective-c)\s+(?:(?:mobile|software|application)\s+)?(?:engineer|developer)\b/i,
    candidatePattern: /\b(ios|swift|swiftui|objective-c|xcode)\b/i,
  },
  {
    label: '.NET / C# Enterprise',
    titlePattern:
      /\b(?:\.net|c#|asp\.net)\s+(?:(?:web|backend|software|full[-\s]?stack)\s+)?(?:engineer|developer)\b/i,
    candidatePattern: /\b(\.net|c#|csharp|asp\.net)\b/i,
  },
];

export function detectPrimaryStackTitleMismatch(
  title: string,
  skills: SkillRecord[],
  profile: CandidateProfile
): string | null {
  if (skills.length < 3) return null;
  const candidateStackCorpus = [
    ...skills.map((s) => s.name),
    profile.headline,
    profile.summary,
    ...profile.preferences.targetRoles,
  ].join(' ');

  for (const rule of EXCLUSIVE_TITLE_STACKS) {
    if (rule.titlePattern.test(title) && !rule.candidatePattern.test(candidateStackCorpus)) {
      return `Role specializes in ${rule.label}, which is not in your technical stack`;
    }
  }
  return null;
}
