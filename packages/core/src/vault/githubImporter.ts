import {
  ProjectInputSchema,
  type GitHubRepoSummary,
  type ProjectInput,
} from '@autoapply/shared';
import type { LlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';

interface GitHubApiRepo {
  name?: string;
  full_name?: string;
  description?: string | null;
  html_url?: string;
  homepage?: string | null;
  language?: string | null;
  topics?: string[];
  stargazers_count?: number;
  updated_at?: string;
  default_branch?: string;
  fork?: boolean;
}

export async function fetchGitHubRepos(
  username: string,
  fetchFn: typeof fetch = fetch
): Promise<GitHubRepoSummary[]> {
  const cleanUser = username.trim().replace(/^@/, '');
  if (!cleanUser) {
    throw new Error('GitHub username is required');
  }

  const res = await fetchFn(
    `https://api.github.com/users/${encodeURIComponent(cleanUser)}/repos?sort=updated&per_page=20`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'AutoApply-Desktop',
      },
      signal: AbortSignal.timeout(15_000),
    }
  );

  if (res.status === 404) {
    throw new Error(`GitHub user "${cleanUser}" was not found.`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GitHub API HTTP ${res.status}: ${body || res.statusText}`);
  }

  const repos = (await res.json()) as GitHubApiRepo[];
  return repos
    .filter((r) => Boolean(r.name && r.html_url))
    .map((r) => ({
      name: r.name!,
      fullName: r.full_name ?? `${cleanUser}/${r.name}`,
      description: r.description ?? '',
      htmlUrl: r.html_url!,
      homepage: r.homepage ?? '',
      language: r.language ?? '',
      topics: Array.isArray(r.topics) ? r.topics : [],
      stargazersCount: r.stargazers_count ?? 0,
      updatedAt: r.updated_at ?? '',
      defaultBranch: r.default_branch ?? 'main',
    }));
}

export async function fetchGitHubReadme(
  username: string,
  repoName: string,
  fetchFn: typeof fetch = fetch
): Promise<string | null> {
  const res = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(username.trim())}/${encodeURIComponent(repoName.trim())}/readme`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'AutoApply-Desktop',
      },
      signal: AbortSignal.timeout(12_000),
    }
  );

  if (!res.ok) {
    return null;
  }

  const data = (await res.json()) as { content?: string; encoding?: string };
  if (data.content && data.encoding === 'base64') {
    return Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8');
  }
  return null;
}

export async function draftProjectFromGitHub(params: {
  username: string;
  repoName: string;
  provider: LlmProvider;
  fetchFn?: typeof fetch;
  logger?: StructuredLogger;
}): Promise<{
  draft: ProjectInput;
  readmeFound: boolean;
  providerUsed: string;
}> {
  const fetchFn = params.fetchFn ?? fetch;
  const cleanUser = params.username.trim().replace(/^@/, '');
  const cleanRepo = params.repoName.trim();

  const repoRes = await fetchFn(
    `https://api.github.com/repos/${encodeURIComponent(cleanUser)}/${encodeURIComponent(cleanRepo)}`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'AutoApply-Desktop',
      },
      signal: AbortSignal.timeout(12_000),
    }
  );

  if (!repoRes.ok) {
    throw new Error(`Failed to fetch repository ${cleanUser}/${cleanRepo}: HTTP ${repoRes.status}`);
  }

  const repo = (await repoRes.json()) as GitHubApiRepo;
  const readme = await fetchGitHubReadme(cleanUser, cleanRepo, fetchFn);
  const clippedReadme = readme ? readme.slice(0, 10_000) : 'No README available.';

  const prompt = `Draft a structured Project Vault entry from this GitHub repository metadata and README.
CRITICAL RULES:
- Use ONLY facts explicitly stated in the repository metadata or README.
- NEVER invent metrics, latency numbers, user counts, or technologies not mentioned.
- If no metrics are present in the README, return metricsImpact as [].
- domainTags should pick from: fullstack, ML, AI, data, DevOps, mobile, backend, frontend, systems, security.
- Set sourceType to "github".

Repository Metadata:
- Name: ${repo.name ?? cleanRepo}
- Description: ${repo.description ?? ''}
- Primary Language: ${repo.language ?? ''}
- Topics: ${(repo.topics ?? []).join(', ')}
- URL: ${repo.html_url ?? ''}
- Homepage: ${repo.homepage ?? ''}

README Content:
${clippedReadme}

Return JSON matching:
{
  "title": string,
  "oneLineSummary": string,
  "detailedDescription": string,
  "problem": string,
  "solution": string,
  "techStackTags": string[],
  "domainTags": string[],
  "role": string,
  "metricsImpact": string[],
  "githubUrl": string,
  "demoUrl": string,
  "startDate": string,
  "endDate": string,
  "featured": false,
  "sourceType": "github"
}`;

  const result = await params.provider.generate(prompt, ProjectInputSchema, {
    systemInstruction:
      'You draft factual portfolio project summaries strictly grounded in GitHub READMEs. Output valid JSON only.',
  });

  if (!result.parsed) {
    throw new Error('LLM failed to produce schema-validated project JSON.');
  }

  const draft: ProjectInput = {
    ...result.parsed,
    githubUrl: result.parsed.githubUrl || repo.html_url || '',
    demoUrl: result.parsed.demoUrl || repo.homepage || '',
    sourceType: 'github',
  };

  params.logger?.info('github-import', `Drafted project from ${cleanUser}/${cleanRepo}`, {
    readmeFound: Boolean(readme),
    provider: result.provider,
  });

  return {
    draft,
    readmeFound: Boolean(readme),
    providerUsed: `${result.provider} (${result.model})`,
  };
}
