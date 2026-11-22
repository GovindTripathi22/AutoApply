import { z } from 'zod';
import {
  TruthfulnessCheckResultSchema,
  type CandidateProfile,
  type ProjectRecord,
  type SkillRecord,
  type TailoredResumeContent,
  type TruthfulnessCheckResult,
  type TruthfulnessViolation,
} from '@autoapply/shared';
import type { LlmProvider } from '../llm';
import { cleanEducationItem, cleanProjectTitle } from '../vault/resumeParser';

const CLICHE_PHRASES = [
  'i am writing to express my interest',
  'i am writing to apply for',
  'hit the ground running',
  'fast-paced environment',
  'team player',
  'think outside the box',
  'synergy',
  'passion for excellence',
  'to whom it may concern',
];

const LlmTruthfulnessSchema = z.object({
  passed: z.boolean(),
  violations: z
    .array(
      z.object({
        category: z
          .enum(['skill', 'metric', 'employer', 'title', 'date', 'degree', 'cliche'])
          .catch('skill'),
        claim: z.string(),
        reason: z.string(),
      })
    )
    .default([]),
});

function buildGroundTruthCorpus(
  profile: CandidateProfile,
  skills: SkillRecord[],
  projects: ProjectRecord[]
): string {
  const parts: string[] = [
    profile.fullName,
    profile.email,
    profile.phone,
    profile.location,
    profile.headline,
    profile.summary,
    profile.linkedinUrl,
    profile.githubUrl,
    profile.portfolioUrl,
    ...skills.map((s) => `${s.name} ${s.category} ${s.years}`),
    ...profile.experience.flatMap((e) => [
      e.company,
      e.title,
      e.location,
      e.startDate,
      e.endDate,
      ...e.bullets,
    ]),
    ...profile.education.flatMap((ed) => [
      ed.school,
      ed.degree,
      ed.field,
      ed.startDate,
      ed.endDate,
      ed.gpa ?? '',
      ed.coursework ?? '',
    ]),
    ...profile.certifications.flatMap((c) => [c.name, c.issuer, c.date]),
    ...profile.achievements.flatMap((a) => [a.title, a.description, a.date ?? '']),
    ...projects.flatMap((p) => [
      p.title,
      cleanProjectTitle(p.title),
      p.oneLineSummary,
      p.detailedDescription,
      p.problem,
      p.solution,
      p.role,
      p.startDate,
      p.endDate,
      p.githubUrl,
      p.demoUrl,
      ...p.techStackTags,
      ...p.domainTags,
      ...p.metricsImpact,
    ]),
  ];
  return parts.filter(Boolean).join('\n').toLowerCase();
}

function extractMetricTokens(text: string): string[] {
  const matches = text.match(/\b\d+(?:\.\d+)?(?:\s*%|[xMkK+])(?!\w)/g) ?? [];
  return matches.map((m) => m.replace(/\s+/g, '').toLowerCase());
}

/**
 * Rule-based zero-fabrication verifier. Ensures every skill, employer, title,
 * degree, project, date, and quantified metric traces strictly back to the
 * candidate's profile & project vault, and flags cover-letter clichés.
 */
export function runRuleBasedTruthfulnessCheck(params: {
  resume: TailoredResumeContent;
  coverLetterText: string;
  profile: CandidateProfile;
  skills: SkillRecord[];
  projects: ProjectRecord[];
}): TruthfulnessCheckResult {
  const { resume, coverLetterText, profile, skills, projects } = params;
  const violations: TruthfulnessViolation[] = [];
  const corpus = buildGroundTruthCorpus(profile, skills, projects);

  // 1. Employers, titles, dates in experience
  const knownExps = profile.experience.map((e) => ({
    company: e.company.trim().toLowerCase(),
    title: e.title.trim().toLowerCase(),
    start: e.startDate.trim().toLowerCase(),
    end: e.endDate.trim().toLowerCase(),
  }));

  for (const exp of resume.experience) {
    const matched = knownExps.find(
      (k) =>
        k.company === exp.company.trim().toLowerCase() &&
        k.title === exp.title.trim().toLowerCase()
    );
    if (!matched) {
      violations.push({
        category: 'employer',
        claim: `${exp.title} at ${exp.company}`,
        reason: 'Employer or role title does not exist in candidate profile experience.',
      });
    } else {
      if (
        (exp.startDate.trim().toLowerCase() && exp.startDate.trim().toLowerCase() !== matched.start) ||
        (!exp.current &&
          exp.endDate.trim().toLowerCase() &&
          exp.endDate.trim().toLowerCase() !== matched.end)
      ) {
        violations.push({
          category: 'date',
          claim: `${exp.company} (${exp.startDate} - ${exp.current ? 'Present' : exp.endDate})`,
          reason: 'Employment dates do not match candidate profile records.',
        });
      }
    }
  }

  // 2. Education & Degrees (compare cleaned forms so removing "Coursework:" doesn't trigger false positives)
  const eduContext = `${profile.summary} ${profile.headline}`;
  const knownEdu = profile.education.map((ed) => {
    const cleaned = cleanEducationItem(ed, eduContext);
    return {
      rawSchool: ed.school.trim().toLowerCase(),
      cleanSchool: cleaned.school.trim().toLowerCase(),
      rawDegree: ed.degree.trim().toLowerCase(),
      cleanDegree: cleaned.degree.trim().toLowerCase(),
    };
  });
  for (const ed of resume.education) {
    const cleaned = cleanEducationItem(ed, eduContext);
    const sLower = cleaned.school.trim().toLowerCase();
    const dLower = cleaned.degree.trim().toLowerCase();
    const ok = knownEdu.some(
      (k) =>
        (k.cleanSchool === sLower || k.rawSchool === sLower) &&
        (k.cleanDegree === dLower || k.rawDegree === dLower)
    );
    if (!ok) {
      violations.push({
        category: 'degree',
        claim: `${ed.degree} — ${ed.school}`,
        reason: 'Education credential does not exist in candidate profile.',
      });
    }
  }

  // 3. Projects (compare cleaned project titles so stripping "1. " / "GitHub" stays grounded)
  const knownProjects = new Map(projects.map((p) => [p.id, p]));
  for (const proj of resume.projects) {
    const base = knownProjects.get(proj.projectId);
    const projClean = cleanProjectTitle(proj.title).toLowerCase();
    const baseRaw = base?.title.trim().toLowerCase() ?? '';
    const baseClean = base ? cleanProjectTitle(base.title).toLowerCase() : '';
    if (!base || (baseRaw !== projClean && baseClean !== projClean)) {
      violations.push({
        category: 'title',
        claim: proj.title,
        reason: 'Project entry is not traceable to the Project Vault.',
      });
    }
  }

  // 4. Skills allowlist check
  const allowedSkillSet = new Set<string>();
  for (const s of skills) allowedSkillSet.add(s.name.trim().toLowerCase());
  for (const p of projects) {
    for (const t of p.techStackTags) allowedSkillSet.add(t.trim().toLowerCase());
  }

  for (const skill of resume.skills) {
    const lower = skill.trim().toLowerCase();
    if (!lower) continue;
    const inAllowed =
      allowedSkillSet.has(lower) ||
      Array.from(allowedSkillSet).some((a) => a === lower || corpus.includes(lower));
    if (!inAllowed) {
      violations.push({
        category: 'skill',
        claim: skill,
        reason: `Skill "${skill}" is not present in Profile skills, Project Vault stacks, or experience history.`,
      });
    }
  }

  // 5. Quantified metrics check (no invented percentages/multipliers/headcounts)
  const groundMetrics = new Set(extractMetricTokens(corpus));
  const generatedMetricSources = [
    resume.summary,
    ...resume.experience.flatMap((e) => e.bullets),
    ...resume.projects.flatMap((p) => p.bullets),
    coverLetterText,
  ].join('\n');

  for (const metric of extractMetricTokens(generatedMetricSources)) {
    const normalized = metric.replace(/\s+/g, '');
    const numericCore = normalized.replace(/[+%xmk]/gi, '');
    const hasExactMetric = groundMetrics.has(normalized);
    const hasNumericMention =
      numericCore.length > 0 &&
      new RegExp(`\\b${numericCore.replace('.', '\\.')}\\b`).test(corpus);
    if (!hasExactMetric && !hasNumericMention) {
      violations.push({
        category: 'metric',
        claim: metric,
        reason: `Quantified metric "${metric}" does not appear in your Profile or Project Vault metrics.`,
      });
    }
  }

  // 6. Cover letter clichés check
  const clLower = coverLetterText.toLowerCase();
  for (const phrase of CLICHE_PHRASES) {
    if (clLower.includes(phrase)) {
      violations.push({
        category: 'cliche',
        claim: phrase,
        reason: `Cover letter contains generic cliché "${phrase}".`,
      });
    }
  }

  return TruthfulnessCheckResultSchema.parse({
    passed: violations.length === 0,
    violations,
    checkedBy: 'rule-based',
  });
}

/**
 * Combined Rule-Based + Second LLM Pass Truthfulness Guard.
 */
export async function verifyTruthfulness(params: {
  resume: TailoredResumeContent;
  coverLetterText: string;
  profile: CandidateProfile;
  skills: SkillRecord[];
  projects: ProjectRecord[];
  llmProvider?: LlmProvider | null;
}): Promise<TruthfulnessCheckResult> {
  const ruleResult = runRuleBasedTruthfulnessCheck(params);
  if (!ruleResult.passed || !params.llmProvider) {
    return ruleResult;
  }

  try {
    const groundFacts = {
      name: params.profile.fullName,
      skills: params.skills.map((s) => s.name),
      experience: params.profile.experience.map((e) => ({
        company: e.company,
        title: e.title,
        startDate: e.startDate,
        endDate: e.endDate,
        bullets: e.bullets,
      })),
      education: params.profile.education,
      certifications: params.profile.certifications,
      projects: params.projects.map((p) => ({
        title: p.title,
        techStackTags: p.techStackTags,
        metricsImpact: p.metricsImpact,
        oneLineSummary: p.oneLineSummary,
      })),
    };

    const draftSummary = {
      summary: params.resume.summary,
      skills: params.resume.skills,
      experience: params.resume.experience,
      projects: params.resume.projects,
      coverLetterText: params.coverLetterText,
    };

    const prompt = [
      'Audit the tailored resume and cover letter DRAFT strictly against GROUND_TRUTH.',
      'Flag any skill, tool, number/metric, employer, title, degree, or date in DRAFT that does NOT exist in GROUND_TRUTH.',
      'Do NOT flag normal phrasing improvements using the same facts.',
      `GROUND_TRUTH:\n${JSON.stringify(groundFacts)}`,
      `DRAFT:\n${JSON.stringify(draftSummary)}`,
    ].join('\n\n');

    const res = await params.llmProvider.generate(prompt, LlmTruthfulnessSchema, {
      systemInstruction:
        'You are a strict factual compliance auditor. Return valid JSON { "passed": boolean, "violations": [...] }.',
      maxRetries: 1,
    });

    if (res.parsed) {
      const llmAudit = LlmTruthfulnessSchema.parse(res.parsed);
      return {
        passed: llmAudit.passed && llmAudit.violations.length === 0,
        violations: llmAudit.violations,
        checkedBy: `rule-based+llm:${res.provider}`,
      };
    }
  } catch {
    // Keep rule-based result if optional LLM pass is unavailable
  }

  return ruleResult;
}
