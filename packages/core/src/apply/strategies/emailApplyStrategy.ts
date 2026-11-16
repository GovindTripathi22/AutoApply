import fs from 'fs';
import path from 'path';
import type {
  ApplyEmailPreview,
  ApplySourceKey,
  ApplyStrategyResult,
  CandidateProfile,
  DocumentVersionRecord,
  NormalizedJobRecord,
} from '@autoapply/shared';
import type { ApplyStrategy, ApplyStrategyContext, EmailSendPayload } from '../types';

export interface ParsedEmailInstructions {
  recipientEmail: string;
  subject: string;
  matchedSubjectInstruction: boolean;
}

const SUBJECT_PATTERNS = [
  /subject\s*(?:line)?\s*(?:must\s*be|should\s*be|format|:)\s*["“']([^"”'\n]+)["”']/i,
  /with\s+the\s+subject\s*[:\s]+["“']([^"”'\n]+)["”']/i,
  /subject\s*[:\-]\s*([^\n.;]{4,140})/i,
];

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

export function extractEmailInstructions(
  job: Pick<NormalizedJobRecord, 'title' | 'company' | 'applyEmail' | 'applyUrl' | 'description'>,
  profile: Pick<CandidateProfile, 'fullName'>
): ParsedEmailInstructions {
  let recipientEmail = (job.applyEmail || '').trim();
  if (!recipientEmail && job.applyUrl.toLowerCase().startsWith('mailto:')) {
    recipientEmail = job.applyUrl.slice(7).split('?')[0].trim();
  }
  if (!recipientEmail) {
    const matches = job.description.match(EMAIL_PATTERN) ?? [];
    recipientEmail =
      matches.find((e) => !e.endsWith('.png') && !e.endsWith('.jpg') && !e.includes('example.com')) ??
      matches[0] ??
      '';
  }

  let subject = '';
  let matchedSubjectInstruction = false;

  for (const regex of SUBJECT_PATTERNS) {
    const match = job.description.match(regex);
    if (match?.[1]) {
      subject = match[1].trim();
      matchedSubjectInstruction = true;
      break;
    }
  }

  if (matchedSubjectInstruction && subject) {
    const candidateName = profile.fullName || 'Applicant';
    subject = subject
      .replace(/<\s*(?:your\s+)?name\s*>|\[\s*(?:your\s+)?name\s*\]|\{\s*name\s*\}/gi, candidateName)
      .replace(/<\s*(?:job\s+)?role\s*>|\[\s*(?:job\s+)?role\s*\]|\[\s*position\s*\]/gi, job.title)
      .replace(/<\s*company\s*>|\[\s*company\s*\]/gi, job.company);
  } else {
    subject = `Application: ${job.title} — ${profile.fullName || 'Candidate'}`;
  }

  return {
    recipientEmail,
    subject: subject.slice(0, 180),
    matchedSubjectInstruction,
  };
}

export function buildConciseEmailBody(
  job: NormalizedJobRecord,
  profile: CandidateProfile,
  docs: DocumentVersionRecord
): string {
  const firstParagraph = docs.coverLetterText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 40 && !/^dear\b/i.test(p))[0];

  const signOff = [profile.fullName, profile.phone, profile.linkedinUrl || profile.githubUrl]
    .filter(Boolean)
    .join(' | ');

  return [
    `Hello ${job.company} Hiring Team,`,
    '',
    `Please find attached my tailored resume and cover letter for the ${job.title} position.`,
    firstParagraph ? `\n${firstParagraph}` : '',
    '',
    'Best regards,',
    signOff || profile.email,
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

export async function defaultSendEmail(
  payload: EmailSendPayload,
  getSecret: (key: 'smtp_password' | 'gmail_access_token') => string | null,
  smtpConfig: { host: string; port: number; secure: boolean; user: string }
): Promise<{ messageId: string; transport: string }> {
  if (payload.transport === 'gmail_api') {
    const token = getSecret('gmail_access_token');
    if (!token) {
      throw new Error('Gmail API selected, but Gmail access token is not configured in Settings Vault.');
    }
    const boundary = `autoapply_${Date.now()}`;
    const mimeParts: string[] = [
      `From: ${payload.from}`,
      `To: ${payload.to}`,
      `Subject: ${payload.subject}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      payload.bodyText,
    ];

    for (const att of payload.attachments) {
      if (fs.existsSync(att.path)) {
        const b64 = fs.readFileSync(att.path).toString('base64');
        mimeParts.push(
          `--${boundary}`,
          `Content-Type: application/pdf; name="${att.filename}"`,
          'Content-Transfer-Encoding: base64',
          `Content-Disposition: attachment; filename="${att.filename}"`,
          '',
          b64
        );
      }
    }
    mimeParts.push(`--${boundary}--`);

    const raw = Buffer.from(mimeParts.join('\r\n'))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gmail API send failed (${res.status}): ${txt.slice(0, 200)}`);
    }
    const json = (await res.json()) as { id?: string };
    return { messageId: json.id ?? 'gmail-sent', transport: 'gmail_api' };
  }

  // SMTP via nodemailer
  const pass = getSecret('smtp_password');
  if (!smtpConfig.host || !smtpConfig.user || !pass) {
    throw new Error('SMTP host, user, and encrypted SMTP password must be configured in Settings before sending.');
  }

  const nodemailer = await import('nodemailer');
  const transporter = nodemailer.createTransport({
    host: smtpConfig.host,
    port: smtpConfig.port,
    secure: smtpConfig.secure,
    auth: {
      user: smtpConfig.user,
      pass,
    },
  });

  const info = await transporter.sendMail({
    from: payload.from || smtpConfig.user,
    to: payload.to,
    subject: payload.subject,
    text: payload.bodyText,
    attachments: payload.attachments
      .filter((a) => fs.existsSync(a.path))
      .map((a) => ({ filename: a.filename, path: a.path })),
  });

  return { messageId: info.messageId || 'smtp-sent', transport: 'smtp' };
}

export class EmailApplyStrategy implements ApplyStrategy {
  readonly id = 'email_apply';
  readonly name = 'Email Apply (SMTP / Gmail API)';

  canHandle(job: NormalizedJobRecord, sourceKey: ApplySourceKey): boolean {
    if (sourceKey === 'email' || job.applyMethod === 'email') return true;
    if (job.applyEmail && job.applyEmail.includes('@')) return true;
    return false;
  }

  async apply(ctx: ApplyStrategyContext): Promise<ApplyStrategyResult> {
    const settings = ctx.deps.settingsStore.getSettings();
    const parsed = extractEmailInstructions(ctx.job, ctx.profile);

    if (!parsed.recipientEmail) {
      return {
        status: 'failed',
        strategyId: this.id,
        message: 'Could not extract a recipient email address from job posting.',
        screenshots: [],
        answeredQuestions: [],
        filledFields: {},
      };
    }

    const attachments: Array<{ filename: string; path: string }> = [];
    const safeName = (ctx.profile.fullName || 'Candidate').replace(/[^a-zA-Z0-9]+/g, '_');
    if (ctx.docs.resumePdfPath && fs.existsSync(ctx.docs.resumePdfPath)) {
      attachments.push({
        filename: `${safeName}_Resume.pdf`,
        path: ctx.docs.resumePdfPath,
      });
    }
    if (ctx.docs.coverLetterPdfPath && fs.existsSync(ctx.docs.coverLetterPdfPath)) {
      attachments.push({
        filename: `${safeName}_Cover_Letter.pdf`,
        path: ctx.docs.coverLetterPdfPath,
      });
    }

    const bodyText = buildConciseEmailBody(ctx.job, ctx.profile, ctx.docs);
    const fromEmail = settings.smtpFromEmail || settings.smtpUser || ctx.profile.email;

    const preview: ApplyEmailPreview = {
      to: parsed.recipientEmail,
      subject: parsed.subject,
      body: bodyText,
      attachments: attachments.map((a) => a.filename),
      transport: settings.emailTransport,
    };

    const filledFields: Record<string, string> = {
      to: parsed.recipientEmail,
      subject: parsed.subject,
      attachments: preview.attachments.join(', '),
      transport: settings.emailTransport,
    };

    if (ctx.dryRun) {
      return {
        status: 'success',
        strategyId: this.id,
        message: `Dry-run email prepared to ${parsed.recipientEmail} with subject "${parsed.subject}" (${attachments.length} attachment(s)).`,
        screenshots: [],
        answeredQuestions: [],
        filledFields,
        emailPreview: preview,
      };
    }

    if (ctx.mode === 'manual') {
      return {
        status: 'needs_human',
        strategyId: this.id,
        message: `Manual email mode: draft prepared for ${parsed.recipientEmail}. Send manually and mark submitted.`,
        screenshots: [],
        answeredQuestions: [],
        filledFields,
        emailPreview: preview,
        requiresFinalReview: true,
        humanPrompt: `Send email to ${parsed.recipientEmail} with subject "${parsed.subject}" and confirm once sent.`,
        pendingQuestion: {
          id: '__confirm_submit__',
          question: `Confirm you sent email to ${parsed.recipientEmail}?`,
          fieldType: 'confirm_submit',
          reason: 'Manual mode leaves final email dispatch to you.',
        },
      };
    }

    if (ctx.mode === 'review_first' && !ctx.approvedFinalSubmit) {
      return {
        status: 'needs_human',
        strategyId: this.id,
        message: `Review email before sending to ${parsed.recipientEmail} (${parsed.matchedSubjectInstruction ? 'matched JD subject format' : 'standard subject'}).`,
        screenshots: [],
        answeredQuestions: [],
        filledFields,
        emailPreview: preview,
        requiresFinalReview: true,
        humanPrompt: `Approve email to ${parsed.recipientEmail} with subject "${parsed.subject}"?`,
        pendingQuestion: {
          id: '__confirm_submit__',
          question: `Approve sending email to ${parsed.recipientEmail} ("${parsed.subject}")?`,
          fieldType: 'confirm_submit',
          reason: 'Review-first mode requires approval before dispatching external email.',
        },
      };
    }

    const sendFn =
      ctx.deps.sendEmailFn ??
      ((payload) =>
        defaultSendEmail(
          payload,
          (k) => ctx.deps.settingsStore.getSecret(k),
          {
            host: settings.smtpHost,
            port: settings.smtpPort,
            secure: settings.smtpSecure,
            user: settings.smtpUser,
          }
        ));

    const sent = await ctx.deps.rateLimiter.guardExternalAction(
      {
        actionType: 'send_email',
        target: parsed.recipientEmail,
        limits: {
          maxPerMinute: settings.maxExternalActionsPerMinute,
          maxPerDay: settings.maxExternalActionsPerDay,
        },
      },
      () =>
        sendFn({
          to: parsed.recipientEmail,
          from: fromEmail,
          subject: parsed.subject,
          bodyText,
          attachments,
          transport: settings.emailTransport,
        })
    );

    return {
      status: 'success',
      strategyId: this.id,
      message: `Sent email application to ${parsed.recipientEmail} via ${sent.transport} (ID: ${sent.messageId}).`,
      screenshots: [],
      answeredQuestions: [],
      filledFields,
      emailPreview: preview,
    };
  }
}
