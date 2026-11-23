export type OutreachPersona = 'founder' | 'hr_recruiter' | 'hiring_manager' | 'followup';

export interface ColdEmailQualityCheck {
  id: string;
  label: string;
  passed: boolean;
  tip: string;
}

export interface ColdEmailQualityReport {
  score: number;
  grade: 'A+' | 'A' | 'B+' | 'B' | 'C';
  wordCount: number;
  subjectLength: number;
  checks: ColdEmailQualityCheck[];
}

export interface ContactDiscoveryLinks {
  companyDomain: string;
  founderLinkedinSearch: string;
  hrLinkedinSearch: string;
  hiringManagerLinkedinSearch: string;
}

const ATS_HOSTS = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'smartrecruiters.com',
  'recruitee.com',
  'remotive.com',
  'remoteok.com',
  'weworkremotely.com',
  'arbeitnow.com',
  'ycombinator.com',
  'workatastartup.com',
  'linkedin.com',
  'wellfound.com',
  'naukri.com',
  'foundit.in',
  'instahyre.com',
  'news.ycombinator.com',
];

export function extractCompanyDomainHint(company: string, jobUrl?: string): string {
  if (jobUrl && /^https?:\/\//i.test(jobUrl)) {
    try {
      const host = new URL(jobUrl).hostname.replace(/^www\./i, '').toLowerCase();
      if (!ATS_HOSTS.some((ats) => host === ats || host.endsWith(`.${ats}`))) {
        return host.replace(/^(?:careers|jobs|boards|apply|hire)\./i, '');
      }
    } catch {
      // Fall back to clean company slug hint
    }
  }
  const slug = company
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|technologies|labs|ai|hq)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
  return slug ? `${slug}.com` : '';
}

export function buildContactDiscoveryLinks(params: {
  company: string;
  jobUrl?: string;
}): ContactDiscoveryLinks {
  const company = params.company.trim();
  const domain = extractCompanyDomainHint(company, params.jobUrl);
  const enc = (q: string) =>
    `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(q)}`;

  return {
    companyDomain: domain,
    founderLinkedinSearch: enc(`${company} founder OR co-founder OR CTO`),
    hrLinkedinSearch: enc(`${company} technical recruiter OR talent acquisition OR HR`),
    hiringManagerLinkedinSearch: enc(`${company} engineering manager OR head of engineering`),
  };
}

export function buildGmailComposeUrl(params: {
  to: string;
  subject: string;
  body: string;
}): string {
  const search = new URLSearchParams();
  if (params.to.trim()) search.set('to', params.to.trim());
  if (params.subject.trim()) search.set('su', params.subject.trim());
  if (params.body.trim()) search.set('body', params.body.trim());
  return `https://mail.google.com/mail/?view=cm&fs=1&${search.toString()}`;
}

export function buildMailtoUrl(params: {
  to: string;
  subject: string;
  body: string;
}): string {
  const q = new URLSearchParams();
  if (params.subject.trim()) q.set('subject', params.subject.trim());
  if (params.body.trim()) q.set('body', params.body.trim());
  const to = encodeURIComponent(params.to.trim());
  return `mailto:${to}?${q.toString().replace(/\+/g, '%20')}`;
}

export function gradeColdOutreachEmail(params: {
  subject: string;
  body: string;
  company: string;
  roleTitle: string;
}): ColdEmailQualityReport {
  const subject = params.subject.trim();
  const body = params.body.trim();
  const words = body.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const subjectLength = subject.length;

  const idealLength = wordCount >= 55 && wordCount <= 175;
  const crispSubject = subjectLength >= 12 && subjectLength <= 78;
  const mentionsCompanyAndRole =
    body.toLowerCase().includes(params.company.toLowerCase()) ||
    subject.toLowerCase().includes(params.company.toLowerCase());
  const hasConcreteProof =
    /\d/.test(body) ||
    /\b(shipped|built|engineered|architected|trained|github\.com|production|platform|agent|api)\b/i.test(
      body
    );
  const hasClearCta =
    /\?/.test(body) ||
    /\b(10-minute|15-minute|quick chat|quick call|share my|open to|happy to send|would love to)\b/i.test(
      body
    );
  const avoidsClutter =
    !/\b(to whom it may concern|dear sir\/madam|100% hands-on|synergy|rockstar|ninja)\b/i.test(body);

  const checks: ColdEmailQualityCheck[] = [
    {
      id: 'length',
      label: 'Recruiter/Founder Scan Length',
      passed: idealLength,
      tip: idealLength
        ? `${wordCount} words — ideal 30-second mobile scan length.`
        : wordCount < 55
          ? `${wordCount} words — add 1 concrete project metric so you stand out.`
          : `${wordCount} words — trim below 170 words for higher reply rates.`,
    },
    {
      id: 'subject',
      label: 'Crisp Subject Line',
      passed: crispSubject,
      tip: crispSubject
        ? `${subjectLength} chars — renders cleanly without truncation on mobile.`
        : 'Keep subject between 15–72 chars with role + your strongest hook.',
    },
    {
      id: 'proof',
      label: 'Concrete Project / Quantified Proof',
      passed: hasConcreteProof,
      tip: hasConcreteProof
        ? 'Includes concrete shipped build / technical proof.'
        : 'Reference one real project + number (e.g., routes, latency, scale).',
    },
    {
      id: 'personalization',
      label: 'Company & Role Specificity',
      passed: mentionsCompanyAndRole,
      tip: mentionsCompanyAndRole
        ? `Tailored specifically to ${params.company}.`
        : `Explicitly reference ${params.company} and ${params.roleTitle}.`,
    },
    {
      id: 'cta',
      label: 'Low-Friction Call to Action',
      passed: hasClearCta && avoidsClutter,
      tip:
        hasClearCta && avoidsClutter
          ? 'Ends with a direct, easy-to-answer question and natural tone.'
          : 'Close with a simple 1-line question (e.g. quick 10-min chat or resume review).',
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);
  const grade: ColdEmailQualityReport['grade'] =
    score >= 95 ? 'A+' : score >= 80 ? 'A' : score >= 70 ? 'B+' : score >= 60 ? 'B' : 'C';

  return {
    score,
    grade,
    wordCount,
    subjectLength,
    checks,
  };
}

export function buildPersonaOutreachDraft(params: {
  persona: OutreachPersona;
  company: string;
  ycBatch?: string;
  roleTitle: string;
  recipientName?: string;
  companyFocus?: string;
  candidateName: string;
  eduLine: string;
  topSkills: string;
  topProjectTitle?: string;
  topProjectSummary?: string;
  topProjectMetric?: string;
  email?: string;
  phone?: string;
  githubUrl?: string;
  linkedinUrl?: string;
  customNote?: string;
}): {
  emailSubject: string;
  emailBody: string;
  linkedinConnectionNote: string;
  linkedinMessage: string;
} {
  const {
    persona,
    company,
    ycBatch,
    roleTitle,
    recipientName,
    companyFocus,
    candidateName,
    eduLine,
    topSkills,
    topProjectTitle,
    topProjectSummary,
    topProjectMetric,
    email,
    phone,
    githubUrl,
    linkedinUrl,
    customNote,
  } = params;

  const cleanRecipient =
    recipientName && !/^(founding team|hiring team|team)$/i.test(recipientName.trim())
      ? recipientName.trim().split(/\s+/)[0]
      : persona === 'hr_recruiter'
        ? `${company} Talent Team`
        : persona === 'hiring_manager'
          ? `${company} Engineering Team`
          : `${company} Team`;

  const batchTag = ycBatch ? ` (${ycBatch})` : '';
  const focusClause = companyFocus
    ? companyFocus.replace(/[.]+$/, '')
    : `${company}'s engineering roadmap`;

  const projectProof = topProjectTitle
    ? `Recently, I built ${topProjectTitle}${topProjectSummary ? ` — ${topProjectSummary.replace(/\.$/, '')}` : ''}${topProjectMetric && !(topProjectSummary ?? '').includes(topProjectMetric) ? ` (${topProjectMetric})` : ''}.`
    : `I build full-stack and AI production software hands-on with ${topSkills || 'TypeScript, Python, and React'}.`;

  const contactFooter = [email, phone, githubUrl, linkedinUrl].filter(Boolean).join(' · ');

  const crispSubject = (full: string, fallbackShort: string): string => {
    const cleaned = full.replace(/\s+/g, ' ').trim();
    if (cleaned.length <= 74) return cleaned;
    const shortCleaned = fallbackShort.replace(/\s+/g, ' ').trim();
    return shortCleaned.length <= 74 ? shortCleaned : `${shortCleaned.slice(0, 71).trim()}...`;
  };

  if (persona === 'hr_recruiter') {
    const emailSubject = crispSubject(
      `Application: ${roleTitle} — ${candidateName}`,
      `${roleTitle.slice(0, 38)} — ${candidateName}`
    );
    const emailBody = [
      `Hi ${cleanRecipient},`,
      '',
      `I recently applied / saw the open ${roleTitle} role at ${company}${batchTag} and wanted to introduce myself briefly in case my background fits what your team is prioritizing.`,
      '',
      `I'm ${candidateName} (${eduLine}), specializing in ${topSkills || 'Full-Stack & AI Engineering'}. ${projectProof}`,
      customNote ? `\n${customNote}` : '',
      '',
      `I have a tailored 1-page resume ready for ${roleTitle} and can interview or complete a technical screen right away. Could you let me know if this role is still actively reviewing candidates?`,
      '',
      `Best regards,`,
      candidateName,
      contactFooter,
    ]
      .filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');

    const rawLiNote = `Hi ${cleanRecipient}, I'm ${candidateName} (${eduLine}) interested in the ${roleTitle} opening at ${company}. Built ${topProjectTitle || 'full-stack AI apps'} with ${topSkills || 'TypeScript & Python'}—would love to connect!`;
    const linkedinConnectionNote =
      rawLiNote.length <= 295 ? rawLiNote : `${rawLiNote.slice(0, 292).trim()}...`;

    const linkedinMessage = [
      `Hi ${cleanRecipient},`,
      '',
      `I saw ${company} is hiring for ${roleTitle} and wanted to share a quick note. I'm ${candidateName} (${eduLine}) focused on ${topSkills || 'full-stack & AI systems'}.`,
      '',
      projectProof,
      customNote ? `\n${customNote}` : '',
      '',
      `Happy to send over my tailored resume or jump on a brief intro call if my profile aligns with what your team needs.`,
      '',
      `Thanks,\n${candidateName}`,
      githubUrl ? `GitHub: ${githubUrl}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return { emailSubject, emailBody, linkedinConnectionNote, linkedinMessage };
  }

  if (persona === 'hiring_manager') {
    const shortProj = topProjectTitle ? topProjectTitle.split(' - ')[0] : 'production systems';
    const emailSubject = crispSubject(
      `${roleTitle} @ ${company} — built ${shortProj}`,
      `${company} ${roleTitle.slice(0, 32)} — ${candidateName}`
    );
    const emailBody = [
      `Hi ${cleanRecipient},`,
      '',
      `I came across the ${roleTitle} role at ${company}${batchTag} and was genuinely impressed by ${focusClause.charAt(0).toLowerCase() + focusClause.slice(1)}.`,
      '',
      `${projectProof} My core stack lines up closely with what your team ships: ${topSkills || 'TypeScript, React, Python, SQL'}.`,
      customNote ? `\n${customNote}` : '',
      '',
      `I'd love to contribute directly to ${company}'s engineering velocity—happy to share a code walkthrough of ${topProjectTitle || 'my projects'} or tackle a quick technical work sample. Open to a 10-minute chat this week?`,
      '',
      `Best,`,
      candidateName,
      contactFooter,
    ]
      .filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');

    const rawLiNote = `Hi ${cleanRecipient}, saw ${company} is hiring for ${roleTitle}. I work heavily with ${topSkills || 'TypeScript & Python'} and recently shipped ${topProjectTitle || 'a full-stack AI platform'}—would love to connect.`;
    const linkedinConnectionNote =
      rawLiNote.length <= 295 ? rawLiNote : `${rawLiNote.slice(0, 292).trim()}...`;

    return {
      emailSubject,
      emailBody,
      linkedinConnectionNote,
      linkedinMessage: emailBody,
    };
  }

  if (persona === 'followup') {
    const emailSubject = crispSubject(
      `Re: ${roleTitle} at ${company} — ${candidateName}`,
      `Re: ${company} (${roleTitle.slice(0, 32)}) — ${candidateName}`
    );
    const emailBody = [
      `Hi ${cleanRecipient},`,
      '',
      `Quick bump on my note regarding the ${roleTitle} role at ${company}—I know hiring inboxes move fast.`,
      '',
      `I remain very excited about ${company}'s work and would love to share my tailored resume${githubUrl ? ` or walk through ${topProjectTitle || 'my GitHub projects'} (${githubUrl})` : ''}.`,
      customNote ? `\n${customNote}` : '',
      '',
      `If someone else on the team is leading hiring for ${roleTitle}, I'd really appreciate a quick pointer. Thanks for your time!`,
      '',
      `Best,`,
      candidateName,
      contactFooter,
    ]
      .filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');

    const linkedinConnectionNote = `Hi ${cleanRecipient}, following up briefly on the ${roleTitle} role at ${company}—still very excited to contribute with ${topSkills || 'my stack'}.`;
    return {
      emailSubject,
      emailBody,
      linkedinConnectionNote: linkedinConnectionNote.slice(0, 295),
      linkedinMessage: emailBody,
    };
  }

  // Default: Founder / CTO direct punchy 4-line note
  const shortProj = topProjectTitle ? topProjectTitle.split(' - ')[0] : '';
  const emailSubject = crispSubject(
    `${roleTitle} @ ${company} — ${candidateName}${shortProj ? ` (${shortProj})` : ''}`,
    `${roleTitle.slice(0, 34)} @ ${company} — ${candidateName}`
  );
  const emailBody = [
    `Hi ${cleanRecipient},`,
    '',
    `Saw ${company}${batchTag} is hiring for ${roleTitle}—loved what you're building around ${focusClause.charAt(0).toLowerCase() + focusClause.slice(1)}.`,
    '',
    `I'm ${candidateName} (${eduLine}), shipping with ${topSkills || 'TypeScript, Python, React, and LLMs'}. ${projectProof}`,
    customNote ? `\n${customNote}` : '',
    '',
    `I'd love to help ${company} ship faster on ${roleTitle}—happy to share my GitHub, tailored resume, or do a quick technical task right away. Worth a 10-minute chat this week?`,
    '',
    `Best,`,
    candidateName,
    contactFooter,
  ]
    .filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');

  const rawLiNote = `Hi ${cleanRecipient}, saw ${company}${batchTag} is hiring for ${roleTitle}. I'm ${eduLine} shipping with ${topSkills || 'TypeScript & AI'}${topProjectTitle ? ` (built ${topProjectTitle.split(' - ')[0]})` : ''}—would love to connect.`;
  const linkedinConnectionNote =
    rawLiNote.length <= 295 ? rawLiNote : `${rawLiNote.slice(0, 292).trim()}...`;

  const linkedinMessage = [
    `Hi ${cleanRecipient},`,
    '',
    `Saw ${company}${batchTag} is hiring for ${roleTitle} and was drawn to ${focusClause.charAt(0).toLowerCase() + focusClause.slice(1)}.`,
    '',
    `I'm ${candidateName} (${eduLine}), working hands-on with ${topSkills || 'full-stack & AI'}. ${projectProof}`,
    customNote ? `\n${customNote}` : '',
    '',
    `Would love to contribute directly—happy to share my code or jump on a 10-minute chat this week.`,
    '',
    `Best,\n${candidateName}`,
    githubUrl ? `GitHub: ${githubUrl}` : '',
    linkedinUrl ? `LinkedIn: ${linkedinUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    emailSubject,
    emailBody,
    linkedinConnectionNote,
    linkedinMessage,
  };
}
