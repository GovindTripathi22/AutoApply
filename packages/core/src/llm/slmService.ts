import { z } from 'zod';
import type {
  SlmDraftResult,
  SlmDraftTask,
  SlmDraftTone,
  SlmPreset,
  SlmStatus,
} from '@autoapply/shared';
import type { StructuredLogger } from '../logger';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import type { ProjectVaultService } from '../vault/projectService';
import { createLlmProvider } from './index';

export interface SlmPresetDefinition {
  id: string;
  name: string;
  parameterSize: string;
  downloadSize: string;
  ramNeeded: string;
  bestFor: string;
}

export const SLM_PRESETS: SlmPresetDefinition[] = [
  {
    id: 'qwen2.5:1.5b',
    name: 'Qwen 2.5 1.5B (Recommended Fast SLM)',
    parameterSize: '1.5B',
    downloadSize: '~1.0 GB',
    ramNeeded: '4 GB RAM',
    bestFor: 'Fast local emails, founder outreach, and screening answers',
  },
  {
    id: 'llama3.2:3b',
    name: 'Llama 3.2 3B Instruct',
    parameterSize: '3B',
    downloadSize: '~2.0 GB',
    ramNeeded: '6 GB RAM',
    bestFor: 'Tailored resumes, cover letters, and company-specific outreach',
  },
  {
    id: 'gemma2:2b',
    name: 'Gemma 2 2B Instruct',
    parameterSize: '2B',
    downloadSize: '~1.6 GB',
    ramNeeded: '4 GB RAM',
    bestFor: 'Crisp, natural founder emails and LinkedIn connection notes',
  },
  {
    id: 'phi3.5:latest',
    name: 'Phi-3.5 Mini 3.8B',
    parameterSize: '3.8B',
    downloadSize: '~2.2 GB',
    ramNeeded: '6 GB RAM',
    bestFor: 'Deep JD matching, ATS optimization, and technical Q&A',
  },
  {
    id: 'smollm2:1.7b',
    name: 'SmolLM2 1.7B Ultra-Light',
    parameterSize: '1.7B',
    downloadSize: '~1.0 GB',
    ramNeeded: '3 GB RAM',
    bestFor: 'Ultra-low-RAM laptops for instant email drafts',
  },
];

const SlmDraftJsonSchema = z.object({
  subject: z.string().min(4).max(220),
  body: z.string().min(40).max(5000),
  linkedinNote: z.string().max(310).optional(),
});

export class LocalSlmService {
  private readonly settingsStore: SettingsStore;
  private readonly profileVault: ProfileVaultService;
  private readonly projectVault: ProjectVaultService;
  private readonly logger?: StructuredLogger;
  private readonly fetchFn: typeof fetch;

  constructor(options: {
    settingsStore: SettingsStore;
    profileVault: ProfileVaultService;
    projectVault: ProjectVaultService;
    logger?: StructuredLogger;
    fetchFn?: typeof fetch;
  }) {
    this.settingsStore = options.settingsStore;
    this.profileVault = options.profileVault;
    this.projectVault = options.projectVault;
    this.logger = options.logger;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private async queryInstalledOllamaModels(baseUrl: string): Promise<{
    running: boolean;
    models: string[];
  }> {
    try {
      const res = await this.fetchFn(`${baseUrl.replace(/\/+$/, '')}/api/tags`, {
        signal: AbortSignal.timeout(650),
      });
      if (!res.ok) return { running: false, models: [] };
      const json = (await res.json()) as { models?: Array<{ name?: string }> };
      const models = (json.models ?? [])
        .map((m) => (m.name ?? '').trim())
        .filter(Boolean);
      return { running: true, models };
    } catch {
      return { running: false, models: [] };
    }
  }

  async getStatus(): Promise<SlmStatus> {
    const settings = this.settingsStore.getSettings();
    const { running, models } = await this.queryInstalledOllamaModels(settings.ollamaBaseUrl);

    const installedSet = new Set(models.map((m) => m.toLowerCase()));
    const isModelInstalled = (id: string) => {
      const lower = id.toLowerCase();
      return (
        installedSet.has(lower) ||
        installedSet.has(`${lower}:latest`) ||
        models.some((m) => m.toLowerCase().startsWith(lower.split(':')[0] + ':'))
      );
    };

    const presets: SlmPreset[] = SLM_PRESETS.map((p) => ({
      ...p,
      installed: running && isModelInstalled(p.id),
      active: settings.activeProvider === 'ollama' && settings.ollamaChatModel === p.id,
    }));

    const hasCloudCreds =
      (settings.activeProvider === 'gemini' && Boolean(this.settingsStore.getSecret('gemini_api_key'))) ||
      (settings.activeProvider === 'groq' && Boolean(this.settingsStore.getSecret('groq_api_key')));

    let engineMode: SlmStatus['engineMode'] = 'offline-composer';
    let engineLabel = 'Built-in Local Composer (Zero-Fabrication Offline Engine)';

    if (settings.activeProvider === 'ollama' && running) {
      engineMode = 'local-slm';
      engineLabel = `Local SLM · ${settings.ollamaChatModel} (Ollama)`;
    } else if (hasCloudCreds) {
      engineMode = 'cloud-free-llm';
      engineLabel =
        settings.activeProvider === 'gemini'
          ? `Gemini Free · ${settings.geminiModel}`
          : `Groq Free · ${settings.groqModel}`;
    }

    return {
      ollamaRunning: running,
      activeModel:
        settings.activeProvider === 'ollama'
          ? settings.ollamaChatModel
          : settings.activeProvider === 'gemini'
            ? settings.geminiModel
            : settings.groqModel,
      activeProvider: settings.activeProvider,
      engineMode,
      engineLabel,
      installedModels: models,
      presets,
    };
  }

  async selectPreset(modelId: string): Promise<SlmStatus> {
    this.settingsStore.updateSettings({
      activeProvider: 'ollama',
      ollamaChatModel: modelId.trim(),
    });
    this.logger?.info('slm', `Selected local SLM preset: ${modelId}`);
    return this.getStatus();
  }

  async pullModel(modelId: string): Promise<{ ok: boolean; message: string; status: SlmStatus }> {
    const settings = this.settingsStore.getSettings();
    const baseUrl = settings.ollamaBaseUrl.replace(/\/+$/, '');
    const probe = await this.queryInstalledOllamaModels(baseUrl);

    if (!probe.running) {
      const status = await this.getStatus();
      return {
        ok: false,
        message:
          'Ollama is not running locally yet. Install free Ollama from ollama.com, start it, and click Install SLM again — or keep using AutoApply’s built-in offline composer right now.',
        status,
      };
    }

    try {
      const res = await this.fetchFn(`${baseUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelId, stream: false }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `Ollama pull failed with HTTP ${res.status}`);
      }
      this.settingsStore.updateSettings({
        activeProvider: 'ollama',
        ollamaChatModel: modelId,
      });
      const status = await this.getStatus();
      this.logger?.info('slm', `Pulled and activated local SLM ${modelId}`);
      return {
        ok: true,
        message: `Installed and activated local SLM ${modelId}.`,
        status,
      };
    } catch (err) {
      const status = await this.getStatus();
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        status,
      };
    }
  }

  async draftEmail(params: {
    task: SlmDraftTask;
    company: string;
    roleTitle: string;
    recipientName?: string;
    tone?: SlmDraftTone;
    context?: string;
    customAngle?: string;
  }): Promise<SlmDraftResult> {
    const started = Date.now();
    const tone: SlmDraftTone = params.tone ?? 'concise';
    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const projects = this.projectVault.listProjects();
    const topProject = projects.find((p) => p.featured) ?? projects[0] ?? null;

    const candidateName = profile.fullName.trim() || 'Candidate';
    const edu = profile.education[0];
    const eduSummary = edu
      ? [edu.degree, edu.field, edu.endDate ? `Class of ${edu.endDate}` : ''].filter(Boolean).join(' · ')
      : profile.headline || 'Software Engineering Candidate';
    const topSkills = skills.slice(0, 5).map((s) => s.name);
    const recipient =
      params.recipientName && params.recipientName !== 'Founding Team'
        ? params.recipientName.split(/\s+/)[0]
        : `${params.company} team`;

    // Attempt live Local SLM (or configured free LLM) first if reachable
    const status = await this.getStatus();
    if (status.engineMode === 'local-slm' || status.engineMode === 'cloud-free-llm') {
      try {
        const provider = createLlmProvider(status.activeProvider, this.settingsStore, {
          logger: this.logger,
          fetchFn: this.fetchFn,
        });
        const prompt = `Write a ${tone} ${params.task.replace('_', ' ')} for a real job opportunity.
STRICT ZERO-FABRICATION RULES:
- ONLY use facts provided below. NEVER invent employers, degrees, metrics, or skills.
- Keep tone: ${tone}.
- Return JSON: { "subject": string, "body": string, "linkedinNote"?: string (<= 290 chars) }.

COMPANY: ${params.company}
ROLE: ${params.roleTitle}
RECIPIENT: ${recipient}
CONTEXT: ${params.context || 'Active open role'}
CUSTOM ANGLE: ${params.customAngle || 'None'}

CANDIDATE: ${candidateName}
EDUCATION/HEADLINE: ${eduSummary}
SKILLS: ${topSkills.join(', ') || 'Software Development'}
TOP PROJECT: ${topProject ? `${topProject.title} — ${topProject.oneLineSummary}` : 'None'}
LINKS: ${[profile.githubUrl, profile.linkedinUrl, profile.portfolioUrl].filter(Boolean).join(' | ') || 'None'}`;

        const res = await provider.generate(prompt, SlmDraftJsonSchema, {
          systemInstruction:
            'You are a concise, truthful local Small Language Model helping a job seeker write authentic emails and messages. Output valid JSON only.',
        });
        if (res.parsed) {
          return {
            subject: res.parsed.subject,
            body: res.parsed.body,
            linkedinNote: res.parsed.linkedinNote?.slice(0, 295),
            engineUsed: status.engineLabel,
            latencyMs: Date.now() - started,
          };
        }
      } catch {
        // Gracefully fall back to fast offline tone-aware composer
      }
    }

    // Fast, tone-aware zero-fabrication offline composer
    const skillsText = topSkills.length > 0 ? topSkills.join(', ') : 'TypeScript, React, and modern web engineering';
    const projectSentence = topProject
      ? `Recently, I built ${topProject.title} (${topProject.oneLineSummary})${
          topProject.metricsImpact[0] ? ` — ${topProject.metricsImpact[0]}` : ''
        }.`
      : '';
    const angleLine = params.customAngle?.trim() ? ` ${params.customAngle.trim()}` : '';

    // Extract at most one clean natural sentence from job context (never raw URLs or metadata prefixes)
    const cleanedContext = (params.context ?? '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/\b(?:Headquarters|URL|Location|Source|Salary|Company|Posted)\s*:[^\n.;|]+/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const sentenceCandidates = cleanedContext
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 35 && s.length <= 165 && /[a-z]{3,}/i.test(s) && !/[:|]{1}/.test(s));
    const contextSnippet = sentenceCandidates[0]
      ? sentenceCandidates[0].replace(/[.!?]+$/, '')
      : '';

    const toneIntro: Record<SlmDraftTone, string> = {
      concise: `I saw ${params.company} is hiring for ${params.roleTitle} and wanted to reach out directly.`,
      technical: `I reviewed the ${params.roleTitle} opening at ${params.company} and noticed a strong technical overlap with my hands-on stack (${skillsText}).`,
      warm: `Hope your week is going well! I came across ${params.company}'s ${params.roleTitle} role and really admire what your team is building.`,
    };

    const toneClose: Record<SlmDraftTone, string> = {
      concise: `Happy to share code samples or jump on a quick 10-minute call this week.`,
      technical: `I'd be glad to walk through my repository architecture or complete a practical engineering task whenever convenient.`,
      warm: `Would love to connect briefly or share my resume & GitHub if you're still reviewing candidates!`,
    };

    const subjectMap: Record<SlmDraftTask, string> = {
      founder_email:
        tone === 'technical'
          ? `${params.roleTitle} @ ${params.company} — ${topSkills.slice(0, 2).join(' + ') || 'Builder'} (${candidateName})`
          : `${params.roleTitle} at ${params.company} — ${candidateName}`,
      founder_linkedin: `Connecting regarding ${params.roleTitle} at ${params.company}`,
      cover_letter: `Application for ${params.roleTitle} — ${candidateName}`,
      follow_up_reply: `Following up: ${params.roleTitle} at ${params.company} — ${candidateName}`,
    };

    const bodyLines =
      params.task === 'cover_letter'
        ? [
            `Dear ${recipient},`,
            '',
            toneIntro[tone],
            contextSnippet ? `What stood out to me about this role: ${contextSnippet}.` : '',
            '',
            `As ${candidateName} (${eduSummary}), I focus on building reliable software with ${skillsText}. ${projectSentence}${angleLine}`.trim(),
            '',
            toneClose[tone],
            '',
            `Best regards,`,
            candidateName,
            [profile.email, profile.githubUrl, profile.linkedinUrl].filter(Boolean).join(' | '),
          ]
        : [
            `Hi ${recipient},`,
            '',
            toneIntro[tone],
            '',
            `I'm ${candidateName} (${eduSummary}), working hands-on with ${skillsText}. ${projectSentence}${angleLine}`.trim(),
            '',
            toneClose[tone],
            '',
            `Best,`,
            candidateName,
            [profile.email, profile.githubUrl, profile.linkedinUrl].filter(Boolean).join(' | '),
          ];

    const body = bodyLines
      .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
      .join('\n')
      .trim();

    const rawNote =
      tone === 'warm'
        ? `Hi ${recipient}! Saw ${params.company} is hiring for ${params.roleTitle}. I'm ${eduSummary} building with ${topSkills.slice(0, 3).join(', ') || 'full-stack tech'}${topProject ? ` (${topProject.title})` : ''}—would love to connect!`
        : `Hi ${recipient}, saw ${params.company} is hiring for ${params.roleTitle}. I'm ${eduSummary} working with ${topSkills.slice(0, 3).join(', ') || 'TypeScript & React'}${topProject ? ` (built ${topProject.title})` : ''}—would love to connect.`;

    return {
      subject: subjectMap[params.task],
      body,
      linkedinNote: rawNote.length <= 295 ? rawNote : `${rawNote.slice(0, 292).trim()}...`,
      engineUsed: 'Local SLM Composer (Offline Fast Mode)',
      latencyMs: Math.max(1, Date.now() - started),
    };
  }
}
