import net from 'node:net';

export interface ConditionalFetchResult {
  status: number;
  notModified: boolean;
  etag: string | null;
  lastModified: string | null;
  bodyText: string;
}

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent': 'AutoApplyDesktop/0.2 (+https://github.com/autoapply; local-first)',
  Accept: 'application/json, text/html, application/xml, text/xml;q=0.9, */*;q=0.8',
};

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

function isPrivateOrRestrictedHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa') ||
    /^(?:0x[0-9a-f]+|\d+)$/i.test(host) ||
    /^0\d+\./.test(host)
  ) {
    return true;
  }
  const ipVer = net.isIP(host);
  if (ipVer === 4) {
    const [a, b] = host.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  if (ipVer === 6) {
    return (
      host === '::' ||
      host === '::1' ||
      host.startsWith('::ffff:') ||
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('ff')
    );
  }
  return !host.includes('.');
}

function assertPublicHttpUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid outbound request URL.');
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw new Error(`Blocked unsupported URL protocol "${protocol}".`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Blocked outbound URL containing embedded credentials.');
  }
  if (isPrivateOrRestrictedHost(parsed.hostname)) {
    throw new Error(`Blocked outbound request to restricted host "${parsed.hostname}".`);
  }
}

export async function conditionalFetch(
  url: string,
  options?: {
    method?: 'GET' | 'POST' | 'HEAD';
    headers?: Record<string, string>;
    body?: string;
    etag?: string | null;
    lastModified?: string | null;
    timeoutMs?: number;
    fetchFn?: typeof fetch;
    allowPrivateHosts?: boolean;
  }
): Promise<ConditionalFetchResult> {
  if (!options?.allowPrivateHosts) {
    assertPublicHttpUrl(url);
  }

  const fetchFn = options?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 12000);

  const headers: Record<string, string> = {
    ...DEFAULT_HEADERS,
    ...(options?.headers ?? {}),
  };
  if (options?.etag) {
    headers['If-None-Match'] = options.etag;
  }
  if (options?.lastModified) {
    headers['If-Modified-Since'] = options.lastModified;
  }

  try {
    let currentUrl = url;
    let response: Response | null = null;
    const maxRedirects = 5;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      response = await fetchFn(currentUrl, {
        method: options?.method ?? 'GET',
        headers,
        body: options?.body,
        redirect: 'manual',
        signal: controller.signal,
      });

      const isRedirect =
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308;
      if (!isRedirect) {
        break;
      }

      const location = response.headers.get('location');
      if (!location) {
        break;
      }
      if (hop === maxRedirects) {
        throw new Error(`Too many redirects fetching ${url}`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!options?.allowPrivateHosts) {
        assertPublicHttpUrl(nextUrl);
      }
      currentUrl = nextUrl;
    }

    if (!response) {
      throw new Error(`No response received fetching ${url}`);
    }

    const etag = response.headers.get('etag');
    const lastModified = response.headers.get('last-modified');

    if (response.status === 304) {
      return {
        status: 304,
        notModified: true,
        etag: etag ?? options?.etag ?? null,
        lastModified: lastModified ?? options?.lastModified ?? null,
        bodyText: '',
      };
    }

    const bodyText = options?.method === 'HEAD' ? '' : await response.text();

    if (!response.ok && response.status !== 404 && response.status !== 410) {
      throw new Error(`HTTP ${response.status} fetching ${url}: ${bodyText.slice(0, 180)}`);
    }

    return {
      status: response.status,
      notModified: false,
      etag,
      lastModified,
      bodyText,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function conditionalFetchJson<T>(
  url: string,
  options?: Parameters<typeof conditionalFetch>[1]
): Promise<{
  status: number;
  notModified: boolean;
  etag: string | null;
  lastModified: string | null;
  data: T | null;
}> {
  const res = await conditionalFetch(url, options);
  if (res.notModified || res.status === 404 || res.status === 410 || !res.bodyText.trim()) {
    return {
      status: res.status,
      notModified: res.notModified,
      etag: res.etag,
      lastModified: res.lastModified,
      data: null,
    };
  }
  return {
    status: res.status,
    notModified: false,
    etag: res.etag,
    lastModified: res.lastModified,
    data: JSON.parse(res.bodyText) as T,
  };
}
