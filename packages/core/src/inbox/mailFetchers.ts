export interface FetchedInboxMessage {
  externalMessageId: string;
  threadId: string | null;
  provider: 'gmail_oauth' | 'imap';
  fromName: string;
  fromEmail: string;
  toEmail: string;
  subject: string;
  snippet: string;
  bodyText: string;
  receivedAt: string;
}

function decodeBase64Url(encoded: string): string {
  const norm = encoded.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(norm, 'base64').toString('utf8');
}

function stripBasicHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseAddressHeader(raw: string): { name: string; email: string } {
  const match = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (match) {
    return { name: match[1].trim(), email: match[2].trim() };
  }
  const emailOnly = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return {
    name: '',
    email: emailOnly ? emailOnly[0] : raw.trim(),
  };
}

interface GmailPayloadPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPayloadPart[];
  headers?: Array<{ name?: string; value?: string }>;
}

function extractGmailBodyText(payload?: GmailPayloadPart): string {
  if (!payload) return '';
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64Url(payload.body.data).trim();
  }
  if (payload.parts && payload.parts.length > 0) {
    for (const part of payload.parts) {
      const plain = extractGmailBodyText(part);
      if (plain) return plain;
    }
  }
  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return stripBasicHtml(decodeBase64Url(payload.body.data));
  }
  if (payload.body?.data) {
    return decodeBase64Url(payload.body.data).trim();
  }
  return '';
}

export async function fetchGmailMessages(params: {
  accessToken: string;
  maxResults?: number;
  query?: string;
  fetchFn?: typeof fetch;
}): Promise<FetchedInboxMessage[]> {
  const fetchFn = params.fetchFn ?? fetch;
  const maxResults = params.maxResults ?? 25;
  const q = params.query ?? 'newer_than:14d';

  const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}&q=${encodeURIComponent(q)}`;
  const listRes = await fetchFn(listUrl, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });

  if (!listRes.ok) {
    const errText = await listRes.text().catch(() => '');
    throw new Error(`Gmail API list failed (${listRes.status}): ${errText.slice(0, 240)}`);
  }

  const listJson = (await listRes.json()) as {
    messages?: Array<{ id: string; threadId?: string }>;
  };

  const refs = listJson.messages ?? [];
  const results: FetchedInboxMessage[] = [];

  for (const ref of refs) {
    const msgRes = await fetchFn(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=full`,
      {
        headers: { Authorization: `Bearer ${params.accessToken}` },
      }
    );
    if (!msgRes.ok) continue;

    const msg = (await msgRes.json()) as {
      id: string;
      threadId?: string;
      snippet?: string;
      internalDate?: string;
      payload?: GmailPayloadPart;
    };

    const headers = msg.payload?.headers ?? [];
    const headerVal = (name: string) =>
      headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? '';

    const parsedFrom = parseAddressHeader(headerVal('From'));
    const parsedTo = parseAddressHeader(headerVal('To'));
    const subject = headerVal('Subject') || '(No Subject)';
    const dateRaw = headerVal('Date');
    const receivedAt = dateRaw && !Number.isNaN(Date.parse(dateRaw))
      ? new Date(dateRaw).toISOString()
      : msg.internalDate
        ? new Date(Number(msg.internalDate)).toISOString()
        : new Date().toISOString();

    const bodyText = extractGmailBodyText(msg.payload) || msg.snippet || '';

    results.push({
      externalMessageId: `gmail:${msg.id}`,
      threadId: msg.threadId ?? ref.threadId ?? null,
      provider: 'gmail_oauth',
      fromName: parsedFrom.name,
      fromEmail: parsedFrom.email || 'unknown@unknown.local',
      toEmail: parsedTo.email,
      subject,
      snippet: (msg.snippet ?? bodyText).slice(0, 280),
      bodyText,
      receivedAt,
    });
  }

  return results;
}

export async function sendGmailReplyMessage(params: {
  accessToken: string;
  toEmail: string;
  subject: string;
  bodyText: string;
  threadId?: string | null;
  fromEmail?: string;
  fetchFn?: typeof fetch;
}): Promise<{ id: string; threadId: string | null }> {
  const fetchFn = params.fetchFn ?? fetch;
  const lines = [
    `To: ${params.toEmail}`,
    ...(params.fromEmail ? [`From: ${params.fromEmail}`] : []),
    `Subject: ${params.subject}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    params.bodyText,
  ];
  const raw = Buffer.from(lines.join('\r\n'), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const res = await fetchFn('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      raw,
      ...(params.threadId ? { threadId: params.threadId } : {}),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gmail API send failed (${res.status}): ${errText.slice(0, 240)}`);
  }

  const data = (await res.json()) as { id?: string; threadId?: string };
  return {
    id: data.id ?? `sent-${Date.now()}`,
    threadId: data.threadId ?? params.threadId ?? null,
  };
}

export async function testImapConnection(params: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  mailbox?: string;
}): Promise<{ ok: boolean; message: string }> {
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({
    host: params.host,
    port: params.port,
    secure: params.secure,
    auth: { user: params.user, pass: params.pass },
    logger: false,
  });

  try {
    await client.connect();
    const box = await client.mailboxOpen(params.mailbox || 'INBOX');
    return {
      ok: true,
      message: `IMAP connected (${params.host}:${params.port}) — ${box.exists ?? 0} messages in ${params.mailbox || 'INBOX'}.`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export async function fetchImapMessages(params: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  mailbox?: string;
  sinceDays?: number;
  maxMessages?: number;
}): Promise<FetchedInboxMessage[]> {
  const { ImapFlow } = await import('imapflow');
  const { simpleParser } = await import('mailparser');

  const client = new ImapFlow({
    host: params.host,
    port: params.port,
    secure: params.secure,
    auth: { user: params.user, pass: params.pass },
    logger: false,
  });

  const results: FetchedInboxMessage[] = [];
  await client.connect();

  try {
    await client.mailboxOpen(params.mailbox || 'INBOX');
    const sinceDate = new Date(Date.now() - (params.sinceDays ?? 14) * 86_400_000);
    const uids = await client.search({ since: sinceDate }, { uid: true });
    const recentUids = Array.isArray(uids)
      ? uids.slice(-(params.maxMessages ?? 30)).reverse()
      : [];

    for (const uid of recentUids) {
      const msg = await client.fetchOne(
        String(uid),
        { uid: true, envelope: true, source: true },
        { uid: true }
      );
      if (!msg || !msg.source) continue;

      const parsed = await simpleParser(msg.source);
      const fromAddr = parsed.from?.value?.[0];
      const toAddr =
        parsed.to && !Array.isArray(parsed.to)
          ? parsed.to.value?.[0]?.address ?? ''
          : '';
      const bodyText =
        parsed.text?.trim() ||
        (typeof parsed.html === 'string' ? stripBasicHtml(parsed.html) : '') ||
        '';
      const externalId = parsed.messageId || `imap:${params.mailbox || 'INBOX'}:${uid}`;
      const threadId =
        parsed.inReplyTo ||
        (Array.isArray(parsed.references) ? parsed.references[0] : parsed.references) ||
        null;

      results.push({
        externalMessageId: externalId,
        threadId,
        provider: 'imap',
        fromName: fromAddr?.name ?? '',
        fromEmail: fromAddr?.address ?? 'unknown@unknown.local',
        toEmail: toAddr,
        subject: parsed.subject ?? '(No Subject)',
        snippet: bodyText.slice(0, 280),
        bodyText,
        receivedAt: (parsed.date ?? new Date()).toISOString(),
      });
    }
  } finally {
    await client.logout().catch(() => undefined);
  }

  return results;
}
