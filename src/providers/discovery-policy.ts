import type { CatalogEntry } from './model-catalog-response.ts';

export type DiscoveryPolicy = 'all' | 'reviewed';
export type DiscoveryOverride = 'auto' | DiscoveryPolicy;
export function defaultDiscoveryPolicy(providerKind: string): DiscoveryPolicy {
  return ['openai', 'google', 'mistral'].includes(providerKind) ? 'all' : 'reviewed';
}
export const REVIEWED_CANDIDATE_LIMIT = 500;
const roundedZero = Symbol('rounded-json-zero');
/** Preserve price uncertainty without changing any parsed number or the model-list shape. */
export function parseDiscoveryJson(text: string): unknown {
  return JSON.parse(
    text,
    function (this: object, _key: string, value: unknown, context?: { readonly source?: string }) {
      if (
        typeof value === 'number' &&
        value === 0 &&
        (typeof context?.source !== 'string' ||
          !/^-?0(?:\.0+)?(?:e[+-]?\d+)?$/iu.test(context.source))
      )
        Object.defineProperty(this, roundedZero, { value: true });
      return value;
    },
  );
}
/** Provider declarations are evidence, not independently verified entitlement. */
export function hasExplicitFreePrice(entry: Record<string, unknown>): boolean {
  const fields = ['price', 'pricing'].filter((key) => entry[key] !== undefined);
  if (!fields.length) return false;
  const zero = (value: unknown) =>
    value === 0 ||
    (typeof value === 'string' && /^[+]?0+(?:\.0*)?(?:e[+-]?\d+)?$/iu.test(value.trim()));
  return fields.every((key) => {
    const value = entry[key];
    if (typeof value === 'string') return value.trim().toLowerCase() === 'free';
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    if ((value as { readonly [roundedZero]?: true })[roundedZero]) return false;
    const prices = value as Record<string, unknown>;
    return zero(prices.prompt) && zero(prices.completion) && Object.values(prices).every(zero);
  });
}
export function selectDiscoveryCandidates(
  policy: DiscoveryPolicy,
  entries: readonly CatalogEntry[],
): readonly CatalogEntry[] {
  if (policy === 'all') return entries;
  // No historical hosted-list membership or model-name suffix is an entitlement claim.
  // A future reviewed registry needs separately reviewed provenance; none is inferred here.
  return entries
    .filter((entry) => entry.freeEvidence === true)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, REVIEWED_CANDIDATE_LIMIT);
}
