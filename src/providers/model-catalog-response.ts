import { hasExplicitFreePrice } from './discovery-policy.ts';
import {
  type CanonicalIoModality,
  type ClassificationSource,
  classifyCatalogEntry,
  type InvocationEndpoint,
  type ModelModality,
  type ModelSubModality,
  sanitizeIoModalityList,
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

type RichCatalogMatch =
  | { readonly kind: 'entry'; readonly value: Record<string, unknown> }
  | { readonly kind: 'conflict' };

function buildRichCatalogIndex(
  rows: readonly unknown[] | undefined,
): ReadonlyMap<string, RichCatalogMatch> | undefined {
  if (!rows || rows.length > MAX_CATALOG_MODELS) return undefined;
  const index = new Map<string, RichCatalogMatch>();
  const add = (key: string, value: Record<string, unknown>) => {
    if (!key) return;
    const existing = index.get(key);
    if (!existing) {
      index.set(key, { kind: 'entry', value });
      return;
    }
    // Duplicate identifiers are ambiguous even if their values look alike: never select one
    // model's modality declaration for another row.
    if (existing.kind === 'entry') index.set(key, { kind: 'conflict' });
  };
  for (const row of rows) {
    const entry = record(row);
    if (!entry) continue;
    const keys = new Set<string>();
    for (const candidate of [entry.slug, entry.id]) {
      if (typeof candidate === 'string' && candidate.length > 0) keys.add(candidate);
    }
    for (const key of keys) add(key, entry);
  }
  return index;
}

function declaredInputLists(entry: Record<string, unknown>): readonly unknown[][] {
  const architecture = record(entry.architecture);
  const modalities = record(entry.modalities);
  return [architecture?.input_modalities, entry.input_modalities, modalities?.input].filter(
    (value): value is unknown[] => Array.isArray(value),
  );
}

function mergeCatalogEntries(
  dataEntry: Record<string, unknown>,
  richEntry: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...dataEntry, ...richEntry };
  if (typeof dataEntry.id === 'string') merged.id = dataEntry.id;
  const declarations = [...declaredInputLists(dataEntry), ...declaredInputLists(richEntry)];
  if (declarations.length === 0) return merged;

  // Every declaration must agree on image input. Conflicting or malformed declarations fail
  // closed to their canonical intersection, never to the richest list.
  const lists = declarations.map((value) => sanitizeIoModalityList(value) ?? Object.freeze([]));
  const resolved = lists.reduce((common, current) => {
    const allowed = new Set(current);
    return Object.freeze(common.filter((token) => allowed.has(token)));
  });
  merged.input_modalities = resolved;
  const architecture = record(dataEntry.architecture) ?? record(richEntry.architecture);
  if (architecture) {
    const { input_modalities: _input, ...architectureWithoutInput } = architecture;
    merged.architecture = architectureWithoutInput;
  }
  const modalities = record(dataEntry.modalities) ?? record(richEntry.modalities);
  if (modalities) {
    const { input: _input, ...modalitiesWithoutInput } = modalities;
    merged.modalities = modalitiesWithoutInput;
  }
  return merged;
}

/**
 * Reads the list shapes providers actually return: `{data}`, `{models}`, `{result}` or a bare
 * array, with `id` or `name`. Ollama Cloud returns both `data` and rich `models` keyed by
 * `slug`/`id`; matching rows are merged by exact identifier without cross-model mixing. One
 * unusual entry is skipped rather than discarding the catalogue.
 */
export function parseModelCatalog(
  dialect: SelfServiceDialect,
  body: unknown,
): { readonly models: readonly CatalogEntry[]; readonly skipped: number } | undefined {
  const envelope = record(body);
  let rows: readonly unknown[] | undefined;
  let richRows: readonly unknown[] | undefined;
  if (Array.isArray(body)) {
    rows = body;
  } else if (Array.isArray(envelope?.data)) {
    rows = envelope.data;
    if (Array.isArray(envelope.models)) richRows = envelope.models;
  } else if (Array.isArray(envelope?.models)) {
    rows = envelope.models;
  } else if (Array.isArray(envelope?.result)) {
    rows = envelope.result;
  }
  if (!rows || rows.length > MAX_CATALOG_MODELS) return undefined;
  const richIndex = buildRichCatalogIndex(richRows);
  const models = new Map<string, CatalogEntry>();
  let skipped = 0;
  for (const row of rows) {
    const base = typeof row === 'string' ? { id: row } : record(row);
    // Cloudflare puts a UUID in `id`; the callable identifier is `name`.
    const raw =
      dialect === 'cloudflare' || dialect === 'google' ? base?.name : (base?.id ?? base?.name);
    const id = typeof raw === 'string' ? raw.replace(/^models\//u, '') : '';
    const matchKey =
      typeof base?.id === 'string' && base.id.length > 0
        ? base.id
        : typeof base?.name === 'string' && base.name.length > 0
          ? base.name
          : undefined;
    const match = matchKey === undefined ? undefined : richIndex?.get(matchKey);
    if (match?.kind === 'entry' && match.value.supported_in_api === false) {
      skipped++;
      continue;
    }
    if (!base || !UPSTREAM_MODEL_ID.test(id)) {
      skipped++;
      continue;
    }
    const entry = match?.kind === 'entry' ? mergeCatalogEntries(base, match.value) : base;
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
