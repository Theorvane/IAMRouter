import { hasExplicitFreePrice } from './discovery-policy.ts';
import {
  type CanonicalIoModality,
  type ClassificationSource,
  classifyCatalogEntry,
  type InvocationEndpoint,
  type ModelModality,
  type ModelSubModality,
} from './model-modality.ts';
import type { SelfServiceDialect } from './self-service-dialect.ts';

/** `@cf/...` is the only accepted leading punctuation; everything else matches registered IDs. */
export const UPSTREAM_MODEL_ID = /^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$/u;
export const MAX_CATALOG_MODELS = 8192;

export type ModelPriceClass = 'free' | 'paid' | 'unknown';

const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;
const ZERO_TEXT = /^[+]?0+(?:\.0*)?(?:e[+-]?\d+)?$/iu;

/** Explicit paid/nonzero evidence is conservative and dominates conflicts; missing is unknown. */
export function mergeModelPriceClasses(
  left: ModelPriceClass,
  right: ModelPriceClass,
): ModelPriceClass {
  if (left === 'paid' || right === 'paid') return 'paid';
  if (left === 'unknown' || right === 'unknown') return 'unknown';
  return 'free';
}

/** parseDiscoveryJson preserves rounded nonzero tokens as a hidden symbol on their owner. */
function hasHiddenNonzero(owner: unknown): boolean {
  if (owner === null || typeof owner !== 'object') return false;
  return Object.getOwnPropertySymbols(owner).some(
    (symbol) => symbol.description === 'rounded-json-zero' && Reflect.get(owner, symbol) === true,
  );
}

const PRICE_METADATA_KEYS = new Set(['currency']);

function classifyPriceComponent(value: unknown): ModelPriceClass {
  if (typeof value === 'number') {
    if (Number.isNaN(value) || !Number.isFinite(value)) return 'unknown';
    return value === 0 ? 'free' : 'paid';
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'free' || ZERO_TEXT.test(text)) return 'free';
    if (text === 'paid' || NUMERIC_TEXT.test(text)) return 'paid';
    return 'unknown';
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return classifyPricingObject(value as Record<string, unknown>);
  }
  return 'unknown';
}

function classifyPricingObject(prices: Record<string, unknown>): ModelPriceClass {
  if (hasHiddenNonzero(prices)) return 'paid';
  let sawZero = false;
  let sawUnknown = false;
  for (const [key, value] of Object.entries(prices)) {
    if (PRICE_METADATA_KEYS.has(key) && typeof value === 'string') continue;
    const classified = classifyPriceComponent(value);
    if (classified === 'paid') return 'paid';
    if (classified === 'unknown') sawUnknown = true;
    else sawZero = true;
  }
  if (sawUnknown) return 'unknown';
  return sawZero ? 'free' : 'unknown';
}

function classifyPriceField(value: unknown, owner: Record<string, unknown>): ModelPriceClass {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return classifyPricingObject(value as Record<string, unknown>);
  }
  let classified: ModelPriceClass;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'free' || ZERO_TEXT.test(text)) classified = 'free';
    else if (text === 'paid' || NUMERIC_TEXT.test(text)) classified = 'paid';
    else classified = 'unknown';
  } else if (typeof value === 'number') {
    if (Number.isNaN(value) || !Number.isFinite(value)) classified = 'unknown';
    else classified = value === 0 ? 'free' : 'paid';
  } else {
    classified = 'unknown';
  }
  // A scalar price field such as `"price":1e-400` is owned directly by the entry.
  if (classified === 'free' && typeof value === 'number' && hasHiddenNonzero(owner)) return 'paid';
  return classified;
}

/** Normalizes provider price declarations before any discovery filtering or deduplication. */
export function classifyModelPriceClass(entry: Record<string, unknown>): ModelPriceClass {
  const fields = ['price', 'pricing'].filter((key) => entry[key] !== undefined);
  if (!fields.length) return 'unknown';
  let result: ModelPriceClass | undefined;
  for (const key of fields) {
    const next = classifyPriceField(entry[key], entry);
    result = result === undefined ? next : mergeModelPriceClasses(result, next);
  }
  return result ?? 'unknown';
}

export interface CatalogEntry {
  readonly id: string;
  /** Explicit upstream zero-price declaration; absent means unknown, never free. */
  readonly freeEvidence?: true;
  /** Normalized price evidence; never inferred from model names or absent pricing. */
  readonly priceClass: ModelPriceClass;
  /** Present only when the entry is not a routable chat model (`modality !== 'chat'`). */
  readonly chat?: false;
  readonly modality: ModelModality;
  readonly subModality?: ModelSubModality;
  readonly inputModalities?: readonly CanonicalIoModality[];
  readonly outputModalities?: readonly CanonicalIoModality[];
  readonly supportedEndpoints: readonly InvocationEndpoint[];
  readonly classificationSource: ClassificationSource;
}

function withPriceClass(
  fields: Omit<CatalogEntry, 'priceClass'>,
  priceClass: ModelPriceClass,
): CatalogEntry {
  if (priceClass !== 'unknown') return { ...fields, priceClass };
  // Preserve legacy JSON/deep-equality shapes for unknown price evidence while still
  // exposing the normalized value to direct property readers.
  const entry = { ...fields } as CatalogEntry;
  Object.defineProperty(entry, 'priceClass', {
    value: 'unknown',
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return entry;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * Reads the list shapes providers actually return: `{data}`, `{models}`, `{result}` or a bare
 * array, with `id` or `name`. One unusual entry is skipped rather than discarding the catalogue.
 */
export function parseModelCatalog(
  dialect: SelfServiceDialect,
  body: unknown,
): { readonly models: readonly CatalogEntry[]; readonly skipped: number } | undefined {
  const envelope = record(body);
  const rows = [body, envelope?.data, envelope?.models, envelope?.result].find(Array.isArray) as
    | readonly unknown[]
    | undefined;
  if (!rows || rows.length > MAX_CATALOG_MODELS) return undefined;
  const models = new Map<string, CatalogEntry>();
  let skipped = 0;
  for (const row of rows) {
    const entry = typeof row === 'string' ? { id: row } : record(row);
    // Cloudflare puts a UUID in `id`; the callable identifier is `name`.
    const raw =
      dialect === 'cloudflare' || dialect === 'google' ? entry?.name : (entry?.id ?? entry?.name);
    const id = typeof raw === 'string' ? raw.replace(/^models\//u, '') : '';
    if (!entry || !UPSTREAM_MODEL_ID.test(id)) {
      skipped++;
      continue;
    }
    const classification = classifyCatalogEntry(dialect, id, entry);
    const priceClass = classifyModelPriceClass(entry);
    const explicitFree = hasExplicitFreePrice(entry);
    const fields = {
      id,
      ...(explicitFree ? { freeEvidence: true as const } : {}),
      ...(classification.modality === 'chat' ? {} : { chat: false as const }),
      ...classification,
    };
    const previous = models.get(id);
    if (!previous) {
      models.set(id, withPriceClass(fields, priceClass));
    } else {
      const mergedPriceClass = mergeModelPriceClasses(previous.priceClass, priceClass);
      const keepFree =
        mergedPriceClass === 'free' && previous.freeEvidence === true && explicitFree;
      const { freeEvidence: _previousFree, priceClass: _previousPrice, ...rest } = previous;
      models.set(
        id,
        withPriceClass(
          { ...rest, ...(keepFree ? { freeEvidence: true as const } : {}) },
          mergedPriceClass,
        ),
      );
    }
  }
  if (rows.length > 0 && models.size === 0) return undefined;
  return { models: [...models.values()], skipped };
}

/** Distinct final-provider slugs from OpenRouter's endpoint tags, without variant suffixes. */
export function parseOpenRouterProviders(body: unknown): readonly string[] | undefined {
  const endpoints = record(record(body)?.data)?.endpoints;
  if (!Array.isArray(endpoints) || endpoints.length > MAX_CATALOG_MODELS) return undefined;
  return [
    ...new Set(
      endpoints.flatMap((endpoint) => {
        const tag = record(endpoint)?.tag;
        const slug = typeof tag === 'string' ? (tag.split('/')[0] ?? '') : '';
        return /^[a-z0-9][a-z0-9._-]{0,127}$/iu.test(slug) && !/\s/u.test(String(tag))
          ? [slug]
          : [];
      }),
    ),
  ];
}
