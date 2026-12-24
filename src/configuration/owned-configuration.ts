import { z } from 'zod';
import { validOpenRouterSlug } from '../providers/openrouter-chat.ts';

export const OWNED_PROVIDER_ORIGINS = Object.freeze({
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai',
});

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u);
const reference = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\s\p{Cc}]+$/u);
const candidateDescription = z
  .string()
  .refine((value) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value))
  .trim()
  .min(1)
  .max(256)
  .refine((value) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value));
const unitInterval = z
  .number()
  .refine((value) => Number.isFinite(value) && value >= 0 && value <= 1);
const providerSchema = z.strictObject({
  id,
  kind: z.enum(['openai', 'anthropic', 'google', 'openrouter']),
  origin: z
    .string()
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.origin === value && !url.username && !url.password;
      } catch {
        return false;
      }
    }),
  credentialRef: reference,
});
const candidateSchema = z.strictObject({
  id,
  transportProviderId: id,
  providerId: id,
  upstreamModelId: id,
  providerSlug: id.nullable(),
  priority: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  weight: z.number().int().min(1).max(1000).optional(),
  description: candidateDescription.optional(),
});
const jevQuestion = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value));
const researchSchema = z.strictObject({
  enabled: z.boolean(),
  environment: z.literal('research'),
  sharePrompt: z.boolean(),
  credentialRef: reference.optional(),
  minProbability: unitInterval.optional(),
  minMargin: unitInterval.optional(),
  timeoutMs: z.number().int().min(1).max(3000).optional(),
  question: jevQuestion.optional(),
  onUndecided: z.enum(['priority', 'weighted', 'latency']).optional(),
});
const routePolicySchema = z.strictObject({
  maxAttempts: z.number().int().min(1).max(32).optional(),
  totalTimeoutMs: z.number().int().min(1000).max(300_000).optional(),
  firstTokenTimeoutMs: z.number().int().min(500).max(120_000).optional(),
});
const configurationSchema = z.strictObject({
  schemaVersion: z.literal(1),
  providers: z.array(providerSchema).max(128),
  routes: z
    .array(
      z.strictObject({
        id,
        alias: id,
        name: candidateDescription.optional(),
        sourceAlias: id.optional(),
        strategy: z.enum([
          'administrator-priority',
          'priority',
          'weighted',
          'latency',
          'jev-research',
          'jev',
        ]),
        candidates: z.array(candidateSchema).min(1).max(1024),
        policy: routePolicySchema.optional(),
        research: researchSchema.default({
          enabled: false,
          environment: 'research',
          sharePrompt: false,
        }),
      }),
    )
    .max(128),
});
const jevRegistrySchema = z.strictObject({
  origin: z.literal('https://jev.sanhouse.kr'),
  credentialRefs: z.array(reference).min(1).max(16),
});
const registrySchema = z.strictObject({
  version: id,
  providers: z.array(providerSchema).max(128),
  mappings: z
    .array(
      z.strictObject({
        alias: id,
        transportProviderId: id,
        providerId: id,
        upstreamModelId: id,
        providerSlug: id.nullable(),
        verified: z.literal(true),
      }),
    )
    .max(16384),
  jev: jevRegistrySchema.optional(),
});
export type OwnedConfiguration = z.infer<typeof configurationSchema>;
export type ApprovedConfigurationRegistry = z.infer<typeof registrySchema>;
export const validConfigurationId = (value: unknown): value is string =>
  id.safeParse(value).success;
export const revisionNumber = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const generationNumber = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 1);

export class InvalidOwnedConfiguration extends Error {
  constructor() {
    super('Invalid owned configuration');
    this.name = 'InvalidOwnedConfiguration';
  }
}
export function parseOwnedConfiguration(value: unknown): OwnedConfiguration {
  const result = configurationSchema.safeParse(value);
  if (!result.success) throw new InvalidOwnedConfiguration();
  const configuration = result.data;
  const unique = (values: readonly string[]) => new Set(values).size === values.length;
  if (
    !unique(configuration.providers.map((item) => item.id)) ||
    !unique(configuration.routes.map((item) => item.id)) ||
    !unique(configuration.routes.map((item) => item.alias))
  )
    throw new InvalidOwnedConfiguration();
  for (const route of configuration.routes) {
    if (
      route.sourceAlias !== undefined &&
      (route.sourceAlias === route.alias ||
        configuration.routes.some(
          (source) => source.alias === route.sourceAlias && source.sourceAlias !== undefined,
        ))
    )
      throw new InvalidOwnedConfiguration();
    const isJevStrategy = route.strategy === 'jev-research' || route.strategy === 'jev';
    if (!isJevStrategy) {
      if (route.research.enabled || route.research.credentialRef !== undefined)
        throw new InvalidOwnedConfiguration();
    } else if (route.research.enabled && route.research.credentialRef === undefined) {
      throw new InvalidOwnedConfiguration();
    }
    if (
      !unique(route.candidates.map((item) => item.id)) ||
      !unique(
        route.candidates.map((item) =>
          JSON.stringify([item.transportProviderId, item.providerId, item.upstreamModelId]),
        ),
      )
    )
      throw new InvalidOwnedConfiguration();
    for (const candidate of route.candidates) {
      const provider = configuration.providers.find(
        (item) => item.id === candidate.transportProviderId,
      );
      if (
        !provider ||
        (provider.kind === 'openrouter'
          ? !validOpenRouterSlug(candidate.providerSlug) ||
            !validOpenRouterSlug(candidate.upstreamModelId)
          : candidate.providerSlug !== null || candidate.providerId !== provider.id)
      )
        throw new InvalidOwnedConfiguration();
    }
  }
  return configuration;
}

function parseApprovedRegistry(input: unknown): ApprovedConfigurationRegistry {
  const parsed = registrySchema.safeParse(input);
  if (!parsed.success) throw new Error('Configuration registry unavailable');
  const registry = parsed.data;
  if (
    new Set(registry.providers.map((item) => item.id)).size !== registry.providers.length ||
    new Set(
      registry.mappings.map((item) =>
        JSON.stringify([
          item.alias,
          item.transportProviderId,
          item.providerId,
          item.upstreamModelId,
        ]),
      ),
    ).size !== registry.mappings.length ||
    (registry.jev !== undefined &&
      new Set(registry.jev.credentialRefs).size !== registry.jev.credentialRefs.length)
  )
    throw new Error('Configuration registry unavailable');
  return registry;
}

/** A validated, secret-reference-only snapshot; no provider or secret-manager calls. */
export function discoverApprovedConfigurationRegistry(
  input: unknown,
): ApprovedConfigurationRegistry {
  const registry = parseApprovedRegistry(input);
  for (const mapping of registry.mappings) {
    const provider = registry.providers.find((item) => item.id === mapping.transportProviderId);
    if (
      !provider ||
      (provider.kind === 'openrouter'
        ? !validOpenRouterSlug(mapping.providerSlug) ||
          !validOpenRouterSlug(mapping.upstreamModelId)
        : mapping.providerId !== provider.id || mapping.providerSlug !== null)
    )
      throw new Error('Configuration registry unavailable');
  }
  const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  return {
    version: registry.version,
    providers: registry.providers.sort((left, right) => compare(left.id, right.id)),
    mappings: registry.mappings.sort((left, right) => {
      for (const key of [
        'alias',
        'transportProviderId',
        'providerId',
        'upstreamModelId',
      ] as const) {
        const order = compare(left[key], right[key]);
        if (order !== 0) return order;
      }
      return 0;
    }),
    ...(registry.jev
      ? {
          jev: {
            origin: registry.jev.origin,
            credentialRefs: [...registry.jev.credentialRefs].sort(compare),
          },
        }
      : {}),
  };
}

/** Registry is trusted deployment input, never a request-body attestation. */
export function hydrateOwnedConfigurationProviders(
  configuration: unknown,
  registryInput: unknown,
  existingRoutes?: readonly {
    readonly id?: unknown;
    readonly alias?: unknown;
    readonly research?: { readonly credentialRef?: unknown } | undefined;
  }[],
): unknown {
  const registry = parseApprovedRegistry(registryInput);
  if (typeof configuration !== 'object' || configuration === null || Array.isArray(configuration))
    return configuration;
  const record = configuration as Record<string, unknown>;
  if (!Array.isArray(record.providers)) return configuration;
  const providers = record.providers.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
    const candidate = item as Record<string, unknown>;
    if (Object.hasOwn(candidate, 'credentialRef') && candidate.credentialRef !== undefined) {
      return candidate;
    }
    const approved = registry.providers.find(
      (provider) =>
        provider.id === candidate.id &&
        provider.kind === candidate.kind &&
        provider.origin === candidate.origin,
    );
    if (!approved) throw new InvalidOwnedConfiguration();
    return { ...candidate, credentialRef: approved.credentialRef };
  });
  const approvedJevRefs = registry.jev?.credentialRefs ?? [];
  const routes = Array.isArray(record.routes)
    ? record.routes.map((item) => {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
        const route = item as Record<string, unknown>;
        const isJev = route.strategy === 'jev' || route.strategy === 'jev-research';
        if (!isJev || typeof route.research !== 'object' || route.research === null) return route;
        const research = route.research as Record<string, unknown>;
        if (
          research.enabled !== true ||
          (Object.hasOwn(research, 'credentialRef') && research.credentialRef !== undefined)
        ) {
          return route;
        }
        const matchedExisting =
          existingRoutes?.find(
            (prev) =>
              (typeof route.id === 'string' && prev.id === route.id) ||
              (typeof route.alias === 'string' && prev.alias === route.alias),
          ) ??
          existingRoutes?.find(
            (prev) => typeof route.sourceAlias === 'string' && prev.alias === route.sourceAlias,
          );
        const existingRef =
          typeof matchedExisting?.research?.credentialRef === 'string' &&
          approvedJevRefs.includes(matchedExisting.research.credentialRef)
            ? matchedExisting.research.credentialRef
            : undefined;
        const hydratedRef =
          existingRef ?? (approvedJevRefs.length === 1 ? approvedJevRefs[0] : undefined);
        if (!hydratedRef) return route;
        return {
          ...route,
          research: {
            ...research,
            credentialRef: hydratedRef,
          },
        };
      })
    : record.routes;
  return { ...record, providers, ...(Array.isArray(routes) ? { routes } : {}) };
}

/** Registry is trusted deployment input, never a request-body attestation. */
export function attestOwnedConfiguration(
  configuration: OwnedConfiguration,
  input: unknown,
): string {
  const registry = parseApprovedRegistry(input);
  for (const provider of configuration.providers) {
    if (
      !registry.providers.some(
        (approved) =>
          approved.id === provider.id &&
          approved.kind === provider.kind &&
          approved.origin === provider.origin &&
          approved.credentialRef === provider.credentialRef,
      )
    )
      throw new InvalidOwnedConfiguration();
  }
  for (const route of configuration.routes) {
    if (
      route.sourceAlias !== undefined &&
      registry.mappings.some((mapping) => mapping.alias === route.alias)
    )
      throw new InvalidOwnedConfiguration();
    if (route.research.enabled || route.research.credentialRef !== undefined) {
      if (
        !registry.jev ||
        !route.research.credentialRef ||
        !registry.jev.credentialRefs.includes(route.research.credentialRef)
      )
        throw new InvalidOwnedConfiguration();
    }
    for (const candidate of route.candidates) {
      if (
        !registry.mappings.some(
          (mapping) =>
            mapping.alias === (route.sourceAlias ?? route.alias) &&
            mapping.transportProviderId === candidate.transportProviderId &&
            mapping.providerId === candidate.providerId &&
            mapping.upstreamModelId === candidate.upstreamModelId &&
            mapping.providerSlug === candidate.providerSlug,
        )
      )
        throw new InvalidOwnedConfiguration();
    }
  }
  return registry.version;
}
