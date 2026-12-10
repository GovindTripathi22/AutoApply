import { z } from 'zod';
import type {
  AnswerBankCategory,
  AnswerBankRecord,
  ApplyAnsweredItem,
  ApplyPendingQuestion,
  CandidateProfile,
  NormalizedJobRecord,
  ProjectRecord,
  SkillRecord,
} from '@autoapply/shared';
import { estimateCandidateYears } from '../discovery/hardFilter';
import type { LlmProvider } from '../llm';
import type { ProfileVaultService } from '../vault/profileService';

const EEO_REGEX =
  /\b(gender|sex|race|ethnicity|hispanic|latino|veteran|military|disability|disabled|lgbtq|sexual orientation|pronouns|self[- ]identify|demographic)\b/i;

const LEGAL_OR_WORK_AUTH_REGEX =
  /\b(authorized to work|work authorization|right to work|visa|sponsorship|sponsor|citizenship|citizen|permanent resident|green card|security clearance|felony|convicted|criminal|background check|drug test|non[- ]compete|export control|itar|ear|at least 18|18 years of age|legally eligible)\b/i;

export interface ScreeningResolution {
  resolved: boolean;
  answer?: string;
  source?: ApplyAnsweredItem['source'];
  savedToAnswerBank?: boolean;
  pendingQuestion?: ApplyPendingQuestion;
}

function normalizeQuestionText(q: string): string {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenOverlapScore(a: string, b: string): number {
  const setA = new Set(normalizeQuestionText(a).split(' ').filter((w) => w.length > 2));
  const setB = new Set(normalizeQuestionText(b).split(' ').filter((w) => w.length > 2));
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const w of setA) {
    if (setB.has(w)) shared++;
  }
  return shared / Math.max(setA.size, setB.size);
}

export function isEeoDemographicQuestion(question: string): boolean {
  return EEO_REGEX.test(question);
}

export function isLegalOrWorkAuthQuestion(question: string): boolean {
  return LEGAL_OR_WORK_AUTH_REGEX.test(question);
}

export function pickEeoDeclineOption(options?: string[]): string {
  if (!options || options.length === 0) {
    return 'Decline to answer';
  }
  const preferred = [
    /decline\s+to\s+(answer|self[- ]identify|disclose)/i,
    /prefer\s+not\s+to\s+(say|answer|disclose|identify)/i,
    /do\s+not\s+wish\s+to\s+(answer|self[- ]identify|disclose)/i,
    /don['’]?t\s+wish\s+to/i,
    /not\s+applicable/i,
  ];
  for (const regex of preferred) {
    const match = options.find((o) => regex.test(o));
    if (match) return match;
  }
  return 'Decline to answer';
}

export function matchOptionForAnswer(answer: string, options?: string[]): string {
  if (!options || options.length === 0) return answer;
  const lower = answer.trim().toLowerCase();
  const exact = options.find((o) => o.trim().toLowerCase() === lower);
  if (exact) return exact;
  const partial = options.find(
    (o) => o.toLowerCase().includes(lower) || lower.includes(o.toLowerCase())
  );
  if (partial) return partial;
  if (/^(yes|true|authorized)$/i.test(lower)) {
    const yesOpt = options.find((o) => /\byes\b/i.test(o));
    if (yesOpt) return yesOpt;
  }
  if (/^(no|false)$/i.test(lower)) {
    const noOpt = options.find((o) => /\bno\b/i.test(o));
    if (noOpt) return noOpt;
  }
  return answer;
}

function isPlaceholderTemplateAnswer(answer: string): boolean {
  const lower = answer.toLowerCase();
  return lower.includes('update this entry') || /\{\{[^}]+\}\}/.test(answer);
}

export function findAnswerBankMatch(
  question: string,
  entries: AnswerBankRecord[]
): AnswerBankRecord | null {
  const normQ = normalizeQuestionText(question);
  if (!normQ) return null;

  let best: { entry: AnswerBankRecord; score: number } | null = null;
  for (const entry of entries) {
    if (!entry.answer.trim() || isPlaceholderTemplateAnswer(entry.answer)) {
      continue;
    }
    const normEntry = normalizeQuestionText(entry.question);
    if (normEntry === normQ) {
      return entry;
    }
    const overlap = tokenOverlapScore(normQ, normEntry);
    const tagBonus = entry.tags.some((t) => normQ.includes(t.toLowerCase())) ? 0.2 : 0;
    const score = overlap + tagBonus;
    if (score >= 0.55 && (!best || score > best.score)) {
      best = { entry, score };
    }
  }
  return best?.entry ?? null;
}

function resolveWorkAuthFromSavedDetails(
  question: string,
  profile: CandidateProfile,
  answerBankEntries: AnswerBankRecord[],
  options?: string[]
): { answer: string; source: ApplyAnsweredItem['source'] } | null {
  const q = question.toLowerCase();

  // Age 18+ confirmation is a standard binary eligibility field
  if (/\b(at\s+least\s+18|18\s+years\s+(?:of\s+age|old)|over\s+18)\b/i.test(q)) {
    return { answer: matchOptionForAnswer('Yes', options), source: 'profile' };
  }

  const visaEntry = answerBankEntries.find(
    (e) =>
      (e.category === 'visa_status' || /\b(work\s*auth|visa|sponsorship)\b/i.test(e.question)) &&
      e.answer.trim().length > 0 &&
      !isPlaceholderTemplateAnswer(e.answer)
  );
  const savedWorkAuth = (profile.preferences.workAuthorization || visaEntry?.answer || '').trim();
  if (!savedWorkAuth || isPlaceholderTemplateAnswer(savedWorkAuth)) {
    return null;
  }

  const source: ApplyAnsweredItem['source'] = visaEntry ? 'answer_bank' : 'profile';
  const wantsYesNo =
    Boolean(options && options.some((o) => /\byes\b/i.test(o)) && options.some((o) => /\bno\b/i.test(o))) ||
    /^(?:are\s+you|do\s+you|will\s+you|have\s+you)\b/i.test(q.trim());

  // Sponsorship questions: "Will you now or in the future require sponsorship..."
  if (/\b(sponsor|sponsorship)\b/i.test(q)) {
    const needsSponsorship =
      /\b(will\s+require|need|require|yes)\s+(?:visa\s+)?sponsorship\b/i.test(savedWorkAuth) &&
      !/\b(no\s+(?:visa\s+)?sponsorship|without\s+(?:visa\s+)?sponsorship|do\s+not\s+require)\b/i.test(savedWorkAuth);
    const noSponsorship =
      /\b(no\s+(?:visa\s+)?sponsorship|without\s+(?:visa\s+)?sponsorship|do\s+not\s+require|not\s+require|citizen|permanent\s+resident|green\s+card)\b/i.test(
        savedWorkAuth
      );
    if (wantsYesNo) {
      if (needsSponsorship) return { answer: matchOptionForAnswer('Yes', options), source };
      if (noSponsorship) return { answer: matchOptionForAnswer('No', options), source };
      return { answer: matchOptionForAnswer('No', options), source };
    }
    return { answer: savedWorkAuth, source };
  }

  // Work authorization questions: "Are you legally authorized to work..."
  if (/\b(authorized\s+to\s+work|work\s+authorization|right\s+to\s+work|legally\s+eligible|citizenship|citizen|visa\s+status)\b/i.test(q)) {
    if (wantsYesNo) {
      const notAuthorized = /\b(not\s+authorized|unauthorized|cannot\s+work)\b/i.test(savedWorkAuth);
      return {
        answer: matchOptionForAnswer(notAuthorized ? 'No' : 'Yes', options),
        source,
      };
    }
    return { answer: matchOptionForAnswer(savedWorkAuth, options), source };
  }

  return null;
}

function buildGroundedWhyCompanyAnswer(
  profile: CandidateProfile,
  skills: SkillRecord[],
  projects: ProjectRecord[],
  job: NormalizedJobRecord
): string {
  const jdLower = `${job.title} ${job.description}`.toLowerCase();
  const matchedSkills = skills
    .map((s) => s.name)
    .filter((name) => name.length >= 2 && jdLower.includes(name.toLowerCase()))
    .slice(0, 4);
  const skillText =
    matchedSkills.length > 0
      ? matchedSkills.join(', ')
      : skills
          .slice(0, 4)
          .map((s) => s.name)
          .join(', ') || 'full-stack software engineering';
  const topProject = projects[0];
  const projectClause = topProject
    ? ` Most recently, I built ${topProject.title}, applying ${
        topProject.techStackTags.slice(0, 3).join(', ') || skillText
      } to deliver reliable production workflows.`
    : '';
  return `I am excited to contribute to ${job.company} as a ${job.title} because the role aligns closely with my hands-on experience in ${skillText}.${projectClause}`;
}

export function inferAnswerFromProfile(
  question: string,
  profile: CandidateProfile,
  skills: SkillRecord[],
  projects: ProjectRecord[] = [],
  job?: NormalizedJobRecord
): string | null {
  const q = question.toLowerCase();

  // Never infer legal / work-auth / visa sponsorship from heuristics alone
  if (isLegalOrWorkAuthQuestion(question) || isEeoDemographicQuestion(question)) {
    return null;
  }

  const nameParts = profile.fullName.trim().split(/\s+/).filter(Boolean);
  if (/\bfirst\s*name\b/.test(q) && nameParts[0]) return nameParts[0];
  if (/\blast\s*name\b/.test(q) && nameParts.length > 1) return nameParts[nameParts.length - 1];
  if (/\b(full\s*name|your\s*name|candidate\s*name|legal\s*name|preferred\s*name)\b/.test(q) && profile.fullName) {
    return profile.fullName;
  }
  if (/\b(e-?mail|email\s*address)\b/.test(q) && profile.email) return profile.email;
  if (/\b(phone|mobile|telephone|contact\s*number)\b/.test(q) && profile.phone) {
    return profile.phone;
  }
  if (/\blinkedin\b/.test(q) && profile.linkedinUrl) return profile.linkedinUrl;
  if (/\bgithub\b/.test(q) && profile.githubUrl) return profile.githubUrl;
  if (/\b(portfolio|website|personal\s*site|blog|other\s*website|url)\b/.test(q)) {
    return profile.portfolioUrl || profile.githubUrl || profile.linkedinUrl || null;
  }

  // Location / Country / State / City
  const locParts = profile.location
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (/\bcountry\b/.test(q) && locParts.length > 0) {
    return locParts[locParts.length - 1];
  }
  if (/\b(state|province)\b/.test(q) && locParts.length >= 2) {
    return locParts[locParts.length - 2];
  }
  if (/\b(city|location|current\s*location|address|where\s+are\s+you\s+(?:located|based))\b/.test(q) && profile.location) {
    return profile.location;
  }

  // Education fields (School / University / Degree / Major / Graduation Year / GPA)
  const primaryEdu = profile.education[0];
  if (primaryEdu) {
    if (/\b(school|university|college|institution|alma\s*mater)\b/.test(q) && primaryEdu.school) {
      return primaryEdu.school;
    }
    if (/\b(degree|highest\s+(?:level\s+of\s+)?education)\b/.test(q) && primaryEdu.degree) {
      return primaryEdu.degree;
    }
    if (/\b(major|discipline|field\s+of\s+study|specialization|branch)\b/.test(q) && primaryEdu.field) {
      return primaryEdu.field;
    }
    if (
      /\b(graduation\s*(?:year|date)|expected\s*graduation(?:\s*date)?|year\s*of\s*graduation|grad\s*(?:year|date)|end\s*(?:year|date))\b/.test(
        q
      )
    ) {
      const yr = (primaryEdu.endDate || '').match(/20\d{2}/)?.[0];
      if (yr) return yr;
    }
    if (/\b(gpa|cgpa|grade\s*point)\b/.test(q) && primaryEdu.gpa) {
      return primaryEdu.gpa;
    }
  }

  // Availability / Notice Period / Start Date
  if (/\b(notice\s*period|how\s*soon|availability|start\s*date|earliest\s*start|when\s+can\s+you\s+start|available\s+to\s+start)\b/.test(q)) {
    if (profile.preferences.noticePeriod.trim()) {
      return profile.preferences.noticePeriod.trim();
    }
    return 'Immediate';
  }

  // Compensation / Salary / CTC
  if (/\b(expected\s*(?:ctc|salary|compensation)|desired\s*(?:salary|pay|compensation)|salary\s*expectation|compensation\s*expectation|annual\s*salary)\b/.test(q)) {
    if (profile.preferences.expectedCtc.trim()) {
      return profile.preferences.expectedCtc.trim();
    }
    if (profile.preferences.salaryFloor) {
      return `${profile.preferences.salaryFloor} ${profile.preferences.currency}`;
    }
    return 'Open / Market rate';
  }
  if (/\b(current\s*(?:ctc|salary|compensation))\b/.test(q)) {
    if (profile.preferences.currentCtc.trim()) {
      return profile.preferences.currentCtc.trim();
    }
  }

  // Relocation & Work Mode
  if (/\b(relocat|willing\s*to\s*relocate|open\s*to\s*relocat)\b/.test(q)) {
    return profile.preferences.relocation ? 'Yes' : 'No';
  }
  if (/\b(work\s*(?:mode|arrangement|setting)|remote|hybrid|on-?site|in-?office)\b/.test(q) && /\b(prefer|able|willing|comfortable|work)\b/.test(q)) {
    if (profile.preferences.remotePreference === 'remote') return 'Remote';
    if (profile.preferences.remotePreference === 'hybrid') return 'Hybrid';
    if (profile.preferences.remotePreference === 'onsite') return 'Onsite';
    return 'Yes';
  }

  // Referral / Source ("How did you hear about us?")
  if (/\b(how\s+did\s+you\s+hear|where\s+did\s+you\s+(?:hear|find|learn)|referral\s+source|source\s+of\s+application)\b/.test(q)) {
    return 'Company Careers Page';
  }
  if (/\b(referred\s+by|employee\s+referral|who\s+referred)\b/.test(q)) {
    return 'N/A';
  }

  // Experience years
  if (/\b(years\s+of\s+(?:total\s+|relevant\s+|professional\s+)?experience|how\s+many\s+years)\b/.test(q)) {
    for (const s of skills) {
      if (q.includes(s.name.toLowerCase())) {
        return String(Math.max(1, Math.round(s.years)));
      }
    }
    const years = estimateCandidateYears(profile, skills);
    return String(Math.max(0, Math.round(years)));
  }

  // Current Role / Company
  if (/\b(headline|current\s*title|current\s*role|job\s*title)\b/.test(q)) {
    if (profile.experience[0]?.title) return profile.experience[0].title;
    if (profile.headline) return profile.headline;
  }
  if (/\b(current\s*company|current\s*employer|most\s*recent\s*company)\b/.test(q)) {
    if (profile.experience[0]?.company) return profile.experience[0].company;
    if (primaryEdu?.school) return primaryEdu.school;
  }

  // Grounded open-ended prompts ("Why this company?", "Tell us about a project", "Additional info")
  if (
    job &&
    /\b(why\s+(?:do\s+you\s+want|are\s+you\s+interested|this\s+(?:role|company|position))|what\s+excites\s+you|interest\s+in\s+(?:this|working))\b/.test(
      q
    )
  ) {
    return buildGroundedWhyCompanyAnswer(profile, skills, projects, job);
  }

  if (/\b(tell\s+us\s+about\s+(?:a\s+)?project|proudest\s+project|technical\s+project)\b/.test(q) && projects[0]) {
    const p = projects[0];
    return `${p.title} (${p.techStackTags.slice(0, 4).join(', ')}): ${p.oneLineSummary || p.solution || p.detailedDescription.slice(0, 220)}`.trim();
  }

  if (/\b(additional\s+information|anything\s+else|note\s+to\s+(?:the\s+)?hiring|summary|about\s+yourself)\b/.test(q)) {
    if (job) {
      return buildGroundedWhyCompanyAnswer(profile, skills, projects, job);
    }
    if (profile.summary.trim()) {
      return profile.summary.trim().slice(0, 400);
    }
  }

  return null;
}

export function classifyQuestionCategory(question: string): AnswerBankCategory {
  const q = question.toLowerCase();
  if (/notice|availability|start date/.test(q)) return 'notice_period';
  if (/salary|ctc|compensation|pay/.test(q)) return 'salary';
  if (/why\s+.*(company|us|this\s+role)|interest/.test(q)) return 'why_company';
  if (/visa|sponsor|authoriz|citizen|clearance/.test(q)) return 'visa_status';
  if (/strength|weakness|proud|challenge|project/.test(q)) return 'behavioral';
  return 'custom';
}

const LlmScreeningSchema = z.object({
  confident: z.boolean(),
  answer: z.string(),
});

async function isOllamaQuickReachable(baseUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 450);
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/api/tags`, {
      method: 'GET',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveScreeningQuestion(params: {
  questionId: string;
  question: string;
  fieldType: ApplyPendingQuestion['fieldType'];
  options?: string[];
  humanAnswers: Record<string, string>;
  profileVault: ProfileVaultService;
  profile: CandidateProfile;
  skills: SkillRecord[];
  projects: ProjectRecord[];
  job: NormalizedJobRecord;
  llmProvider?: LlmProvider | null;
  activeProviderId?: string;
  ollamaBaseUrl?: string;
  autoMode?: boolean;
}): Promise<ScreeningResolution> {
  const { question, fieldType, options } = params;

  // 0. Check pre-supplied human response from resume/UI
  const humanKeyExact = params.humanAnswers[question];
  const humanKeyById = params.humanAnswers[params.questionId];
  const providedHuman = humanKeyExact ?? humanKeyById;
  if (providedHuman && providedHuman.trim()) {
    const finalAns = matchOptionForAnswer(providedHuman.trim(), options);
    return {
      resolved: true,
      answer: finalAns,
      source: 'human',
      savedToAnswerBank: false,
    };
  }

  // 1. EEO / demographic questions always default to Decline to answer
  if (isEeoDemographicQuestion(question)) {
    return {
      resolved: true,
      answer: pickEeoDeclineOption(options),
      source: 'eeo_decline',
      savedToAnswerBank: false,
    };
  }

  // 2. Check Answer Bank first (for both standard AND previously answered legal/work-auth questions)
  const answerBankEntries = params.profileVault.listAnswerBank();
  const bankMatch = findAnswerBankMatch(question, answerBankEntries);
  if (bankMatch && bankMatch.answer.trim()) {
    params.profileVault.incrementAnswerUsage(bankMatch.id);
    return {
      resolved: true,
      answer: matchOptionForAnswer(bankMatch.answer, options),
      source: 'answer_bank',
      savedToAnswerBank: false,
    };
  }

  // 3. Legal / work-auth / visa / sponsorship questions:
  // Resolve automatically ONLY from explicitly saved Profile / Answer Bank work-auth details; never guess blindly.
  if (isLegalOrWorkAuthQuestion(question)) {
    const savedWorkAuth = resolveWorkAuthFromSavedDetails(
      question,
      params.profile,
      answerBankEntries,
      options
    );
    if (savedWorkAuth) {
      return {
        resolved: true,
        answer: savedWorkAuth.answer,
        source: savedWorkAuth.source,
        savedToAnswerBank: false,
      };
    }

    return {
      resolved: false,
      pendingQuestion: {
        id: params.questionId,
        question,
        fieldType: 'legal',
        options,
        reason:
          'Legal / work-authorization question requires explicit user confirmation (AutoApply never guesses).',
        suggestedCategory: 'visa_status',
      },
    };
  }

  // 4. Deterministic profile / CV / education / grounded motivation fields
  const profileAnswer = inferAnswerFromProfile(
    question,
    params.profile,
    params.skills,
    params.projects,
    params.job
  );
  if (profileAnswer) {
    return {
      resolved: true,
      answer: matchOptionForAnswer(profileAnswer, options),
      source: 'profile',
      savedToAnswerBank: false,
    };
  }

  // 5. Optional grounded LLM answering for non-legal questions -> saved to Answer Bank on success
  if (params.llmProvider) {
    const canTryLlm =
      params.llmProvider.id !== 'ollama' ||
      (params.ollamaBaseUrl ? await isOllamaQuickReachable(params.ollamaBaseUrl) : false);

    if (canTryLlm) {
      try {
        const prompt = [
          `Job: ${params.job.title} at ${params.job.company} (${params.job.location})`,
          `Candidate: ${params.profile.fullName} | ${params.profile.headline}`,
          `Location: ${params.profile.location}`,
          `Summary: ${params.profile.summary}`,
          `Skills: ${params.skills.map((s) => `${s.name} (${s.years}y)`).join(', ')}`,
          `Education: ${params.profile.education.map((e) => `${e.degree} in ${e.field} at ${e.school} (${e.endDate})`).join('; ')}`,
          `Recent Experience: ${params.profile.experience
            .slice(0, 3)
            .map((e) => `${e.title} at ${e.company} (${e.startDate}-${e.endDate}): ${e.bullets.join(' ')}`)
            .join('\n')}`,
          `Projects: ${params.projects
            .slice(0, 3)
            .map((p) => `${p.title}: ${p.oneLineSummary} [${p.techStackTags.join(', ')}]`)
            .join('\n')}`,
          options && options.length > 0 ? `Allowed options: ${options.join(' | ')}` : '',
          `Question: ${question}`,
          `Rule: Answer truthfully and concisely using ONLY facts above. Never invent dates, skills, or numbers. If options are provided, return one exact option. If truly impossible to answer, set confident=false.`,
        ]
          .filter(Boolean)
          .join('\n');

        const res = await params.llmProvider.generate(prompt, LlmScreeningSchema, {
          systemInstruction:
            'You answer job application screening questions concisely and strictly from provided candidate facts. Return JSON {confident, answer}.',
        });
        const parsed = LlmScreeningSchema.safeParse(res.parsed);
        if (parsed.success && parsed.data.confident && parsed.data.answer.trim()) {
          const matched = matchOptionForAnswer(parsed.data.answer.trim(), options);
          saveAnsweredQaToBank(params.profileVault, question, matched);
          return {
            resolved: true,
            answer: matched,
            source: 'llm',
            savedToAnswerBank: true,
          };
        }
      } catch {
        // Fall through cleanly
      }
    }
  }

  // 6. In full autonomous mode, resolve benign non-legal open-ended prompts with grounded profile facts
  // so applications don't stall repeatedly on harmless "How did you hear / Tell us more" fields.
  if (params.autoMode) {
    if (options && options.length > 0) {
      const safeOption =
        options.find((o) => /\b(company|website|careers|job\s*board|online|other|decline|prefer\s+not|n\/a)\b/i.test(o)) ??
        options.find((o) => /\byes\b/i.test(o) && /\b(confirm|agree|acknowledge|comfortable|willing|remote|hybrid)\b/i.test(question));
      if (safeOption) {
        return {
          resolved: true,
          answer: safeOption,
          source: 'profile',
          savedToAnswerBank: false,
        };
      }
    } else if (fieldType === 'text' && !/\b(ssn|social\s+security|passport|license\s+number|bank|routing)\b/i.test(question)) {
      return {
        resolved: true,
        answer: buildGroundedWhyCompanyAnswer(params.profile, params.skills, params.projects, params.job),
        source: 'profile',
        savedToAnswerBank: false,
      };
    }
  }

  return {
    resolved: false,
    pendingQuestion: {
      id: params.questionId,
      question,
      fieldType,
      options,
      reason: 'Question not found in Answer Bank or Profile; pausing for your response.',
      suggestedCategory: classifyQuestionCategory(question),
    },
  };
}

export function saveAnsweredQaToBank(
  profileVault: ProfileVaultService,
  question: string,
  answer: string,
  category?: AnswerBankCategory
): boolean {
  const existing = findAnswerBankMatch(question, profileVault.listAnswerBank());
  if (existing && normalizeQuestionText(existing.question) === normalizeQuestionText(question)) {
    profileVault.updateAnswer(existing.id, { answer });
    return true;
  }
  if (!existing) {
    profileVault.createAnswer({
      question: question.slice(0, 290),
      category: category ?? classifyQuestionCategory(question),
      answer: answer.slice(0, 4900),
      tags: ['auto-learned'],
    });
    return true;
  }
  return false;
}
