import type {
  AtsScoreReport,
  ExtractedJobRequirements,
  TailoredResumeContent,
} from '@autoapply/shared';

const SYNONYM_GROUPS: string[][] = [
  ['typescript', 'ts'],
  ['javascript', 'js', 'ecmascript'],
  ['node.js', 'nodejs', 'node'],
  ['react', 'react.js', 'reactjs'],
  ['next.js', 'nextjs'],
  ['postgresql', 'postgres', 'psql'],
  ['kubernetes', 'k8s'],
  ['amazon web services', 'aws'],
  ['google cloud platform', 'gcp', 'google cloud'],
  ['ci/cd', 'cicd', 'continuous integration', 'github actions'],
  ['machine learning', 'ml'],
  ['artificial intelligence', 'ai', 'llm', 'large language models'],
  ['retrieval augmented generation', 'rag'],
  ['docker', 'containers', 'containerization'],
  ['sqlite', 'better-sqlite3'],
  ['rest', 'restful', 'rest api'],
  ['graphql', 'gql'],
  ['playwright', 'browser automation', 'e2e testing'],
  ['python', 'py'],
  ['golang', 'go'],
  ['sql', 'mysql', 'postgresql', 'sqlite', 'databases'],
  ['git', 'github', 'version control'],
  ['c++', 'cpp'],
  ['frontend', 'front-end', 'ui', 'react', 'web development'],
  ['backend', 'back-end', 'server-side', 'api', 'apis'],
  ['full-stack', 'fullstack', 'full stack'],
  ['software engineering', 'software development', 'software engineer'],
  ['testing', 'unit testing', 'automated testing', 'vitest', 'jest'],
];

const SYNONYM_LOOKUP = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
  for (const term of group) {
    SYNONYM_LOOKUP.set(term, group);
  }
}

export function stemToken(token: string): string {
  const lower = token.toLowerCase().replace(/[^a-z0-9+#.]/g, '');
  if (lower.length <= 3) return lower;
  return lower
    .replace(/(?:ing|ed|ers|er|ies|ied|es|s|ment|tion|ization)$/, '')
    .replace(/(?:ly)$/, '');
}

function normalizePhrase(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function expandTermVariants(term: string): string[] {
  const lower = normalizePhrase(term);
  const variants = new Set<string>([lower, stemToken(lower)]);
  const synGroup = SYNONYM_LOOKUP.get(lower);
  if (synGroup) {
    for (const s of synGroup) {
      variants.add(s);
      variants.add(stemToken(s));
    }
  }
  return Array.from(variants).filter(Boolean);
}

export function parseAtsSectionsFromText(text: string): string[] {
  const headings = [
    { name: 'Summary', re: /(?:^|\n)\s*(?:summary|professional summary|profile)\s*(?:\n|:|$)/im },
    { name: 'Skills', re: /(?:^|\n)\s*(?:skills|technical skills|core competencies)\s*(?:\n|:|$)/im },
    { name: 'Experience', re: /(?:^|\n)\s*(?:experience|work experience|employment)\s*(?:\n|:|$)/im },
    { name: 'Projects', re: /(?:^|\n)\s*(?:projects|selected projects|key projects)\s*(?:\n|:|$)/im },
    { name: 'Education', re: /(?:^|\n)\s*(?:education|academic background)\s*(?:\n|:|$)/im },
    { name: 'Certifications', re: /(?:^|\n)\s*(?:certifications|licenses)\s*(?:\n|:|$)/im },
  ];

  const found: Array<{ name: string; index: number }> = [];
  for (const h of headings) {
    const m = h.re.exec(text);
    if (m) {
      found.push({ name: h.name, index: m.index });
    }
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.name);
}

/**
 * Local deterministic ATS Scorer (0-100):
 * - Keyword coverage (exact + stemmed + synonym map)
 * - Section presence
 * - Date format consistency
 * - Parseability & reading order from extracted PDF text
 * - Page length limit (1 page default, 2 max for 8+ years)
 * - Contact info detection
 * - Keyword-stuffing penalty
 */
export function scoreResumeForAts(params: {
  resumeContent: TailoredResumeContent;
  extractedPdfText: string;
  pageCount: number;
  candidateYears: number;
  requirements: ExtractedJobRequirements;
}): AtsScoreReport {
  const { resumeContent, extractedPdfText, pageCount, candidateYears, requirements } = params;
  const textCorpus = extractedPdfText.trim();
  const corpusLower = textCorpus.toLowerCase();
  const stemmedTokens = corpusLower
    .replace(/[^a-z0-9+#.\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(stemToken);
  const stemmedSet = new Set(stemmedTokens);

  // 1. Keyword coverage (must-have weighted 2x over nice-to-have/keywords)
  const mustHave = requirements.mustHaveSkills;
  const secondary = Array.from(
    new Set([...requirements.niceToHaveSkills, ...requirements.keywords])
  ).filter((k) => !mustHave.some((m) => m.toLowerCase() === k.toLowerCase()));

  const matchedKeywords: string[] = [];
  const missingKeywords: string[] = [];
  let earnedWeight = 0;
  let totalWeight = 0;

  const matchesTerm = (term: string): boolean => {
    const variants = expandTermVariants(term);
    for (const v of variants) {
      if (v.length >= 2 && corpusLower.includes(v)) return true;
      if (v.length >= 3 && stemmedSet.has(stemToken(v))) return true;
    }
    return false;
  };

  for (const kw of mustHave) {
    totalWeight += 2;
    if (matchesTerm(kw)) {
      earnedWeight += 2;
      matchedKeywords.push(kw);
    } else {
      missingKeywords.push(kw);
    }
  }

  for (const kw of secondary.slice(0, 12)) {
    totalWeight += 1;
    if (matchesTerm(kw)) {
      earnedWeight += 1;
      matchedKeywords.push(kw);
    } else {
      missingKeywords.push(kw);
    }
  }

  const keywordCoverage =
    totalWeight === 0 ? 90 : Math.min(100, Math.round((earnedWeight / totalWeight) * 100));

  // 2. Section presence & re-parsing (students/freshers with projects do not require a formal Experience section)
  const parsedSections = parseAtsSectionsFromText(textCorpus);
  const requiredSections =
    resumeContent.experience.length === 0 && resumeContent.projects.length > 0
      ? ['Summary', 'Skills', 'Projects', 'Education']
      : ['Summary', 'Skills', 'Experience', 'Projects', 'Education'];
  const presentRequired = requiredSections.filter((s) => parsedSections.includes(s));
  const sectionPresence = Math.round((presentRequired.length / requiredSections.length) * 100);

  // 3. Date format consistency
  const dateStrings: string[] = [];
  for (const exp of resumeContent.experience) {
    if (exp.startDate) dateStrings.push(exp.startDate.trim());
    if (exp.endDate && !exp.current) dateStrings.push(exp.endDate.trim());
  }
  for (const proj of resumeContent.projects) {
    if (proj.startDate) dateStrings.push(proj.startDate.trim());
    if (proj.endDate) dateStrings.push(proj.endDate.trim());
  }
  for (const edu of resumeContent.education) {
    if (edu.startDate) dateStrings.push(edu.startDate.trim());
    if (edu.endDate) dateStrings.push(edu.endDate.trim());
  }

  let dateConsistency = 100;
  if (dateStrings.length >= 2) {
    const formats = dateStrings.map((d) => {
      if (/^\d{4}$/.test(d)) return 'YYYY';
      if (/^\d{4}-\d{2}$/.test(d)) return 'YYYY-MM';
      if (/^[A-Za-z]{3,9}\s+\d{4}$/.test(d)) return 'MMM_YYYY';
      if (/^\d{2}\/\d{4}$/.test(d)) return 'MM_YYYY';
      return 'OTHER';
    });
    const counts = new Map<string, number>();
    for (const f of formats) counts.set(f, (counts.get(f) ?? 0) + 1);
    const maxCount = Math.max(...counts.values());
    const validFormats = formats.filter((f) => f !== 'OTHER').length;
    dateConsistency = Math.round(
      ((maxCount / formats.length) * 0.65 + (validFormats / formats.length) * 0.35) * 100
    );
  }

  // 4. Parseability & reading order
  let parseability = 0;
  if (textCorpus.length >= 200) parseability += 40;
  if (parsedSections.length >= 4) parseability += 30;
  const summaryIdx = parsedSections.indexOf('Summary');
  const skillsIdx = parsedSections.indexOf('Skills');
  const eduIdx = parsedSections.indexOf('Education');
  if (summaryIdx !== -1 && (eduIdx === -1 || summaryIdx < eduIdx)) parseability += 15;
  if (skillsIdx !== -1 && (eduIdx === -1 || skillsIdx < eduIdx)) parseability += 15;
  parseability = Math.min(100, parseability);

  // 5. Length fit
  const allowedPages = candidateYears >= 8 ? 2 : 1;
  const wordCount = textCorpus.split(/\s+/).filter(Boolean).length;
  let lengthFit = 100;
  if (pageCount > allowedPages) {
    lengthFit = Math.max(35, 100 - (pageCount - allowedPages) * 40);
  } else if (wordCount < 140) {
    lengthFit = 60;
  }

  // 6. Contact detection
  let contactHits = 0;
  if (resumeContent.fullName && corpusLower.includes(resumeContent.fullName.toLowerCase())) {
    contactHits++;
  }
  if (resumeContent.email && corpusLower.includes(resumeContent.email.toLowerCase())) {
    contactHits++;
  }
  if (
    (resumeContent.phone && textCorpus.includes(resumeContent.phone)) ||
    (resumeContent.location && corpusLower.includes(resumeContent.location.toLowerCase())) ||
    resumeContent.links.some((l) => {
      const lower = l.toLowerCase();
      const stripped = lower.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/+$/, '');
      return corpusLower.includes(lower) || (stripped.length >= 6 && corpusLower.includes(stripped));
    })
  ) {
    contactHits++;
  }
  const contactDetection = Math.round((contactHits / 3) * 100);

  // 7. Keyword-stuffing penalty
  const termCounts = new Map<string, number>();
  for (const kw of [...mustHave, ...secondary]) {
    const lower = kw.toLowerCase();
    const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matches = corpusLower.match(new RegExp(`\\b${escaped}\\b`, 'g'));
    if (matches && matches.length > 0) {
      termCounts.set(kw, matches.length);
    }
  }
  let stuffingPenalty = 0;
  const stuffedTerms: string[] = [];
  for (const [kw, count] of termCounts.entries()) {
    const ratio = wordCount > 0 ? count / wordCount : 0;
    if (count >= 12 || ratio > 0.085) {
      stuffingPenalty += 6;
      stuffedTerms.push(`${kw} (${count}x)`);
    }
  }
  stuffingPenalty = Math.min(25, stuffingPenalty);

  const rawScore =
    keywordCoverage * 0.42 +
    sectionPresence * 0.16 +
    parseability * 0.16 +
    lengthFit * 0.12 +
    dateConsistency * 0.07 +
    contactDetection * 0.07 -
    stuffingPenalty;

  const score = Math.min(100, Math.max(0, Math.round(rawScore)));

  const fixes: string[] = [];
  if (missingKeywords.length > 0) {
    fixes.push(
      `Add truthful references to missing JD keywords (${missingKeywords.slice(0, 6).join(', ')}) only where backed by your vault.`
    );
  }
  if (presentRequired.length < requiredSections.length) {
    const missingSecs = requiredSections.filter((s) => !presentRequired.includes(s));
    fixes.push(`Ensure standard ATS headings are populated: ${missingSecs.join(', ')}.`);
  }
  if (pageCount > allowedPages) {
    fixes.push(
      `Condense content from ${pageCount} pages down to ${allowedPages} page(s) (tighten summary and trim secondary bullets).`
    );
  }
  if (dateConsistency < 85) {
    fixes.push('Standardize date formats across Experience, Projects, and Education (e.g., YYYY-MM or YYYY).');
  }
  if (contactDetection < 100) {
    fixes.push('Ensure full name, email, and location/links appear cleanly in the top header.');
  }
  if (stuffedTerms.length > 0) {
    fixes.push(`Reduce repetitive keyword density for: ${stuffedTerms.join(', ')}.`);
  }

  return {
    score,
    breakdown: {
      keywordCoverage,
      sectionPresence,
      dateConsistency,
      parseability,
      lengthFit,
      contactDetection,
      stuffingPenalty,
    },
    matchedKeywords,
    missingKeywords,
    parsedSections,
    pageCount,
    allowedPages,
    extractedTextPreview: textCorpus.slice(0, 1200),
    fixes,
  };
}
