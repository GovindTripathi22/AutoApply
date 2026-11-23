/**
 * Pure URL safety helpers shared across frontend & backend to block
 * script injection (`javascript:`, `data:`, `vbscript:`) and untrusted schemes.
 */

const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function sanitizeExternalHref(
  rawUrl: string | null | undefined,
  options?: { allowMailto?: boolean }
): string {
  const input = (rawUrl ?? '').trim();
  if (!input) return '';

  // Block control characters, whitespace-obfuscated schemes, or protocol-relative URLs
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(input) || input.startsWith('//')) {
    return '';
  }

  try {
    const parsed = new URL(input);
    const protocol = parsed.protocol.toLowerCase();
    if (!SAFE_EXTERNAL_PROTOCOLS.has(protocol)) {
      return '';
    }
    if (protocol === 'mailto:' && !options?.allowMailto) {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function isSafeHttpUrl(rawUrl: string | null | undefined): boolean {
  return Boolean(sanitizeExternalHref(rawUrl, { allowMailto: false }));
}
