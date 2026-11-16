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

export function inferAnswerFromProfile(
  question: string,
  profile: CandidateProfile,
  skills: SkillRecord[]
): string | null {
  const q = question.toLowerCase();

  // Never infer legal / work-auth / visa sponsorship from heuristics alone
  if (isLegalOrWorkAuthQuestion(question) || isEeoDemographicQuestion(question)) {
    return null;
  }

  const nameParts = profile.fullName.trim().split(/\s+/).filter(Boolean);
  if (/\bfirst\s*name\b/.test(q) && nameParts[0]) return nameParts[0];
  if (/\blast\s*name\b/.test(q) && nameParts.length > 1) return nameParts[nameParts.length - 1];
  if (/\b(full\s*name|your\s*name|candidate\s*name)\b/.test(q) && profile.fullName) {
    return profile.fullName;
  }
  if (/\b(e-?mail|email\s*address)\b/.test(q) && profile.email) return profile.email;
  if (/\b(phone|mobile|telephone|contact\s*number)\b/.test(q) && profile.phone) {
    return profile.phone;
  }
  if (/\blinkedin\b/.test(q) && profile.linkedinUrl) return profile.linkedinUrl;
  if (/\bgithub\b/.test(q) && profile.githubUrl) return profile.githubUrl;
  if (/\b(portfolio|website|personal\s*site|blog)\b/.test(q)) {
    return profile.portfolioUrl || profile.githubUrl || null;
  }
  if (/\b(city|location|current\s*location|address)\b/.test(q) && profile.location) {
    return profile.location;
  }
  if (/\b(notice\s*period|how\s*soon|availability|start\s*date|earliest\s*start)\b/.test(q)) {
    if (profile.preferences.noticePeriod.trim()) {
      return profile.preferences.noticePeriod.trim();
    }
  }
  if (/\b(expected\s*(?:ctc|salary|compensation)|desired\s*(?:salary|pay)|salary\s*expectation)\b/.test(q)) {
    if (profile.preferences.expectedCtc.trim()) {
      return profile.preferences.expectedCtc.trim();
    }
    if (profile.preferences.salaryFloor) {
      return `${profile.preferences.salaryFloor} ${profile.preferences.currency}`;
    }
  }
  if (/\b(current\s*(?:ctc|salary|compensation))\b/.test(q)) {
    if (profile.preferences.currentCtc.trim()) {
      return profile.preferences.currentCtc.trim();
    }
  }
  if (/\b(relocat|willing\s*to\s*relocate)\b/.test(q)) {
    return profile.preferences.relocation ? 'Yes' : 'No';
  }
  if (/\b(years\s+of\s+(?:total\s+)?experience|how\s+many\s+years)\b/.test(q)) {
    for (const s of skills) {
      if (q.includes(s.name.toLowerCase())) {
        return String(Math.round(s.years));
      }
    }
    const years = estimateCandidateYears(profile, skills);
    if (years > 0) return String(Math.round(years));
  }
  if (/\b(headline|current\s*title|current\s*role)\b/.test(q)) {
    if (profile.experience[0]?.title) return profile.experience[0].title;
    if (profile.headline) return profile.headline;
  }
  if (/\b(current\s*company|current\s*employer)\b/.test(q)) {
    if (profile.experience[0]?.company) return profile.experience[0].company;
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
  llmProvider?: LlmProvider;
  activeProviderId?: string;
  ollamaBaseUrl?: string;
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

  // 3. NEVER guess on legal / work-auth / visa / sponsorship / felony / clearance questions
  if (isLegalOrWorkAuthQuestion(question)) {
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

  // 4. Deterministic profile / CV fields
  const profileAnswer = inferAnswerFromProfile(question, params.profile, params.skills);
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
      params.activeProviderId !== 'ollama' ||
      (params.ollamaBaseUrl ? await isOllamaQuickReachable(params.ollamaBaseUrl) : false);

    if (canTryLlm) {
      try {
        const prompt = [
          `Job: ${params.job.title} at ${params.job.company} (${params.job.location})`,
          `Candidate: ${params.profile.fullName} | ${params.profile.headline}`,
          `Summary: ${params.profile.summary}`,
          `Skills: ${params.skills.map((s) => `${s.name} (${s.years}y)`).join(', ')}`,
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
          `Rule: Answer truthfully using ONLY facts above. Never invent dates, skills, or numbers. If unsure, set confident=false.`,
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
        // Fall through cleanly to needs_human
      }
    }
  }

  // 6. Deterministic fallback for "Why company" when JD/profile is sufficient, OR pause for human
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
