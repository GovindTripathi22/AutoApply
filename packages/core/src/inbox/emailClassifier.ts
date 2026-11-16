import { z } from 'zod';
import type {
  EmailClassification,
  ExtractedEmailDetails,
} from '@autoapply/shared';
import type { LlmProvider } from '../llm/types';

export interface ParsedEmailInput {
  fromName?: string;
  fromEmail: string;
  toEmail?: string;
  subject: string;
  bodyText: string;
  threadId?: string | null;
  receivedAt?: string;
}

export interface EmailClassificationOutput {
  classification: EmailClassification;
  confidence: number;
  extractedDetails: ExtractedEmailDetails;
  detectedCompany?: string;
  detectedRole?: string;
  isSchedulingConfirmation: boolean;
}

export function extractDomainFromEmail(email: string): string {
  const match = email.toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})/i);
  return match ? match[1] : '';
}

export function parseBoardNotificationEmail(input: {
  fromEmail: string;
  subject: string;
  bodyText: string;
}): {
  classification?: EmailClassification;
  confidence: number;
  platformNotice: string | null;
  detectedCompany?: string;
  detectedRole?: string;
} {
  const fromLower = input.fromEmail.toLowerCase();
  const combined = `${input.subject}\n${input.bodyText}`;

  const isLinkedIn =
    fromLower.includes('linkedin.com') || /\blinkedin\b/i.test(input.subject);
  const isNaukri =
    fromLower.includes('naukri.com') || /\bnaukri\b/i.test(input.subject);

  if (!isLinkedIn && !isNaukri) {
    return { confidence: 0, platformNotice: null };
  }

  let detectedRole: string | undefined;
  let detectedCompany: string | undefined;

  // Common pattern: "Your application to Senior Engineer at Acme Corp"
  const appToMatch = combined.match(
    /(?:your application (?:to|for)|applied (?:to|for))\s+([^\n\r]+?)\s+at\s+([A-Z0-9][A-Za-z0-9&.,'\-\s]{1,60?})(?:[\n\r.,!]|was|has|$)/i
  );
  if (appToMatch) {
    detectedRole = appToMatch[1].trim();
    detectedCompany = appToMatch[2].trim();
  } else {
    const subjDash = input.subject.match(/:\s*([^-\n]+?)\s*-\s*([^-\n]+)$/);
    if (subjDash) {
      detectedRole = subjDash[1].trim();
      detectedCompany = subjDash[2].trim();
    }
  }

  if (/your application was viewed|viewed your application|recruiter viewed/i.test(combined)) {
    return {
      classification: 'acknowledgment',
      confidence: 0.94,
      platformNotice: isLinkedIn ? 'linkedin_viewed' : 'naukri_viewed',
      detectedCompany,
      detectedRole,
    };
  }

  if (
    /not selected|not shortlisted|application was not|unfortunately.*not|position has been filled/i.test(
      combined
    )
  ) {
    const platformNotice = isLinkedIn
      ? 'linkedin_not_selected'
      : /not shortlisted/i.test(combined)
        ? 'naukri_not_shortlisted'
        : 'naukri_not_selected';
    return {
      classification: 'rejection',
      confidence: 0.95,
      platformNotice,
      detectedCompany,
      detectedRole,
    };
  }

  if (/shortlisted|moved to the next stage/i.test(combined)) {
    return {
      classification: 'recruiter_reply',
      confidence: 0.9,
      platformNotice: isNaukri ? 'naukri_shortlisted' : 'linkedin_shortlisted',
      detectedCompany,
      detectedRole,
    };
  }

  if (/application was sent|thank you for applying|application submitted/i.test(combined)) {
    return {
      classification: 'acknowledgment',
      confidence: 0.9,
      platformNotice: isLinkedIn ? 'linkedin_sent' : 'naukri_sent',
      detectedCompany,
      detectedRole,
    };
  }

  return {
    confidence: 0,
    platformNotice: null,
    detectedCompany,
    detectedRole,
  };
}

function tryParseInterviewDateRange(
  text: string,
  referenceIso?: string
): { dates: string[]; startIso: string | null; endIso: string | null } {
  const dates: string[] = [];
  const patterns = [
    /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,\s+[A-Z][a-z]+\s+\d{1,2}(?:,\s+\d{4})?(?:\s+(?:at|@)\s+\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm)?(?:\s*[A-Z]{2,4})?)?/g,
    /\b\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g,
    /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}(?:\s+(?:at|@)\s+\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm)?)?/g,
  ];

  for (const re of patterns) {
    const matches = text.match(re);
    if (matches) {
      for (const m of matches) {
        const clean = m.trim();
        if (!dates.includes(clean)) dates.push(clean);
      }
    }
  }

  let startIso: string | null = null;
  let endIso: string | null = null;
  for (const rawDate of dates) {
    const normalized = rawDate
      .replace(/\s+(?:at|@)\s+/i, ' ')
      .replace(/\s+(PST|PDT|EST|EDT|UTC|IST|GMT)\b/i, '');
    const parsed = new Date(normalized);
    if (!Number.isNaN(parsed.getTime())) {
      // If year was omitted and parsed defaulted to 2001, adjust to reference year
      if (parsed.getFullYear() < 2020 && referenceIso) {
        const refYear = new Date(referenceIso).getFullYear();
        parsed.setFullYear(refYear);
      }
      startIso = parsed.toISOString();
      endIso = new Date(parsed.getTime() + 45 * 60_000).toISOString();
      break;
    }
  }

  return { dates: dates.slice(0, 5), startIso, endIso };
}

export function extractEmailDetails(
  input: ParsedEmailInput,
  platformNotice: string | null = null
): ExtractedEmailDetails {
  const full = `${input.subject}\n${input.bodyText}`;
  const { dates, startIso, endIso } = tryParseInterviewDateRange(full, input.receivedAt);

  const linkMatches = full.match(/https?:\/\/[^\s<>"')]+/gi) ?? [];
  const cleanLinks = Array.from(
    new Set(
      linkMatches
        .map((u) => u.replace(/[.,;!?]+$/, ''))
        .filter((u) => !/unsubscribe|tracking|pixel|logo|linkedin\.com\/comm\/psettings/i.test(u))
    )
  ).slice(0, 8);

  let interviewer: string | null = null;
  const interviewerMatch =
    full.match(/(?:\b(?:interview(?:ing)?|screen|call|meeting)\b[^.\n]{0,80}?\bwith|\b(?:hosted by|meet with|recruiter[:\s]+))\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})/) ??
    full.match(/(?:Best|Regards|Thanks|Sincerely),?\s*\n+\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})/m);
  if (interviewerMatch) {
    interviewer = interviewerMatch[1].trim();
  } else if (input.fromName && !/no-?reply|notifications?|talent|recruiting|careers/i.test(input.fromName)) {
    interviewer = input.fromName.trim();
  }

  const deadlines: string[] = [];
  const deadlineMatches =
    full.match(/(?:complete(?:\s+the\s+assessment)?|submit|respond|confirm|rsvp|due)[^.\n]{0,40}?\b(?:by|before|no later than)\s+([^\n.,;!?]{4,60})/gi) ??
    [];
  for (const d of deadlineMatches) {
    deadlines.push(d.trim());
  }

  return {
    dates,
    startIso,
    endIso,
    links: cleanLinks,
    interviewer,
    deadlines: Array.from(new Set(deadlines)).slice(0, 4),
    platformNotice,
  };
}

export function classifyEmailDeterministic(input: ParsedEmailInput): EmailClassificationOutput {
  const boardParsed = parseBoardNotificationEmail(input);
  const details = extractEmailDetails(input, boardParsed.platformNotice);
  const full = `${input.subject}\n${input.bodyText}`.toLowerCase();

  if (boardParsed.classification) {
    return {
      classification: boardParsed.classification,
      confidence: boardParsed.confidence,
      extractedDetails: details,
      detectedCompany: boardParsed.detectedCompany,
      detectedRole: boardParsed.detectedRole,
      isSchedulingConfirmation: false,
    };
  }

  // Offer (check before interview/acknowledgment because offers often say "thank you")
  if (
    /\b(?:pleased to offer|formal offer|offer letter|job offer|compensation package|extend an offer|welcome to the team)\b/i.test(
      full
    )
  ) {
    return {
      classification: 'offer',
      confidence: 0.94,
      extractedDetails: details,
      isSchedulingConfirmation: false,
    };
  }

  // Rejection
  if (
    /\b(?:unfortunately|not selected|moved forward with other|decided not to move forward|regret to inform|not moving forward|we will not be proceeding|position has been filled|other candidates whose)\b/i.test(
      full
    )
  ) {
    return {
      classification: 'rejection',
      confidence: 0.93,
      extractedDetails: details,
      isSchedulingConfirmation: false,
    };
  }

  // Assessment / Coding Challenge / Take-home
  if (
    /\b(?:hackerrank|codility|codesignal|karat|testgorilla|take-home|technical assessment|coding challenge|online assessment|skills assessment|complete the test)\b/i.test(
      full
    )
  ) {
    return {
      classification: 'assessment',
      confidence: 0.92,
      extractedDetails: details,
      isSchedulingConfirmation: false,
    };
  }

  // Interview Invite / Scheduling
  const hasMeetingOrSchedLink = details.links.some((l) =>
    /zoom\.us|meet\.google\.com|teams\.microsoft\.com|calendly\.com|cal\.com|goodtime\.io|ashbyhq\.com\/schedule/i.test(
      l
    )
  );
  const hasInterviewTerms =
    /\b(?:schedule (?:an?|your) interview|interview invit(?:e|ation)|invite you to (?:an? )?interview|phone screen|technical screen|onsite interview|panel interview|availability for a call|book a time|calendar invite)\b/i.test(
      full
    );

  if (hasInterviewTerms || (hasMeetingOrSchedLink && /\binterview|chat|call|screen\b/i.test(full))) {
    const isSchedulingConfirmation =
      /\b(?:confirm(?:ed|ing)?|please reply to confirm|confirm your availability|works for you|let us know if this time)\b/i.test(
        full
      ) || Boolean(details.startIso);
    return {
      classification: 'interview_invite',
      confidence: 0.91,
      extractedDetails: details,
      isSchedulingConfirmation,
    };
  }

  // Application Acknowledgment
  if (
    /\b(?:thank you for applying|thanks for applying|we received your application|application received|application confirmation|has been received|successfully submitted your application)\b/i.test(
      full
    )
  ) {
    return {
      classification: 'acknowledgment',
      confidence: 0.9,
      extractedDetails: details,
      isSchedulingConfirmation: false,
    };
  }

  // Recruiter Reply
  if (
    /\b(?:recruiter|talent acquisition|hiring manager|hiring team|follow up on your application|reviewing your resume|next steps|quick call|interested in your background)\b/i.test(
      full
    )
  ) {
    return {
      classification: 'recruiter_reply',
      confidence: 0.78,
      extractedDetails: details,
      isSchedulingConfirmation: /\bavailability|schedule|slot|time\b/i.test(full),
    };
  }

  return {
    classification: 'other',
    confidence: 0.45,
    extractedDetails: details,
    isSchedulingConfirmation: false,
  };
}

const LlmClassifySchema = z.object({
  classification: z.enum([
    'acknowledgment',
    'interview_invite',
    'assessment',
    'recruiter_reply',
    'rejection',
    'offer',
    'other',
  ]),
  confidence: z.number().min(0).max(1),
  interviewer: z.string().nullable().optional(),
  deadlines: z.array(z.string()).optional(),
  isSchedulingConfirmation: z.boolean().optional(),
});

export async function classifyEmailWithLlm(
  input: ParsedEmailInput,
  llmProvider?: LlmProvider | null
): Promise<EmailClassificationOutput> {
  const det = classifyEmailDeterministic(input);
  if (det.confidence >= 0.72 || !llmProvider) {
    return det;
  }

  try {
    const prompt = [
      'Classify this job-application-related email into one of: acknowledgment, interview_invite, assessment, recruiter_reply, rejection, offer, other.',
      `From: ${input.fromName ?? ''} <${input.fromEmail}>`,
      `Subject: ${input.subject}`,
      `Body:\n${input.bodyText.slice(0, 2500)}`,
      'Return JSON: { "classification": string, "confidence": number, "interviewer": string|null, "deadlines": string[], "isSchedulingConfirmation": boolean }.',
    ].join('\n\n');

    const res = await llmProvider.generate(prompt, LlmClassifySchema, {
      systemInstruction:
        'You are an accurate email classifier for job applications. Never fabricate facts.',
    });
    const parsed = LlmClassifySchema.safeParse(res.parsed);
    if (parsed.success) {
      return {
        classification: parsed.data.classification,
        confidence: Math.max(det.confidence, parsed.data.confidence),
        extractedDetails: {
          ...det.extractedDetails,
          interviewer: parsed.data.interviewer ?? det.extractedDetails.interviewer,
          deadlines:
            parsed.data.deadlines && parsed.data.deadlines.length > 0
              ? parsed.data.deadlines
              : det.extractedDetails.deadlines,
        },
        detectedCompany: det.detectedCompany,
        detectedRole: det.detectedRole,
        isSchedulingConfirmation:
          parsed.data.isSchedulingConfirmation ?? det.isSchedulingConfirmation,
      };
    }
  } catch {
    // Offline/unavailable LLM safely falls back to deterministic classification
  }

  return det;
}

export function draftSuggestedReply(params: {
  classification: EmailClassification;
  fromName: string;
  subject: string;
  company: string;
  role: string;
  candidateName: string;
  details: ExtractedEmailDetails;
}): {
  suggestedReplySubject: string | null;
  suggestedReplyBody: string | null;
} {
  const { classification, fromName, subject, company, role, candidateName, details } = params;
  if (classification === 'acknowledgment' || classification === 'rejection' || classification === 'other') {
    return { suggestedReplySubject: null, suggestedReplyBody: null };
  }

  const greetingName =
    fromName && !/no-?reply|notifications?|careers|talent/i.test(fromName)
      ? fromName.split(/\s+/)[0]
      : details.interviewer?.split(/\s+/)[0] || 'Hiring Team';

  const replySubject = /^re:/i.test(subject) ? subject : `Re: ${subject}`;
  const signOff = candidateName?.trim() || 'Candidate';
  const roleLabel = role ? `${role} role` : 'position';
  const companyLabel = company ? ` at ${company}` : '';

  if (classification === 'interview_invite') {
    const slotText = details.dates[0]
      ? `Thank you for the interview invitation for the ${roleLabel}${companyLabel}. I am happy to confirm my availability for ${details.dates[0]}.`
      : `Thank you for reaching out regarding the ${roleLabel}${companyLabel}. I would be delighted to speak with the team and can share open times that work best for your schedule.`;
    return {
      suggestedReplySubject: replySubject,
      suggestedReplyBody: `Hi ${greetingName},\n\n${slotText}\n\nPlease let me know if any additional materials would be helpful ahead of our conversation.\n\nBest regards,\n${signOff}`,
    };
  }

  if (classification === 'assessment') {
    const deadlineNote = details.deadlines[0]
      ? ` I have noted the timeline (${details.deadlines[0]}) and will ensure it is completed promptly.`
      : ' I will complete the assessment promptly and follow up once submitted.';
    return {
      suggestedReplySubject: replySubject,
      suggestedReplyBody: `Hi ${greetingName},\n\nThank you for sending over the assessment for the ${roleLabel}${companyLabel}.${deadlineNote}\n\nBest regards,\n${signOff}`,
    };
  }

  if (classification === 'offer') {
    return {
      suggestedReplySubject: replySubject,
      suggestedReplyBody: `Hi ${greetingName},\n\nThank you very much for extending the offer for the ${roleLabel}${companyLabel}. I am excited about the opportunity and am reviewing the offer details carefully. I will follow up shortly with any questions or confirmation.\n\nBest regards,\n${signOff}`,
    };
  }

  // recruiter_reply
  return {
    suggestedReplySubject: replySubject,
    suggestedReplyBody: `Hi ${greetingName},\n\nThank you for following up regarding the ${roleLabel}${companyLabel}. I remain very interested in the opportunity and am happy to provide any additional details or connect at a time that works for you.\n\nBest regards,\n${signOff}`,
  };
}
