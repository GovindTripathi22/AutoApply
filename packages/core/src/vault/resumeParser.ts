import mammoth from 'mammoth';
import { extractText } from 'unpdf';
import {
  ParsedResumeDraftSchema,
  type CertificationItem,
  type EducationItem,
  type ExperienceItem,
  type ParsedResumeDraft,
  type ProjectInput,
  type SkillCategory,
} from '@autoapply/shared';
import type { LlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';

const TECH_SKILL_DICTIONARY: Array<{ name: string; category: SkillCategory }> = [
  { name: 'TypeScript', category: 'Language' },
  { name: 'JavaScript', category: 'Language' },
  { name: 'Python', category: 'Language' },
  { name: 'Java', category: 'Language' },
  { name: 'C++', category: 'Language' },
  { name: 'C#', category: 'Language' },
  { name: 'Go', category: 'Language' },
  { name: 'Rust', category: 'Language' },
  { name: 'SQL', category: 'Database' },
  { name: 'HTML', category: 'Language' },
  { name: 'CSS', category: 'Language' },
  { name: 'React', category: 'Framework' },
  { name: 'Next.js', category: 'Framework' },
  { name: 'Node.js', category: 'Framework' },
  { name: 'Express', category: 'Framework' },
  { name: 'FastAPI', category: 'Framework' },
  { name: 'Django', category: 'Framework' },
  { name: 'Flask', category: 'Framework' },
  { name: 'Spring Boot', category: 'Framework' },
  { name: 'Tailwind CSS', category: 'Framework' },
  { name: 'Tailwind', category: 'Framework' },
  { name: 'PostgreSQL', category: 'Database' },
  { name: 'SQLite', category: 'Database' },
  { name: 'MySQL', category: 'Database' },
  { name: 'MongoDB', category: 'Database' },
  { name: 'Redis', category: 'Database' },
  { name: 'Prisma', category: 'Database' },
  { name: 'Drizzle', category: 'Database' },
  { name: 'GraphQL', category: 'Framework' },
  { name: 'REST API', category: 'Framework' },
  { name: 'Docker', category: 'Cloud & DevOps' },
  { name: 'Kubernetes', category: 'Cloud & DevOps' },
  { name: 'AWS', category: 'Cloud & DevOps' },
  { name: 'GCP', category: 'Cloud & DevOps' },
  { name: 'Azure', category: 'Cloud & DevOps' },
  { name: 'Linux', category: 'Cloud & DevOps' },
  { name: 'CI/CD', category: 'Cloud & DevOps' },
  { name: 'Git', category: 'Tools' },
  { name: 'GitHub', category: 'Tools' },
  { name: 'Playwright', category: 'Tools' },
  { name: 'Electron', category: 'Framework' },
  { name: 'PyTorch', category: 'AI / ML' },
  { name: 'TensorFlow', category: 'AI / ML' },
  { name: 'LangChain', category: 'AI / ML' },
  { name: 'Machine Learning', category: 'AI / ML' },
  { name: 'Deep Learning', category: 'AI / ML' },
  { name: 'RAG', category: 'AI / ML' },
  { name: 'LLM', category: 'AI / ML' },
];

export function parseResumeDeterministic(rawText: string): ParsedResumeDraft {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const email =
    rawText.match(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/)?.[0] ?? '';
  const phone =
    rawText.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4}/)?.[0]?.trim() ??
    '';

  const linkedinMatch = rawText.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s|),]+/i);
  const githubMatch = rawText.match(/https?:\/\/(?:www\.)?github\.com\/[a-zA-Z0-9_-]+(?:\/[^\s|),]+)?/i);
  const allUrls = rawText.match(/https?:\/\/[^\s|),]+/gi) ?? [];
  const portfolioUrl =
    allUrls.find(
      (u) =>
        !/linkedin\.com/i.test(u) &&
        !/github\.com/i.test(u) &&
        !/mailto:/i.test(u)
    ) ?? '';

  // Infer fullName from first short clean line that isn't email/url/section heading
  const sectionHeadingRegex =
    /^(summary|objective|skills|technical skills|education|experience|work experience|projects|certifications|achievements|languages)$/i;
  let fullName = '';
  for (const line of lines.slice(0, 6)) {
    const clean = line.split('|')[0]?.trim() ?? line;
    if (
      clean &&
      !clean.includes('@') &&
      !/https?:\/\//i.test(clean) &&
      !sectionHeadingRegex.test(clean) &&
      clean.length >= 2 &&
      clean.length <= 60 &&
      !/^\+?\d/.test(clean)
    ) {
      fullName = clean;
      break;
    }
  }

  // Split sections by common headings
  const sections = new Map<string, string[]>();
  let currentSection = 'header';
  sections.set(currentSection, []);

  for (const line of lines) {
    const normalized = line.replace(/[:\-–_]/g, '').trim().toLowerCase();
    if (
      [
        'summary',
        'objective',
        'about',
        'skills',
        'technical skills',
        'core competencies',
        'education',
        'experience',
        'work experience',
        'internships',
        'projects',
        'academic projects',
        'certifications',
        'achievements',
        'languages',
      ].includes(normalized) &&
      line.length <= 40
    ) {
      currentSection = normalized;
      if (!sections.has(currentSection)) sections.set(currentSection, []);
    } else {
      sections.get(currentSection)?.push(line);
    }
  }

  const getSec = (...names: string[]) =>
    names.flatMap((n) => sections.get(n) ?? []);

  const summaryLines = getSec('summary', 'objective', 'about');
  const summary = summaryLines.join(' ').slice(0, 800);

  // Extract location from header lines if present
  const headerLines = getSec('header');
  let location = '';
  for (const hl of headerLines.slice(0, 5)) {
    const locMatch = hl.match(
      /\b(India|Remote|Bengaluru|Bangalore|Delhi|New Delhi|Noida|Gurugram|Mumbai|Hyderabad|Pune|Chennai|Kolkata|San Francisco|New York|Austin|Seattle|London)\b(?:,\s*[A-Za-z\s]+)?/i
    );
    if (locMatch) {
      location = locMatch[0].trim();
      break;
    }
  }

  // Extract headline from header line 2 if descriptive
  let headline = '';
  for (const hl of headerLines.slice(1, 5)) {
    if (
      hl !== fullName &&
      !hl.includes('@') &&
      !/https?:\/\//i.test(hl) &&
      !/^\+?\d{7,}/.test(hl) &&
      hl.length >= 6 &&
      hl.length <= 120
    ) {
      headline = hl;
      break;
    }
  }

  // Education extraction
  const eduLines = getSec('education');
  const education: EducationItem[] = [];
  if (eduLines.length > 0) {
    const eduText = eduLines.join('\n');
    const yearMatches = eduText.match(/\b(20\d{2})\b/g) ?? [];
    const degreeMatch = eduText.match(
      /\b(B\.?\s?Tech|B\.?\s?E\.?|B\.?\s?S\.?|M\.?\s?Tech|M\.?\s?S\.?|Bachelor(?:'s)?|Master(?:'s)?|BCA|MCA)\b/i
    );
    const fieldMatch = eduText.match(
      /\b(Computer Science(?:\s+and\s+Engineering)?|CS|CSE|Information Technology|IT|Software Engineering|Data Science|AI)\b/i
    );
    const gpaMatch = eduText.match(/\b(?:CGPA|GPA)[:\s]+(\d(?:\.\d{1,2})?(?:\s*\/\s*\d{1,2})?)/i);
    const schoolLine =
      eduLines.find(
        (l) => /\b(university|institute|college|iit|nit|iiit|school|academy)\b/i.test(l)
      ) ?? eduLines[0] ?? '';

    education.push({
      id: 'edu-1',
      school: schoolLine.replace(/\|.*$/, '').trim(),
      degree: degreeMatch?.[0] ?? '',
      field: fieldMatch?.[0] ?? '',
      startDate: yearMatches.length >= 2 ? (yearMatches[0] ?? '') : '',
      endDate:
        yearMatches.length >= 2
          ? (yearMatches[yearMatches.length - 1] ?? '')
          : yearMatches[0] ?? '',
      gpa: gpaMatch?.[1] ?? '',
    });
  } else {
    // Scan full text if no dedicated Education heading
    const degreeMatch = rawText.match(/\b(B\.?\s?Tech|B\.?\s?E\.?|B\.?\s?S\.?|M\.?\s?Tech|BCA)\b/i);
    const yearMatch = rawText.match(/\b(202[4-9]|2030)\b/);
    if (degreeMatch || yearMatch) {
      education.push({
        id: 'edu-1',
        school: '',
        degree: degreeMatch?.[0] ?? '',
        field: /\b(Computer Science|CS|CSE)\b/i.test(rawText) ? 'Computer Science' : '',
        startDate: '',
        endDate: yearMatch?.[0] ?? '',
      });
    }
  }

  // Skills extraction (strictly terms actually written in rawText)
  const skillsFound: Array<{ name: string; category: SkillCategory; years: number }> = [];
  const seenSkill = new Set<string>();
  const isStudentOrFresher =
    /\b(fresher|student|202[6-9]|b\.?tech|undergrad|intern)\b/i.test(rawText) &&
    getSec('experience', 'work experience').length === 0;

  for (const item of TECH_SKILL_DICTIONARY) {
    const escaped = item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    if (regex.test(rawText) && !seenSkill.has(item.name.toLowerCase())) {
      seenSkill.add(item.name.toLowerCase());
      skillsFound.push({
        name: item.name,
        category: item.category,
        years: isStudentOrFresher ? 0 : 1,
      });
    }
  }

  // Experience extraction
  const expLines = getSec('experience', 'work experience', 'internships');
  const experience: ExperienceItem[] = [];
  if (expLines.length > 0 && !/^(none|fresher|no prior)/i.test(expLines[0] ?? '')) {
    let current: ExperienceItem | null = null;
    for (const line of expLines) {
      if (/^[•\-*]/.test(line)) {
        if (current) current.bullets.push(line.replace(/^[•\-*]\s*/, '').trim());
      } else if (line.includes('|') || line.includes('—') || line.includes(' at ')) {
        if (current) experience.push(current);
        const parts = line.split(/\||—| at /i).map((p) => p.trim());
        current = {
          id: `exp-${experience.length + 1}`,
          title: parts[0] ?? line,
          company: parts[1] ?? '',
          location: parts[2] ?? '',
          startDate: '',
          endDate: '',
          current: /present|current/i.test(line),
          bullets: [],
        };
      } else if (current) {
        current.bullets.push(line);
      }
    }
    if (current) experience.push(current);
  }

  // Projects extraction
  const projLines = getSec('projects', 'academic projects');
  const projects: ProjectInput[] = [];
  let currentProj: ProjectInput | null = null;
  for (const line of projLines) {
    const isBullet = /^[•\-*]/.test(line);
    if (!isBullet && line.length <= 100 && (!currentProj || currentProj.oneLineSummary || currentProj.detailedDescription)) {
      if (currentProj) projects.push(currentProj);
      const titleClean = line.split('|')[0]?.replace(/^[•\-*]\s*/, '').trim() ?? line;
      const techTags = TECH_SKILL_DICTIONARY
        .filter((s) => new RegExp(`(?:^|[^a-z0-9])${s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`, 'i').test(line))
        .map((s) => s.name);
      const gh = line.match(/https?:\/\/github\.com\/[^\s|),]+/i)?.[0] ?? '';
      currentProj = {
        title: titleClean,
        oneLineSummary: '',
        detailedDescription: '',
        problem: '',
        solution: '',
        techStackTags: techTags,
        domainTags: [],
        role: 'Developer',
        metricsImpact: [],
        githubUrl: gh,
        demoUrl: '',
        startDate: '',
        endDate: '',
        featured: projects.length === 0,
        sourceType: 'resume',
      };
    } else if (currentProj) {
      const cleanLine = line.replace(/^[•\-*]\s*/, '').trim();
      if (!currentProj.oneLineSummary) {
        currentProj.oneLineSummary = cleanLine.slice(0, 180);
      }
      currentProj.detailedDescription = currentProj.detailedDescription
        ? `${currentProj.detailedDescription}\n${cleanLine}`
        : cleanLine;
      if (/\d+%|\d+ms|\d+x|\d+\+?\s*(users|requests|ms)/i.test(cleanLine)) {
        currentProj.metricsImpact.push(cleanLine);
      }
      for (const s of TECH_SKILL_DICTIONARY) {
        const escaped = s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (
          new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(cleanLine) &&
          !currentProj.techStackTags.includes(s.name)
        ) {
          currentProj.techStackTags.push(s.name);
        }
      }
    }
  }
  if (currentProj) projects.push(currentProj);

  const certLines = getSec('certifications');
  const certifications: CertificationItem[] = certLines.slice(0, 6).map((c, idx) => ({
    id: `cert-${idx + 1}`,
    name: c.replace(/^[•\-*]\s*/, '').trim(),
    issuer: '',
    date: c.match(/\b20\d{2}\b/)?.[0] ?? '',
  }));

  return ParsedResumeDraftSchema.parse({
    fullName,
    email,
    phone,
    location,
    headline,
    summary,
    linkedinUrl: linkedinMatch?.[0] ?? '',
    githubUrl: githubMatch?.[0] ?? '',
    portfolioUrl,
    skills: skillsFound,
    education,
    experience,
    certifications,
    achievements: [],
    languages: [],
    projects,
  });
}

export async function extractResumeText(params: {
  fileName: string;
  mimeType?: string;
  buffer: Buffer;
}): Promise<string> {
  const lowerName = params.fileName.toLowerCase();
  const mime = (params.mimeType ?? '').toLowerCase();

  if (lowerName.endsWith('.pdf') || mime.includes('pdf')) {
    const result = await extractText(new Uint8Array(params.buffer), { mergePages: true });
    const text = Array.isArray(result.text) ? result.text.join('\n') : String(result.text ?? '');
    return text.trim();
  }

  if (
    lowerName.endsWith('.docx') ||
    mime.includes('wordprocessingml.document')
  ) {
    const result = await mammoth.extractRawText({ buffer: params.buffer });
    return (result.value ?? '').trim();
  }

  if (lowerName.endsWith('.txt') || lowerName.endsWith('.md') || mime.startsWith('text/')) {
    return params.buffer.toString('utf8').trim();
  }

  throw new Error(
    `Unsupported resume format "${params.fileName}". Upload a .pdf, .docx, .txt, or .md file.`
  );
}

export async function parseResumeWithLlm(params: {
  fileName: string;
  mimeType?: string;
  base64Content: string;
  provider: LlmProvider;
  logger?: StructuredLogger;
}): Promise<{
  draft: ParsedResumeDraft;
  extractedCharacters: number;
  providerUsed: string;
}> {
  const buffer = Buffer.from(params.base64Content, 'base64');
  const rawText = await extractResumeText({
    fileName: params.fileName,
    mimeType: params.mimeType,
    buffer,
  });

  if (!rawText || rawText.length < 20) {
    throw new Error('Could not extract readable text from the uploaded resume file.');
  }

  const clippedText = rawText.slice(0, 16_000);
  const prompt = `Extract structured candidate profile data from the resume text below.
CRITICAL RULES:
- Extract ONLY facts explicitly stated in the resume text.
- NEVER fabricate skills, employers, degrees, dates, GPAs, or metrics.
- If a field is not present, return an empty string "" or empty array [].
- For skills, map category to one of: "Language", "Framework", "Database", "Cloud & DevOps", "AI / ML", "Tools", "Soft Skill", "Other", and estimate years as a number only if stated or inferable from explicit role dates (otherwise 1).
- For projects, set sourceType to "resume" and include only metrics/impact explicitly written in the text.

Return a single JSON object matching this shape:
{
  "fullName": string,
  "email": string,
  "phone": string,
  "location": string,
  "headline": string,
  "summary": string,
  "linkedinUrl": string,
  "githubUrl": string,
  "portfolioUrl": string,
  "skills": [{ "name": string, "category": string, "years": number }],
  "education": [{ "id": string, "school": string, "degree": string, "field": string, "startDate": string, "endDate": string, "gpa": string }],
  "experience": [{ "id": string, "company": string, "title": string, "location": string, "startDate": string, "endDate": string, "current": boolean, "bullets": string[] }],
  "certifications": [{ "id": string, "name": string, "issuer": string, "date": string, "url": string }],
  "achievements": [{ "id": string, "title": string, "description": string, "date": string }],
  "languages": [{ "id": string, "name": string, "proficiency": string }],
  "projects": [{ "title": string, "oneLineSummary": string, "detailedDescription": string, "problem": string, "solution": string, "techStackTags": string[], "domainTags": string[], "role": string, "metricsImpact": string[], "githubUrl": string, "demoUrl": string, "startDate": string, "endDate": string, "featured": false, "sourceType": "resume" }]
}

RESUME TEXT:
${clippedText}`;

  try {
    const result = await params.provider.generate(prompt, ParsedResumeDraftSchema, {
      systemInstruction:
        'You are a strict, zero-fabrication resume parser. Output valid JSON only.',
    });

    if (result.parsed) {
      params.logger?.info('resume-import', `Parsed resume "${params.fileName}" via ${result.provider}`, {
        extractedCharacters: rawText.length,
        skillsFound: result.parsed.skills.length,
        experiencesFound: result.parsed.experience.length,
        projectsFound: result.parsed.projects.length,
      });

      return {
        draft: result.parsed,
        extractedCharacters: rawText.length,
        providerUsed: `${result.provider} (${result.model})`,
      };
    }
  } catch (err) {
    params.logger?.warn(
      'resume-import',
      `Active AI provider unavailable for "${params.fileName}", using deterministic local resume parser`,
      { error: err instanceof Error ? err.message : String(err) }
    );
  }

  const fallbackDraft = parseResumeDeterministic(rawText);
  params.logger?.info('resume-import', `Parsed resume "${params.fileName}" via local-parser`, {
    extractedCharacters: rawText.length,
    skillsFound: fallbackDraft.skills.length,
    experiencesFound: fallbackDraft.experience.length,
    projectsFound: fallbackDraft.projects.length,
  });

  return {
    draft: fallbackDraft,
    extractedCharacters: rawText.length,
    providerUsed: 'local-parser',
  };
}

