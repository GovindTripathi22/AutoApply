import { useEffect, useMemo, useState } from 'react';
import type { DocumentVersionRecord, TailoredResumeContent } from '@autoapply/shared';
import { Select } from '@/components/ui/select';

function formatResumeForDiff(content: TailoredResumeContent): string {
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
      const dates = [exp.startDate, exp.current ? 'Present' : exp.endDate]
        .filter(Boolean)
        .join(' - ');
      lines.push(
        `${exp.title} — ${exp.company}${exp.location ? ` | ${exp.location}` : ''}${dates ? ` (${dates})` : ''}`
      );
      for (const b of exp.bullets) lines.push(`- ${b}`);
    }
  }

  if (content.projects.length > 0) {
    lines.push('', 'PROJECTS');
    for (const proj of content.projects) {
      const dates = [proj.startDate, proj.endDate].filter(Boolean).join(' - ');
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
      const dates = [edu.startDate, edu.endDate].filter(Boolean).join(' - ');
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

interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const a = beforeText.split('\n');
  const b = afterText.split('\n');
  const m = a.length;
  const n = b.length;

  // LCS matrix for clean readable line diffs
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ type: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'removed', text: a[i] });
      i++;
    } else {
      lines.push({ type: 'added', text: b[j] });
      j++;
    }
  }
  while (i < m) {
    lines.push({ type: 'removed', text: a[i++] });
  }
  while (j < n) {
    lines.push({ type: 'added', text: b[j++] });
  }
  return lines;
}

interface DocumentDiffViewerProps {
  versions: DocumentVersionRecord[];
  activeVersion: DocumentVersionRecord;
}

export function DocumentDiffViewer({ versions, activeVersion }: DocumentDiffViewerProps) {
  const orderedAsc = useMemo(
    () => [...versions].sort((a, b) => a.versionNumber - b.versionNumber),
    [versions]
  );

  const defaultLeftId =
    orderedAsc.length >= 2
      ? orderedAsc[orderedAsc.length - 2].id
      : orderedAsc[0]?.id ?? activeVersion.id;

  const [leftId, setLeftId] = useState<number>(defaultLeftId);
  const [rightId, setRightId] = useState<number>(activeVersion.id);
  const [scope, setScope] = useState<'resume' | 'cover_letter'>('resume');

  useEffect(() => {
    const nextLeft =
      orderedAsc.length >= 2
        ? orderedAsc[orderedAsc.length - 2].id
        : orderedAsc[0]?.id ?? activeVersion.id;
    setLeftId((prev) => (versions.some((v) => v.id === prev) ? prev : nextLeft));
    setRightId(activeVersion.id);
  }, [orderedAsc, versions, activeVersion.id]);

  const leftVer = versions.find((v) => v.id === leftId) ?? activeVersion;
  const rightVer = versions.find((v) => v.id === rightId) ?? activeVersion;

  const diffLines = useMemo(() => {
    const leftText =
      scope === 'resume'
        ? formatResumeForDiff(leftVer.resumeContent)
        : leftVer.coverLetterText;
    const rightText =
      scope === 'resume'
        ? formatResumeForDiff(rightVer.resumeContent)
        : rightVer.coverLetterText;
    return computeLineDiff(leftText, rightText);
  }, [leftVer, rightVer, scope]);

  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.type === 'added') added++;
      if (line.type === 'removed') removed++;
    }
    return { added, removed };
  }, [diffLines]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={String(leftVer.id)}
            onChange={(e) => setLeftId(Number(e.target.value))}
            aria-label="Base version for diff"
            className="w-auto min-w-[140px]"
          >
            {orderedAsc.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.versionNumber} (ATS {v.atsScore})
              </option>
            ))}
          </Select>
          <span className="text-xs text-[var(--muted-foreground)]">→</span>
          <Select
            value={String(rightVer.id)}
            onChange={(e) => setRightId(Number(e.target.value))}
            aria-label="Target version for diff"
            className="w-auto min-w-[140px]"
          >
            {orderedAsc.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.versionNumber} (ATS {v.atsScore})
              </option>
            ))}
          </Select>
          <Select
            value={scope}
            onChange={(e) => setScope(e.target.value as 'resume' | 'cover_letter')}
            aria-label="Document diff scope"
            className="w-auto min-w-[145px]"
          >
            <option value="resume">Resume Text</option>
            <option value="cover_letter">Cover Letter</option>
          </Select>
        </div>

        <div className="text-xs font-mono tabular-nums flex items-center gap-3">
          <span className="text-emerald-600 dark:text-emerald-400">+{stats.added} added</span>
          <span className="text-red-600 dark:text-red-400">-{stats.removed} removed</span>
        </div>
      </div>

      {versions.length < 2 && (
        <div className="text-xs text-[var(--muted-foreground)]">
          Generate another version or save a manual edit to compare changes between versions.
        </div>
      )}

      <div className="border border-[var(--border)] rounded-md bg-[var(--background)] overflow-x-auto max-h-[520px] overflow-y-auto font-mono text-xs leading-relaxed">
        {diffLines.map((line, idx) => (
          <div
            key={idx}
            className={
              line.type === 'added'
                ? 'px-3 py-0.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-l-2 border-emerald-500 whitespace-pre-wrap'
                : line.type === 'removed'
                  ? 'px-3 py-0.5 bg-red-500/10 text-red-700 dark:text-red-300 border-l-2 border-red-500 whitespace-pre-wrap'
                  : 'px-3 py-0.5 text-[var(--muted-foreground)] whitespace-pre-wrap'
            }
          >
            <span className="inline-block w-4 select-none opacity-70">
              {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
            </span>
            {line.text || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}
