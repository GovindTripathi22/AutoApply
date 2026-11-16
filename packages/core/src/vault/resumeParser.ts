import mammoth from 'mammoth';
import { extractText } from 'unpdf';
import {
  ParsedResumeDraftSchema,
  type ParsedResumeDraft,
} from '@autoapply/shared';
import type { LlmProvider } from '../llm';
import type { StructuredLogger } from '../logger';

export async function extractResumeText(params: {
  fileName: string;
  mimeType?: string;
  buffer: Buffer;
}): Promise<string> {
  const lowerName = params.fileName.toLowerCase();
  const mime = (params.mimeType ?? '').toLowerCase();

  if (lowerName.endsWith('.pdf') || mime.includes('pdf')) {
    const result = await extractText(new Uint8Array(params.buffer), { mergePages: true });
    const text = Array.isArray(result.text) ? result.text.join('\n') : String(result.text ?? '');
    return text.trim();
  }

  if (
    lowerName.endsWith('.docx') ||
    mime.includes('wordprocessingml.document')
  ) {
    const result = await mammoth.extractRawText({ buffer: params.buffer });
    return (result.value ?? '').trim();
  }

  if (lowerName.endsWith('.txt') || lowerName.endsWith('.md') || mime.startsWith('text/')) {
    return params.buffer.toString('utf8').trim();
  }

  throw new Error(
    `Unsupported resume format "${params.fileName}". Upload a .pdf, .docx, .txt, or .md file.`
  );
}

export async function parseResumeWithLlm(params: {
  fileName: string;
  mimeType?: string;
  base64Content: string;
  provider: LlmProvider;
  logger?: StructuredLogger;
}): Promise<{
  draft: ParsedResumeDraft;
  extractedCharacters: number;
  providerUsed: string;
}> {
  const buffer = Buffer.from(params.base64Content, 'base64');
  const rawText = await extractResumeText({
    fileName: params.fileName,
    mimeType: params.mimeType,
    buffer,
  });

  if (!rawText || rawText.length < 20) {
    throw new Error('Could not extract readable text from the uploaded resume file.');
  }

  const clippedText = rawText.slice(0, 16_000);
  const prompt = `Extract structured candidate profile data from the resume text below.
CRITICAL RULES:
- Extract ONLY facts explicitly stated in the resume text.
- NEVER fabricate skills, employers, degrees, dates, GPAs, or metrics.
- If a field is not present, return an empty string "" or empty array [].
- For skills, map category to one of: "Language", "Framework", "Database", "Cloud & DevOps", "AI / ML", "Tools", "Soft Skill", "Other", and estimate years as a number only if stated or inferable from explicit role dates (otherwise 1).
- For projects, set sourceType to "resume" and include only metrics/impact explicitly written in the text.

Return a single JSON object matching this shape:
{
  "fullName": string,
  "email": string,
  "phone": string,
  "location": string,
  "headline": string,
  "summary": string,
  "linkedinUrl": string,
  "githubUrl": string,
  "portfolioUrl": string,
  "skills": [{ "name": string, "category": string, "years": number }],
  "education": [{ "id": string, "school": string, "degree": string, "field": string, "startDate": string, "endDate": string, "gpa": string }],
  "experience": [{ "id": string, "company": string, "title": string, "location": string, "startDate": string, "endDate": string, "current": boolean, "bullets": string[] }],
  "certifications": [{ "id": string, "name": string, "issuer": string, "date": string, "url": string }],
  "achievements": [{ "id": string, "title": string, "description": string, "date": string }],
  "languages": [{ "id": string, "name": string, "proficiency": string }],
  "projects": [{ "title": string, "oneLineSummary": string, "detailedDescription": string, "problem": string, "solution": string, "techStackTags": string[], "domainTags": string[], "role": string, "metricsImpact": string[], "githubUrl": string, "demoUrl": string, "startDate": string, "endDate": string, "featured": false, "sourceType": "resume" }]
}

RESUME TEXT:
${clippedText}`;

  const result = await params.provider.generate(prompt, ParsedResumeDraftSchema, {
    systemInstruction:
      'You are a strict, zero-fabrication resume parser. Output valid JSON only.',
  });

  if (!result.parsed) {
    throw new Error('LLM failed to return schema-validated resume JSON.');
  }

  params.logger?.info('resume-import', `Parsed resume "${params.fileName}" via ${result.provider}`, {
    extractedCharacters: rawText.length,
    skillsFound: result.parsed.skills.length,
    experiencesFound: result.parsed.experience.length,
    projectsFound: result.parsed.projects.length,
  });

  return {
    draft: result.parsed,
    extractedCharacters: rawText.length,
    providerUsed: `${result.provider} (${result.model})`,
  };
}
