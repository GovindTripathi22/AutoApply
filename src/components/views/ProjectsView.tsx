import { useCallback, useEffect, useState } from 'react';
import {
  Github,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import {
  DOMAIN_TAGS,
  sanitizeExternalHref,
  type ProjectInput,
  type ProjectRecord,
  type SemanticSearchResult,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { GitHubImportModal } from './projects/GitHubImportModal';
import { ProjectModal } from './projects/ProjectModal';

export function ProjectsView({ onRefreshStats }: { onRefreshStats: () => Promise<void> }) {
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [domainFilter, setDomainFilter] = useState('all');
  const [featuredOnly, setFeaturedOnly] = useState(false);

  const [semanticQuery, setSemanticQuery] = useState('');
  const [semanticResults, setSemanticResults] = useState<SemanticSearchResult[] | null>(null);
  const [searchingSemantic, setSearchingSemantic] = useState(false);
  const [reindexing, setReindexing] = useState(false);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectRecord | null>(null);
  const [githubOpen, setGithubOpen] = useState(false);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const res = await ipcClient.invoke('projects:list', {
        search: search || undefined,
        domain: domainFilter !== 'all' ? domainFilter : undefined,
        featuredOnly: featuredOnly || undefined,
      });
      setProjects(res.projects);
    } finally {
      setLoading(false);
    }
  }, [search, domainFilter, featuredOnly]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const handleSaveProject = async (input: ProjectInput) => {
    if (editingProject) {
      await ipcClient.invoke('projects:update', {
        id: editingProject.id,
        patch: input,
      });
    } else {
      await ipcClient.invoke('projects:create', input);
    }
    await loadProjects();
    await onRefreshStats();
  };

  const handleToggleFeatured = async (proj: ProjectRecord) => {
    await ipcClient.invoke('projects:update', {
      id: proj.id,
      patch: { featured: !proj.featured },
    });
    await loadProjects();
  };

  const handleDeleteProject = async (id: number) => {
    await ipcClient.invoke('projects:delete', { id });
    await loadProjects();
    await onRefreshStats();
  };

  const handleSemanticSearch = async () => {
    if (!semanticQuery.trim()) {
      setSemanticResults(null);
      return;
    }
    setSearchingSemantic(true);
    try {
      const res = await ipcClient.invoke('embeddings:search', {
        query: semanticQuery.trim(),
        entityType: 'all',
        limit: 8,
      });
      setSemanticResults(res.results);
    } finally {
      setSearchingSemantic(false);
    }
  };

  const handleReindex = async () => {
    setReindexing(true);
    try {
      await ipcClient.invoke('embeddings:reindexAll');
      await loadProjects();
      await onRefreshStats();
    } finally {
      setReindexing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">My Projects</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Add your real projects so AutoApply highlights your most relevant work for each job.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={handleReindex} disabled={reindexing}>
            <RefreshCw className={cn('h-3.5 w-3.5', reindexing && 'animate-spin')} />
            Refresh Matching
          </Button>
          <Button variant="outline" size="sm" onClick={() => setGithubOpen(true)}>
            <Github className="h-3.5 w-3.5" />
            Import from GitHub
          </Button>
          <Button
            variant="accent"
            size="sm"
            onClick={() => {
              setEditingProject(null);
              setEditorOpen(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            New Project
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-2.5" />
              <Input
                aria-label="Search projects"
                placeholder="Filter projects by title, tech stack, problem, or metric..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
              />
            </div>

            <Select
              aria-label="Filter by domain"
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value)}
              className="md:w-44"
            >
              <option value="all">All Domains</option>
              {DOMAIN_TAGS.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </Select>

            <Button
              variant={featuredOnly ? 'accent' : 'outline'}
              size="default"
              onClick={() => setFeaturedOnly((f) => !f)}
            >
              <Star className={cn('h-3.5 w-3.5', featuredOnly && 'fill-current')} />
              Featured Only
            </Button>
          </div>

          <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-[var(--border)]">
            <Input
              aria-label="Semantic search query"
              placeholder="Smart search across your projects and skills (e.g., fast API backend)"
              value={semanticQuery}
              onChange={(e) => setSemanticQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSemanticSearch();
              }}
              className="flex-1 text-xs"
            />
            <Button
              variant="outline"
              size="sm"
              onClick={handleSemanticSearch}
              disabled={searchingSemantic}
            >
              {searchingSemantic && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Smart Search
            </Button>
            {semanticResults && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSemanticQuery('');
                  setSemanticResults(null);
                }}
              >
                Clear
              </Button>
            )}
          </div>

          {semanticResults && (
            <div className="border-t border-[var(--border)] pt-3 space-y-2">
              <div className="text-xs font-semibold">
                Semantic Retrieval Matches ({semanticResults.length})
              </div>
              {semanticResults.length === 0 ? (
                <div className="text-xs text-[var(--muted-foreground)]">
                  No indexed projects or skills matched that query.
                </div>
              ) : (
                <div className="divide-y divide-[var(--border)] text-xs">
                  {semanticResults.map((match) => (
                    <div
                      key={`${match.entityType}-${match.entityId}`}
                      className="py-1.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-mono uppercase text-[11px] text-[var(--muted-foreground)] mr-2">
                          {match.entityType}
                        </span>
                        <span className="font-medium">{match.title}</span>
                        <span className="text-[var(--muted-foreground)] ml-2">
                          {match.subtitle}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-[var(--accent)] shrink-0">
                        {match.score.toFixed(3)} · {match.model}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-56 rounded-lg bg-[var(--secondary)] animate-pulse" />
          ))}
        </div>
      ) : projects.length === 0 ? (
        <Card>
          <CardContent className="py-14 text-center space-y-3">
            <div className="text-sm font-medium">No projects in your Vault yet</div>
            <p className="text-xs text-[var(--muted-foreground)] max-w-md mx-auto">
              Add a project manually, import directly from your GitHub repositories, or extract
              projects from your resume in Profile.
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <Button variant="outline" size="sm" onClick={() => setGithubOpen(true)}>
                <Github className="h-3.5 w-3.5" />
                Import from GitHub
              </Button>
              <Button
                variant="accent"
                size="sm"
                onClick={() => {
                  setEditingProject(null);
                  setEditorOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Add First Project
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {projects.map((proj) => (
            <Card key={proj.id} className="flex flex-col justify-between">
              <CardContent className="p-5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold leading-snug truncate">{proj.title}</h3>
                    <div className="text-xs text-[var(--muted-foreground)] mt-0.5 flex items-center gap-1.5 flex-wrap">
                      {proj.role && <span>{proj.role}</span>}
                      {proj.role && (proj.startDate || proj.endDate) && (
                        <span aria-hidden="true">·</span>
                      )}
                      {(proj.startDate || proj.endDate) && (
                        <span className="font-mono tabular-nums">
                          {proj.startDate}
                          {proj.endDate ? `–${proj.endDate}` : ''}
                        </span>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{proj.sourceType}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleFeatured(proj)}
                    aria-label={`Toggle featured for ${proj.title}`}
                    className={cn(
                      'p-1.5 rounded-md hover:bg-[var(--secondary)] shrink-0 cursor-pointer',
                      proj.featured ? 'text-amber-500' : 'text-[var(--muted-foreground)]'
                    )}
                  >
                    <Star className={cn('h-4 w-4', proj.featured && 'fill-current')} />
                  </button>
                </div>

                {proj.oneLineSummary && (
                  <p className="text-xs text-[var(--foreground)] leading-relaxed">
                    {proj.oneLineSummary}
                  </p>
                )}

                {(proj.problem || proj.solution) && (
                  <div className="text-xs text-[var(--muted-foreground)] space-y-1 border-t border-[var(--border)] pt-2.5">
                    {proj.problem && (
                      <div className="line-clamp-2">
                        <span className="font-medium text-[var(--foreground)]">Problem:</span>{' '}
                        {proj.problem}
                      </div>
                    )}
                    {proj.solution && (
                      <div className="line-clamp-2">
                        <span className="font-medium text-[var(--foreground)]">Solution:</span>{' '}
                        {proj.solution}
                      </div>
                    )}
                  </div>
                )}

                {proj.metricsImpact.length > 0 && (
                  <ul className="space-y-1 text-xs text-[var(--foreground)] list-disc pl-4">
                    {proj.metricsImpact.slice(0, 2).map((m, idx) => (
                      <li key={idx} className="line-clamp-2">
                        {m}
                      </li>
                    ))}
                  </ul>
                )}

                {(proj.techStackTags.length > 0 || proj.domainTags.length > 0) && (
                  <div className="text-[11px] text-[var(--muted-foreground)] font-mono pt-1">
                    {[...proj.domainTags, ...proj.techStackTags].join(' · ')}
                  </div>
                )}

                {(sanitizeExternalHref(proj.githubUrl) || sanitizeExternalHref(proj.demoUrl)) && (
                  <div className="flex items-center gap-3 text-xs pt-1">
                    {sanitizeExternalHref(proj.githubUrl) && (
                      <a
                        href={sanitizeExternalHref(proj.githubUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--accent)] hover:underline"
                      >
                        GitHub Repo
                      </a>
                    )}
                    {sanitizeExternalHref(proj.demoUrl) && (
                      <a
                        href={sanitizeExternalHref(proj.demoUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[var(--accent)] hover:underline"
                      >
                        Live Demo
                      </a>
                    )}
                  </div>
                )}
              </CardContent>

              <div className="px-5 py-3 border-t border-[var(--border)] flex items-center justify-between gap-2 text-xs">
                <div className="font-mono text-[11px] text-[var(--muted-foreground)] truncate">
                  {proj.hasEmbedding ? `Embedded (${proj.embeddingModel})` : 'No embedding'}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Edit project ${proj.title}`}
                    onClick={() => {
                      setEditingProject(proj);
                      setEditorOpen(true);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete project ${proj.title}`}
                    onClick={() => handleDeleteProject(proj.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {editorOpen && (
        <ProjectModal
          open={editorOpen}
          initialProject={editingProject}
          isEditing={Boolean(editingProject)}
          onSave={handleSaveProject}
          onClose={() => {
            setEditorOpen(false);
            setEditingProject(null);
          }}
        />
      )}

      {githubOpen && (
        <GitHubImportModal
          open={githubOpen}
          onApproveAndSave={async (draft) => {
            await ipcClient.invoke('projects:create', draft);
            await loadProjects();
            await onRefreshStats();
          }}
          onClose={() => setGithubOpen(false)}
        />
      )}
    </div>
  );
}
