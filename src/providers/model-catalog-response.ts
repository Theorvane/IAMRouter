import { isDeepStrictEqual } from 'node:util';
import { hasExplicitFreePrice } from './discovery-policy.ts';
import {
  classifyCatalogEntry,
  classifyModelId,
  deniesImageInput,
  type ModelClassification,
  parseModalityArrow,
  sanitizeIoModalityList,
} from './model-modality.ts';
import type { SelfServiceDialect } from './self-service-dialect.ts';

/** `@cf/...` is the only accepted leading punctuation; everything else matches registered IDs. */
export const UPSTREAM_MODEL_ID = /^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$/u;
export const MAX_CATALOG_MODELS = 8192;

export interface CatalogEntry extends ModelClassification {
  readonly id: string;
  /** Explicit upstream zero-price declaration; absent means unknown, never free. */
  readonly freeEvidence?: true;
  /** Present only when the entry is not a routable chat model (`modality !== 'chat'`). */
  readonly chat?: false;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function excludedEntry(id: string): CatalogEntry {
  return {
    id,
    chat: false,
    modality: 'unknown',
    classificationSource: 'provider',
    supportedEndpoints: [],
  };
}

function buildRichCatalogIndex(rows: readonly unknown[]) {
  // null poisons every key of a cross-keyed or duplicate row, in either order.
  const index = new Map<string, Record<string, unknown> | null>();
  for (const row of rows) {
    const entry = record(row);
    if (!entry) continue;
    const keys = new Set(
      [entry.slug, entry.id].filter(
        (key): key is string => typeof key === 'string' && key.length > 0,
      ),
    );
    for (const key of keys) {
      index.set(
        key,
        keys.size > 1 || index.has(key) || entry.supported_in_api === false ? null : entry,
      );
    }
  }
  return index;
}

function declaredInputLists(entry: Record<string, unknown>): readonly unknown[][] {
  const architecture = record(entry.architecture);
  const modalities = record(entry.modalities);
  return [
    architecture?.input_modalities,
    entry.input_modalities,
    modalities?.input,
    parseModalityArrow(architecture?.modality)?.input,
    parseModalityArrow(entry.modality)?.input,
  ].filter((value): value is unknown[] => Array.isArray(value));
}

function mergeCatalogEntries(
  id: string,
  dataEntry: Record<string, unknown>,
  richEntry: Record<string, unknown>,
): Record<string, unknown> {
  const merged = { ...dataEntry };
  const richOutputs = richEntry.output_modalities;
  if (Array.isArray(richOutputs)) {
    merged.output_modalities = [
      ...(Array.isArray(dataEntry.output_modalities) ? dataEntry.output_modalities : []),
      ...richOutputs,
    ];
  }
  const richInputs = declaredInputLists(richEntry);
  if (!richInputs.length) return merged;
  const declarations = [...declaredInputLists(dataEntry), ...richInputs];

  // Every declaration must agree on image input. Conflicting or malformed declarations fail
  // closed to their canonical intersection, never to the richest list.
  const lists = declarations.map((value) => sanitizeIoModalityList(value) ?? Object.freeze([]));
  const resolved = lists.reduce((common, current) => {
    const allowed = new Set(current);
    return Object.freeze(common.filter((token) => allowed.has(token)));
  });
  merged.input_modalities = resolved;
  // An empty list sanitizes to undefined. Never let an arrow restore image permission.
  if (resolved.length === 0) merged.vision = false;
  // Infer chat only for matched rich inputs, after excluding known non-chat IDs.
  const fallback = classifyModelId(id);
  if (
    resolved.includes('text') &&
    (fallback.modality === 'chat' || fallback.classificationSource === 'unknown')
  ) {
    merged.output_modalities ??= ['text'];
  }
  const architecture = record(dataEntry.architecture);
  if (architecture) {
    const { input_modalities: _input, ...architectureWithoutInput } = architecture;
    merged.architecture = architectureWithoutInput;
  }
  const modalities = record(dataEntry.modalities);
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
  providerKind?: string,
):
  | {
      readonly models: readonly CatalogEntry[];
      readonly excluded?: readonly CatalogEntry[];
      readonly skipped: number;
    }
  | undefined {
  const envelope = record(body);
  let rows: readonly unknown[] | undefined;
  let richRows: readonly unknown[] | undefined;
  if (Array.isArray(body)) {
    rows = body;
  } else if (Array.isArray(envelope?.data)) {
    rows = envelope.data;
    if (providerKind === 'ollama' && dialect === 'openai' && Array.isArray(envelope.models))
      richRows = envelope.models;
  } else if (Array.isArray(envelope?.models)) {
    rows = envelope.models;
  } else if (Array.isArray(envelope?.result)) {
    rows = envelope.result;
  }
  if (!rows || rows.length > MAX_CATALOG_MODELS) return undefined;
  if (richRows && richRows.length > MAX_CATALOG_MODELS) return undefined;
  const richIndex = richRows && buildRichCatalogIndex(richRows);
  const excluded = new Map<string, CatalogEntry>();
  const models = new Map<string, CatalogEntry>();
  let skipped = 0;
  for (const row of rows) {
    const base = typeof row === 'string' ? { id: row } : record(row);
    // Cloudflare puts a UUID in `id`; the callable identifier is `name`.
    const raw =
      dialect === 'cloudflare' || dialect === 'google' ? base?.name : (base?.id ?? base?.name);
    const id = typeof raw === 'string' ? raw.replace(/^models\//u, '') : '';
    if (!base || !UPSTREAM_MODEL_ID.test(id)) {
      skipped++;
      continue;
    }
    const match = typeof base.id === 'string' ? richIndex?.get(base.id) : undefined;
    if (richIndex) {
      if (models.has(id) || excluded.has(id) || match === null || base.supported_in_api === false) {
        excluded.set(id, excludedEntry(id));
        if (models.delete(id)) skipped++;
        skipped++;
        continue;
      }
    }
    const entry = match ? mergeCatalogEntries(id, base, match) : base;
    const rich = match && classifyCatalogEntry(dialect, id, match);
    const classification =
      rich?.classificationSource === 'provider' && rich.modality !== 'chat'
        ? rich
        : classifyCatalogEntry(
            dialect,
            id,
            match && deniesImageInput(match) ? { ...entry, vision: false } : entry,
          );
    // A known chat ID with a provider denial must not fall back to reviewed vision.
    const denied =
      (providerKind === 'nvidia' || providerKind === 'zhipu') &&
      classification.modality === 'chat' &&
      classification.classificationSource === 'heuristic' &&
      declaredInputLists(base)
        .map(sanitizeIoModalityList)
        .find((list) => list && !list.includes('image'));
    const previous = models.get(id);
    const current: CatalogEntry = {
      id,
      ...(hasExplicitFreePrice(base) && (!previous || previous.freeEvidence)
        ? { freeEvidence: true as const }
        : {}),
      ...(classification.modality === 'chat' ? {} : { chat: false as const }),
      ...classification,
      ...(denied ? { classificationSource: 'provider' as const, inputModalities: denied } : {}),
    };
    // Persist conflicts as exclusions so a previous discovery cannot remain authoritative.
    if (
      previous &&
      !isDeepStrictEqual(
        { ...previous, freeEvidence: undefined },
        { ...current, freeEvidence: undefined },
      )
    ) {
      models.set(id, excludedEntry(id));
    } else {
      models.set(id, current);
    }
  }
  if (rows.length > 0 && models.size === 0 && !excluded.size) return undefined;
  return {
    models: [...models.values()],
    ...(excluded.size ? { excluded: [...excluded.values()] } : {}),
    skipped,
  };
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
