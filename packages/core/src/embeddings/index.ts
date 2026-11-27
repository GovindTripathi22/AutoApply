import { and, count, eq } from 'drizzle-orm';
import type { SemanticSearchResult } from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import { embeddingsTable, projectsTable, skillsTable } from '../db/schema';
import { createLlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';
import type { SettingsStore } from '../settings';

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const ai = a[i];
    const bi = b[i];
    if (!Number.isFinite(ai) || !Number.isFinite(bi)) {
      return 0;
    }
    dot += ai * bi;
    normA += ai * ai;
    normB += bi * bi;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!Number.isFinite(denom) || denom === 0) return 0;
  const sim = dot / denom;
  return Number.isFinite(sim) ? sim : 0;
}

/**
 * Deterministic normalized feature-hashed token + trigram vector.
 * Ensures every skill & project always has a searchable vector even when
 * the local Ollama daemon is offline or Groq (no embed endpoint) is selected.
 */
export function computeLocalDeterministicEmbedding(text: string, dims = 128): number[] {
  const vec = new Array<number>(dims).fill(0);
  const normalized = text.toLowerCase().replace(/[^a-z0-9+#.\s]/g, ' ');
  const tokens = normalized.split(/\s+/).filter(Boolean);

  const hashToken = (token: string, weight: number) => {
    let h = 2166136261;
    for (let i = 0; i < token.length; i++) {
      h ^= token.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dims;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (const tok of tokens) {
    hashToken(tok, 1.5);
    if (tok.length >= 3) {
      for (let i = 0; i <= tok.length - 3; i++) {
        hashToken(tok.slice(i, i + 3), 0.5);
      }
    }
  }

  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  if (norm === 0) return vec;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

export class EmbeddingService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly logger?: StructuredLogger;

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    logger?: StructuredLogger;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.logger = options.logger;
  }

  private ollamaReachableCache: { url: string; ok: boolean; checkedAt: number } | null = null;

  private async isOllamaReachable(baseUrl: string): Promise<boolean> {
    const now = Date.now();
    if (
      this.ollamaReachableCache &&
      this.ollamaReachableCache.url === baseUrl &&
      now - this.ollamaReachableCache.checkedAt < 15_000
    ) {
      return this.ollamaReachableCache.ok;
    }
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/tags`, {
        method: 'GET',
        signal: AbortSignal.timeout(500),
      });
      const ok = res.ok;
      this.ollamaReachableCache = { url: baseUrl, ok, checkedAt: now };
      return ok;
    } catch {
      this.ollamaReachableCache = { url: baseUrl, ok: false, checkedAt: now };
      return false;
    }
  }

  private async embedText(text: string): Promise<{
    provider: string;
    model: string;
    vector: number[];
  }> {
    const settings = this.settingsStore.getSettings();
    const activeProvider = settings.activeProvider;

    try {
      if (activeProvider === 'ollama') {
        const reachable = await this.isOllamaReachable(settings.ollamaBaseUrl);
        if (reachable) {
          const provider = createLlmProvider('ollama', this.settingsStore, {
            logger: this.logger,
          });
          const res = await provider.embed(text);
          return {
            provider: res.provider,
            model: res.model,
            vector: res.vector,
          };
        }
      } else if (activeProvider === 'gemini' && this.settingsStore.getSecret('gemini_api_key')) {
        const provider = createLlmProvider('gemini', this.settingsStore, {
          logger: this.logger,
        });
        const res = await provider.embed(text);
        return {
          provider: res.provider,
          model: res.model,
          vector: res.vector,
        };
      }
    } catch (err) {
      this.logger?.warn('embeddings', `Provider ${activeProvider} embed unavailable; using local deterministic vector`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return {
      provider: 'local',
      model: 'local-bow-128',
      vector: computeLocalDeterministicEmbedding(text, 128),
    };
  }

  async upsertEntityEmbedding(
    entityType: 'project' | 'skill',
    entityId: number,
    sourceText: string
  ): Promise<{ provider: string; model: string; dimensions: number }> {
    const trimmed = sourceText.trim();
    const { provider, model, vector } = await this.embedText(trimmed);
    const now = new Date().toISOString();

    this.db
      .insert(embeddingsTable)
      .values({
        entityType,
        entityId,
        sourceText: trimmed,
        provider,
        model,
        dimensions: vector.length,
        vectorJson: JSON.stringify(vector),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [embeddingsTable.entityType, embeddingsTable.entityId],
        set: {
          sourceText: trimmed,
          provider,
          model,
          dimensions: vector.length,
          vectorJson: JSON.stringify(vector),
          updatedAt: now,
        },
      })
      .run();

    this.logger?.debug('embeddings', `Stored embedding for ${entityType}:${entityId}`, {
      provider,
      model,
      dimensions: vector.length,
    });

    return { provider, model, dimensions: vector.length };
  }

  deleteEntityEmbedding(entityType: 'project' | 'skill', entityId: number): void {
    this.db
      .delete(embeddingsTable)
      .where(
        and(
          eq(embeddingsTable.entityType, entityType),
          eq(embeddingsTable.entityId, entityId)
        )
      )
      .run();
  }

  getEmbeddingMap(entityType: 'project' | 'skill'): Map<number, { model: string; dimensions: number }> {
    const rows = this.db
      .select({
        entityId: embeddingsTable.entityId,
        model: embeddingsTable.model,
        dimensions: embeddingsTable.dimensions,
      })
      .from(embeddingsTable)
      .where(eq(embeddingsTable.entityType, entityType))
      .all();

    const map = new Map<number, { model: string; dimensions: number }>();
    for (const r of rows) {
      map.set(r.entityId, { model: r.model, dimensions: r.dimensions });
    }
    return map;
  }

  async search(params: {
    query: string;
    entityType?: 'all' | 'project' | 'skill';
    limit?: number;
  }): Promise<SemanticSearchResult[]> {
    const entityType = params.entityType ?? 'all';
    const limit = params.limit ?? 10;

    const rows =
      entityType === 'all'
        ? this.db.select().from(embeddingsTable).all()
        : this.db
            .select()
            .from(embeddingsTable)
            .where(eq(embeddingsTable.entityType, entityType))
            .all();

    if (rows.length === 0) return [];

    const queryLocalVec = computeLocalDeterministicEmbedding(params.query, 128);
    let queryProviderVec: { model: string; vector: number[] } | null = null;

    const needsProviderQuery = rows.some((r) => r.model !== 'local-bow-128');
    if (needsProviderQuery) {
      const embedded = await this.embedText(params.query);
      queryProviderVec = { model: embedded.model, vector: embedded.vector };
    }

    const projectsById = new Map(
      this.db
        .select()
        .from(projectsTable)
        .all()
        .map((p) => [p.id, p])
    );
    const skillsById = new Map(
      this.db
        .select()
        .from(skillsTable)
        .all()
        .map((s) => [s.id, s])
    );

    let mismatchedCount = 0;
    const scored: SemanticSearchResult[] = [];
    for (const row of rows) {
      let vec: number[] = [];
      try {
        const parsed = JSON.parse(row.vectorJson);
        if (!Array.isArray(parsed)) continue;
        vec = parsed as number[];
      } catch {
        continue;
      }

      let score = 0;
      if (row.model === 'local-bow-128' && vec.length === queryLocalVec.length) {
        score = cosineSimilarity(queryLocalVec, vec);
      } else if (
        queryProviderVec &&
        queryProviderVec.model === row.model &&
        queryProviderVec.vector.length === vec.length
      ) {
        score = cosineSimilarity(queryProviderVec.vector, vec);
      } else {
        mismatchedCount += 1;
        // Safe deterministic fallback when provider/model/dimensions changed
        score = cosineSimilarity(
          queryLocalVec,
          computeLocalDeterministicEmbedding(row.sourceText, 128)
        );
      }

      if (row.entityType === 'project') {
        const proj = projectsById.get(row.entityId);
        if (!proj) continue;
        scored.push({
          entityType: 'project',
          entityId: proj.id,
          title: proj.name,
          subtitle: proj.oneLineSummary || proj.role || 'Project',
          score: Number(score.toFixed(4)),
          model: row.model,
        });
      } else if (row.entityType === 'skill') {
        const skill = skillsById.get(row.entityId);
        if (!skill) continue;
        scored.push({
          entityType: 'skill',
          entityId: skill.id,
          title: skill.name,
          subtitle: `${skill.category} · ${skill.years} yrs`,
          score: Number(score.toFixed(4)),
          model: row.model,
        });
      }
    }

    if (mismatchedCount > 0) {
      this.logger?.info(
        'embeddings',
        `Detected ${mismatchedCount} stored vector(s) from a different embedding model/dimension; used deterministic fallback. Re-index recommended.`
      );
    }

    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  getReindexStatus(): {
    needsReindex: boolean;
    totalCount: number;
    mismatchedCount: number;
    activeProvider: string;
    expectedModel: string;
    distinctModels: string[];
  } {
    const settings = this.settingsStore.getSettings();
    const expectedModel =
      settings.activeProvider === 'gemini' && this.settingsStore.getSecret('gemini_api_key')
        ? settings.geminiEmbedModel
        : settings.activeProvider === 'ollama'
          ? settings.ollamaEmbedModel
          : 'local-bow-128';

    const rows = this.db
      .select({
        model: embeddingsTable.model,
        dimensions: embeddingsTable.dimensions,
      })
      .from(embeddingsTable)
      .all();

    const distinctModels = Array.from(new Set(rows.map((r) => `${r.model} (${r.dimensions}d)`)));
    const mismatchedCount = rows.filter((r) => r.model !== expectedModel).length;

    return {
      needsReindex: mismatchedCount > 0,
      totalCount: rows.length,
      mismatchedCount,
      activeProvider: settings.activeProvider,
      expectedModel,
      distinctModels,
    };
  }

  countEmbeddings(): number {
    const row = this.db.select({ value: count() }).from(embeddingsTable).get();
    return Number(row?.value ?? 0);
  }
}
