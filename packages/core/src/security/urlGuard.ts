import net from 'node:net';

/**
 * Strict SSRF guard for server-side outbound HTTP requests & browser navigations.
 * Blocks non-HTTP(S) schemes, credentials in URLs, loopback, RFC1918 private IPs,
 * cloud metadata link-local addresses (169.254.169.254), IPv6 private/link-local,
 * and internal hostnames (.local, .internal, .localhost).
 */

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark range
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, '').toLowerCase();
  if (ip === '::' || ip === '::1') return true;
  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1
  const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4Mapped?.[1]) {
    return isPrivateIpv4(v4Mapped[1]);
  }
  if (ip.startsWith('::ffff:')) {
    return true;
  }
  if (ip.startsWith('fe80:') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
    return true; // link-local fe80::/10
  }
  if (ip.startsWith('fc') || ip.startsWith('fd')) {
    return true; // unique local fc00::/7
  }
  if (ip.startsWith('ff')) {
    return true; // multicast
  }
  return false;
}

export function isPrivateOrBlockedHostname(hostnameRaw: string): boolean {
  const hostname = hostnameRaw.trim().toLowerCase().replace(/\.+$/, '');
  if (!hostname) return true;

  const unbracketed = hostname.replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTNAMES.has(unbracketed)) return true;
  if (
    unbracketed.endsWith('.localhost') ||
    unbracketed.endsWith('.local') ||
    unbracketed.endsWith('.internal') ||
    unbracketed.endsWith('.lan') ||
    unbracketed.endsWith('.home.arpa')
  ) {
    return true;
  }

  // Catch numeric/hex/octal IP encodings like 2130706433 or 0x7f000001
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(unbracketed)) {
    return true;
  }
  if (/^0\d+\./.test(unbracketed)) {
    return true;
  }

  const ipVersion = net.isIP(unbracketed);
  if (ipVersion === 4) {
    return isPrivateIpv4(unbracketed);
  }
  if (ipVersion === 6) {
    return isPrivateIpv6(unbracketed);
  }

  // Require at least one dot for public internet hostnames
  if (!unbracketed.includes('.')) {
    return true;
  }

  return false;
}

export function assertSafeOutboundUrl(rawUrl: string): URL {
  const input = (rawUrl ?? '').trim();
  if (!input) {
    throw new Error('Outbound URL is empty.');
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Invalid outbound URL format.');
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw new Error(`Blocked unsafe URL protocol "${protocol}". Only http and https are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('Blocked outbound URL containing embedded credentials.');
  }

  if (isPrivateOrBlockedHostname(parsed.hostname)) {
    throw new Error(`Blocked outbound request to private or restricted host "${parsed.hostname}".`);
  }

  return parsed;
}

export function assertSafeLocalOllamaUrl(rawUrl: string): URL {
  const parsed = new URL((rawUrl ?? '').trim());
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error('Invalid Ollama URL protocol.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Ollama URL must not include embedded credentials.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]') {
    // Allow remote Ollama only if it passes public internet SSRF validation
    return assertSafeOutboundUrl(rawUrl);
  }
  return parsed;
}
