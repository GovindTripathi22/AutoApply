import { useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { DOMAIN_TAGS, type ProjectInput, type ProjectRecord } from '@autoapply/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

interface ProjectModalProps {
  open: boolean;
  initialProject?: ProjectRecord | ProjectInput | null;
  isEditing: boolean;
  onSave: (input: ProjectInput) => Promise<void>;
  onClose: () => void;
}

const EMPTY_PROJECT: ProjectInput = {
  title: '',
  oneLineSummary: '',
  detailedDescription: '',
  problem: '',
  solution: '',
  techStackTags: [],
  domainTags: [],
  role: '',
  metricsImpact: [],
  githubUrl: '',
  demoUrl: '',
  startDate: '',
  endDate: '',
  featured: false,
  sourceType: 'manual',
};

export function ProjectModal({
  open,
  initialProject,
  isEditing,
  onSave,
  onClose,
}: ProjectModalProps) {
  const base = initialProject ?? EMPTY_PROJECT;
  const [title, setTitle] = useState(base.title);
  const [oneLineSummary, setOneLineSummary] = useState(base.oneLineSummary);
  const [detailedDescription, setDetailedDescription] = useState(base.detailedDescription);
  const [problem, setProblem] = useState(base.problem);
  const [solution, setSolution] = useState(base.solution);
  const [role, setRole] = useState(base.role);
  const [techText, setTechText] = useState(base.techStackTags.join(', '));
  const [domainTags, setDomainTags] = useState<string[]>(base.domainTags);
  const [metricsText, setMetricsText] = useState(base.metricsImpact.join('\n'));
  const [githubUrl, setGithubUrl] = useState(base.githubUrl);
  const [demoUrl, setDemoUrl] = useState(base.demoUrl);
  const [startDate, setStartDate] = useState(base.startDate);
  const [endDate, setEndDate] = useState(base.endDate);
  const [featured, setFeatured] = useState(base.featured);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const toggleDomain = (tag: string) => {
    setDomainTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleSubmit = async () => {
    if (!title.trim()) {
      setError('Project title is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        title: title.trim(),
        oneLineSummary: oneLineSummary.trim(),
        detailedDescription: detailedDescription.trim(),
        problem: problem.trim(),
        solution: solution.trim(),
        role: role.trim(),
        techStackTags: techText
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        domainTags,
        metricsImpact: metricsText
          .split('\n')
          .map((m) => m.trim())
          .filter(Boolean),
        githubUrl: githubUrl.trim(),
        demoUrl: demoUrl.trim(),
        startDate: startDate.trim(),
        endDate: endDate.trim(),
        featured,
        sourceType: base.sourceType ?? 'manual',
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-3xl rounded-lg border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-lg my-8">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
          <h2 id="project-modal-title" className="text-lg font-semibold">
            {isEditing ? 'Edit Project' : 'New Project Entry'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close project modal"
            className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          {error && (
            <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="proj-title">Project Title</Label>
              <Input
                id="proj-title"
                placeholder="e.g., Distributed Rate Limiter"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="proj-role">Your Role</Label>
              <Input
                id="proj-role"
                placeholder="e.g., Lead Author, Backend"
                value={role}
                onChange={(e) => setRole(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="proj-summary">One-Line Summary</Label>
            <Input
              id="proj-summary"
              placeholder="Concise pitch describing what it does and who it serves"
              value={oneLineSummary}
              onChange={(e) => setOneLineSummary(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="proj-problem">Problem</Label>
              <Textarea
                id="proj-problem"
                rows={3}
                placeholder="What bottleneck or pain point existed?"
                value={problem}
                onChange={(e) => setProblem(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="proj-solution">Solution</Label>
              <Textarea
                id="proj-solution"
                rows={3}
                placeholder="Architecture, tradeoffs, and implementation"
                value={solution}
                onChange={(e) => setSolution(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="proj-details">Detailed Description</Label>
            <Textarea
              id="proj-details"
              rows={3}
              placeholder="Full technical context for tailored resume generation"
              value={detailedDescription}
              onChange={(e) => setDetailedDescription(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="proj-metrics">Quantified Metrics &amp; Impact (one bullet per line)</Label>
            <Textarea
              id="proj-metrics"
              rows={3}
              placeholder="Reduced p99 API latency by 42% across 12k req/min&#10;Cut CI deploy time from 14m to 3m"
              value={metricsText}
              onChange={(e) => setMetricsText(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="proj-tech">Tech Stack Tags (comma-separated)</Label>
            <Input
              id="proj-tech"
              placeholder="TypeScript, React, SQLite, Drizzle, Playwright"
              value={techText}
              onChange={(e) => setTechText(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label>Domain Tags</Label>
            <div className="flex flex-wrap gap-1.5">
              {DOMAIN_TAGS.map((tag) => {
                const active = domainTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleDomain(tag)}
                    className={cn(
                      'px-2.5 py-1 text-xs rounded border transition-colors cursor-pointer',
                      active
                        ? 'border-[var(--accent)] bg-[var(--secondary)] text-[var(--foreground)] font-medium'
                        : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    )}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="proj-github">GitHub URL</Label>
              <Input
                id="proj-github"
                placeholder="https://github.com/..."
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="proj-demo">Demo URL</Label>
              <Input
                id="proj-demo"
                placeholder="https://..."
                value={demoUrl}
                onChange={(e) => setDemoUrl(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="proj-start">Start Date</Label>
              <Input
                id="proj-start"
                placeholder="2025-01"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="proj-end">End Date</Label>
              <Input
                id="proj-end"
                placeholder="2025-06 or Present"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>
          </div>

          <div className="flex items-center justify-between border border-[var(--border)] rounded-md p-3">
            <div>
              <div className="text-sm font-medium">Featured Project</div>
              <div className="text-xs text-[var(--muted-foreground)]">
                Pin to top of vault and prioritize in resume tailoring
              </div>
            </div>
            <Switch
              aria-label="Toggle featured project"
              checked={featured}
              onCheckedChange={setFeatured}
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-[var(--border)] bg-[var(--background)] rounded-b-lg">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="accent" size="sm" onClick={handleSubmit} disabled={saving}>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isEditing ? 'Update Project' : 'Save Project'}
          </Button>
        </div>
      </div>
    </div>
  );
}
