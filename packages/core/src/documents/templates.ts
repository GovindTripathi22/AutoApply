import type { ResumeTemplateId, TailoredResumeContent } from '@autoapply/shared';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface TemplateTheme {
  fontFamily: string;
  bodyFontSize: string;
  lineHeight: string;
  nameSize: string;
  headerAlign: 'center' | 'left';
  accentColor: string;
  headingBorder: string;
  sectionGap: string;
  entryGap: string;
  bulletGap: string;
}

const TEMPLATE_STYLES: Record<ResumeTemplateId, TemplateTheme> = {
  'classic-ats': {
    fontFamily: 'Georgia, "Cambria", "Times New Roman", Times, serif',
    bodyFontSize: '9.7pt',
    lineHeight: '1.35',
    nameSize: '20pt',
    headerAlign: 'center',
    accentColor: '#0f172a',
    headingBorder: '1.25px solid #0f172a',
    sectionGap: '10px',
    entryGap: '7.5px',
    bulletGap: '2.2px',
  },
  'modern-ats': {
    fontFamily: '"Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif',
    bodyFontSize: '9.5pt',
    lineHeight: '1.37',
    nameSize: '20pt',
    headerAlign: 'left',
    accentColor: '#1e3a8a',
    headingBorder: '1.5px solid #1e3a8a',
    sectionGap: '10.5px',
    entryGap: '7.5px',
    bulletGap: '2.2px',
  },
  'compact-ats': {
    fontFamily: '"Calibri", "Helvetica Neue", Arial, sans-serif',
    bodyFontSize: '9.1pt',
    lineHeight: '1.27',
    nameSize: '17.5pt',
    headerAlign: 'center',
    accentColor: '#111827',
    headingBorder: '1px solid #334155',
    sectionGap: '7.5px',
    entryGap: '5.5px',
    bulletGap: '1.6px',
  },
};

/**
 * Pure typographic emphasis: subtly bolds verified numerical scale/latency/impact phrases
 * inside already-escaped bullet copy without changing a single word (100% zero fabrication).
 */
export function highlightBulletImpactHtml(rawText: string): string {
  const escaped = escapeHtml(rawText);
  return escaped.replace(
    /(\bunder\s+\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds)\b|\b\d+(?:\.\d+)?%|\b\d+(?:[.,]\d+)?\+?\s*(?:production\s+routes?|routes?|sources?|tools?|stages?|tiers?|users?|requests?(?:\/min|\/sec)?|queries(?:\/min|\/sec)?|microservices?|endpoints?|models?|ms|x)\b|\b\d+[-–](?:stage|tier|tool|dimension|class|step)\b|\bN-1\s+transfers?\b|\$\d+(?:\.\d+)?[kKmMbB]?\+?)/gi,
    '<strong class="metric">$1</strong>'
  );
}

function formatDateRange(start: string, end: string, current?: boolean): string {
  const s = start.trim();
  const e = current ? 'Present' : end.trim();
  if (s && e) return `${s} – ${e}`;
  return s || e || '';
}

function formatLinkDisplay(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\/(?:www\.)?/i, '')
    .replace(/\/+$/, '');
}

export interface GroupedSkillRow {
  label: string;
  items: string[];
}

const LANGUAGE_RE =
  /^(?:python|typescript|javascript|java|c\+\+|c#|c|go|golang|rust|sql|html|css|bash|shell|kotlin|swift|ruby|php|r|scala)$/i;
const FRAMEWORK_RE =
  /^(?:react|react\s*\d*|next\.?js(?:\s*\d+)?|node\.?js|express|fastapi|django|flask|spring\s*boot|tailwind(?:\s*css)?|vite|vue|angular|svelte|graphql|rest\s*apis?|webhooks?|electron|web\s*speech\s*api|openstreetmap|html\/css)$/i;
const AIML_RE =
  /^(?:llm|llms?|llm\s+structured\s+outputs?|slm|rag|mcp|ai\s*agents?|multi-agent|langchain|llamaindex|faiss|weaviate|faiss\s*\/\s*weaviate|scikit-learn|pytorch|tensorflow|machine\s+learning|deep\s+learning|nlp|gemini(?:\s+[\d.]+(?:\s+flash)?)?|openai|vector\s+storage|sql\s*\+\s*vector\s+storage|agentic\s+ai)$/i;
const INFRA_DB_RE =
  /^(?:postgresql|postgres|sqlite|mysql|mongodb|redis|firebase(?:\s+auth)?|prisma|drizzle|docker|kubernetes|aws|gcp|azure|vercel(?:\s+cron)?|linux|ci\/cd|git|github|playwright|microservices|python\s+microservices|terraform|nginx)$/i;

export function groupSkillsForResume(skills: string[]): GroupedSkillRow[] {
  const deduped: string[] = [];
  const seen = new Set<string>();
  const lowerSet = new Set(skills.map((s) => s.trim().toLowerCase()));
  const hasTailwindCss = lowerSet.has('tailwind css');
  const hasReact = lowerSet.has('react');
  const hasNextJs = lowerSet.has('next.js');
  const hasPython = lowerSet.has('python');

  for (const raw of skills) {
    let clean = raw.trim();
    if (!clean) continue;
    let key = clean.toLowerCase();
    if (key === 'tailwind' && hasTailwindCss) continue;
    if (key === 'python microservices' && hasPython) {
      clean = 'Microservices';
      key = 'microservices';
    }
    if (/^react\s+\d+$/i.test(key) && hasReact) continue;
    if (/^next\.?js\s+\d+$/i.test(key) && hasNextJs) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(clean);
  }

  if (deduped.length <= 5) {
    return deduped.length > 0 ? [{ label: 'Core Stack', items: deduped }] : [];
  }

  const buckets: Record<string, string[]> = {
    Languages: [],
    'Frameworks & Web': [],
    'AI / ML & Agentic Systems': [],
    'Databases, Cloud & Tools': [],
    Additional: [],
  };

  for (const skill of deduped) {
    if (LANGUAGE_RE.test(skill)) {
      buckets['Languages'].push(skill);
    } else if (AIML_RE.test(skill)) {
      buckets['AI / ML & Agentic Systems'].push(skill);
    } else if (FRAMEWORK_RE.test(skill)) {
      buckets['Frameworks & Web'].push(skill);
    } else if (INFRA_DB_RE.test(skill)) {
      buckets['Databases, Cloud & Tools'].push(skill);
    } else {
      buckets['Additional'].push(skill);
    }
  }

  // Merge small Additional bucket into Databases/Tools so we don't have a 1-item orphan row
  if (buckets['Additional'].length > 0 && buckets['Additional'].length <= 2) {
    buckets['Databases, Cloud & Tools'].push(...buckets['Additional']);
    buckets['Additional'] = [];
  }

  return Object.entries(buckets)
    .filter(([, items]) => items.length > 0)
    .map(([label, items]) => ({ label, items }));
}

function renderContactHtml(content: TailoredResumeContent): string {
  const parts: string[] = [];
  if (content.email.trim()) {
    const email = content.email.trim();
    parts.push(`<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`);
  }
  if (content.phone.trim()) {
    parts.push(`<span>${escapeHtml(content.phone.trim())}</span>`);
  }
  if (content.location.trim()) {
    parts.push(`<span>${escapeHtml(content.location.trim())}</span>`);
  }
  for (const rawUrl of content.links) {
    const url = rawUrl.trim();
    if (!url) continue;
    const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    parts.push(`<a href="${escapeHtml(href)}">${escapeHtml(formatLinkDisplay(url))}</a>`);
  }
  return parts.join('<span class="sep">·</span>');
}

/**
 * Renders strictly single-column ATS-safe HTML (no tables, images, SVGs,
 * text boxes, or multi-column CSS grids). Uses clean FAANG / LaTeX-grade
 * typography and standard ATS section headings:
 * Summary, Technical Skills, Experience, Projects, Education, Certifications.
 */
export function renderResumeHtml(
  content: TailoredResumeContent,
  templateId: ResumeTemplateId = 'classic-ats'
): string {
  const theme = TEMPLATE_STYLES[templateId] ?? TEMPLATE_STYLES['classic-ats'];
  const skillGroups = groupSkillsForResume(content.skills);

  const skillsHtml =
    skillGroups.length === 0
      ? ''
      : `<section>
  <h2>Technical Skills</h2>
  <div class="skills-list">
    ${skillGroups
      .map(
        (group) =>
          `<p class="skill-row"><strong>${escapeHtml(group.label)}:</strong> ${escapeHtml(
            group.items.join(', ')
          )}</p>`
      )
      .join('\n    ')}
  </div>
</section>`;

  const experienceHtml =
    content.experience.length === 0
      ? ''
      : `<section>
  <h2>Experience</h2>
  ${content.experience
    .map((exp) => {
      const dates = formatDateRange(exp.startDate, exp.endDate, exp.current);
      const subtitle = [exp.company, exp.location].filter(Boolean).join(' · ');
      return `<article class="entry">
    <div class="entry-head">
      <div class="entry-left"><strong>${escapeHtml(exp.title)}</strong>${subtitle ? ` <span class="entry-sub">| ${escapeHtml(subtitle)}</span>` : ''}</div>
      ${dates ? `<div class="entry-right">${escapeHtml(dates)}</div>` : ''}
    </div>
    ${
      exp.bullets.length > 0
        ? `<ul>${exp.bullets.map((b) => `<li>${highlightBulletImpactHtml(b)}</li>`).join('')}</ul>`
        : ''
    }
  </article>`;
    })
    .join('\n  ')}
</section>`;

  const projectsHtml =
    content.projects.length === 0
      ? ''
      : `<section>
  <h2>Projects</h2>
  ${content.projects
    .map((proj) => {
      const dates = formatDateRange(proj.startDate, proj.endDate, false);
      const rolePart =
        proj.role && !/^developer$/i.test(proj.role.trim()) ? ` · ${escapeHtml(proj.role)}` : '';
      const stackPart =
        proj.techStackTags.length > 0
          ? `<span class="entry-stack"> | ${escapeHtml(proj.techStackTags.join(', '))}</span>`
          : '';
      const rawLink = (proj.githubUrl || proj.demoUrl || '').trim();
      const linkHtml = rawLink
        ? `<a href="${escapeHtml(/^https?:\/\//i.test(rawLink) ? rawLink : `https://${rawLink}`)}" class="entry-link">${escapeHtml(
            /github\.com/i.test(rawLink) ? 'GitHub' : formatLinkDisplay(rawLink)
          )}</a>`
        : '';
      const rightMeta = [dates ? escapeHtml(dates) : '', linkHtml].filter(Boolean).join(' · ');

      return `<article class="entry">
    <div class="entry-head">
      <div class="entry-left"><strong>${escapeHtml(proj.title)}</strong>${rolePart}${stackPart}</div>
      ${rightMeta ? `<div class="entry-right">${rightMeta}</div>` : ''}
    </div>
    ${
      proj.bullets.length > 0
        ? `<ul>${proj.bullets.map((b) => `<li>${highlightBulletImpactHtml(b)}</li>`).join('')}</ul>`
        : ''
    }
  </article>`;
    })
    .join('\n  ')}
</section>`;

  const educationHtml =
    content.education.length === 0
      ? ''
      : `<section>
  <h2>Education</h2>
  ${content.education
    .map((edu) => {
      const degreeLine = [edu.degree, edu.field].filter(Boolean).join(' in ');
      const dates = formatDateRange(edu.startDate, edu.endDate, false);
      const gpa = edu.gpa?.trim() ? ` · GPA: ${edu.gpa.trim()}` : '';
      const coursework = edu.coursework?.trim() ?? '';
      return `<article class="entry edu-entry">
    <div class="entry-head">
      <div class="entry-left"><strong>${escapeHtml(edu.school || degreeLine)}</strong></div>
      ${dates ? `<div class="entry-right">${escapeHtml(dates)}</div>` : ''}
    </div>
    ${
      edu.school && (degreeLine || gpa)
        ? `<p class="edu-degree">${escapeHtml(`${degreeLine}${gpa}`)}</p>`
        : ''
    }
    ${
      coursework
        ? `<p class="edu-coursework"><strong>Relevant Coursework:</strong> ${escapeHtml(coursework)}</p>`
        : ''
    }
  </article>`;
    })
    .join('\n  ')}
</section>`;

  const certsHtml =
    content.certifications.length === 0
      ? ''
      : `<section>
  <h2>Certifications</h2>
  <ul>
    ${content.certifications
      .map((cert) => {
        const detail = [cert.name, cert.issuer, cert.date].filter(Boolean).join(' — ');
        return `<li>${escapeHtml(detail)}</li>`;
      })
      .join('\n    ')}
  </ul>
</section>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(content.fullName || 'Resume')} - Resume</title>
<style>
  @page {
    size: letter;
    margin: 0.42in 0.48in;
  }
  * {
    box-sizing: border-box;
  }
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #1f2937;
    font-family: ${theme.fontFamily};
    font-size: ${theme.bodyFontSize};
    line-height: ${theme.lineHeight};
    -webkit-font-smoothing: antialiased;
  }
  .page {
    width: 100%;
    max-width: 740px;
    margin: 0 auto;
    padding: 4px 2px;
  }
  header {
    text-align: ${theme.headerAlign};
    margin-bottom: ${theme.sectionGap};
    padding-bottom: 7px;
    border-bottom: 1px solid #cbd5e1;
  }
  h1 {
    margin: 0 0 2px 0;
    font-size: ${theme.nameSize};
    font-weight: 700;
    letter-spacing: 0.015em;
    color: #0f172a;
    line-height: 1.15;
  }
  .headline {
    margin: 0 0 5px 0;
    font-size: 10pt;
    color: #334155;
    font-weight: 600;
    letter-spacing: 0.01em;
  }
  .contact {
    margin: 0;
    font-size: 8.8pt;
    color: #374151;
    line-height: 1.4;
  }
  .contact a {
    color: #1f2937;
    text-decoration: none;
  }
  .contact .sep {
    margin: 0 6px;
    color: #94a3b8;
  }
  section {
    margin-top: ${theme.sectionGap};
  }
  h2 {
    margin: 0 0 5px 0;
    padding-bottom: 2px;
    border-bottom: ${theme.headingBorder};
    font-size: 10pt;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.07em;
    color: ${theme.accentColor};
  }
  p {
    margin: 0 0 3px 0;
  }
  .summary-text {
    margin: 0;
    color: #1f2937;
    text-align: left;
  }
  .skills-list {
    display: block;
  }
  .skill-row {
    margin: 0 0 2.5px 0;
    font-size: 9.4pt;
    line-height: 1.32;
  }
  .skill-row:last-child {
    margin-bottom: 0;
  }
  .skill-row strong {
    color: #0f172a;
  }
  .entry {
    margin-bottom: ${theme.entryGap};
    page-break-inside: avoid;
  }
  .entry:last-child {
    margin-bottom: 0;
  }
  .entry-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 2px;
  }
  .entry-left {
    color: #0f172a;
    font-size: ${theme.bodyFontSize};
    line-height: 1.3;
  }
  .entry-sub {
    color: #475569;
    font-weight: 500;
  }
  .entry-stack {
    color: #475569;
    font-style: italic;
    font-size: 9pt;
    font-weight: 400;
  }
  .entry-right {
    flex-shrink: 0;
    font-size: 8.8pt;
    color: #475569;
    font-weight: 500;
    white-space: nowrap;
  }
  .entry-link {
    color: #1e3a8a;
    text-decoration: none;
    font-weight: 600;
  }
  ul {
    margin: 2px 0 0 0;
    padding-left: 15px;
  }
  li {
    margin-bottom: ${theme.bulletGap};
    color: #1f2937;
    line-height: ${theme.lineHeight};
  }
  li:last-child {
    margin-bottom: 0;
  }
  strong.metric {
    font-weight: 700;
    color: #0f172a;
  }
  .edu-degree {
    margin: 1px 0 0 0;
    font-style: italic;
    color: #334155;
    font-size: 9.4pt;
  }
  .edu-coursework {
    margin: 2px 0 0 0;
    font-size: 9pt;
    color: #374151;
  }
</style>
</head>
<body>
<main class="page">
  <header>
    <h1>${escapeHtml(content.fullName || 'Candidate')}</h1>
    ${content.headline ? `<p class="headline">${escapeHtml(content.headline)}</p>` : ''}
    <p class="contact">${renderContactHtml(content)}</p>
  </header>

  <section>
    <h2>Summary</h2>
    <p class="summary-text">${escapeHtml(content.summary)}</p>
  </section>

  ${skillsHtml}
  ${experienceHtml}
  ${projectsHtml}
  ${educationHtml}
  ${certsHtml}
</main>
</body>
</html>`;
}

export function renderResumePlainText(content: TailoredResumeContent): string {
  const lines: string[] = [];
  lines.push(content.fullName || 'Candidate');
  if (content.headline) lines.push(content.headline);
  const contact = [
    content.email,
    content.phone,
    content.location,
    ...content.links.map(formatLinkDisplay),
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' · ');
  if (contact) lines.push(contact);

  lines.push('', 'SUMMARY', content.summary);

  const skillGroups = groupSkillsForResume(content.skills);
  if (skillGroups.length > 0) {
    lines.push('', 'TECHNICAL SKILLS');
    for (const group of skillGroups) {
      lines.push(`${group.label}: ${group.items.join(', ')}`);
    }
  }

  if (content.experience.length > 0) {
    lines.push('', 'EXPERIENCE');
    for (const exp of content.experience) {
      const dates = formatDateRange(exp.startDate, exp.endDate, exp.current);
      lines.push(
        `${exp.title} | ${exp.company}${exp.location ? ` · ${exp.location}` : ''}${dates ? ` (${dates})` : ''}`
      );
      for (const b of exp.bullets) lines.push(`- ${b}`);
    }
  }

  if (content.projects.length > 0) {
    lines.push('', 'PROJECTS');
    for (const proj of content.projects) {
      const dates = formatDateRange(proj.startDate, proj.endDate, false);
      const rolePart =
        proj.role && !/^developer$/i.test(proj.role.trim()) ? ` · ${proj.role}` : '';
      lines.push(
        `${proj.title}${rolePart}${
          proj.techStackTags.length ? ` | ${proj.techStackTags.join(', ')}` : ''
        }${dates ? ` (${dates})` : ''}`
      );
      for (const b of proj.bullets) lines.push(`- ${b}`);
    }
  }

  if (content.education.length > 0) {
    lines.push('', 'EDUCATION');
    for (const edu of content.education) {
      const dates = formatDateRange(edu.startDate, edu.endDate, false);
      const degreeLine = [edu.degree, edu.field].filter(Boolean).join(' in ');
      lines.push(
        `${edu.school}${degreeLine ? ` — ${degreeLine}` : ''}${edu.gpa ? ` · GPA: ${edu.gpa}` : ''}${
          dates ? ` (${dates})` : ''
        }`
      );
      if (edu.coursework) {
        lines.push(`Relevant Coursework: ${edu.coursework}`);
      }
    }
  }

  if (content.certifications.length > 0) {
    lines.push('', 'CERTIFICATIONS');
    for (const cert of content.certifications) {
      lines.push(`- ${[cert.name, cert.issuer, cert.date].filter(Boolean).join(' — ')}`);
    }
  }

  return lines.join('\n').trim();
}

export function renderCoverLetterHtml(params: {
  candidateName: string;
  candidateEmail: string;
  candidatePhone: string;
  candidateLocation: string;
  company: string;
  roleTitle: string;
  coverLetterText: string;
}): string {
  const paragraphs = params.coverLetterText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const contact = [params.candidateEmail, params.candidatePhone, params.candidateLocation]
    .map((v) => v.trim())
    .filter(Boolean)
    .join(' · ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(params.candidateName)} - Cover Letter (${escapeHtml(params.company)})</title>
<style>
  @page {
    size: letter;
    margin: 0.72in 0.78in;
  }
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #1f2937;
    font-family: Georgia, "Cambria", "Times New Roman", Times, serif;
    font-size: 10.6pt;
    line-height: 1.54;
  }
  .page {
    max-width: 680px;
    margin: 0 auto;
  }
  header {
    border-bottom: 1.15px solid #1e293b;
    padding-bottom: 9px;
    margin-bottom: 20px;
  }
  h1 {
    margin: 0 0 3px 0;
    font-size: 17pt;
    font-weight: 700;
    color: #0f172a;
  }
  .contact {
    margin: 0;
    font-size: 9.2pt;
    color: #475569;
  }
  .meta {
    margin: 0 0 18px 0;
    font-size: 10pt;
    color: #334155;
    font-weight: 600;
  }
  p {
    margin: 0 0 13px 0;
  }
</style>
</head>
<body>
<main class="page">
  <header>
    <h1>${escapeHtml(params.candidateName || 'Candidate')}</h1>
    ${contact ? `<p class="contact">${escapeHtml(contact)}</p>` : ''}
  </header>
  <p class="meta">Re: ${escapeHtml(params.roleTitle)} — ${escapeHtml(params.company)}</p>
  ${paragraphs.map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br />')}</p>`).join('\n  ')}
</main>
</body>
</html>`;
}
