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
  }
): Promise<ConditionalFetchResult> {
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
    const response = await fetchFn(url, {
      method: options?.method ?? 'GET',
      headers,
      body: options?.body,
      signal: controller.signal,
    });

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
