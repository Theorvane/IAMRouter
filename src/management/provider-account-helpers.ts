/**
 * Browser-safe pure helpers shared by the built-in management dashboard and
 * the shadcn workspace for list-first /providers management and custom provider flows.
 */

const CLOUDFLARE_IDENT_PATTERN = /^[A-Za-z0-9_-]{8,64}$/u;

export function isValidCloudflareAccountId(value: string): boolean {
  return CLOUDFLARE_IDENT_PATTERN.test(value.trim());
}

export function isValidCloudflareCombinedToken(value: string): boolean {
  const trimmed = value.trim();
  const idx = trimmed.indexOf(':');
  if (idx <= 0 || idx === trimmed.length - 1) return false;
  const id = trimmed.slice(0, idx);
  const token = trimmed.slice(idx + 1);
  return CLOUDFLARE_IDENT_PATTERN.test(id) && token.length > 0 && !/[\s\r\n]/u.test(token);
}

export function parseQuotaLimitInput(
  raw: string,
): { readonly ok: true; readonly value: number | null } | { readonly ok: false } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^[1-9][0-9]*$/u.test(trimmed)) return { ok: false };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return { ok: false };
  return { ok: true, value: parsed };
}

/**
 * Generates a valid accountId slug (`custom-...`, 1-64 chars) from a custom provider display name.
 */
export function slugifyCustomAccountId(displayName: string): string {
  const ascii = displayName
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  const base = ascii ? `custom-${ascii}` : 'custom-provider';
  return base.slice(0, 64).replace(/-+$/u, '') || 'custom-provider';
}

function isBlockedIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a = 0, b = 0] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function isBlockedIpv6(host: string): boolean {
  if (!host.includes(':')) return false;
  const lower = host.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (
    lower.startsWith('fe8') ||
    lower.startsWith('fe9') ||
    lower.startsWith('fea') ||
    lower.startsWith('feb')
  ) {
    return true; // Link-local fe80::/10
  }
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
  if (lower.startsWith('ff')) return true; // Multicast
  const mappedV4 = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/u.exec(lower);
  if (mappedV4?.[1]) return isBlockedIpv4(mappedV4[1]);
  if (lower.startsWith('::ffff:')) return true;
  return false;
}

/**
 * Browser-safe mirror of server-side `isSafePublicHttpsOrigin`:
 * requires canonical `https://host[:port]` (no path/query/hash/userinfo) on a public host,
 * rejecting loopback, private RFC1918/ULA, link-local/metadata IPs, localhost, `.local`, `.internal`,
 * and bare single-label hostnames.
 */
export function isValidPublicHttpsOriginClient(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== value ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return false;
  }
  const rawHost = parsed.hostname.toLowerCase();
  const bareHost =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const trimmedHost = bareHost.replace(/\.+$/u, '');
  if (!trimmedHost) return false;
  if (
    trimmedHost === 'localhost' ||
    trimmedHost.endsWith('.localhost') ||
    trimmedHost.endsWith('.local') ||
    trimmedHost.endsWith('.internal')
  ) {
    return false;
  }
  if (trimmedHost.includes(':')) {
    return !isBlockedIpv6(trimmedHost);
  }
  if (/^\d+(?:\.\d+)*$/u.test(trimmedHost)) {
    // Reject non-dotted integer IPs and blocked IPv4 ranges
    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(trimmedHost)) return false;
    return !isBlockedIpv4(trimmedHost);
  }
  if (!trimmedHost.includes('.')) return false;
  return true;
}

export type ProviderRowTypeBadge = 'custom' | 'keyless' | 'free' | 'payg';

export function classifyProviderRowType(input: {
  readonly providerKind: string;
  readonly billingTier?: string | undefined;
  readonly authMechanism?: string | undefined;
  readonly credentialConfigured: boolean;
}): ProviderRowTypeBadge {
  if (input.providerKind === 'custom') return 'custom';
  if (!input.credentialConfigured && input.authMechanism === 'keyless_or_api_key') {
    return 'keyless';
  }
  if (input.billingTier === 'free' || input.billingTier === 'account') {
    return 'free';
  }
  return 'payg';
}
