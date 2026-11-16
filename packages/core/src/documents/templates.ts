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
  headingBorder: string;
  headingTransform: string;
  sectionGap: string;
  bulletGap: string;
}

const TEMPLATE_STYLES: Record<ResumeTemplateId, TemplateTheme> = {
  'classic-ats': {
    fontFamily: 'Georgia, "Times New Roman", Times, serif',
    bodyFontSize: '10.2pt',
    lineHeight: '1.35',
    nameSize: '18pt',
    headingBorder: '1px solid #1a1a1a',
    headingTransform: 'uppercase',
    sectionGap: '11px',
    bulletGap: '2.5px',
  },
  'modern-ats': {
    fontFamily: 'Arial, Helvetica, sans-serif',
    bodyFontSize: '10pt',
    lineHeight: '1.36',
    nameSize: '18.5pt',
    headingBorder: '1.5px solid #222222',
    headingTransform: 'uppercase',
    sectionGap: '11px',
    bulletGap: '2.5px',
  },
  'compact-ats': {
    fontFamily: 'Calibri, Arial, Helvetica, sans-serif',
    bodyFontSize: '9.5pt',
    lineHeight: '1.28',
    nameSize: '16.5pt',
    headingBorder: '1px solid #333333',
    headingTransform: 'uppercase',
    sectionGap: '8.5px',
    bulletGap: '1.8px',
  },
};

function formatDateRange(start: string, end: string, current?: boolean): string {
  const s = start.trim();
  const e = current ? 'Present' : end.trim();
  if (s && e) return `${s} - ${e}`;
  return s || e || '';
}

/**
 * Renders strictly single-column ATS-safe HTML (no tables, images, SVGs,
 * text boxes, or multi-column CSS grids). Uses standard ATS section headings:
 * Summary, Skills, Experience, Projects, Education, Certifications.
 */
export function renderResumeHtml(
  content: TailoredResumeContent,
  templateId: ResumeTemplateId = 'classic-ats'
): string {
  const theme = TEMPLATE_STYLES[templateId] ?? TEMPLATE_STYLES['classic-ats'];
  const contactParts = [
    content.email,
    content.phone,
    content.location,
    ...content.links,
  ]
    .map((v) => v.trim())
    .filter(Boolean);

  const experienceHtml =
    content.experience.length === 0
      ? ''
      : `<section>
  <h2>Experience</h2>
  ${content.experience
    .map((exp) => {
      const dates = formatDateRange(exp.startDate, exp.endDate, exp.current);
      const loc = exp.location ? ` | ${escapeHtml(exp.location)}` : '';
      return `<article class="entry">
    <p class="entry-title"><strong>${escapeHtml(exp.title)}</strong> — ${escapeHtml(exp.company)}${loc}</p>
    ${dates ? `<p class="entry-meta">${escapeHtml(dates)}</p>` : ''}
    ${
      exp.bullets.length > 0
        ? `<ul>${exp.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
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
      const role = proj.role ? ` — ${escapeHtml(proj.role)}` : '';
      const stack =
        proj.techStackTags.length > 0
          ? ` (${escapeHtml(proj.techStackTags.join(', '))})`
          : '';
      const link = proj.githubUrl || proj.demoUrl;
      return `<article class="entry">
    <p class="entry-title"><strong>${escapeHtml(proj.title)}</strong>${role}${stack}</p>
    ${
      dates || link
        ? `<p class="entry-meta">${escapeHtml([dates, link].filter(Boolean).join(' | '))}</p>`
        : ''
    }
    ${
      proj.bullets.length > 0
        ? `<ul>${proj.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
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
      const gpa = edu.gpa ? ` | GPA: ${edu.gpa}` : '';
      return `<article class="entry">
    <p class="entry-title"><strong>${escapeHtml(edu.school)}</strong>${degreeLine ? ` — ${escapeHtml(degreeLine)}` : ''}</p>
    ${dates || gpa ? `<p class="entry-meta">${escapeHtml(`${dates}${gpa}`)}</p>` : ''}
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
    margin: 0.45in 0.5in;
  }
  * {
    box-sizing: border-box;
  }
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #111111;
    font-family: ${theme.fontFamily};
    font-size: ${theme.bodyFontSize};
    line-height: ${theme.lineHeight};
  }
  .page {
    width: 100%;
    max-width: 720px;
    margin: 0 auto;
  }
  header {
    margin-bottom: ${theme.sectionGap};
    border-bottom: 1px solid #cccccc;
    padding-bottom: 6px;
  }
  h1 {
    margin: 0 0 2px 0;
    font-size: ${theme.nameSize};
    font-weight: 700;
    letter-spacing: 0.01em;
    color: #000000;
  }
  .headline {
    margin: 0 0 4px 0;
    font-size: 10.5pt;
    color: #222222;
    font-weight: 600;
  }
  .contact {
    margin: 0;
    font-size: 9.2pt;
    color: #333333;
  }
  section {
    margin-top: ${theme.sectionGap};
  }
  h2 {
    margin: 0 0 5px 0;
    padding-bottom: 2px;
    border-bottom: ${theme.headingBorder};
    font-size: 10.5pt;
    font-weight: 700;
    text-transform: ${theme.headingTransform};
    letter-spacing: 0.04em;
    color: #000000;
  }
  p {
    margin: 0 0 4px 0;
  }
  .entry {
    margin-bottom: 7px;
  }
  .entry:last-child {
    margin-bottom: 0;
  }
  .entry-title {
    margin: 0;
    font-size: ${theme.bodyFontSize};
  }
  .entry-meta {
    margin: 1px 0 3px 0;
    font-size: 9pt;
    color: #444444;
  }
  ul {
    margin: 2px 0 0 0;
    padding-left: 16px;
  }
  li {
    margin-bottom: ${theme.bulletGap};
  }
</style>
</head>
<body>
<main class="page">
  <header>
    <h1>${escapeHtml(content.fullName || 'Candidate')}</h1>
    ${content.headline ? `<p class="headline">${escapeHtml(content.headline)}</p>` : ''}
    <p class="contact">${escapeHtml(contactParts.join(' | '))}</p>
  </header>

  <section>
    <h2>Summary</h2>
    <p>${escapeHtml(content.summary)}</p>
  </section>

  <section>
    <h2>Skills</h2>
    <p>${escapeHtml(content.skills.join(', '))}</p>
  </section>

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
  const contact = [content.email, content.phone, content.location, ...content.links]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' | ');
  if (contact) lines.push(contact);

  lines.push('', 'SUMMARY', content.summary);
  lines.push('', 'SKILLS', content.skills.join(', '));

  if (content.experience.length > 0) {
    lines.push('', 'EXPERIENCE');
    for (const exp of content.experience) {
      const dates = formatDateRange(exp.startDate, exp.endDate, exp.current);
      lines.push(
        `${exp.title} — ${exp.company}${exp.location ? ` | ${exp.location}` : ''}${dates ? ` (${dates})` : ''}`
      );
      for (const b of exp.bullets) lines.push(`- ${b}`);
    }
  }

  if (content.projects.length > 0) {
    lines.push('', 'PROJECTS');
    for (const proj of content.projects) {
      const dates = formatDateRange(proj.startDate, proj.endDate, false);
      lines.push(
        `${proj.title}${proj.role ? ` — ${proj.role}` : ''}${
          proj.techStackTags.length ? ` (${proj.techStackTags.join(', ')})` : ''
        }${dates ? ` (${dates})` : ''}`
      );
      for (const b of proj.bullets) lines.push(`- ${b}`);
    }
  }

  if (content.education.length > 0) {
    lines.push('', 'EDUCATION');
    for (const edu of content.education) {
      const dates = formatDateRange(edu.startDate, edu.endDate, false);
      lines.push(
        `${edu.school} — ${[edu.degree, edu.field].filter(Boolean).join(' in ')}${
          dates ? ` (${dates})` : ''
        }`
      );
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
    .join(' | ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(params.candidateName)} - Cover Letter (${escapeHtml(params.company)})</title>
<style>
  @page {
    size: letter;
    margin: 0.75in 0.8in;
  }
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #111111;
    font-family: Georgia, "Times New Roman", Times, serif;
    font-size: 11pt;
    line-height: 1.5;
  }
  .page {
    max-width: 680px;
    margin: 0 auto;
  }
  header {
    border-bottom: 1px solid #cccccc;
    padding-bottom: 10px;
    margin-bottom: 20px;
  }
  h1 {
    margin: 0 0 3px 0;
    font-size: 16pt;
    font-weight: 700;
  }
  .contact {
    margin: 0;
    font-size: 9.5pt;
    color: #444444;
  }
  .meta {
    margin: 0 0 18px 0;
    font-size: 10pt;
    color: #333333;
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
