import { useState } from 'react';
import { AlertCircle, Github, Loader2, Sparkles, X } from 'lucide-react';
import type { GitHubRepoSummary, ProjectInput } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

interface GitHubImportModalProps {
  open: boolean;
  onApproveAndSave: (input: ProjectInput) => Promise<void>;
  onClose: () => void;
}

export function GitHubImportModal({
  open,
  onApproveAndSave,
  onClose,
}: GitHubImportModalProps) {
  const [username, setUsername] = useState('');
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [repos, setRepos] = useState<GitHubRepoSummary[]>([]);
  const [draftingRepo, setDraftingRepo] = useState<string | null>(null);
  const [draft, setDraft] = useState<ProjectInput | null>(null);
  const [draftMeta, setDraftMeta] = useState<{ readmeFound: boolean; providerUsed: string } | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleFetchRepos = async () => {
    if (!username.trim()) return;
    setLoadingRepos(true);
    setError(null);
    setRepos([]);
    setDraft(null);
    try {
      const res = await ipcClient.invoke('github:listRepos', { username: username.trim() });
      setRepos(res.repos);
      if (res.repos.length === 0) {
        setError(`No public repositories found for "${username.trim()}".`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingRepos(false);
    }
  };

  const handleDraftRepo = async (repoName: string) => {
    setDraftingRepo(repoName);
    setError(null);
    try {
      const res = await ipcClient.invoke('github:draftProject', {
        username: username.trim(),
        repoName,
      });
      setDraft(res.draft);
      setDraftMeta({ readmeFound: res.readmeFound, providerUsed: res.providerUsed });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDraftingRepo(null);
    }
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      await onApproveAndSave(draft);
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
      aria-labelledby="github-import-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-3xl rounded-lg border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-lg my-8">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
          <div className="flex items-center gap-2">
            <Github className="h-4 w-4 text-[var(--accent)]" />
            <h2 id="github-import-title" className="text-lg font-semibold">
              Import Project from GitHub
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close GitHub import modal"
            className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          <div className="flex gap-2">
            <Input
              aria-label="GitHub username"
              placeholder="Enter GitHub username (e.g., vercel, torvalds, your-handle)"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleFetchRepos();
              }}
            />
            <Button variant="accent" onClick={handleFetchRepos} disabled={loadingRepos}>
              {loadingRepos && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Fetch Repositories
            </Button>
          </div>

          {error && (
            <div className="rounded-md border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!draft && repos.length > 0 && (
            <div className="border border-[var(--border)] rounded-md divide-y divide-[var(--border)] max-h-80 overflow-y-auto">
              {repos.map((repo) => (
                <div
                  key={repo.fullName}
                  className="p-3.5 flex items-center justify-between gap-4 hover:bg-[var(--secondary)]/40"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{repo.name}</div>
                    <div className="text-xs text-[var(--muted-foreground)] truncate mt-0.5">
                      {repo.description || 'No repository description'}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--muted-foreground)] mt-1">
                      {repo.language || 'Mixed'} · {repo.stargazersCount} stars
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleDraftRepo(repo.name)}
                    disabled={draftingRepo !== null}
                  >
                    {draftingRepo === repo.name ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    Draft with LLM
                  </Button>
                </div>
              ))}
            </div>
          )}

          {draft && (
            <div className="space-y-4 border-t border-[var(--border)] pt-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold">Review Drafted Project Entry</h3>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    {draftMeta?.readmeFound ? 'README parsed' : 'Metadata only (no README)'} ·{' '}
                    Drafted via {draftMeta?.providerUsed}
                  </p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                  Pick Another Repo
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="gh-draft-title">Title</Label>
                  <Input
                    id="gh-draft-title"
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="gh-draft-role">Role</Label>
                  <Input
                    id="gh-draft-role"
                    value={draft.role}
                    onChange={(e) => setDraft({ ...draft, role: e.target.value })}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gh-draft-summary">One-Line Summary</Label>
                <Input
                  id="gh-draft-summary"
                  value={draft.oneLineSummary}
                  onChange={(e) => setDraft({ ...draft, oneLineSummary: e.target.value })}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="gh-draft-problem">Problem</Label>
                  <Textarea
                    id="gh-draft-problem"
                    rows={2}
                    value={draft.problem}
                    onChange={(e) => setDraft({ ...draft, problem: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="gh-draft-solution">Solution</Label>
                  <Textarea
                    id="gh-draft-solution"
                    rows={2}
                    value={draft.solution}
                    onChange={(e) => setDraft({ ...draft, solution: e.target.value })}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gh-draft-tech">Tech Stack (comma-separated)</Label>
                <Input
                  id="gh-draft-tech"
                  value={draft.techStackTags.join(', ')}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      techStackTags: e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-[var(--border)] bg-[var(--background)] rounded-b-lg">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          {draft && (
            <Button variant="accent" size="sm" onClick={handleSaveDraft} disabled={saving}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Approve &amp; Save to Vault
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
