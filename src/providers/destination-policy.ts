/** Runtime/admission policy only. Stored identities, labels and evidence remain unchanged. */
export function isRetiredProviderKind(value: unknown): boolean {
  return typeof value === 'string' && /^open[-_]?router$/iu.test(value.trim());
}

/** Match parsed DNS labels, never model IDs, arbitrary substrings or opaque forwarding. */
export function isKnownRetiredHostname(value: string): boolean {
  const hostname = value.toLowerCase().replace(/\.+$/u, '');
  return hostname === 'openrouter.ai' || hostname.endsWith('.openrouter.ai');
}

export function isKnownRetiredDestination(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    return isKnownRetiredHostname(new URL(value).hostname);
  } catch {
    return false;
  }
}

/** Existing endpoint validators retain stricter origin/path/public-address constraints. */
export function isExecutableProviderDestination(kind: unknown, origin: unknown): boolean {
  if (isRetiredProviderKind(kind) || typeof origin !== 'string') return false;
  try {
    const url = new URL(origin);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !isKnownRetiredHostname(url.hostname)
    );
  } catch {
    return false;
  }
}

export function assertExecutableProviderDestination(kind: unknown, origin: unknown): void {
  if (!isExecutableProviderDestination(kind, origin))
    throw new Error('Provider destination unavailable');
}
