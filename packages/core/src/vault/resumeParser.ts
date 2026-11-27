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
  { name: 'Vite', category: 'Framework' },
  { name: 'PostgreSQL', category: 'Database' },
  { name: 'SQLite', category: 'Database' },
  { name: 'MySQL', category: 'Database' },
  { name: 'MongoDB', category: 'Database' },
  { name: 'Redis', category: 'Database' },
  { name: 'Firebase', category: 'Database' },
  { name: 'Prisma', category: 'Database' },
  { name: 'Drizzle', category: 'Database' },
  { name: 'FAISS', category: 'AI / ML' },
  { name: 'Weaviate', category: 'AI / ML' },
  { name: 'GraphQL', category: 'Framework' },
  { name: 'REST APIs', category: 'Framework' },
  { name: 'Webhooks', category: 'Framework' },
  { name: 'Microservices', category: 'Cloud & DevOps' },
  { name: 'Docker', category: 'Cloud & DevOps' },
  { name: 'Kubernetes', category: 'Cloud & DevOps' },
  { name: 'AWS', category: 'Cloud & DevOps' },
  { name: 'GCP', category: 'Cloud & DevOps' },
  { name: 'Azure', category: 'Cloud & DevOps' },
  { name: 'Vercel', category: 'Cloud & DevOps' },
  { name: 'Linux', category: 'Cloud & DevOps' },
  { name: 'CI/CD', category: 'Cloud & DevOps' },
  { name: 'Git', category: 'Tools' },
  { name: 'GitHub', category: 'Tools' },
  { name: 'Playwright', category: 'Tools' },
  { name: 'Electron', category: 'Framework' },
  { name: 'PyTorch', category: 'AI / ML' },
  { name: 'TensorFlow', category: 'AI / ML' },
  { name: 'Scikit-Learn', category: 'AI / ML' },
  { name: 'LangChain', category: 'AI / ML' },
  { name: 'LlamaIndex', category: 'AI / ML' },
  { name: 'MCP', category: 'AI / ML' },
  { name: 'Multi-Agent', category: 'AI / ML' },
  { name: 'Machine Learning', category: 'AI / ML' },
  { name: 'Deep Learning', category: 'AI / ML' },
  { name: 'RAG', category: 'AI / ML' },
  { name: 'LLM', category: 'AI / ML' },
];

export function formatCandidateDisplayName(rawName: string): string {
  const clean = rawName.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  // Convert shouting ALL-CAPS PDF header names (e.g. "GOVIND TRIPATHI") to clean Title Case
  const letters = clean.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 3 && letters === letters.toUpperCase()) {
    return clean
      .split(' ')
      .map((word) => {
        if (!word) return '';
        if (word.length === 1) return word.toUpperCase();
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      })
      .join(' ');
  }
  return clean;
}

export function cleanEducationItem(
  edu: EducationItem,
  contextText = ''
): EducationItem {
  let school = (edu.school ?? '').replace(/\s+/g, ' ').trim();
  let coursework = (edu.coursework ?? '').replace(/\s+/g, ' ').trim();
  let degree = (edu.degree ?? '').replace(/\s+/g, ' ').trim();
  const field = (edu.field ?? '').replace(/\s+/g, ' ').trim();

  // Extract inline "Coursework: ..." accidentally captured inside school name
  const cwMatch = school.match(/\b(?:relevant\s+)?coursework\s*:\s*(.+)$/i);
  if (cwMatch) {
    const extractedCw = cwMatch[1].replace(/[,;.\s]+$/, '').trim();
    if (!coursework && extractedCw) {
      coursework = extractedCw;
    }
    school = school
      .slice(0, cwMatch.index)
      .replace(/[.,;:\-–|\s]+$/, '')
      .trim();
  }

  // Also strip stray degree/GPA text appended to school after a pipe
  school = school.replace(/\|.*$/, '').replace(/[.,;:\s]+$/, '').trim();

  // Upgrade generic "Bachelor" to "B.Tech" when candidate context explicitly states B.Tech
  if (/^bachelor(?:'s)?$/i.test(degree) && /\bB\.?\s?Tech\b/i.test(contextText)) {
    degree = 'B.Tech';
  } else if (/^b\.?\s?tech$/i.test(degree)) {
    degree = 'B.Tech';
  } else if (/^b\.?\s?e\.?$/i.test(degree)) {
    degree = 'B.E.';
  } else if (/^m\.?\s?tech$/i.test(degree)) {
    degree = 'M.Tech';
  }

  // Clean trailing punctuation from coursework
  coursework = coursework.replace(/[,;.\s]+$/, '').trim();

  return {
    ...edu,
    school,
    degree,
    field,
    ...(coursework ? { coursework } : {}),
  };
}

const ACTION_BULLET_START_RE =
  /^(?:shipped|built|designed|implemented|trained|engineered|architected|developed|created|deployed|integrated|optimized|automated|launched|led|crafted|established|reduced|improved|scaled|constructed|maintained|migrated)\b/i;

export function isLikelyTechStackLine(line: string): boolean {
  const s = line.trim();
  if (!s || s.length > 155) return false;
  if (/^[•\-*]/.test(s)) return false;
  if (ACTION_BULLET_START_RE.test(s)) return false;
  if (/^\d+\.\s+/.test(s)) return false;
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3) return false;
  // Most comma-separated chunks are short tech names (<= 4 words), not prose clauses
  const shortParts = parts.filter((p) => p.split(/\s+/).length <= 4 && !/[.;!?]$/.test(p));
  if (shortParts.length / parts.length < 0.7) return false;
  // Must contain at least one recognizable tech signal
  const techSignalRe =
    /\b(python|typescript|javascript|java|c\+\+|react|next\.?js|node\.?js|tailwind|sql|postgres|sqlite|mongo|redis|firebase|docker|kubernetes|aws|gcp|vite|fastapi|django|flask|express|rest\s*apis?|graphql|webhooks?|microservices?|llamaindex|langchain|faiss|weaviate|scikit-learn|pytorch|tensorflow|llm|slm|mcp|rag|ai\s*agents?|multi-agent|gemini|openai|vercel|openstreetmap|web\s*speech\s*api|vector\s*storage)\b/i;
  return techSignalRe.test(s);
}

function isLikelyProjectHeaderLine(line: string, hasCurrentProject: boolean): boolean {
  const s = line.trim();
  if (!s || s.length < 4 || s.length > 115) return false;
  if (/^[•\-*]/.test(s)) return false;
  if (ACTION_BULLET_START_RE.test(s)) return false;
  if (isLikelyTechStackLine(s)) return false;
  // Numbered project title e.g. "1. Voyage - AI Travel Planning Platform GitHub"
  if (/^\d+\.\s+[A-Z]/.test(s)) return true;
  // Continuation fragment starting with lowercase or punctuation is NEVER a project header
  if (/^[a-z,;)\]]/.test(s)) return false;
  // Ends with a period like a normal prose sentence -> not a header
  if (/\.$/.test(s) && s.split(/\s+/).length >= 6) return false;
  // Explicit "Title - Subtitle" / "Title — Subtitle" / "Title | ..." pattern
  if (/^[A-Z][A-Za-z0-9.+&/ ]{1,36}\s+(?:[-–—|])\s+[A-Z]/.test(s)) return true;
  if (!hasCurrentProject && /^[A-Z]/.test(s) && s.split(/\s+/).length <= 12) return true;
  return false;
}

export function cleanProjectTitle(rawTitle: string): string {
  return rawTitle
    .replace(/^[•\-*]\s*/, '')
    .replace(/^\d+\.\s*/, '')
    .replace(/\s+(?:github|live\s*demo|demo|repo|repository|link)\s*$/i, '')
    .replace(/\s*\|\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTechTagsFromLine(line: string): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const add = (t: string) => {
    const clean = t.trim().replace(/[.;]+$/, '');
    if (!clean || clean.length < 2 || clean.length > 36) return;
    if (/^(github|live|demo|link)$/i.test(clean)) return;
    const key = clean.toLowerCase();
    if (key === 'tailwind' && seen.has('tailwind css')) return;
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(clean);
    }
  };

  if (isLikelyTechStackLine(line)) {
    for (const chunk of line.split(',')) {
      add(chunk);
    }
    return tags;
  }

  for (const s of TECH_SKILL_DICTIONARY) {
    if (s.name === 'GitHub') continue; // Don't treat "GitHub" link labels as a tech stack tag
    const escaped = s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(line)) {
      add(s.name);
    }
  }
  return tags;
}

export function parseProjectsFromLines(projLines: string[]): ProjectInput[] {
  const rawBlocks: Array<{
    header: string;
    techStack: string[];
    bullets: string[];
    githubUrl: string;
  }> = [];

  let current: (typeof rawBlocks)[number] | null = null;

  for (const rawLine of projLines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (isLikelyProjectHeaderLine(line, Boolean(current))) {
      if (current) rawBlocks.push(current);
      const gh = line.match(/https?:\/\/github\.com\/[^\s|),]+/i)?.[0] ?? '';
      const headerPart = line.split('|')[0]?.trim() ?? line;
      const pipeTech = line.includes('|') ? extractTechTagsFromLine(line.split('|').slice(1).join(', ')) : [];
      current = {
        header: cleanProjectTitle(headerPart),
        techStack: pipeTech,
        bullets: [],
        githubUrl: gh,
      };
      continue;
    }

    if (!current) {
      current = {
        header: cleanProjectTitle(line),
        techStack: [],
        bullets: [],
        githubUrl: line.match(/https?:\/\/github\.com\/[^\s|),]+/i)?.[0] ?? '',
      };
      continue;
    }

    const gh = line.match(/https?:\/\/github\.com\/[^\s|),]+/i)?.[0];
    if (gh && !current.githubUrl) current.githubUrl = gh;

    // Tech stack line right under the project header (e.g. "Next.js 15, TypeScript, Gemini 2.5 Flash...")
    if (isLikelyTechStackLine(line)) {
      for (const tag of extractTechTagsFromLine(line)) {
        if (!current.techStack.some((t) => t.toLowerCase() === tag.toLowerCase())) {
          current.techStack.push(tag);
        }
      }
      continue;
    }

    const isExplicitBullet = /^[•\-*]/.test(line);
    const cleaned = line.replace(/^[•\-*]\s*/, '').trim();
    if (!cleaned) continue;

    const prevBullet = current.bullets[current.bullets.length - 1];
    const startsNewBullet =
      isExplicitBullet ||
      current.bullets.length === 0 ||
      (ACTION_BULLET_START_RE.test(cleaned) && (!prevBullet || /[.!?]$/.test(prevBullet)));

    const isWrappedContinuation =
      Boolean(prevBullet) &&
      !isExplicitBullet &&
      (!/[.!?]$/.test(prevBullet) || /^[a-z,;)\]]/.test(cleaned));

    if (isWrappedContinuation && !ACTION_BULLET_START_RE.test(cleaned)) {
      const joined = prevBullet.endsWith('-')
        ? `${prevBullet.slice(0, -1)}${cleaned}`
        : `${prevBullet} ${cleaned}`;
      current.bullets[current.bullets.length - 1] = joined.replace(/\s+/g, ' ').trim();
    } else if (startsNewBullet) {
      current.bullets.push(cleaned);
    } else if (prevBullet) {
      current.bullets[current.bullets.length - 1] = `${prevBullet} ${cleaned}`.replace(/\s+/g, ' ').trim();
    } else {
      current.bullets.push(cleaned);
    }

    for (const tag of extractTechTagsFromLine(cleaned)) {
      if (!current.techStack.some((t) => t.toLowerCase() === tag.toLowerCase())) {
        current.techStack.push(tag);
      }
    }
  }

  if (current) rawBlocks.push(current);

  const projects: ProjectInput[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const block = rawBlocks[i];
    const title = cleanProjectTitle(block.header);
    if (!title || title.length < 2) continue;

    const cleanBullets = block.bullets
      .map((b) => b.replace(/\s+/g, ' ').trim())
      .filter((b) => b.length >= 12 && !isLikelyTechStackLine(b));

    const metricsImpact = cleanBullets.filter((b) =>
      /\b\d+(?:\.\d+)?(?:\s*%|\s*ms|\s*s\b|\s*x\b|\+?)\b|\b\d+[- ]?(?:route|stage|tier|tool|dimension|source|transfer|class)/i.test(
        b
      )
    );

    const oneLineSummary = cleanBullets[0] ?? '';
    const detailedDescription = cleanBullets.join('\n');

    projects.push({
      title,
      oneLineSummary,
      detailedDescription,
      problem: '',
      solution: cleanBullets.slice(1).join('\n'),
      techStackTags: block.techStack.slice(0, 10),
      domainTags: [],
      role: '',
      metricsImpact,
      githubUrl: block.githubUrl,
      demoUrl: '',
      startDate: '',
      endDate: '',
      featured: i < 2,
      sourceType: 'resume',
    });
  }

  return projects;
}

/**
 * Detects shattered PDF project rows created by legacy line-by-line parsing
 * (e.g., wrapped sentences or tech-stack lines saved as standalone projects)
 * and reconstructs them cleanly into intact ProjectInput records.
 */
export function reassembleShatteredResumeProjects(
  rows: Array<{
    title: string;
    oneLineSummary: string;
    detailedDescription: string;
    sourceType: string;
  }>
): ProjectInput[] | null {
  const resumeRows = rows.filter((r) => r.sourceType === 'resume');
  if (resumeRows.length < 3) return null;

  const hasLowercaseTitle = resumeRows.some((r) => /^[a-z]/.test(r.title.trim()));
  const hasTechStackTitle = resumeRows.some((r) => isLikelyTechStackLine(r.title.trim()));
  const hasNumberedHeader = resumeRows.some(
    (r) => /^\d+\.\s+[A-Z]/.test(r.title.trim()) || /^\d+\.\s+[A-Z]/.test(r.oneLineSummary.trim())
  );

  if (!hasLowercaseTitle && !hasTechStackTitle && !hasNumberedHeader) {
    return null;
  }

  // Reconstruct the linear sequence of raw lines in original insertion order
  const lines: string[] = [];
  const pushUnique = (line: string) => {
    const clean = line.trim();
    if (!clean) return;
    if (lines[lines.length - 1] === clean) return;
    lines.push(clean);
  };

  for (const row of resumeRows) {
    pushUnique(row.title);
    const bodyLines = (row.detailedDescription || row.oneLineSummary || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const bl of bodyLines) {
      // Legacy parser sometimes concatenated two lines without space or duplicated oneLineSummary
      if (bl === row.title.trim()) continue;
      // Split accidental "Tech StackShipped..." concatenation if present
      const splitConcat = bl.replace(
        /([A-Za-z0-9)])(Shipped|Built|Designed|Implemented|Trained|Engineered|Architected|Developed)\b/g,
        '$1\n$2'
      );
      for (const part of splitConcat.split('\n')) {
        pushUnique(part);
      }
    }
  }

  const rebuilt = parseProjectsFromLines(lines);
  if (rebuilt.length === 0 || rebuilt.length >= resumeRows.length) {
    return null;
  }

  return rebuilt;
}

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

  const rawLinkedinMatch = rawText.match(
    /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_%-]+(?:\/)?/i
  );
  const rawGithubMatch = rawText.match(
    /(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)?/i
  );
  const normalizeWebUrl = (u?: string | null): string => {
    if (!u) return '';
    const cleaned = u.trim().replace(/[),.;]+$/, '');
    if (!cleaned) return '';
    return /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  };
  const linkedinUrl = normalizeWebUrl(rawLinkedinMatch?.[0]);
  const githubUrl = normalizeWebUrl(rawGithubMatch?.[0]);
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
      fullName = formatCandidateDisplayName(clean);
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
        'professional summary',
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
        'key projects',
        'selected projects',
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

  const summaryLines = getSec('summary', 'professional summary', 'objective', 'about');
  const summary = summaryLines.join(' ').replace(/\s+/g, ' ').trim().slice(0, 800);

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

  // Extract headline from header lines — NEVER pick URL/link/contact lines
  const looksLikeUrlOrContactLine = (s: string): boolean =>
    /@|https?:\/\/|(?:www\.)?(?:github|linkedin|gitlab|leetcode|hackerrank|portfolio|vercel|netlify|medium|twitter|x)\.(?:com|io|dev|app|org|in|net)\b|\b[a-z0-9-]+\.(?:com|io|dev|in|org)\/[a-z0-9_-]+/i.test(
      s
    ) || /^\+?\d[\d\s().-]{6,}$/.test(s);

  let headline = '';
  for (const hl of headerLines.slice(1, 6)) {
    if (
      hl.toLowerCase() !== fullName.toLowerCase() &&
      !looksLikeUrlOrContactLine(hl) &&
      hl.length >= 6 &&
      hl.length <= 120
    ) {
      headline = hl;
      break;
    }
  }

  // Detect explicit graduation year anywhere in text (e.g. "graduating May 2027", "Class of 2027", "Expected 2027")
  const explicitGradMatch = rawText.match(
    /\b(?:graduating|graduation|expected|class\s+of|batch\s+of|passing\s+out)\b[^.\n]{0,28}\b(202[4-9]|203[0-2])\b/i
  );
  const explicitGradYear = explicitGradMatch?.[1] ?? '';

  // Education extraction (separating Coursework cleanly from School)
  const eduLines = getSec('education');
  const education: EducationItem[] = [];
  if (eduLines.length > 0) {
    const eduText = eduLines.join('\n');
    const yearMatches = (eduText.match(/\b(20\d{2})\b/g) ?? []).map((y) => Number(y));
    const degreeMatch = eduText.match(
      /\b(B\.?\s?Tech|B\.?\s?E\.?|B\.?\s?S\.?|M\.?\s?Tech|M\.?\s?S\.?|Bachelor(?:'s)?|Master(?:'s)?|BCA|MCA)\b/i
    );
    const fieldMatch = eduText.match(
      /\b(Computer Science(?:\s+and\s+Engineering)?|CS|CSE|Information Technology|IT|Software Engineering|Data Science|AI)\b/i
    );
    const gpaMatch = eduText.match(/\b(?:CGPA|GPA)[:\s]+(\d(?:\.\d{1,2})?(?:\s*\/\s*\d{1,2})?)/i);
    const courseworkMatch = eduText.match(
      /\b(?:relevant\s+)?coursework\s*:\s*([^\n]+(?:\n(?![A-Z][a-z]+:)[^\n]{1,60})?)/i
    );
    const schoolLine =
      eduLines.find(
        (l) => /\b(university|institute|college|iit|nit|iiit|school|academy)\b/i.test(l)
      ) ?? eduLines[0] ?? '';

    const minYear = yearMatches.length > 0 ? String(Math.min(...yearMatches)) : '';
    const maxYear = yearMatches.length > 0 ? String(Math.max(...yearMatches)) : '';
    let endDate = explicitGradYear || maxYear;
    if (explicitGradYear && maxYear && Number(explicitGradYear) > Number(maxYear)) {
      endDate = explicitGradYear;
    }
    const startDate =
      yearMatches.length >= 2
        ? minYear
        : minYear && endDate && minYear !== endDate
          ? minYear
          : '';

    education.push(
      cleanEducationItem(
        {
          id: 'edu-1',
          school: schoolLine,
          degree: degreeMatch?.[0] ?? '',
          field: fieldMatch?.[0] ?? '',
          startDate,
          endDate,
          gpa: gpaMatch?.[1] ?? '',
          coursework: courseworkMatch?.[1]?.replace(/\s+/g, ' ').trim() ?? '',
        },
        rawText
      )
    );
  } else {
    // Scan full text if no dedicated Education heading
    const degreeMatch = rawText.match(/\b(B\.?\s?Tech|B\.?\s?E\.?|B\.?\s?S\.?|M\.?\s?Tech|BCA)\b/i);
    const yearMatches = (rawText.match(/\b(202[3-9]|203[0-2])\b/g) ?? []).map((y) => Number(y));
    const bestEndYear = explicitGradYear || (yearMatches.length > 0 ? String(Math.max(...yearMatches)) : '');
    if (degreeMatch || bestEndYear) {
      education.push(
        cleanEducationItem(
          {
            id: 'edu-1',
            school: '',
            degree: degreeMatch?.[0] ?? '',
            field: /\b(Computer Science|CS|CSE)\b/i.test(rawText) ? 'Computer Science' : '',
            startDate: '',
            endDate: bestEndYear,
          },
          rawText
        )
      );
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

  // Projects extraction (handles numbered headers, tech stack sub-lines, and wrapped PDF bullets)
  const projLines = getSec('projects', 'key projects', 'selected projects', 'academic projects');
  const projects: ProjectInput[] = parseProjectsFromLines(projLines);

  const certLines = getSec('certifications');
  const certifications: CertificationItem[] = certLines.slice(0, 6).map((c, idx) => ({
    id: `cert-${idx + 1}`,
    name: c.replace(/^[•\-*]\s*/, '').trim(),
    issuer: '',
    date: c.match(/\b20\d{2}\b/)?.[0] ?? '',
  }));

  // Derive clean headline if header didn't contain a descriptive one
  if (!headline) {
    const inferredRoles = inferTargetRolesFromText(
      `${summary} ${skillsFound.map((s) => s.name).join(' ')}`,
      isStudentOrFresher
    );
    if (inferredRoles.length > 0) {
      headline = inferredRoles.slice(0, 2).join(' · ');
    }
  }

  return ParsedResumeDraftSchema.parse({
    fullName,
    email,
    phone,
    location,
    headline,
    summary,
    linkedinUrl,
    githubUrl,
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

export function isUrlLikeRole(value: string): boolean {
  const s = value.trim();
  if (!s) return true;
  return (
    /@|https?:\/\/|(?:www\.)?(?:github|linkedin|gitlab|vercel|netlify|portfolio)\.[a-z]{2,}|\b[a-z0-9-]+\.(?:com|io|dev|org|in|net)\/\S+/i.test(
      s
    ) || /^\+?\d[\d\s().-]{6,}$/.test(s)
  );
}

export function inferTargetRolesFromText(corpus: string, isEntryOrStudent = false): string[] {
  const lower = corpus.toLowerCase();
  const roles: string[] = [];
  const addRole = (r: string) => {
    if (!roles.some((x) => x.toLowerCase() === r.toLowerCase())) {
      roles.push(r);
    }
  };

  const hasWebFullStack =
    /\b(full[-\s]?stack|next\.?js|react|node\.?js|express|typescript|javascript|mern)\b/i.test(lower);
  const hasFrontend = /\b(frontend|front[-\s]?end|react|next\.?js|tailwind|html|css|vue|angular)\b/i.test(lower);
  const hasBackend = /\b(backend|back[-\s]?end|node\.?js|fastapi|django|flask|spring|express|postgresql|mongodb|rest\s+api)\b/i.test(lower);
  const hasAiMl = /\b(generative\s+ai|gen\s*ai|llm|rag|langchain|pytorch|tensorflow|machine\s+learning|deep\s+learning|ai\s+engineer|ml\s+engineer)\b/i.test(lower);
  const hasData = /\b(data\s+scientist|data\s+analyst|data\s+engineer|pandas|sql|tableau|power\s+bi)\b/i.test(lower);

  if (isEntryOrStudent) {
    addRole('Software Engineer Intern');
  }
  addRole('Software Engineer');
  if (hasWebFullStack) addRole('Full-Stack Developer');
  if (hasAiMl) addRole('AI Engineer');
  if (hasFrontend && !hasWebFullStack) addRole('Frontend Developer');
  if (hasBackend && !hasWebFullStack) addRole('Backend Engineer');
  if (hasData && !hasWebFullStack && !hasAiMl) addRole('Data Analyst');

  return roles.slice(0, 5);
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
      const det = parseResumeDeterministic(rawText);
      const mergedDraft: ParsedResumeDraft = {
        ...result.parsed,
        fullName: result.parsed.fullName.trim() || det.fullName,
        email: result.parsed.email.trim() || det.email,
        phone: result.parsed.phone.trim() || det.phone,
        location: result.parsed.location.trim() || det.location,
        headline: result.parsed.headline.trim() || det.headline,
        summary: result.parsed.summary.trim() || det.summary,
        linkedinUrl: result.parsed.linkedinUrl.trim() || det.linkedinUrl,
        githubUrl: result.parsed.githubUrl.trim() || det.githubUrl,
        portfolioUrl: result.parsed.portfolioUrl.trim() || det.portfolioUrl,
        skills: result.parsed.skills.length > 0 ? result.parsed.skills : det.skills,
        education: result.parsed.education.length > 0 ? result.parsed.education : det.education,
        experience: result.parsed.experience.length > 0 ? result.parsed.experience : det.experience,
        projects: result.parsed.projects.length > 0 ? result.parsed.projects : det.projects,
        certifications:
          result.parsed.certifications.length > 0 ? result.parsed.certifications : det.certifications,
        achievements:
          result.parsed.achievements.length > 0 ? result.parsed.achievements : det.achievements,
        languages: result.parsed.languages.length > 0 ? result.parsed.languages : det.languages,
      };
      params.logger?.info('resume-import', `Parsed resume "${params.fileName}" via ${result.provider}`, {
        extractedCharacters: rawText.length,
        skillsFound: mergedDraft.skills.length,
        experiencesFound: mergedDraft.experience.length,
        projectsFound: mergedDraft.projects.length,
      });

      return {
        draft: mergedDraft,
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

