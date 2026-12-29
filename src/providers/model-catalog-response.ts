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

function classifyPriceComponent(value: unknown): ModelPriceClass {
  if (typeof value === 'number') {
    if (value === 0) return 'free';
    return Number.isFinite(value) ? 'paid' : 'unknown';
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'free' || ZERO_TEXT.test(text)) return 'free';
    if (text === 'paid' || NUMERIC_TEXT.test(text)) return 'paid';
    return 'unknown';
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const components = Object.values(value as Record<string, unknown>);
    if (!components.length) return 'unknown';
    return components.reduce<ModelPriceClass>(
      (merged, component) => mergeModelPriceClasses(merged, classifyPriceComponent(component)),
      'free',
    );
  }
  return 'unknown';
}

function classifyPriceField(value: unknown): ModelPriceClass {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const components = Object.values(value as Record<string, unknown>);
    if (!components.length) return 'unknown';
    const classified = classifyPriceComponent(value);
    // parseDiscoveryJson hides underflowed nonzero values behind a marker that only
    // hasExplicitFreePrice recognizes. A disagreement means explicit nonzero pricing.
    if (classified === 'free' && !hasExplicitFreePrice({ pricing: value })) return 'paid';
    return classified;
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'free') return 'free';
    if (text === 'paid') return 'paid';
    if (NUMERIC_TEXT.test(text) && !ZERO_TEXT.test(text)) return 'paid';
    return 'unknown';
  }
  if (typeof value === 'number') {
    if (value === 0) return 'free';
    return Number.isFinite(value) ? 'paid' : 'unknown';
  }
  return 'unknown';
}

/** Normalizes provider price declarations before any discovery filtering or deduplication. */
export function classifyModelPriceClass(entry: Record<string, unknown>): ModelPriceClass {
  const fields = ['price', 'pricing'].filter((key) => entry[key] !== undefined);
  if (!fields.length) return 'unknown';
  let result: ModelPriceClass | undefined;
  for (const key of fields) {
    const next = classifyPriceField(entry[key]);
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
