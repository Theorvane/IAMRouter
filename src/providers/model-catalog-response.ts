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

export interface CatalogEntry {
  readonly id: string;
  /** Explicit upstream zero-price declaration; absent means unknown, never free. */
  readonly freeEvidence?: true;
  /** Present only when the entry is not a routable chat model (`modality !== 'chat'`). */
  readonly chat?: false;
  readonly modality: ModelModality;
  readonly subModality?: ModelSubModality;
  readonly inputModalities?: readonly CanonicalIoModality[];
  readonly outputModalities?: readonly CanonicalIoModality[];
  readonly supportedEndpoints: readonly InvocationEndpoint[];
  readonly classificationSource: ClassificationSource;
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
    if (!models.has(id)) {
      models.set(id, {
        id,
        ...(hasExplicitFreePrice(entry) ? { freeEvidence: true as const } : {}),
        ...(classification.modality === 'chat' ? {} : { chat: false as const }),
        ...classification,
      });
    } else if (!hasExplicitFreePrice(entry)) {
      const previous = models.get(id);
      if (previous?.freeEvidence) {
        const { freeEvidence: _free, ...withoutEvidence } = previous;
        models.set(id, withoutEvidence);
      }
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
