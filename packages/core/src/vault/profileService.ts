import { desc, eq, sql } from 'drizzle-orm';
import {
  AnswerBankInputSchema,
  CandidateProfileInputSchema,
  DEFAULT_CANDIDATE_PROFILE,
  SkillInputSchema,
  type AnswerBankCategory,
  type AnswerBankRecord,
  type CandidateProfile,
  type SkillCategory,
  type SkillRecord,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import { answerBankTable, skillsTable, userProfileTable } from '../db/schema';
import type { EmbeddingService } from '../embeddings';
import type { StructuredLogger } from '../logger';
import { cleanEducationItem, formatCandidateDisplayName } from './resumeParser';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const DEFAULT_ANSWER_TEMPLATES: Array<{
  question: string;
  category: AnswerBankCategory;
  answer: string;
  tags: string[];
}> = [
  {
    question: 'What is your notice period / earliest start date?',
    category: 'notice_period',
    answer:
      'My current notice period is 30 days (negotiable for early release upon offer confirmation).',
    tags: ['notice', 'availability', 'joining'],
  },
  {
    question: 'Why are you interested in this company?',
    category: 'why_company',
    answer:
      'I am excited by {{company}}’s focus on {{mission_or_product}} and see a strong alignment between my background in {{relevant_project_or_skill}} and the responsibilities of the {{role_title}} role.',
    tags: ['motivation', 'template', 'company'],
  },
  {
    question: 'What are your greatest technical strengths?',
    category: 'strengths',
    answer:
      'Shipping end-to-end production systems with strong type safety, clear observability, and measurable performance improvements—backed by hands-on ownership across backend APIs, data pipelines, and frontend UX.',
    tags: ['strengths', 'engineering'],
  },
  {
    question: 'What is your current work authorization / visa status?',
    category: 'visa_status',
    answer:
      'Update this entry with your exact work authorization status (e.g., US Citizen, Permanent Resident, H-1B, or Authorized to work in India/EU without sponsorship).',
    tags: ['visa', 'authorization', 'sponsorship'],
  },
];

export class ProfileVaultService {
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

  private sanitizeProfile(profile: CandidateProfile): {
    profile: CandidateProfile;
    changed: boolean;
  } {
    let changed = false;
    let fullName = profile.fullName;
    let headline = profile.headline;
    let linkedinUrl = profile.linkedinUrl;
    let githubUrl = profile.githubUrl;

    const formattedName = formatCandidateDisplayName(fullName);
    if (formattedName && formattedName !== fullName) {
      fullName = formattedName;
      changed = true;
    }

    const normalizeUrl = (u: string): string =>
      /^https?:\/\//i.test(u.trim()) ? u.trim() : `https://${u.trim()}`;

    // Extract bare github/linkedin URLs accidentally stored inside headline
    if (headline && /(?:github\.com|linkedin\.com\/in\/)/i.test(headline)) {
      if (!githubUrl) {
        const gh = headline.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_.-]+)?/i)?.[0];
        if (gh) {
          githubUrl = normalizeUrl(gh);
          changed = true;
        }
      }
      if (!linkedinUrl) {
        const li = headline.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_%-]+/i)?.[0];
        if (li) {
          linkedinUrl = normalizeUrl(li);
          changed = true;
        }
      }
      headline = '';
      changed = true;
    }

    // Normalize bare linkedinUrl / githubUrl if missing protocol
    if (linkedinUrl && !/^https?:\/\//i.test(linkedinUrl) && /linkedin\.com/i.test(linkedinUrl)) {
      linkedinUrl = normalizeUrl(linkedinUrl);
      changed = true;
    }
    if (githubUrl && !/^https?:\/\//i.test(githubUrl) && /github\.com/i.test(githubUrl)) {
      githubUrl = normalizeUrl(githubUrl);
      changed = true;
    }

    // Remove URL-like / contact-like garbage from targetRoles
    const urlLikeRe =
      /@|https?:\/\/|(?:www\.)?(?:github|linkedin|gitlab|vercel|netlify)\.[a-z]{2,}|\b[a-z0-9-]+\.(?:com|io|dev|org|in|net)\/\S+/i;
    const rawRoles = profile.preferences.targetRoles ?? [];
    const cleanRoles = rawRoles.filter((r) => r.trim().length > 1 && !urlLikeRe.test(r));
    let targetRoles = cleanRoles;

    const isStudentOrFresher =
      /\b(fresher|student|undergrad|graduating|b\.?tech|intern|entry[\s-]level)\b/i.test(
        `${profile.summary} ${profile.education.map((e) => `${e.degree} ${e.endDate}`).join(' ')}`
      );

    if (cleanRoles.length !== rawRoles.length || (cleanRoles.length === 0 && profile.summary.trim().length > 10)) {
      if (cleanRoles.length === 0) {
        const inferred: string[] = [];
        if (isStudentOrFresher) inferred.push('Software Engineer Intern');
        inferred.push('Software Engineer');
        if (/\b(full[-\s]?stack|react|next\.?js|node\.?js|typescript)\b/i.test(profile.summary)) {
          inferred.push('Full-Stack Developer');
        }
        if (/\b(generative\s+ai|gen\s*ai|llm|rag|machine\s+learning|ai\b)\b/i.test(profile.summary)) {
          inferred.push('AI Engineer');
        }
        targetRoles = inferred;
      }
      changed = true;
    }

    if (!headline && targetRoles.length > 0 && profile.summary.trim().length > 10) {
      headline = targetRoles.slice(0, 2).join(' · ');
      changed = true;
    }

    // Repair education entries (clean inline Coursework out of school, upgrade Bachelor -> B.Tech, fix graduation year)
    const contextText = `${profile.summary} ${headline}`;
    let education = profile.education.map((ed) => cleanEducationItem(ed, contextText));
    if (JSON.stringify(education) !== JSON.stringify(profile.education)) {
      changed = true;
    }

    const gradMatch = profile.summary.match(
      /\b(?:graduating|graduation|expected|class\s+of|batch\s+of)\b[^.\n]{0,28}\b(202[5-9]|203[0-2])\b/i
    );
    if (gradMatch && education.length > 0) {
      const gradYear = gradMatch[1];
      const firstEnd = Number((education[0].endDate ?? '').match(/20\d{2}/)?.[0] ?? 0);
      if (!firstEnd || firstEnd < Number(gradYear)) {
        education = education.map((ed, idx) =>
          idx === 0 ? { ...ed, endDate: gradYear } : ed
        );
        changed = true;
      }
    }

    return {
      changed,
      profile: {
        ...profile,
        fullName,
        headline,
        linkedinUrl,
        githubUrl,
        education,
        preferences: {
          ...profile.preferences,
          targetRoles,
        },
      },
    };
  }

  getProfile(): CandidateProfile {
    const row = this.db.select().from(userProfileTable).limit(1).get();
    if (!row) {
      return { ...DEFAULT_CANDIDATE_PROFILE };
    }

    const links = safeJsonParse<{
      linkedinUrl?: string;
      githubUrl?: string;
      portfolioUrl?: string;
      otherLinks?: Array<{ label: string; url: string }>;
    }>(row.linksJson, {});

    const rawProfile: CandidateProfile = {
      fullName: row.fullName ?? '',
      email: row.email ?? '',
      phone: row.phone ?? '',
      location: row.location ?? '',
      headline: row.headline ?? '',
      summary: row.summary ?? '',
      linkedinUrl: links.linkedinUrl ?? '',
      githubUrl: links.githubUrl ?? '',
      portfolioUrl: links.portfolioUrl ?? '',
      otherLinks: links.otherLinks ?? [],
      education: safeJsonParse(row.educationJson, []),
      experience: safeJsonParse(row.experiencesJson, []),
      certifications: safeJsonParse(row.certificationsJson, []),
      achievements: safeJsonParse(row.achievementsJson, []),
      languages: safeJsonParse(row.languagesJson, []),
      preferences: {
        ...DEFAULT_CANDIDATE_PROFILE.preferences,
        ...safeJsonParse(row.preferencesJson, {}),
      },
      updatedAt: row.updatedAt,
    };

    const { profile: cleanProfile, changed } = this.sanitizeProfile(rawProfile);
    if (changed) {
      this.db
        .update(userProfileTable)
        .set({
          fullName: cleanProfile.fullName,
          headline: cleanProfile.headline,
          educationJson: JSON.stringify(cleanProfile.education),
          linksJson: JSON.stringify({
            linkedinUrl: cleanProfile.linkedinUrl,
            githubUrl: cleanProfile.githubUrl,
            portfolioUrl: cleanProfile.portfolioUrl,
            otherLinks: cleanProfile.otherLinks,
          }),
          preferencesJson: JSON.stringify(cleanProfile.preferences),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(userProfileTable.id, row.id))
        .run();
    }

    return cleanProfile;
  }

  saveProfile(rawInput: unknown): CandidateProfile {
    const parsed = CandidateProfileInputSchema.parse(rawInput);
    const { profile: input } = this.sanitizeProfile({
      ...DEFAULT_CANDIDATE_PROFILE,
      ...parsed,
      preferences: {
        ...DEFAULT_CANDIDATE_PROFILE.preferences,
        ...parsed.preferences,
      },
    });
    const now = new Date().toISOString();
    const existing = this.db.select().from(userProfileTable).limit(1).get();

    const linksJson = JSON.stringify({
      linkedinUrl: input.linkedinUrl,
      githubUrl: input.githubUrl,
      portfolioUrl: input.portfolioUrl,
      otherLinks: input.otherLinks,
    });

    const values = {
      fullName: input.fullName,
      email: input.email,
      phone: input.phone,
      location: input.location,
      headline: input.headline,
      summary: input.summary,
      skillsJson: existing?.skillsJson ?? '[]',
      experiencesJson: JSON.stringify(input.experience),
      educationJson: JSON.stringify(input.education),
      linksJson,
      certificationsJson: JSON.stringify(input.certifications),
      achievementsJson: JSON.stringify(input.achievements),
      languagesJson: JSON.stringify(input.languages),
      preferencesJson: JSON.stringify(input.preferences),
      updatedAt: now,
    };

    if (existing) {
      this.db
        .update(userProfileTable)
        .set(values)
        .where(eq(userProfileTable.id, existing.id))
        .run();
    } else {
      this.db.insert(userProfileTable).values(values).run();
    }

    this.logger?.info('profile', 'Saved candidate profile & search preferences', {
      fullName: input.fullName || '(unnamed)',
      experiences: input.experience.length,
      education: input.education.length,
    });

    return this.getProfile();
  }

  listSkills(): SkillRecord[] {
    const rows = this.db.select().from(skillsTable).orderBy(desc(skillsTable.years), skillsTable.name).all();
    const embMap = this.embeddings.getEmbeddingMap('skill');

    return rows.map((row) => {
      const emb = embMap.get(row.id);
      return {
        id: row.id,
        name: row.name,
        category: row.category as SkillCategory,
        years: row.years,
        hasEmbedding: Boolean(emb),
        embeddingModel: emb?.model,
        updatedAt: row.updatedAt,
      };
    });
  }

  async upsertSkill(rawInput: unknown): Promise<SkillRecord> {
    const input = SkillInputSchema.parse(rawInput);
    const now = new Date().toISOString();
    const cleanName = input.name.trim();

    let rowId: number;
    if (input.id) {
      this.db
        .update(skillsTable)
        .set({
          name: cleanName,
          category: input.category,
          years: input.years,
          updatedAt: now,
        })
        .where(eq(skillsTable.id, input.id))
        .run();
      rowId = input.id;
    } else {
      const existingByName = this.db
        .select()
        .from(skillsTable)
        .where(sql`lower(${skillsTable.name}) = ${cleanName.toLowerCase()}`)
        .get();

      if (existingByName) {
        this.db
          .update(skillsTable)
          .set({
            name: cleanName,
            category: input.category,
            years: input.years,
            updatedAt: now,
          })
          .where(eq(skillsTable.id, existingByName.id))
          .run();
        rowId = existingByName.id;
      } else {
        const inserted = this.db
          .insert(skillsTable)
          .values({
            name: cleanName,
            category: input.category,
            years: input.years,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();
        rowId = inserted.id;
      }
    }

    const emb = await this.embeddings.upsertEntityEmbedding(
      'skill',
      rowId,
      `${cleanName} (${input.category}, ${input.years} years experience)`
    );

    this.logger?.info('skills', `Upserted skill "${cleanName}"`, {
      category: input.category,
      years: input.years,
      embeddingModel: emb.model,
    });

    const row = this.db.select().from(skillsTable).where(eq(skillsTable.id, rowId)).get()!;
    return {
      id: row.id,
      name: row.name,
      category: row.category as SkillCategory,
      years: row.years,
      hasEmbedding: true,
      embeddingModel: emb.model,
      updatedAt: row.updatedAt,
    };
  }

  deleteSkill(id: number): void {
    this.db.delete(skillsTable).where(eq(skillsTable.id, id)).run();
    this.embeddings.deleteEntityEmbedding('skill', id);
    this.logger?.info('skills', `Deleted skill #${id}`);
  }

  ensureDefaultAnswerTemplates(): void {
    const existingCount = this.db.select({ id: answerBankTable.id }).from(answerBankTable).all().length;
    if (existingCount > 0) return;

    const now = new Date().toISOString();
    for (const tpl of DEFAULT_ANSWER_TEMPLATES) {
      this.db
        .insert(answerBankTable)
        .values({
          question: tpl.question,
          category: tpl.category,
          answer: tpl.answer,
          tagsJson: JSON.stringify(tpl.tags),
          usageCount: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    }
  }

  listAnswerBank(query?: { category?: string; search?: string }): AnswerBankRecord[] {
    const rows = this.db
      .select()
      .from(answerBankTable)
      .orderBy(desc(answerBankTable.updatedAt), desc(answerBankTable.id))
      .all();

    const cat = query?.category?.trim();
    const search = query?.search?.trim().toLowerCase() ?? '';

    return rows
      .map((r) => ({
        id: r.id,
        question: r.question,
        category: r.category as AnswerBankCategory,
        answer: r.answer,
        tags: safeJsonParse<string[]>(r.tagsJson, []),
        usageCount: r.usageCount,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }))
      .filter((item) => {
        if (cat && cat !== 'all' && item.category !== cat) return false;
        if (!search) return true;
        const hay = `${item.question} ${item.answer} ${item.tags.join(' ')}`.toLowerCase();
        return hay.includes(search);
      });
  }

  createAnswer(rawInput: unknown): AnswerBankRecord {
    const input = AnswerBankInputSchema.parse(rawInput);
    const now = new Date().toISOString();
    const row = this.db
      .insert(answerBankTable)
      .values({
        question: input.question.trim(),
        category: input.category,
        answer: input.answer.trim(),
        tagsJson: JSON.stringify(input.tags),
        usageCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    this.logger?.info('answer-bank', `Added answer template: "${row.question}"`, {
      category: row.category,
    });

    return {
      id: row.id,
      question: row.question,
      category: row.category as AnswerBankCategory,
      answer: row.answer,
      tags: safeJsonParse<string[]>(row.tagsJson, []),
      usageCount: row.usageCount,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  updateAnswer(id: number, rawPatch: unknown): AnswerBankRecord {
    const existing = this.db.select().from(answerBankTable).where(eq(answerBankTable.id, id)).get();
    if (!existing) {
      throw new Error(`Answer bank entry #${id} not found`);
    }
    const patch = AnswerBankInputSchema.partial().parse(rawPatch);
    const now = new Date().toISOString();

    const updated = this.db
      .update(answerBankTable)
      .set({
        question: patch.question?.trim() ?? existing.question,
        category: patch.category ?? existing.category,
        answer: patch.answer?.trim() ?? existing.answer,
        tagsJson: patch.tags ? JSON.stringify(patch.tags) : existing.tagsJson,
        updatedAt: now,
      })
      .where(eq(answerBankTable.id, id))
      .returning()
      .get();

    return {
      id: updated.id,
      question: updated.question,
      category: updated.category as AnswerBankCategory,
      answer: updated.answer,
      tags: safeJsonParse<string[]>(updated.tagsJson, []),
      usageCount: updated.usageCount,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  }

  incrementAnswerUsage(id: number): void {
    this.db
      .update(answerBankTable)
      .set({
        usageCount: sql`${answerBankTable.usageCount} + 1`,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(answerBankTable.id, id))
      .run();
  }

  deleteAnswer(id: number): void {
    this.db.delete(answerBankTable).where(eq(answerBankTable.id, id)).run();
    this.logger?.info('answer-bank', `Deleted answer bank entry #${id}`);
  }
}
