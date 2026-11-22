import { asc, desc, eq } from 'drizzle-orm';
import {
  ProjectInputSchema,
  type ProjectListQuerySchema,
  type ProjectRecord,
} from '@autoapply/shared';
import type { z } from 'zod';
import type { AutoApplyDb } from '../db/client';
import { projectsTable } from '../db/schema';
import type { EmbeddingService } from '../embeddings';
import type { StructuredLogger } from '../logger';
import { reassembleShatteredResumeProjects } from './resumeParser';

function safeArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export class ProjectVaultService {
  private readonly db: AutoApplyDb;
  private readonly embeddings: EmbeddingService;
  private readonly logger?: StructuredLogger;

  constructor(options: {
    db: AutoApplyDb;
    embeddings: EmbeddingService;
    logger?: StructuredLogger;
  }) {
    this.db = options.db;
    this.embeddings = options.embeddings;
    this.logger = options.logger;
  }

  private buildEmbeddingText(row: {
    title: string;
    oneLineSummary: string;
    detailedDescription: string;
    problem: string;
    solution: string;
    techStackTags: string[];
    domainTags: string[];
    metricsImpact: string[];
    role: string;
  }): string {
    return [
      row.title,
      row.oneLineSummary,
      row.role,
      row.problem,
      row.solution,
      row.detailedDescription,
      row.techStackTags.join(' '),
      row.domainTags.join(' '),
      row.metricsImpact.join(' '),
    ]
      .filter(Boolean)
      .join(' | ');
  }

  private mapRow(
    row: typeof projectsTable.$inferSelect,
    embMap: Map<number, { model: string; dimensions: number }>
  ): ProjectRecord {
    const emb = embMap.get(row.id);
    return {
      id: row.id,
      title: row.name,
      oneLineSummary: row.oneLineSummary,
      detailedDescription: row.detailedDescription,
      problem: row.problem,
      solution: row.solution,
      techStackTags: safeArray(row.techStackJson),
      domainTags: safeArray(row.domainTagsJson),
      role: row.role ?? '',
      metricsImpact: safeArray(row.highlightsJson),
      githubUrl: row.githubUrl || row.url || '',
      demoUrl: row.demoUrl,
      startDate: row.startDate ?? '',
      endDate: row.endDate ?? '',
      featured: Boolean(row.featured),
      sourceType: (row.sourceType as ProjectRecord['sourceType']) || 'manual',
      hasEmbedding: Boolean(emb),
      embeddingModel: emb?.model,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt || row.createdAt,
    };
  }

  private repairShatteredResumeProjectsIfNeeded(): void {
    const orderedAsc = this.db
      .select()
      .from(projectsTable)
      .orderBy(asc(projectsTable.id))
      .all();

    const resumeRows = orderedAsc.filter((r) => r.sourceType === 'resume');
    if (resumeRows.length < 3) return;

    const rebuilt = reassembleShatteredResumeProjects(
      resumeRows.map((r) => ({
        title: r.name,
        oneLineSummary: r.oneLineSummary,
        detailedDescription: r.detailedDescription,
        sourceType: r.sourceType,
      }))
    );

    if (!rebuilt || rebuilt.length === 0) return;

    const now = new Date().toISOString();
    for (const oldRow of resumeRows) {
      this.db.delete(projectsTable).where(eq(projectsTable.id, oldRow.id)).run();
      this.embeddings.deleteEntityEmbedding('project', oldRow.id);
    }

    for (const proj of rebuilt) {
      const inserted = this.db
        .insert(projectsTable)
        .values({
          name: proj.title.trim(),
          oneLineSummary: proj.oneLineSummary.trim(),
          detailedDescription: proj.detailedDescription.trim(),
          problem: proj.problem.trim(),
          solution: proj.solution.trim(),
          techStackJson: JSON.stringify(proj.techStackTags),
          domainTagsJson: JSON.stringify(proj.domainTags),
          role: proj.role.trim(),
          highlightsJson: JSON.stringify(proj.metricsImpact),
          url: proj.githubUrl.trim() || proj.demoUrl.trim() || null,
          githubUrl: proj.githubUrl.trim(),
          demoUrl: proj.demoUrl.trim(),
          startDate: proj.startDate.trim(),
          endDate: proj.endDate.trim(),
          featured: proj.featured ? 1 : 0,
          sourceType: 'resume',
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      void this.embeddings.upsertEntityEmbedding(
        'project',
        inserted.id,
        this.buildEmbeddingText({
          title: proj.title,
          oneLineSummary: proj.oneLineSummary,
          detailedDescription: proj.detailedDescription,
          problem: proj.problem,
          solution: proj.solution,
          techStackTags: proj.techStackTags,
          domainTags: proj.domainTags,
          metricsImpact: proj.metricsImpact,
          role: proj.role,
        })
      );
    }

    this.logger?.info(
      'projects',
      `Self-healed ${resumeRows.length} shattered resume project fragments into ${rebuilt.length} clean projects`
    );
  }

  listProjects(query?: z.infer<typeof ProjectListQuerySchema>): ProjectRecord[] {
    this.repairShatteredResumeProjectsIfNeeded();
    const rows = this.db
      .select()
      .from(projectsTable)
      .orderBy(desc(projectsTable.featured), asc(projectsTable.id))
      .all();
    const embMap = this.embeddings.getEmbeddingMap('project');
    const search = query?.search?.trim().toLowerCase() ?? '';
    const domain = query?.domain?.trim().toLowerCase() ?? '';
    const featuredOnly = Boolean(query?.featuredOnly);

    return rows
      .map((row) => this.mapRow(row, embMap))
      .filter((proj) => {
        if (featuredOnly && !proj.featured) return false;
        if (
          domain &&
          domain !== 'all' &&
          !proj.domainTags.some((d) => d.toLowerCase() === domain)
        ) {
          return false;
        }
        if (!search) return true;
        const hay = [
          proj.title,
          proj.oneLineSummary,
          proj.detailedDescription,
          proj.problem,
          proj.solution,
          proj.role,
          proj.techStackTags.join(' '),
          proj.domainTags.join(' '),
          proj.metricsImpact.join(' '),
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(search);
      });
  }

  async createProject(rawInput: unknown): Promise<ProjectRecord> {
    const input = ProjectInputSchema.parse(rawInput);
    const now = new Date().toISOString();

    const inserted = this.db
      .insert(projectsTable)
      .values({
        name: input.title.trim(),
        oneLineSummary: input.oneLineSummary.trim(),
        detailedDescription: input.detailedDescription.trim(),
        problem: input.problem.trim(),
        solution: input.solution.trim(),
        techStackJson: JSON.stringify(input.techStackTags),
        domainTagsJson: JSON.stringify(input.domainTags),
        role: input.role.trim(),
        highlightsJson: JSON.stringify(input.metricsImpact),
        url: input.githubUrl.trim() || input.demoUrl.trim() || null,
        githubUrl: input.githubUrl.trim(),
        demoUrl: input.demoUrl.trim(),
        startDate: input.startDate.trim(),
        endDate: input.endDate.trim(),
        featured: input.featured ? 1 : 0,
        sourceType: input.sourceType,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    await this.embeddings.upsertEntityEmbedding(
      'project',
      inserted.id,
      this.buildEmbeddingText({
        title: input.title,
        oneLineSummary: input.oneLineSummary,
        detailedDescription: input.detailedDescription,
        problem: input.problem,
        solution: input.solution,
        techStackTags: input.techStackTags,
        domainTags: input.domainTags,
        metricsImpact: input.metricsImpact,
        role: input.role,
      })
    );

    this.logger?.info('projects', `Created project "${inserted.name}"`, {
      id: inserted.id,
      sourceType: input.sourceType,
      featured: input.featured,
    });

    const embMap = this.embeddings.getEmbeddingMap('project');
    return this.mapRow(inserted, embMap);
  }

  async updateProject(id: number, rawPatch: unknown): Promise<ProjectRecord> {
    const existing = this.db.select().from(projectsTable).where(eq(projectsTable.id, id)).get();
    if (!existing) {
      throw new Error(`Project #${id} not found`);
    }

    const patch = ProjectInputSchema.partial().parse(rawPatch);
    const now = new Date().toISOString();

    const next = {
      name: patch.title?.trim() ?? existing.name,
      oneLineSummary: patch.oneLineSummary?.trim() ?? existing.oneLineSummary,
      detailedDescription: patch.detailedDescription?.trim() ?? existing.detailedDescription,
      problem: patch.problem?.trim() ?? existing.problem,
      solution: patch.solution?.trim() ?? existing.solution,
      techStackTags: patch.techStackTags ?? safeArray(existing.techStackJson),
      domainTags: patch.domainTags ?? safeArray(existing.domainTagsJson),
      role: patch.role?.trim() ?? (existing.role ?? ''),
      metricsImpact: patch.metricsImpact ?? safeArray(existing.highlightsJson),
      githubUrl: patch.githubUrl?.trim() ?? existing.githubUrl,
      demoUrl: patch.demoUrl?.trim() ?? existing.demoUrl,
      startDate: patch.startDate?.trim() ?? (existing.startDate ?? ''),
      endDate: patch.endDate?.trim() ?? (existing.endDate ?? ''),
      featured: patch.featured !== undefined ? patch.featured : Boolean(existing.featured),
    };

    const updated = this.db
      .update(projectsTable)
      .set({
        name: next.name,
        oneLineSummary: next.oneLineSummary,
        detailedDescription: next.detailedDescription,
        problem: next.problem,
        solution: next.solution,
        techStackJson: JSON.stringify(next.techStackTags),
        domainTagsJson: JSON.stringify(next.domainTags),
        role: next.role,
        highlightsJson: JSON.stringify(next.metricsImpact),
        url: next.githubUrl || next.demoUrl || null,
        githubUrl: next.githubUrl,
        demoUrl: next.demoUrl,
        startDate: next.startDate,
        endDate: next.endDate,
        featured: next.featured ? 1 : 0,
        updatedAt: now,
      })
      .where(eq(projectsTable.id, id))
      .returning()
      .get();

    await this.embeddings.upsertEntityEmbedding(
      'project',
      id,
      this.buildEmbeddingText({
        title: next.name,
        oneLineSummary: next.oneLineSummary,
        detailedDescription: next.detailedDescription,
        problem: next.problem,
        solution: next.solution,
        techStackTags: next.techStackTags,
        domainTags: next.domainTags,
        metricsImpact: next.metricsImpact,
        role: next.role,
      })
    );

    this.logger?.info('projects', `Updated project "${updated.name}"`, { id });
    const embMap = this.embeddings.getEmbeddingMap('project');
    return this.mapRow(updated, embMap);
  }

  deleteProject(id: number): void {
    this.db.delete(projectsTable).where(eq(projectsTable.id, id)).run();
    this.embeddings.deleteEntityEmbedding('project', id);
    this.logger?.info('projects', `Deleted project #${id}`);
  }
}
