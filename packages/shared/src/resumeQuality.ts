import type { AtsScoreReport, TailoredResumeContent } from './types';

export interface ResumeAuditCheck {
  id: string;
  label: string;
  status: 'pass' | 'tip' | 'warn';
  detail: string;
}

export interface ResumeQualityAudit {
  grade: 'A+' | 'A' | 'A-' | 'B+' | 'B' | 'C';
  compositeScore: number;
  atsScore: number;
  quantifiedRatio: number;
  actionVerbRatio: number;
  scannabilityRatio: number;
  totalBullets: number;
  quantifiedBullets: number;
  weakVerbBullets: string[];
  checks: ResumeAuditCheck[];
}

const STRONG_ACTION_VERB_RE =
  /^(?:architected|automated|built|created|delivered|deployed|designed|developed|drove|engineered|enhanced|established|executed|implemented|improved|increased|integrated|launched|led|migrated|modeled|optimized|orchestrated|pioneered|produced|reduced|refactored|scaled|shipped|spearheaded|streamlined|trained|validated)\b/i;

const WEAK_OPENER_RE =
  /^(?:worked\s+on|helped\s+with|responsible\s+for|assisted\s+in|participated\s+in|tasked\s+with|involved\s+in|used\s+|made\s+)\b/i;

const QUANTIFIED_METRIC_RE =
  /(?:\b\d+(?:\.\d+)?%|\b\d+(?:[.,]\d+)?\+?\s*(?:ms|s|sec|seconds|min|hrs?|hours|days|routes?|tools?|stages?|tiers?|sources?|users?|requests?|queries|models?|services?|apis?|pipelines?|endpoints?|tests?|x|k|m)\b|\bunder\s+\d+\s*(?:ms|s)\b|\bN-1\b|\b\d+[-–](?:stage|tier|tool|dimension|class|way|step)\b|\$\d+)/i;

export function auditResumeQuality(
  content: TailoredResumeContent,
  atsReport: AtsScoreReport
): ResumeQualityAudit {
  const allBullets: string[] = [
    ...content.experience.flatMap((e) => e.bullets),
    ...content.projects.flatMap((p) => p.bullets),
  ]
    .map((b) => b.trim())
    .filter(Boolean);

  const totalBullets = allBullets.length;
  let quantifiedBullets = 0;
  let strongVerbCount = 0;
  let scannableCount = 0;
  const weakVerbBullets: string[] = [];

  for (const bullet of allBullets) {
    if (QUANTIFIED_METRIC_RE.test(bullet) || /\b\d+\b/.test(bullet)) {
      quantifiedBullets++;
    }
    if (STRONG_ACTION_VERB_RE.test(bullet)) {
      strongVerbCount++;
    } else if (WEAK_OPENER_RE.test(bullet)) {
      weakVerbBullets.push(bullet.slice(0, 72));
    }
    const words = bullet.split(/\s+/).filter(Boolean).length;
    if (words >= 10 && words <= 42) {
      scannableCount++;
    }
  }

  const quantifiedRatio =
    totalBullets > 0 ? Math.round((quantifiedBullets / totalBullets) * 100) : 0;
  const actionVerbRatio =
    totalBullets > 0 ? Math.round((strongVerbCount / totalBullets) * 100) : 0;
  const scannabilityRatio =
    totalBullets > 0 ? Math.round((scannableCount / totalBullets) * 100) : 100;

  const hasLinks = content.links.length > 0;
  const hasCleanSummary =
    content.summary.trim().length >= 80 &&
    /[.!?]$/.test(content.summary.trim()) &&
    !/with\s+1\s+years/i.test(content.summary);

  const recruiterQuality = Math.round(
    quantifiedRatio * 0.38 +
      actionVerbRatio * 0.28 +
      scannabilityRatio * 0.16 +
      (hasLinks ? 10 : 0) +
      (hasCleanSummary ? 8 : 0)
  );

  const compositeScore = Math.min(
    100,
    Math.round(atsReport.score * 0.62 + recruiterQuality * 0.38)
  );

  let grade: ResumeQualityAudit['grade'] = 'C';
  if (compositeScore >= 93) grade = 'A+';
  else if (compositeScore >= 88) grade = 'A';
  else if (compositeScore >= 83) grade = 'A-';
  else if (compositeScore >= 77) grade = 'B+';
  else if (compositeScore >= 70) grade = 'B';

  const checks: ResumeAuditCheck[] = [
    {
      id: 'ats-parse',
      label: 'Single-Column ATS Parseability',
      status:
        atsReport.breakdown.parseability >= 90 && atsReport.breakdown.sectionPresence >= 90
          ? 'pass'
          : 'warn',
      detail: `Parsed ${atsReport.parsedSections.join(' → ')} cleanly on ${atsReport.pageCount} page(s).`,
    },
    {
      id: 'quantified-impact',
      label: 'Quantified Impact & Scale Metrics',
      status: quantifiedRatio >= 75 ? 'pass' : quantifiedRatio >= 50 ? 'tip' : 'warn',
      detail: `${quantifiedBullets} of ${totalBullets} bullets (${quantifiedRatio}%) include concrete numbers, latency, or architectural scale.`,
    },
    {
      id: 'action-verbs',
      label: 'Strong Engineering Action Verbs',
      status:
        weakVerbBullets.length === 0 && actionVerbRatio >= 85
          ? 'pass'
          : weakVerbBullets.length > 0
            ? 'warn'
            : 'tip',
      detail:
        weakVerbBullets.length > 0
          ? `Replace passive phrasing in ${weakVerbBullets.length} bullet(s) with verbs like Shipped, Architected, Engineered.`
          : `${actionVerbRatio}% of bullets open with high-impact engineering action verbs.`,
    },
    {
      id: 'keyword-fit',
      label: 'Target Role Keyword Coverage',
      status:
        atsReport.breakdown.keywordCoverage >= 80
          ? 'pass'
          : atsReport.breakdown.keywordCoverage >= 60
            ? 'tip'
            : 'warn',
      detail:
        atsReport.missingKeywords.length > 0
          ? `Matched ${atsReport.matchedKeywords.length} JD terms. Unmatched JD skills: ${atsReport.missingKeywords.slice(0, 4).join(', ')} (only add if genuinely verified).`
          : `Matched all ${atsReport.matchedKeywords.length} extracted JD technical keywords.`,
    },
    {
      id: 'page-fit',
      label: '1-Page Recruiter Density & Scannability',
      status:
        atsReport.pageCount <= atsReport.allowedPages && scannabilityRatio >= 80
          ? 'pass'
          : 'tip',
      detail:
        atsReport.pageCount > atsReport.allowedPages
          ? `Currently ${atsReport.pageCount} pages (target ${atsReport.allowedPages} page). Try Compact Tech template.`
          : `Fits cleanly on ${atsReport.pageCount} page with ${scannabilityRatio}% scannable bullet length.`,
    },
    {
      id: 'contact-links',
      label: 'Header Contact & Portfolio Links',
      status: hasLinks && atsReport.breakdown.contactDetection >= 95 ? 'pass' : 'tip',
      detail: hasLinks
        ? `${content.links.length} clickable link(s) detected cleanly in header.`
        : 'Add your GitHub and LinkedIn URLs in Profile so recruiters can inspect your code in 1 click.',
    },
  ];

  return {
    grade,
    compositeScore,
    atsScore: atsReport.score,
    quantifiedRatio,
    actionVerbRatio,
    scannabilityRatio,
    totalBullets,
    quantifiedBullets,
    weakVerbBullets,
    checks,
  };
}
